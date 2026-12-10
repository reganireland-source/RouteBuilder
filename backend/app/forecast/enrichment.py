# ─────────────────────────────────────────────────────────────────────────────
# forecast/enrichment.py — the rules of the automatic-enrichment run (feasibility-import.md §9). Pure functions; the run itself
# (a background thread with persisted state) lives in api/forecast_feasibility.py.
#
#   The import is FLAT: it writes the CRM opportunities as the CRM states them and only marks each one that needs reading
#   `enrich_status = "pending"` (or `skipped` with the reason it needs none). Reading happens later, in a resumable run, in
#   priority order (BR-31: ASV × urgency × (0.5 + probability)).
#
# What this file is: the small rulebook the run uses, and nothing else. No threads, no database. The
# run (a background thread that saves its progress so it can be paused or resumed after a restart)
# is in api/forecast_feasibility.py, and it calls into here for each deal. The actual reading of a
# deal is `importer.enrich` in feasibility.py. This file decides which deals are worth reading
# (skip_reason), in what order (order), and what to write on the deal when a deal is done (process,
# outcome_note). The idea to hold: every deal ends up with an `enrich_status`: pending (not read
# yet), done, skipped (needs no reading, with the reason in `enrich_note`) or failed. Verified work
# is never touched.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

from ..models import Project
from . import auto_enrich, logic, queue

# How many error messages a run keeps (see `_work` in api/forecast_feasibility.py). Past this,
# failures are still counted but their messages are dropped.
ERROR_CAP = 50


def skip_reason(p: Project) -> Optional[str]:
    """Why this opportunity needs no reading, or None when it does. Verified work is never touched; a lost deal and
    an order that is not new demand (a renewal, say — 'Not counted: …') are imported and searchable but not read."""
    # Verified by a person: never touched (BR-19). This is checked before anything else.
    if auto_enrich.has_verified(p):
        return "verified by an architect"
    # A lost deal is imported and can be searched, but it is not read.
    if p.status == "lost":
        return "closed lost"
    # Any other status (merged, retired ...) is skipped, and the status itself is the reason.
    if p.status not in ("open", "won"):
        return f"{p.status}"
    # The CRM order is not new demand (a renewal, say). The reason is the CRM text with its first
    # letter made lower case.
    if p.not_counted_reason:
        return p.not_counted_reason[0].lower() + p.not_counted_reason[1:]
    return None


def mark(p: Project, today: str) -> tuple[Project, str, Optional[str]]:
    """The project marked for enrichment: ('pending', None) or ('skipped', reason). Solutions are not touched."""
    reason = skip_reason(p)
    if reason:
        return p.model_copy(update={"enrich_status": "skipped", "enrich_note": reason}), "skipped", reason
    return p.model_copy(update={"enrich_status": "pending", "enrich_note": None}), "pending", None


def priority_of(p: Project, now_q: str) -> float:
    """BR-31 for ordering a run: the same figure the architect queue shows."""
    # The same weighted figures the architect queue shows: weighted Gbps, weighted fibre pairs and
    # probability. Keeping it the same function means the run and the queue agree on the order
    # (BR-31).
    n = logic.normalise(p)
    s = logic.summary(n)
    return queue.priority(p, {"gbps": s["weighted_gbps"], "fp": s["weighted_fp"], "prob": s["probability"]}, now_q)


def order(projects: list[Project], now_q: str) -> list[Project]:
    """Highest priority first; ties by close quarter then id so a run is repeatable."""
    return sorted(projects, key=lambda p: (-priority_of(p, now_q), p.close_quarter or "9999", p.id))


# The one-line result saved on the deal, e.g. "auto_high · 2 solutions · 3 options". `level` is the
# deal's weakest enrichment level after reading (BR-18..20). For a deal that read as nothing, the
# note says whether a feasibility line existed but gave no bandwidth, or whether there was just
# nothing recognisable in the CRM text.
def outcome_note(out: Project) -> str:
    level = logic.enrichment_status(out)
    n_sol, n_opt = len(out.solutions), len(out.circuits)
    if level == "unenriched":
        why = "no bandwidth readable" if out.feasibilities else "nothing recognisable in the CRM text"
        return f"unenriched · {why}"
    return f"{level} · {n_sol} solution{'s' if n_sol != 1 else ''} · {n_opt} option{'s' if n_opt != 1 else ''}"


def process(p: Project, importer, today: str, now: str) -> tuple[Project, str, Optional[str]]:
    """Read one opportunity. Returns (project, outcome, note): outcome is auto_high / auto_low / unenriched / kept_verified / skipped.
    Raises on an unexpected failure (the run records it and goes on)."""
    # Step 1: does this deal need reading at all? A skip still saves a note saying why.
    reason = skip_reason(p)
    if reason:
        verified = reason.startswith("verified")
        return (p.model_copy(update={"enrich_status": "skipped", "enrich_note": reason}),
                "kept_verified" if verified else "skipped", reason)
    # Step 2: the real reading (feasibility.py). It builds solutions and circuit options. It returns
    # None for a verified deal, which is handled like the skip above.
    out = importer.enrich(logic.normalise(p))
    if out is None:
        return p.model_copy(update={"enrich_status": "skipped", "enrich_note": "verified by an architect"}), "kept_verified", None
    # Step 3: mark the deal done with a note and the time. The outcome we return is the deal's
    # enrichment level (auto_high, auto_low or unenriched), which the run counts.
    note = outcome_note(out)
    out = out.model_copy(update={"enrich_status": "done", "enriched_at": now, "enrich_note": note})
    return out, logic.enrichment_status(out), note
