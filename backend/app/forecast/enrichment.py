# ─────────────────────────────────────────────────────────────────────────────
# forecast/enrichment.py — the rules of the automatic-enrichment run (feasibility-import.md §9). Pure functions; the run itself
# (a background thread with persisted state) lives in api/forecast_enrich.py.
#
#   The import is FLAT: it writes the CRM opportunities as the CRM states them and only marks each one that needs reading
#   `enrich_status = "pending"` (or `skipped` with the reason it needs none). Reading happens later, in a resumable run, in
#   priority order (BR-31: ASV × urgency × (0.5 + probability)).
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

from ..models import Project
from . import auto_enrich, logic, queue

ERROR_CAP = 50


def skip_reason(p: Project) -> Optional[str]:
    """Why this opportunity needs no reading, or None when it does. Verified work is never touched; a closed deal (won or lost) and
    an order that is not new demand (a renewal, say — 'Not counted: …') are imported and searchable but not read."""
    if auto_enrich.has_verified(p):
        return "verified by an architect"
    if p.status == "lost":
        return "closed lost"
    if p.status == "won":
        return "closed won"
    if p.status != "open":
        return f"{p.status}"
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
    n = logic.normalise(p)
    s = logic.summary(n)
    return queue.priority(p, {"gbps": s["weighted_gbps"], "fp": s["weighted_fp"], "prob": s["probability"]}, now_q)


def order(projects: list[Project], now_q: str) -> list[Project]:
    """Highest priority first; ties by close quarter then id so a run is repeatable."""
    return sorted(projects, key=lambda p: (-priority_of(p, now_q), p.close_quarter or "9999", p.id))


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
    reason = skip_reason(p)
    if reason:
        verified = reason.startswith("verified")
        return (p.model_copy(update={"enrich_status": "skipped", "enrich_note": reason}),
                "kept_verified" if verified else "skipped", reason)
    out = importer.enrich(logic.normalise(p))
    if out is None:
        return p.model_copy(update={"enrich_status": "skipped", "enrich_note": "verified by an architect"}), "kept_verified", None
    note = outcome_note(out)
    out = out.model_copy(update={"enrich_status": "done", "enriched_at": now, "enrich_note": note})
    return out, logic.enrichment_status(out), note
