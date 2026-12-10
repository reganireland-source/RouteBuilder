# ─────────────────────────────────────────────────────────────────────────────
# forecast/crm_import.py — weekly CRM snapshot import (spec §5.3, §11,
# BR-01/02/03/17). Pure functions: no HTTP, no storage.
#
#   parse_file   CSV (UTF-8, BOM tolerated, , ; or tab) or XLSX → header + rows
#   map_headers  which column feeds which field: built-in header aliases, plus
#                any extra names configured in ForecastSettings.crm_columns
#   read_rows    rows → one IncomingOpp per CRM opportunity id (several rows
#                with the same id = line items of one opportunity)
#   plan         diff the snapshot against stored CRM opportunities:
#                new / changed (field-level) / unchanged / absent / reappeared,
#                plus likely pre-opportunity matches (BR-17)
#   apply_plan   the Projects to save. Only CRM-owned fields are written
#                (BR-02); solutions, options, overrides and notes never change.
#
# Until a real export is available the column names are provisional; every
# field accepts several common Salesforce header spellings, and unknown
# columns are kept verbatim in crm_fields for the wizard and for later mapping.
# Where it sits: api/forecast_crm.py calls parse_file, map_headers, read_rows and plan (the Import
# tab's preview), and then new_project, apply_incoming and merge_pre_into when the import is
# applied. forecast/feasibility.py reuses IncomingOpp, plan, parse_quarter and status_from_stage
# for its own file shape.
# The one idea: the CRM owns some fields on a deal and RouteBuilder owns the rest. This file only
# ever writes the CRM's fields (CRM_OWNED), so a weekly re-import cannot undo an architect's
# solutions, routes, notes or overrides (BR-02).
# ─────────────────────────────────────────────────────────────────────────────
import csv
import io
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Optional

from ..models import ForecastSettings, Project
from .logic import similar_names

# Opportunity-level fields (taken from the first row of an opportunity).
# Our field name on the left, the header spellings we accept for it on the right. Headers are
# compared after norm_header, so case, spaces and punctuation do not matter. Order matters: when
# two columns could feed one field, the earlier spelling wins. Extra spellings can be added per
# installation in Settings (ForecastSettings.crm_columns), and those are tried first.
OPP_FIELDS = {
    "opportunity_id": ["opportunity id", "opportunityid", "opp id", "opportunity number",
                       "18 digit opportunity id", "opportunity id 18", "id", "crm id"],
    "opportunity_name": ["opportunity name", "opportunity", "name", "deal name"],
    "customer": ["account name", "account", "customer", "customer name", "end customer"],
    "owner": ["owner email", "opportunity owner email", "owner e mail", "opportunity owner",
              "owner", "owner name", "account manager"],
    "solution_architect": ["solution architect email", "solution architect", "solutions architect",
                           "sa", "presales", "pre sales", "sales engineer"],
    "stage": ["stage", "opportunity stage", "sales stage"],
    "commit_status": ["forecast category", "forecast category name", "commit status", "commit",
                      "forecast status", "commit category"],
    "description": ["opportunity description", "description", "deal description", "summary"],
    "segment": ["segment", "customer segment", "market segment", "account segment", "business segment", "sales segment"],
    "vertical": ["vertical", "industry", "account industry", "industry vertical", "sector", "customer vertical"],
    "probability": ["probability", "probability %", "probability (%)", "prob", "win probability"],
    "close_date": ["close date", "expected close date", "close", "close quarter", "fiscal period"],
    "nda": ["nda", "under nda", "confidential", "nda deal"],
    "asv": ["asv", "annual sales value", "annual sales value asv", "new asv converted", "new asv"],
    "asv_currency": ["asv currency", "annual sales value currency", "new asv converted currency"],
    # The RouteBuilder ID column. When a CRM row carries the code of one of our pre-opportunities,
    # that is an explicit link and the two are merged (BR-17).
    "pre_opportunity_id": ["routebuilder id", "pre opportunity id", "pre-opportunity id", "rb id",
                           "routebuilder pre opportunity"],
}
# Line-item fields (one per row) — the free text the Enrichment Wizard reads.
# One value per row, because an opportunity can have several line items (rows with the same
# opportunity id). These hold the free text the Enrichment Wizard and auto-enrichment read.
LINE_FIELDS = {
    "product": ["product", "product name", "product family", "service", "service type", "line item"],
    "bandwidth": ["bandwidth", "speed", "capacity", "circuit size"],
    "quantity": ["quantity", "qty", "number of circuits", "circuits"],
    "a_end": ["a end", "a-end", "a end site", "a end location", "site a", "from", "origin", "a location"],
    "z_end": ["z end", "z-end", "b end", "b-end", "z end site", "z end location", "site b", "to",
              "destination", "z location"],
    "path": ["routebuilder path", "path", "route", "path / route", "line description",
             "requirement", "solution description", "line item description"],
    "target_price": ["target price", "customer target price", "sales price", "unit price", "list price",
                     "price", "mrc", "monthly price"],
    "term": ["term", "contract term", "term months", "term (months)", "term years"],
    "rfs": ["rfs date", "rfs", "service date", "required date", "ready for service", "required by"],
}
# Opportunity fields come first. map_headers goes through this in order and lets a column feed
# only one field, so if a header could fit both, the opportunity field gets it.
ALL_FIELDS = {**OPP_FIELDS, **LINE_FIELDS}

# CRM-owned opportunity fields an import may write (BR-02).
# The fields _diff compares when it decides whether a deal "changed". Everything else on a deal
# (solutions, circuits, overrides, notes, who verified what) is RouteBuilder's and is never in
# this list (BR-02).
CRM_OWNED = ("name", "opportunity_name", "customer", "owner", "solution_architect", "crm_stage",
             "crm_probability", "close_quarter", "status", "crm_commit_status", "description", "segment", "vertical",
             "asv", "asv_currency", "contract_term_months", "not_counted_reason")


# Lower-cases and keeps only letters and digits, joined by single spaces. "Opportunity-ID",
# "opportunity id" and " OPPORTUNITY  ID " all become "opportunity id".
def norm_header(h: object) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", str(h or "").lower()))


# ── Reading the file ─────────────────────────────────────────────────────────

class CrmFileError(ValueError):
    """A file that cannot be read at all (message is shown to the user)."""


# Picks the reader by file extension. Old .xls is refused with a message, because we do not read
# it. Anything else is treated as CSV.
def parse_file(filename: str, content: bytes) -> tuple[list[str], list[dict]]:
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")):
        return _parse_xlsx(content)
    if name.endswith(".xls"):
        raise CrmFileError("Old .xls files are not supported — save as .xlsx or CSV.")
    return _parse_csv(content)


# Encodings are tried in order: UTF-8 (with or without the byte-order mark Excel adds), then
# Windows-1252, then Latin-1. Latin-1 can read any byte, so the loop always ends with some text.
# The delimiter is sniffed from the first 4 KB (comma, semicolon or tab, because Excel in some
# countries saves with semicolons). Blank lines are dropped.
def _parse_csv(content: bytes) -> tuple[list[str], list[dict]]:
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = content.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    rows = [r for r in reader if any(c.strip() for c in r)]
    if not rows:
        raise CrmFileError("The file is empty.")
    header = [h.strip() for h in rows[0]]
    return header, [dict(zip(header, (c.strip() for c in r), strict=False)) for r in rows[1:]]


# Only the first sheet is read. read_only keeps big files light and data_only gives the values
# Excel last calculated, not the formulas. Dates stay as dates (parse_quarter handles them),
# everything else becomes trimmed text. Columns with no header are ignored.
def _parse_xlsx(content: bytes) -> tuple[list[str], list[dict]]:
    from openpyxl import load_workbook
    try:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001 — any unreadable workbook
        raise CrmFileError(f"Could not read the workbook: {exc}") from exc
    ws = wb.worksheets[0]
    rows = [list(r) for r in ws.iter_rows(values_only=True) if any(c not in (None, "") for c in r)]
    if not rows:
        raise CrmFileError("The first sheet is empty.")
    header = [str(h).strip() if h is not None else "" for h in rows[0]]
    out = []
    for r in rows[1:]:
        out.append({h: ("" if v is None else v if isinstance(v, (datetime, date)) else str(v).strip())
                    for h, v in zip(header, r, strict=False) if h})
    return header, out


def map_headers(header: list[str], settings: ForecastSettings) -> tuple[dict[str, str], list[str]]:
    """{field: column header} and the columns nothing uses. Configured names
    win over built-in aliases; within each list, earlier aliases win."""
    by_norm = {norm_header(h): h for h in header if h}
    mapping: dict[str, str] = {}
    used: set[str] = set()
    for fld, aliases in ALL_FIELDS.items():
        for alias in [*settings.crm_columns.get(fld, []), *aliases]:
            h = by_norm.get(norm_header(alias))
            if h and h not in used:
                mapping[fld] = h
                used.add(h)
                break
    return mapping, [h for h in header if h and h not in used]


# ── Values ───────────────────────────────────────────────────────────────────

# Accepts 0.5, 50, "50" and "50%". A number above 1 is taken as a percent, so 1 means 100%, not
# 1%. Anything that is not a number gives None, and the caller reports that.
def parse_probability(v) -> Optional[float]:
    if v in (None, ""):
        return None
    try:
        f = float(str(v).replace("%", "").strip())
    except ValueError:
        return None
    if f > 1:
        f /= 100
    return max(0.0, min(1.0, f))


# Matches "2027-Q3", "2027 Q3", "Q3 2027" and "Q3 FY27". Group 1 and 2 are the year-first form, 3
# and 4 the quarter-first form.
_Q_RE = re.compile(r"(?:(\d{4})\s*[- ]?\s*Q([1-4]))|(?:Q([1-4])\s*[- ]?\s*(?:FY)?\s*(\d{2,4}))", re.I)


# Quarters are calendar quarters. "Q3 FY27" is read as 2027-Q3 exactly as written, with no
# fiscal-year shift.
def parse_quarter(v) -> Optional[str]:
    """A date (datetime, ISO, dd/mm/yyyy, d-Mon-yyyy) or a quarter
    ("2027-Q3", "Q3 2027", "Q3 FY27") → "2027-Q3"."""
    if v in (None, ""):
        return None
    if isinstance(v, (datetime, date)):
        return f"{v.year}-Q{(v.month - 1) // 3 + 1}"
    text = str(v).strip()
    m = _Q_RE.search(text)
    if m:
        year, q = (m.group(1), m.group(2)) if m.group(1) else (m.group(4), m.group(3))
        year = int(year) + (2000 if len(year) == 2 else 0)
        return f"{year}-Q{q}"
    # Day-first dates are tried before month-first ones, so 03/04/2027 is 3 April. A month-first
    # date only wins when the day-first reading is impossible (for example 03/25/2027).
    for fmt in ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%d/%m/%Y", "%m/%d/%Y", "%d-%b-%Y", "%d %b %Y",
                "%Y/%m/%d", "%d.%m.%Y", "%b %Y", "%B %Y"):
        try:
            d = datetime.strptime(text, fmt)
            return f"{d.year}-Q{(d.month - 1) // 3 + 1}"
        except ValueError:
            continue
    return None


# The NDA column. Yes, y, true, 1 and x count as yes, and so does the word "nda" itself.
def parse_bool(v) -> bool:
    return norm_header(v) in {"yes", "y", "true", "1", "nda", "x"}


# open / won / lost from the CRM stage text. The won and lost stage names are settings
# (ForecastSettings.won_stages and lost_stages), matched as parts of the stage text. Lost is
# checked first. Anything that matches neither is open.
def status_from_stage(stage: Optional[str], settings: ForecastSettings) -> str:
    s = norm_header(stage)
    if any(norm_header(w) and norm_header(w) in s for w in settings.lost_stages):
        return "lost"
    if any(norm_header(w) and norm_header(w) in s for w in settings.won_stages):
        return "won"
    return "open"


# Any cell as trimmed text. Dates become YYYY-MM-DD.
def _text(v) -> str:
    if isinstance(v, (datetime, date)):
        return v.isoformat()[:10]
    return str(v if v is not None else "").strip()


# ── Rows → opportunities ─────────────────────────────────────────────────────

@dataclass
# One opportunity as it came in the file, already cleaned up. fields holds the CRM-owned values by
# our field names. raw is the first row exactly as it was (kept so unknown columns are not lost).
# lines is the line items, one dict per row that had any.
class IncomingOpp:
    crm_id: str
    fields: dict                    # normalised CRM-owned values
    nda: bool
    pre_opportunity_id: Optional[str]
    raw: dict                       # first row, all columns (strings)
    lines: list[dict] = field(default_factory=list)
    feasibilities: Optional[list] = None      # the feasibility profile: this opportunity's Feasibility records (None = not that profile)


# Turns rows into one IncomingOpp per opportunity id. Rows with the same id are line items of the
# same opportunity: the first row gives the opportunity fields and later rows only add lines.
# Problems are collected in `errors` and the import carries on. A row with no id is skipped. A
# probability or close date we cannot read is left blank. Only a missing id column stops
# everything.
# The row number in messages starts at 2, so it matches the row in Excel (row 1 is the header).
def read_rows(rows: list[dict], mapping: dict[str, str], settings: ForecastSettings) -> tuple[dict[str, IncomingOpp], list[str]]:
    if "opportunity_id" not in mapping:
        raise CrmFileError("No opportunity ID column found. Name it 'Opportunity ID', or add its header "
                           "under Settings → CRM columns.")
    get = lambda row, f: row.get(mapping[f]) if f in mapping else None  # noqa: E731
    opps: dict[str, IncomingOpp] = {}
    errors: list[str] = []
    for i, row in enumerate(rows, start=2):
        crm_id = _text(get(row, "opportunity_id"))
        if not crm_id:
            errors.append(f"Row {i}: no opportunity ID — skipped.")
            continue
        line = {f: _text(get(row, f)) for f in LINE_FIELDS if f in mapping and _text(get(row, f))}
        if crm_id in opps:
            if line:
                opps[crm_id].lines.append(line)
            continue
        stage = _text(get(row, "stage")) or None
        name = _text(get(row, "opportunity_name")) or crm_id
        prob_raw = get(row, "probability")
        prob = parse_probability(prob_raw)
        if prob_raw not in (None, "") and prob is None:
            errors.append(f"Row {i} ({crm_id}): probability '{prob_raw}' is not a number — left blank.")
        close_raw = get(row, "close_date")
        close_q = parse_quarter(close_raw)
        if close_raw not in (None, "") and close_q is None:
            errors.append(f"Row {i} ({crm_id}): close date '{close_raw}' not understood — left blank.")
        fields = {
            "name": name,
            "opportunity_name": name,
            "customer": _text(get(row, "customer")) or None,
            # People are kept lower case. A blank owner or architect stays None here, and _diff
            # and apply_incoming then leave the stored person alone (BR-02).
            "owner": (_text(get(row, "owner")) or "").lower() or None,
            "solution_architect": (_text(get(row, "solution_architect")) or "").lower() or None,
            "crm_stage": stage,
            "crm_probability": prob,
            "close_quarter": close_q,
            "status": status_from_stage(stage, settings),
            "crm_commit_status": _text(get(row, "commit_status")) or None,
            "description": _text(get(row, "description")) or None,
            "segment": _text(get(row, "segment")) or None,
            "vertical": _text(get(row, "vertical")) or None,
        }
        # ASV (annual sales value) is only read when the file has such a column. We take the first
        # number in the cell, so "USD 1,200,000" works. If there is a number but no currency
        # column, the currency is assumed to be USD.
        if "asv" in mapping:
            asv_raw = _text(get(row, "asv"))
            m = re.search(r"-?\d[\d,]*(?:\.\d+)?", asv_raw)
            fields["asv"] = float(m.group().replace(",", "")) if m else None
            fields["asv_currency"] = (_text(get(row, "asv_currency")) or ("USD" if m and "asv_currency" not in mapping else None)) or None
        opps[crm_id] = IncomingOpp(
            crm_id=crm_id, fields=fields, nda=parse_bool(get(row, "nda")),
            # Upper-cased so it matches the stored PRE-... codes.
            pre_opportunity_id=(_text(get(row, "pre_opportunity_id")).upper() or None),
            raw={k: _text(v) for k, v in row.items() if k},
            lines=[line] if line else [],
        )
    return opps, errors


# ── Plan and apply ───────────────────────────────────────────────────────────

# A name and customer similarity at or above this is only a suggestion of a likely pre-opportunity
# match. The user has to tick it. An explicit link (the RouteBuilder ID column, or the
# pre-opportunity already holding the CRM id) merges by itself (BR-17).
LIKELY_MATCH = 0.75


@dataclass
# The result of comparing a file with what is stored. Nothing is written yet. The Import tab shows
# this as its preview, and applying the import acts on it.
class Plan:
    new: list[IncomingOpp] = field(default_factory=list)
    changed: list[tuple[Project, IncomingOpp, list[dict]]] = field(default_factory=list)
    unchanged: list[tuple[Project, IncomingOpp]] = field(default_factory=list)
    reappeared: list[tuple[Project, IncomingOpp]] = field(default_factory=list)
    absent: list[Project] = field(default_factory=list)
    # crm id → (pre-opportunity project, why) — explicit id column or likely by name
    # Only for new CRM deals. Maps the CRM id to the pre-opportunity it probably belongs to, with
    # a plain-words reason shown to the user.
    matches: dict[str, tuple[Project, str]] = field(default_factory=dict)


# Words that say nothing about which deal it is. Left out when comparing names, along with words
# of two letters or fewer.
_STOP = {"the", "and", "of", "for", "to", "a", "in", "-", "pre", "opportunity", "global", "network", "group", "limited", "ltd"}


def _words(text) -> set:
    return {w for w in re.findall(r"[a-z0-9]+", (text or "").lower()) if w not in _STOP and len(w) > 2}


# What changed between a stored CRM deal and the incoming one: a list of {field, before, after}.
# Only CRM-owned fields are compared (CRM_OWNED). Empty means unchanged.
def _diff(p: Project, inc: IncomingOpp) -> list[dict]:
    out = []
    for f in CRM_OWNED:
        new = inc.fields.get(f)
        if f in ("owner", "solution_architect") and new is None:
            continue                       # a blank column never clears a person
        old = getattr(p, f)
        if f == "status" and old == "absent":
            continue                       # reported as "reappeared" instead
        if old != new:
            out.append({"field": f, "before": old, "after": new})
    # NDA can be set by an import, never cleared. Clearing it is for InfraDev NDA in the app
    # (BR-02).
    if inc.nda and not p.nda:
        out.append({"field": "nda", "before": False, "after": True})
    # Line items count as changed when they differ at all. The caller treats a changed line, name
    # or description as "re-read this deal" (BR-19). The difference shows only the number of
    # lines.
    if (inc.lines or []) != (p.crm_lines or []):
        out.append({"field": "crm_lines", "before": len(p.crm_lines or []), "after": len(inc.lines)})
    if inc.feasibilities is not None:
        # the feasibility profile: the raw feasibilities and the extra CRM columns are part of what the CRM states
        if [f.raw_key() for f in sorted(p.feasibilities, key=lambda f: f.number)] != [f.raw_key() for f in inc.feasibilities]:
            out.append({"field": "feasibilities", "before": len(p.feasibilities), "after": len(inc.feasibilities)})
        if (p.crm_fields or {}) != (inc.raw or {}):
            out.append({"field": "crm_fields", "before": p.crm_fields, "after": inc.raw})
    return out


# Compares the file with the stored deals. Step 1: index the stored CRM deals and the
# pre-opportunities that could still be merged. Step 2: for each incoming deal, new / reappeared /
# changed / unchanged. Step 3: any stored open CRM deal that is not in the file is absent.
# The result decides what an import will do, and the same plan feeds the preview and the apply, so
# what you see is what happens.
def plan(incoming: dict[str, IncomingOpp], projects: list[Project]) -> Plan:
    crm = {p.opportunity_id: p for p in projects if p.source == "crm" and p.opportunity_id}
    pre = [p for p in projects if p.source == "pre_opportunity" and p.status not in ("merged",)]
    pre_by_code = {p.pre_opportunity_id: p for p in pre if p.pre_opportunity_id}
    linked_crm_ids = {p.opportunity_id for p in pre if p.opportunity_id}
    # The words of each pre-opportunity's name and customer, worked out once. They are used below
    # to skip candidates that share no word, before the slower similarity score.
    pre_words = {x.id: _words(x.name) | _words(x.customer) for x in pre}
    out = Plan()
    for crm_id, inc in incoming.items():
        p = crm.get(crm_id)
        # Not stored yet: a new deal. Before treating it as plain new, look for a pre-opportunity
        # it should merge with, most certain first: the code in the RouteBuilder ID column, then a
        # pre-opportunity that already records this CRM id, then a name and customer similarity
        # above LIKELY_MATCH.
        if p is None:
            out.new.append(inc)
            match = pre_by_code.get(inc.pre_opportunity_id or "")
            if match is not None:
                out.matches[crm_id] = (match, f"RouteBuilder ID {match.pre_opportunity_id} in the file")
                continue
            by_ref = next((x for x in pre if x.opportunity_id == crm_id), None)
            if by_ref is not None:
                out.matches[crm_id] = (by_ref, "the pre-opportunity records this CRM ID")
                continue
            best, score = None, 0.0
            inc_words = _words(inc.fields["name"]) | _words(inc.fields.get("customer"))
            for x in pre:
                # A pre-opportunity that already points at a CRM deal is not offered again as a
                # likely match.
                if x.opportunity_id in linked_crm_ids and x.opportunity_id:
                    continue
                if not inc_words & (pre_words[x.id]):
                    continue          # no word in common: cannot be the same deal (and skips a slow comparison)
                sc = similar_names(inc.fields["name"], x.name)
                if inc.fields.get("customer") and x.customer:
                    sc = (sc + similar_names(inc.fields["customer"], x.customer)) / 2
                if sc > score:
                    best, score = x, sc
            if best is not None and score >= LIKELY_MATCH:
                out.matches[crm_id] = (best, f"similar name/customer ({round(score * 100)}%)")
            continue
        # It was marked absent in an earlier week and is back in the file.
        if p.status == "absent":
            out.reappeared.append((p, inc))
            continue
        # Known deal: changed if any CRM-owned field differs, otherwise unchanged.
        diffs = _diff(p, inc)
        (out.changed.append((p, inc, diffs)) if diffs else out.unchanged.append((p, inc)))
    # Step 3. Only deals that are still open go absent. A deal that was already won, lost or
    # absent is left as it is (BR-03).
    for crm_id, p in crm.items():
        if crm_id not in incoming and p.status == "open":
            out.absent.append(p)       # BR-03: leaves the forecast, keeps everything
    return out


# The only function that writes a CRM row onto a project, and it only touches CRM fields. A blank
# owner or architect in the file is not written, so it never clears a person. model_copy makes a
# new object and leaves the stored one alone.
def apply_incoming(p: Project, inc: IncomingOpp, today: str) -> Project:
    """Write CRM-owned fields only (BR-02)."""
    upd = {f: v for f, v in inc.fields.items() if not (f in ("owner", "solution_architect") and v is None)}
    # Always refreshed: the raw row, the line items and the date we last saw it.
    upd.update(crm_fields=inc.raw, crm_lines=inc.lines, crm_last_seen=today, updated_at=today)
    if inc.feasibilities is not None and [f.raw_key() for f in sorted(p.feasibilities, key=lambda f: f.number)] != \
            [f.raw_key() for f in inc.feasibilities]:
        upd["feasibilities"] = inc.feasibilities       # unchanged ones keep what the reader derived (resolved, notes)
    if inc.nda:
        upd["nda"] = True              # an import can flag NDA, never clear it
    return p.model_copy(update=upd)


# A new CRM deal: an empty project with the defaults a CRM deal starts with, then the same
# apply_incoming as a changed deal, so new and changed deals go through one code path.
def new_project(inc: IncomingOpp, project_id: str, today: str) -> Project:
    return apply_incoming(Project(
        id=project_id, name=inc.fields["name"], source="crm", opportunity_id=inc.crm_id,
        in_forecast=True, visibility="confidential", created_at=today,
    ), inc, today)


# Step 1: carry over what the pre-opportunity has and the CRM deal lacks (solutions and circuits
# by id, so a re-merge does not duplicate them; notes appended with a "From PRE-..." line;
# probability override; architect; NDA). Step 2: copy the lead classification fields the CRM deal
# does not already have (BR-40). Step 3: mark the pre-opportunity merged, out of the forecast,
# pointing at the CRM deal, so only one of the two counts.
def merge_pre_into(pre: Project, crm: Project, today: str) -> tuple[Project, Project]:
    """BR-17: the pre-opportunity's shaping carries over to the CRM
    opportunity, which then counts alone. Returns (crm, pre) to save."""
    have = {s.solution_id for s in crm.solutions}
    sols = [*crm.solutions, *[s for s in pre.solutions if s.solution_id not in have]]
    have_c = {c.circuit_id for c in crm.circuits}
    circuits = [*crm.circuits, *[c for c in pre.circuits if c.circuit_id not in have_c]]
    notes = "\n\n".join(x for x in [crm.notes, f"From {pre.pre_opportunity_id}: {pre.notes}" if pre.notes else None] if x)
    upd = dict(solutions=sols, circuits=circuits, notes=notes or None,
               pre_opportunity_id=pre.pre_opportunity_id, updated_at=today)
    if crm.probability_override is None and pre.probability_override is not None:
        upd.update(probability_override=pre.probability_override,
                   probability_override_reason=pre.probability_override_reason)
    if not crm.solution_architect and pre.solution_architect:
        upd["solution_architect"] = pre.solution_architect
    if pre.nda:
        upd["nda"] = True
    # The class the signal was raised under follows it into the CRM, so conversion can be
    # measured per class (spec §27); the CRM deal keeps any class it already has.
    for key in ("lead_family", "lead_type", "evidence", "evidence_source", "heard_on", "date_basis", "need_by_date",
                "source_intel_id", "competitors"):
        if not getattr(crm, key) and getattr(pre, key):
            upd[key] = getattr(pre, key)
    merged_crm = crm.model_copy(update=upd)
    merged_pre = pre.model_copy(update=dict(status="merged", merged_into=crm.id, in_forecast=False,
                                            opportunity_id=crm.opportunity_id, updated_at=today,
                                            retired_reason="absorbed_into_crm", retired_on=today))
    return merged_crm, merged_pre
