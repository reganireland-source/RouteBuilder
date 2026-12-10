# ──────────────────────────────────────────────────────────────────
# node_rename.py — Node code change: give a node a new id (its 4-alpha PoP / CLS code) without breaking a single link.
#
# A node's id is its identity. Segments store it as their two ends; saved projects and forecast deals store it inside route snapshots and
# end points; alias rules, Target Sites, cable drafts, interconnect rules and notes name it too. Editing the id in one place would orphan
# all of the rest, so a code change is one operation that moves the node and every reference to it together, in ONE transaction (or, in
# JSON-file mode, one write per file after everything has been worked out), and says first what it will touch (a dry run).
#
# What changes: the node's id, and every place the EXACT id appears as a whole value (or a key) in the documents listed in COLLECTIONS.
# What does not: free text that merely mentions the code (a name, a description, a note's wording), segment ids, and the audit history
# (forecast_audit, forecast_imports — a record of what happened, left as written). The old code is kept as an alias rule that points at
# the node, so a CRM file or feasibility path that still says the old code resolves to it instead of landing in "Unmapped Node Codes".
#
# Both storage modes are handled (Postgres, and the bundled JSON files used for local runs and tests), and both go through the one
# function `replace_ids`, so what a dry run reports is what an apply does.
#
# Used by: api/nodes.py (POST /api/nodes/{id}/rename). The one-off migration m065 in db.py did this for EQ-SY1 → SYEQ.
# ──────────────────────────────────────────────────────────────────
# How to read this file. change_code() at the bottom is the one entry point. It calls check(), then
# either _rewrite_database or _rewrite_files, which both lean on replace_ids. The same code runs for
# a dry run and for the real thing. The only difference is whether the final write happens (the
# `apply` flag), so what the preview says is what the change will do.
import json
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from . import data_loader
from .data_loader import _use_db
from .id_utils import normalize_id
from .models import AliasRule, ForecastAudit, ForecastEndpoint

#: (what a person calls it, JSONB table, primary-key column, value column, JSON file). Every document that can name a node by its id.
#: `nodes` and `rules` are keyed BY the node id, so their key moves as well as their content.
COLLECTIONS: tuple[tuple[str, str, str, str, str], ...] = (
    ("The node itself", "nodes", "id", "data", "nodes.json"),
    ("Interconnect rules", "rules", "node_id", "data", "rules.json"),
    ("Cable segments (their two ends)", "segments", "id", "data", "segments.json"),
    ("Segment capacity", "capacity", "segment_id", "data", "capacity.json"),
    ("Outages", "outages", "fault_id", "data", "outages.json"),
    ("Interface types", "interfaces", "id", "data", "interfaces.json"),
    ("Saved projects and forecast deals (routes, end points)", "projects", "id", "data", "projects.json"),
    ("Target Sites", "target_sites", "id", "data", "target_sites.json"),
    ("Cable drafts", "cable_drafts", "id", "data", "cable_drafts.json"),
    ("Forecast alias rules", "forecast_alias_rules", "id", "data", "forecast_alias_rules.json"),
    ("Forecast intel", "forecast_intel", "id", "data", "forecast_intel.json"),
    ("Unmapped node codes", "forecast_unmapped_codes", "id", "data", "forecast_unmapped_codes.json"),
    ("Linked deal groups", "forecast_linked_groups", "id", "data", "forecast_linked_groups.json"),
    ("Forecast settings", "forecast_settings", "id", "data", "forecast_settings.json"),
    ("Settings", "config", "key", "value", "config.json"),
)
# solution_notes is handled separately from COLLECTIONS because it is a normal table with a plain
# node_id column, not a JSONB document.
NOTES_LABEL = "Solution notes"


# Returns a new copy and never edits `obj`. It walks lists and dicts of any depth. It only changes a
# string that is EXACTLY the old code, so "SYEQ" is replaced but "SYEQ2" or "rack at SYEQ" are not.
# Dict keys count too, which is how the files keyed by node id (nodes, rules) get their key moved.
def replace_ids(obj: Any, old: str, new: str) -> tuple[Any, int]:
    """`obj` with every string value (and dict key) that is EXACTLY `old` replaced by `new`; with the number of replacements.
    A string that merely contains the code ("Equinix EQ-SY1 rack", "EQ-SY10") is left alone."""
    if isinstance(obj, str):
        return (new, 1) if obj == old else (obj, 0)
    if isinstance(obj, list):
        out, n = [], 0
        for x in obj:
            y, k = replace_ids(x, old, new)
            out.append(y)
            n += k
        return out, n
    if isinstance(obj, dict):
        out, n = {}, 0
        for key, val in obj.items():
            y, k = replace_ids(val, old, new)
            if key == old:
                key, k = new, k + 1
            out[key] = y
            n += k
        return out, n
    return obj, 0


@dataclass
# One line of the preview, for one kind of document.
class Change:
    label: str
    documents: int = 0          # rows / documents that change
    references: int = 0         # places inside them that name the code


@dataclass
# What the endpoint sends back: the totals, and one Change per kind of document that is touched.
class Result:
    old_id: str
    new_id: str
    node_name: str = ""
    changes: list[Change] = field(default_factory=list)
    applied: bool = False
    alias_added: bool = False

    # Kinds that would change nothing are left out of the list, so the preview only shows what is
    # touched.
    def as_dict(self) -> dict:
        return {"old_id": self.old_id, "new_id": self.new_id, "node_name": self.node_name, "applied": self.applied, "alias_added": self.alias_added,
                "changes": [{"label": c.label, "documents": c.documents, "references": c.references} for c in self.changes if c.documents or c.references],
                "documents": sum(c.documents for c in self.changes), "references": sum(c.references for c in self.changes)}


# `status` is the HTTP code the endpoint should answer with: 404 if the node is missing, 409 for the
# others.
class NodeCodeError(ValueError):
    """The change cannot be made; the message says why (it is shown to the person)."""
    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


# Both ids are normalised first (normalize_id also rejects a code that is not valid), so "syeq" and
# "SYEQ" are one id. Then three things can fail, in this order: the old node does not exist (404),
# the new code is the same as the old one, or the new code is already used by another node.
def check(old: str, new: str) -> tuple[str, str]:
    """The two ids as stored (normalised), or NodeCodeError: the node must exist, the new code must be valid, different and free."""
    old = normalize_id(old, "node")
    new = normalize_id(new, "node")
    ids = {n.id for n in data_loader.load_nodes()}
    if old not in ids:
        raise NodeCodeError(f"Node '{old}' not found", 404)
    if new == old:
        raise NodeCodeError("The new code is the same as the current one")
    if new in ids:
        raise NodeCodeError(f"A node '{new}' already exists — a code can only change to one that is free")
    return old, new


# ── JSON-file mode ───────────────────────────────────────────────────────

# JSON-file mode. Steps:
#   1. For each file that exists, load it and run replace_ids over the whole thing.
#   2. If nothing in it named the code, move on.
#   3. Otherwise note the change and remember the new content. Nothing is written yet.
#   4. Only when `apply` is true, and only after every file has been worked out, write them all.
# That order matters. If reading or parsing any file fails, nothing has been written yet.
def _rewrite_files(old: str, new: str, apply: bool, res: Result) -> None:
    pending: list[tuple[Any, Any]] = []
    for label, _table, _pk, _col, filename in COLLECTIONS + ((NOTES_LABEL, "", "", "", "solution_notes.json"),):
        path = data_loader.DATA_DIR / filename
        if not path.exists():
            continue
        content = json.loads(path.read_text())
        changed, refs = replace_ids(content, old, new)
        if not refs:
            continue
        # For a list file, count the entries that changed. A file that is not a list counts as one
        # document.
        docs = sum(1 for before, after in zip(content, changed, strict=True) if before != after) if isinstance(content, list) else 1
        res.changes.append(Change(label, docs, refs))
        pending.append((path, changed))
    if apply:
        for path, changed in pending:
            data_loader._write(path, changed)


# ── Postgres mode ────────────────────────────────────────────────────────

# Postgres mode, one table. Steps:
#   1. Pick the candidate rows: the key is the old code, or the JSON text contains it in quotes.
#      The
#      LIKE is only a cheap pre-filter. The exact test is replace_ids below.
#   2. For each, replace the code inside the JSON.
#   3. Skip it if nothing changed and the key was not the code.
#   4. On a dry run stop here, so the counts are still reported.
#   5. If the row's KEY was the old code (nodes, rules), insert it under the new key and delete
#      the old
#      row. Otherwise just update the JSON in place.
def _rewrite_collection(cur, table: str, pk: str, col: str, old: str, new: str, apply: bool) -> Change | None:
    """One JSONB table: the rows that name the code (or are keyed by it), with the code replaced. Identifiers go through psycopg2.sql
    (quoted as identifiers), never string formatting; the values are parameters."""
    from psycopg2 import sql
    t, k, c = sql.Identifier(table), sql.Identifier(pk), sql.Identifier(col)
    cur.execute(sql.SQL("SELECT {k} AS k, {c} AS v FROM {t} WHERE {k} = %s OR {c}::text LIKE %s").format(k=k, c=c, t=t), (old, f'%"{old}"%'))
    docs = refs = 0
    for row in cur.fetchall():
        value, n = replace_ids(row["v"], old, new)
        moved = row["k"] == old
        if not n and not moved:
            continue
        docs += 1
        refs += n
        if not apply:
            continue
        if moved:
            cur.execute(sql.SQL("INSERT INTO {t} ({k}, {c}) VALUES (%s, %s::jsonb) ON CONFLICT ({k}) DO NOTHING").format(t=t, k=k, c=c), (new, json.dumps(value)))
            cur.execute(sql.SQL("DELETE FROM {t} WHERE {k} = %s").format(t=t, k=k), (old,))
        else:
            cur.execute(sql.SQL("UPDATE {t} SET {c} = %s::jsonb WHERE {k} = %s").format(t=t, c=c, k=k), (json.dumps(value), row["k"]))
    return Change("", docs, refs) if docs else None


# All the tables go through ONE connection and one transaction. On a real change it commits at the
# end. On a dry run it rolls back, and so does any error, so a half-done change never stays in the
# database.
def _rewrite_database(old: str, new: str, apply: bool, res: Result) -> None:
    conn = data_loader._get_conn()
    try:
        with conn.cursor() as cur:
            for label, table, pk, col, _file in COLLECTIONS:
                change = _rewrite_collection(cur, table, pk, col, old, new, apply)
                if change:
                    change.label = label
                    res.changes.append(change)
            cur.execute("SELECT count(*) AS n FROM solution_notes WHERE node_id = %s", (old,))
            notes = cur.fetchone()["n"]
            if notes:
                res.changes.append(Change(NOTES_LABEL, notes, notes))
                if apply:
                    cur.execute("UPDATE solution_notes SET node_id = %s WHERE node_id = %s", (new, old))
        if apply:
            conn.commit()
        else:
            conn.rollback()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ── The operation ────────────────────────────────────────────────────────

# Why this exists: a CRM file or a feasibility path may still say the old code. With this alias rule
# the old text resolves to the renamed node and does not land in "Unmapped Node Codes". Returns
# False if such a rule is already there.
def _keep_old_code_as_alias(old: str, new: str, user: str) -> bool:
    """An alias rule old → new, so text that still says the old code resolves to the node. False when one for that text already exists."""
    rules = data_loader.load_forecast_docs("forecast_alias_rules", AliasRule)
    if any(r.pattern.strip().lower() == old.lower() and r.kind == "endpoint" for r in rules):
        return False
    rule = AliasRule(id=uuid.uuid4().hex[:12], pattern=old, kind="endpoint", endpoint=ForecastEndpoint(level="pop", node_id=new),
                     created_by=user, created_at=datetime.now(timezone.utc).isoformat())
    data_loader.upsert_forecast_doc("forecast_alias_rules", rule)
    return True


# Steps:
#   1. Check the request (raises NodeCodeError if it is not allowed).
#   2. Rewrite either the database or the files. On a dry run this only counts.
#   3. Stop there if it was a dry run.
#   4. Clear data_loader's cache. Several derived caches are keyed on the identity of the loaded
#      lists,
#      so they have to see fresh lists.
#   5. Add the alias for the old code (unless asked not to), and write one audit line.
def change_code(old_id: str, new_id: str, *, apply: bool, keep_old_as_alias: bool = True, user: str = "admin") -> Result:
    """Preview (`apply=False`) or make the change. Raises NodeCodeError when it cannot be made."""
    old, new = check(old_id, new_id)
    res = Result(old, new, next((n.name for n in data_loader.load_nodes() if n.id == old), ""))
    if _use_db():
        _rewrite_database(old, new, apply, res)
    else:
        _rewrite_files(old, new, apply, res)
    if not apply:
        return res
    data_loader._cache.clear()          # every loader re-reads; the caches keyed on the loaders' lists rebuild with them
    res.applied = True
    if keep_old_as_alias:
        res.alias_added = _keep_old_code_as_alias(old, new, user)
    data_loader.append_forecast_audit([ForecastAudit(id=uuid.uuid4().hex, at=datetime.now(timezone.utc).isoformat(), user=user, entity="node",
                                                     entity_id=new, field="id", before=old, after=new)])
    return res
