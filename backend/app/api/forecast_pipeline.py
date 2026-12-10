# ─────────────────────────────────────────────────────────────────────────────
# forecast_pipeline.py — the global view of the enrichment pipeline (spec §26).
# Route prefix: /api/forecast.
#
#   GET /forecast/pipeline?group_by=segment|vertical|close|stage|source|owner|architect
#                          + the same deal filters as /deals and the analytics
#
# Answers "how far through enrichment are we, and where is the gap?" for every
# open deal in the forecast: how many are verified (complete) and how many are
# not (ready to verify / needs completing / not started), the demand still
# waiting on verification, how many incomplete deals close soon, the same
# broken down by segment, vertical, close quarter, stage, source, seller or
# architect, how many deals were verified each week, and the biggest
# incomplete deals.
#
# Like the analytics, the counts cover every deal regardless of whose it is
# (aggregates, spec §3); breakdowns by seller or architect, and slicing by
# people / stage / text, are Forecasting / InfraDev only. A deal under NDA is
# counted, but falls in an "NDA deals" bucket for any restricted breakdown
# unless the viewer is InfraDev NDA.
# ─────────────────────────────────────────────────────────────────────────────
# Where it sits: one endpoint, GET /forecast/pipeline. It walks the open deals once and adds them up
# by enrichment level, so people can see how far through verification we are. It reuses the deal
# filters from forecast_analytics.py and search._derive for the per-deal figures, so a slice here is
# the same set of deals as in the Deals list. The ordering of levels is unenriched, auto_low,
# auto_high, verified, and "complete" means verified.
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from ..data_loader import load_projects
from ..forecast import demand, logic, queue, search
from .forecast_analytics import Filters, _filters

router = APIRouter(prefix="/forecast", tags=["forecast"])

GroupBy = Literal["segment", "vertical", "close", "stage", "source", "owner", "architect"]
# Breakdowns that name people. Only Forecasting or InfraDev may ask for them (see pipeline()).
_PEOPLE = {"owner", "architect"}
# The label for a deal that has no value for that grouping.
_BLANK = {"segment": "Segment not set", "vertical": "Vertical not set", "stage": "Stage not set",
          "owner": "No seller", "architect": "No architect assigned", "close": "No close date"}
_SOURCE = {"crm": "CRM", "pre_opportunity": "Pre-opportunity"}
LEVELS = ("unenriched", "auto_low", "auto_high", "verified")


# Which bucket a deal goes in for the chosen breakdown. Returns the key, the label, and the value
# the screen can click through with (None when it cannot).
def _group(p, dim: str, hidden: bool) -> tuple[str, str, str | None]:
    """(key, label, value to filter by or None when it cannot be clicked through)."""
    # Source and close quarter are open dimensions, so they are shown even for an NDA deal.
    if dim == "source":
        return p.source, _SOURCE.get(p.source, p.source), p.source
    if dim == "close":
        v = p.close_quarter or ""
        return (v or "?"), (v or _BLANK["close"]), (v or None)
    # For any other breakdown an NDA deal the viewer cannot see goes into one "NDA deals" bucket.
    if hidden:
        return "nda", "NDA deals", None
    raw = {"segment": p.segment, "vertical": p.vertical, "stage": p.crm_stage, "owner": p.owner,
           "architect": p.solution_architect}[dim]
    raw = (raw or "").strip()
    if not raw:
        return "?", _BLANK[dim], None
    # Keys are lower-case so "Acme" and "acme" are one group. People's names are shown in title
    # case.
    return raw.lower(), (raw.title() if dim in _PEOPLE else raw), raw


# Monday of the week of a date, so verifications can be counted per week. None if the text is not a
# date.
def _week_start(iso: str) -> date | None:
    try:
        d = datetime.strptime(iso[:10], "%Y-%m-%d").date()
    except ValueError:
        return None
    return d - timedelta(days=d.weekday())


@router.get("/pipeline")
# Steps:
#   1. Refuse a people breakdown (seller, architect) unless the viewer is Forecasting or InfraDev.
#   2. Go through every open deal that is in the forecast (and passes the slice filters).
#   3. For each: add it to the overall totals and to its group, split by enrichment level.
#   4. Work out the shares, the weekly trend, the ten biggest incomplete deals, and the ordering.
# Aggregates count every deal whoever owns it, but NDA detail is still hidden (BR-33).
def pipeline(group_by: GroupBy = "segment", weeks: int = Query(12, ge=4, le=52), f: Filters = Depends(_filters)):
    if group_by in _PEOPLE and not f.viewer.sees_all:
        raise HTTPException(status_code=403, detail="Breakdown by seller or architect is for Forecasting Management.")
    now_q = demand.current_quarter()
    # None means no slicing, so every deal is in. Otherwise only the ids the filters kept.
    allowed = f.allowed_ids()
    totals = {"deals": 0, "by_level": {lvl: 0 for lvl in LEVELS}, "waiting_gbps": 0.0, "waiting_fp": 0.0,
              "counted_gbps": 0.0, "counted_fp": 0.0, "urgent_incomplete": 0, "asv": 0.0}
    groups: dict[str, dict] = {}
    weekly: dict[date, int] = {}
    incomplete: list[tuple[float, object]] = []
    for p in load_projects():
        if p.status != "open" or not p.in_forecast:
            continue
        if allowed is not None and p.id not in allowed:
            continue
        d = search._derive(p)
        lvl = d["level"]
        hidden = p.nda and not f.viewer.sees_nda
        totals["deals"] += 1
        totals["by_level"][lvl] += 1
        asv = 0.0 if hidden else (p.asv or 0.0)          # the value of an NDA deal is not shown to a viewer who cannot see it
        totals["asv"] += asv
        # "Urgent" is an unverified deal that closes this quarter, next quarter, or is already late
        # (urgency 2.5 or more, the same scale as the work queue, BR-31).
        urgent = lvl != "verified" and queue.urgency(p.close_quarter, now_q) >= 2.5
        # `counted` is what already feeds the forecast (verified or auto_high). `waiting` is what is
        # not yet verified, which includes auto_high demand that counts now but has not been
        # confirmed by a person.
        if lvl in logic.COUNTED_ENRICHMENT:
            totals["counted_gbps"] += d["gbps"]
            totals["counted_fp"] += d["fp"]
        if lvl != "verified":
            totals["waiting_gbps"] += d["gbps"]
            totals["waiting_fp"] += d["fp"]
            totals["urgent_incomplete"] += urgent
            incomplete.append((queue.priority(p, d, now_q), p))
        else:
            # A verified deal goes into the weekly trend, under the week of its latest verification.
            when = max((s.verified_at or "" for s in d["n"].solutions), default="")
            wk = _week_start(when) if when else None
            if wk:
                weekly[wk] = weekly.get(wk, 0) + 1
        # Now the same deal again, this time into its group for the chosen breakdown.
        key, label, value = _group(p, group_by, hidden)
        g = groups.setdefault(key, {"key": key, "label": label, "value": value, "deals": 0,
                                    "by_level": {x: 0 for x in LEVELS}, "waiting_gbps": 0.0, "waiting_fp": 0.0,
                                    "urgent_incomplete": 0, "earliest_close": None, "asv": 0.0})
        g["deals"] += 1
        g["asv"] += asv
        g["by_level"][lvl] += 1
        if lvl != "verified":
            g["waiting_gbps"] += d["gbps"]
            g["waiting_fp"] += d["fp"]
            g["urgent_incomplete"] += urgent
            if p.close_quarter and (g["earliest_close"] is None or p.close_quarter < g["earliest_close"]):
                g["earliest_close"] = p.close_quarter
    # Shares are worked out after the loop, once every deal has been counted. None when a group is empty.
    for g in groups.values():
        g["verified_share"] = g["by_level"]["verified"] / g["deals"] if g["deals"] else None
        g["not_complete"] = g["deals"] - g["by_level"]["verified"]
    totals["not_complete"] = totals["deals"] - totals["by_level"]["verified"]
    totals["verified_share"] = totals["by_level"]["verified"] / totals["deals"] if totals["deals"] else None

    # The trend always shows `weeks` weeks ending with this one, including weeks with no
    # verifications (as 0).
    this_week = date.today() - timedelta(days=date.today().weekday())
    trend = []
    for i in range(weeks - 1, -1, -1):
        wk = this_week - timedelta(weeks=i)
        trend.append({"week": wk.isoformat(), "verified": weekly.get(wk, 0)})

    incomplete.sort(key=lambda x: -x[0])
    top = []
    # The ten highest-priority incomplete deals. Priority is the work-queue score (BR-31). An NDA
    # deal the viewer cannot see gets no reasons, since they would describe it.
    for score, p in incomplete[:10]:
        d = search._derive(p)
        top.append({**search.build_row(p, f.viewer), "priority": score, "state": queue.STATE_OF_LEVEL[d["level"]],
                    "reasons": [] if p.nda and not f.viewer.sees_nda else queue.reasons(p, d)})
    # Default order: groups with the most incomplete deals first. By close quarter it runs in date
    # order instead, with the "no close date" group last.
    ranked = sorted(groups.values(), key=lambda g: (-g["not_complete"], g["label"]))
    if group_by == "close":
        ranked = sorted(groups.values(), key=lambda g: (g["value"] is None, g["value"] or ""))
    return {"group_by": group_by, "totals": totals, "groups": ranked, "weekly": trend, "top_incomplete": top,
            "as_of": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
