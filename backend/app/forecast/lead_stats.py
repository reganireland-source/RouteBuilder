# ─────────────────────────────────────────────────────────────────────────────
# forecast/lead_stats.py — what happened to signals of each class (spec §27).
#
# The cohort is every MANUALLY-ENTERED opportunity (pre-opportunity) that has a
# lead type. Each ends in one of:
#   open              still being worked
#   retired / lost    closed out by the seller (with a reason)
#   won               a pre-opportunity won directly
#   converted         merged into a CRM opportunity, which is then
#                     in progress, won or lost
#
#   conversion rate = converted-or-won ÷ resolved   (resolved = everything that is not still open
#                                                    or an in-progress CRM opportunity)
#   win rate        = wins ÷ (wins + losses)         (a CRM deal's outcome is its own)
#
# Win rate is only offered as guidance once there are MIN_SAMPLE decided
# cases; below that the number would mislead.
# ─────────────────────────────────────────────────────────────────────────────
# Where it sits: api/forecast_leads.py calls by_class() to fill the lead-type conversion and win-
# rate numbers on the Leads screen. The numbers are guidance for whoever is setting a probability,
# so nothing here ever fills the probability box (BR-38). It reads a list of projects and returns
# plain dicts. The one idea: every signal ends in exactly one "state", and the two rates are just
# counts of those states.
from datetime import date
from typing import Optional

from ..models import Project

# Fewest decided cases before we show a win rate at all (BR-38). Below this the percentage would
# mislead, so the screen says there is not enough history.
MIN_SAMPLE = 5


def cohort(projects: list[Project]) -> list[Project]:
    return [p for p in projects if p.source == "pre_opportunity" and p.lead_type]


# Whole days between two dates, using only the first 10 characters (the date part). None if either
# is not a date.
def _days(a: Optional[str], b: Optional[str]) -> Optional[int]:
    try:
        return (date.fromisoformat((b or "")[:10]) - date.fromisoformat((a or "")[:10])).days
    except ValueError:
        return None


# Puts one signal into a state. Open, retired, lost and won are read straight off its status. A
# "merged" signal became a CRM opportunity, so its result is the CRM deal's: won, lost, or still in
# progress. `days` is roughly how long it took to reach the CRM (heard-on or created date to last
# update).
def outcome(p: Project, by_id: dict) -> dict:
    """{state, crm_state?, reason?, days?} for one cohort member."""
    if p.status == "open":
        return {"state": "open"}
    if p.status == "retired":
        return {"state": "retired", "reason": p.retired_reason or "other"}
    if p.status == "lost":
        return {"state": "lost", "reason": p.retired_reason or "other"}
    if p.status == "won":
        return {"state": "won"}
    if p.status == "merged":
        crm = by_id.get(p.merged_into or "")
        crm_state = "in_progress"
        if crm is not None:
            crm_state = {"won": "won", "lost": "lost"}.get(crm.status, "in_progress")
        return {"state": "converted", "crm_state": crm_state, "days": _days(p.heard_on or p.created_at, p.updated_at)}
    return {"state": "open"}


def empty() -> dict:
    return {"signals": 0, "open": 0, "retired": 0, "lost": 0, "won_direct": 0, "converted": 0, "converted_won": 0,
            "converted_lost": 0, "converted_in_progress": 0, "reasons": {}, "_days": []}


# Adds one signal's state to a running tally. Converted deals also count by what the CRM deal did
# next (won / lost / in progress). Reasons are tallied for retired and lost ones.
def add(stats: dict, o: dict) -> None:
    stats["signals"] += 1
    st = o["state"]
    if st == "open":
        stats["open"] += 1
    elif st in ("retired", "lost"):
        stats[st] += 1
        stats["reasons"][o["reason"]] = stats["reasons"].get(o["reason"], 0) + 1
    elif st == "won":
        stats["won_direct"] += 1
    elif st == "converted":
        stats["converted"] += 1
        stats["converted_" + {"won": "won", "lost": "lost"}.get(o["crm_state"], "in_progress")] += 1
        # Negative days are ignored.
        if o.get("days") is not None and o["days"] >= 0:
            stats["_days"].append(o["days"])


# Turns the tallies into the rates. This is where the definitions live:
#   wins        won directly, plus converted deals the CRM then won
#   losses      lost directly, plus converted deals the CRM then lost
#   resolved    everything that has a final answer: not open, and not a CRM deal still in progress
#   conversion  signals that reached the CRM (or won directly) divided by resolved
#   win rate    wins divided by (wins + losses)
# CRM deals still in progress are taken out of both sides, so they do not count as either a win or a
# loss (BR-40).
def finish(stats: dict) -> dict:
    wins = stats["won_direct"] + stats["converted_won"]
    losses = stats["lost"] + stats["converted_lost"]
    resolved = stats["retired"] + stats["lost"] + stats["won_direct"] + stats["converted"] - stats["converted_in_progress"]
    converted = stats["won_direct"] + stats["converted"] - stats["converted_in_progress"]   # decided cases only
    # `_days` was only a scratch list. It is removed so it does not go out in the response.
    days = stats.pop("_days")
    stats.update({
        "wins": wins, "losses": losses, "resolved": resolved,
        "conversion_rate": (converted / resolved) if resolved else None,
        "win_rate": (wins / (wins + losses)) if (wins + losses) else None,
        "n_win": wins + losses, "enough_for_guidance": (wins + losses) >= MIN_SAMPLE,
        "avg_days_to_convert": (sum(days) / len(days)) if days else None,
    })
    return stats


def by_class(projects: list[Project]) -> tuple[dict[str, dict], dict[str, dict]]:
    """(stats per lead type, stats per family)."""
    by_id = {p.id: p for p in projects}
    types: dict[str, dict] = {}
    families: dict[str, dict] = {}
    for p in cohort(projects):
        o = outcome(p, by_id)
        add(types.setdefault(p.lead_type, empty()), o)
        add(families.setdefault(p.lead_family or "unknown", empty()), o)
    return {k: finish(v) for k, v in types.items()}, {k: finish(v) for k, v in families.items()}
