# ─────────────────────────────────────────────────────────────────────────────
# forecast/queue.py — the architect enrichment work queue (spec §25).
#
# The goal is for every opportunity to be VERIFIED by a solution architect.
# The queue is each architect's list of what is left, in the order that does
# most good first, with the reason each deal is not yet counted:
#
#   Not started        unenriched — nothing recognisable was read from the CRM
#   Needs completing   auto_low — read automatically but unsure; not counted
#   Ready to verify    auto_high — read with exact matches; counted, waiting
#                      for the architect to confirm
#
# Whose queue: deals whose SOLUTION ARCHITECT is that person (the CRM's value,
# or one set in RouteBuilder while the CRM leaves it blank); "unassigned" is the
# deals with none. Only open deals in the forecast the viewer may edit
# (an NDA deal needs InfraDev NDA).
#
# PRIORITY (higher first):
#     demand × urgency × (0.5 + probability)
#   demand   weighted demand (lit Gbps + 1,000 per fibre pair), at least 20 so a
#            deal with nothing read yet is not buried. A deal that has an ASV (the
#            CRM's Annual Sales Value) uses ASV in thousands of currency units
#            instead (also at least 20): the money decides what is read first
#   urgency  3 closing this quarter or already late, 2.5 next quarter,
#            1.8 the one after, else 1
#
# How this file is used: it is pure logic with no web code. api/forecast_queue.py is the HTTP side
# (the three endpoints) and calls `queueable`, `item`, `SORTS` and `verify_all` from here.
# enrichment.py also borrows `priority` so the automatic run reads deals in the same order the
# architects see them (BR-31, BR-82). The one idea: a deal's place in the queue comes from its
# enrichment level (see auto_enrich.py), and the order inside the queue comes from `priority`.
# "Verified" deals are not in the queue at all, they are counted as progress.
# ─────────────────────────────────────────────────────────────────────────────
from datetime import datetime, timedelta, timezone
from typing import Optional

from ..models import Project
from . import demand, logic, search
from .access import Viewer

# Enrichment level (auto_enrich.py) -> the state shown in the queue. A verified deal has no state
# because it has left the queue.
STATE_OF_LEVEL = {"unenriched": "not_started", "auto_low": "needs_completing", "auto_high": "ready"}
STATE_LABEL = {"not_started": "Not started", "needs_completing": "Needs completing", "ready": "Ready to verify"}
# The button label for each state. Not started: start it. Needs completing: finish it. Ready: just
# confirm it.
NEXT_ACTION = {"not_started": "Start", "needs_completing": "Complete", "ready": "Verify"}
# The floor for the demand term of the priority, so a deal with nothing read yet still gets a fair
# place (BR-31).
MIN_DEMAND = 20.0
# The value of `architect=` that means "deals with no solution architect". architect_of returns an
# empty string for those.
UNASSIGNED = "unassigned"


# The architect's name in lower case, or an empty string when none. Lower case to match Viewer.user,
# which is lower-cased too.
def architect_of(p: Project) -> str:
    return (p.solution_architect or "").strip().lower()


def queueable(p: Project, viewer: Viewer) -> bool:
    """Open, in the forecast, not merged, and the viewer may edit it."""
    # Only open deals that count in the forecast. can_edit already keeps NDA deals from people without
    # NDA access, the last line says it a second time.
    return (p.status == "open" and p.in_forecast and logic.can_edit(p, viewer)
            and not (p.nda and not viewer.sees_nda))


def can_verify(p: Project) -> Optional[str]:
    """None when every unverified solution can be confirmed as it stands,
    else why not (the same checks as the Verify action)."""
    n = logic.normalise(p)
    for s in n.solutions:
        if s.enrichment == "verified":
            continue
        if s.a_end is None or s.z_end is None:
            return f"'{s.name}' has no end point"
        if s.service_type == "lit" and not s.bandwidth_gbps:
            return f"'{s.name}' has no bandwidth"
    return None if n.solutions else "no solutions"


# Why a deal is not counted yet, as short plain phrases for the queue row. `d` is the cached
# per-deal figures from search._derive. The checks run in order: still waiting for auto-enrichment,
# nothing read at all, then each solution's weak spots (ends, size, service type). At most 5 reasons
# are returned, repeats removed.
def reasons(p: Project, d: dict) -> list[str]:
    """Why this deal is not verified / not counted, in plain words."""
    out: list[str] = []
    n = d["n"]
    # A deal the import marked pending has not been read yet. That is different from a deal that was
    # read and gave nothing.
    if not n.solutions and p.enrich_status == "pending":
        out.append("Waiting for auto-enrichment")
        return out
    if not n.solutions:
        out.append("Nothing recognisable in the CRM text" if (p.description or p.crm_lines or p.crm_fields)
                   else "The CRM gave no description or line items")
        return out
    for s in n.solutions:
        if s.enrichment == "verified":
            continue
        c = s.auto_confidence or {}
        tag = f"'{s.name}': " if len(n.solutions) > 1 else ""
        # The confidence is per field: `missing` means we found nothing, `fuzzy` or `guessed` means
        # we found something we are not sure of.
        for key, label in (("a_end", "A-end"), ("z_end", "Z-end")):
            v = c.get(key)
            if v == "missing":
                out.append(f"{tag}{label} not found")
            elif v in ("fuzzy", "guessed"):
                out.append(f"{tag}{label} matched approximately")
        if c.get("size") == "missing":
            out.append(f"{tag}no size stated")
        elif c.get("size") == "guessed":
            out.append(f"{tag}size guessed")
        if c.get("service_type") == "guessed":
            out.append(f"{tag}service type guessed")
    if d["routing"] != "complete" and d["level"] == "auto_high":
        out.append("No route options yet")      # low-confidence readings only get routes once confirmed
    # Several solutions can give the same message. Keep the first of each, in order.
    seen, uniq = set(), []
    for r in out:
        if r not in seen:
            seen.add(r)
            uniq.append(r)
    return uniq[:5]


# How soon the deal closes, as a multiplier for the priority: 3 this quarter or already late, 2.5
# next quarter, 1.8 the one after, else 1 (BR-31). A missing or unreadable close quarter counts as
# 1, not as an error.
def urgency(close_quarter: Optional[str], now_q: str) -> float:
    if not close_quarter:
        return 1.0
    try:
        gap = demand.q_index(close_quarter) - demand.q_index(now_q)
    except (ValueError, IndexError):
        return 1.0
    if gap <= 0:
        return 3.0
    return {1: 2.5, 2: 1.8}.get(gap, 1.0)


def asv_label(p: Project) -> str:
    """'ASV 600k', 'ASV 1.2M' (the currency is on the item)."""
    v = p.asv or 0.0
    return f"ASV {v / 1e6:.1f}M".replace(".0M", "M") if v >= 1e6 else f"ASV {v / 1e3:.0f}k" if v >= 1e3 else f"ASV {v:g}"


def value_of(p: Project, d: dict) -> float:
    """The 'demand' term of the priority: ASV in thousands when the deal has one, else weighted demand (BR-31)."""
    if p.asv is not None and p.asv > 0:
        return max(p.asv / 1000.0, MIN_DEMAND)
    return max(d["gbps"] + d["fp"] * 1000, MIN_DEMAND)


# The BR-31 number the queue is sorted by: value x urgency x (0.5 + probability). With the 0.5
# added, a deal with probability 0 still keeps half its value instead of dropping to zero. Rounded to 1 decimal. `d` needs
# gbps, fp and prob (weighted figures).
def priority(p: Project, d: dict, now_q: str) -> float:
    base = value_of(p, d)
    return round(base * urgency(p.close_quarter, now_q) * (0.5 + d["prob"]), 1)


# One row of the queue: the normal deal row from search.build_row plus the queue fields. `ready` is
# true when the architect could press Verify right now (can_verify says nothing is missing) and the
# deal is not at "not started".
def item(p: Project, viewer: Viewer, now_q: str) -> dict:
    d = search._derive(p)
    state = STATE_OF_LEVEL[d["level"]]
    row = search.build_row(p, viewer)
    return {
        **row, "state": state, "state_label": STATE_LABEL[state], "next_action": NEXT_ACTION[state],
        "reasons": ([asv_label(p)] if p.asv else []) + reasons(p, d), "priority": priority(p, d, now_q), "ready": can_verify(p) is None and state != "not_started",
        "architect": architect_of(p) or None,
    }


# Sort choices for the queue, each one a key function over the row dicts that item() makes.
# Everything is largest first except `close`, which is earliest first (a deal with no close quarter
# goes last) and `state`, which lists ready deals first, then needs-completing, then not started.
SORTS = {
    "priority": lambda it: -it["priority"],
    "close": lambda it: (it.get("close_quarter") or "9999", -it["priority"]),
    "demand": lambda it: -(it["weighted_gbps"] + it["weighted_fp"] * 1000),
    "asv": lambda it: -(it.get("asv") or 0.0),
    "state": lambda it: (["ready", "needs_completing", "not_started"].index(it["state"]), -it["priority"]),
}


def verify_all(p: Project, who: str, now: str, only: Optional[set] = None) -> Project:
    """Confirm the (listed or all) unverified solutions. Raises ValueError with
    the reason when one cannot be confirmed as it stands."""
    reason = can_verify(p)
    if reason:
        raise ValueError(reason)
    sols = []
    for s in logic.normalise(p).solutions:
        if s.enrichment != "verified" and (only is None or s.solution_id in only):
            s = s.model_copy(update={"enrichment": "verified", "verified_by": who, "verified_at": now})
        sols.append(s)
    return logic.normalise(p).model_copy(update={"solutions": sols})


# Current UTC time as an ISO string ending in Z, the form stored in verified_at and the audit log.
def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# The moment 7 days ago in the same form, so verified_at can be compared as a string. Used for the
# "verified in the last 7 days" figure.
def week_ago_iso() -> str:
    return (datetime.now(timezone.utc) - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
