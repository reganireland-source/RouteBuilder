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
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from ..data_loader import load_projects
from ..forecast import demand, logic, queue, search
from .forecast_analytics import Filters, _filters

router = APIRouter(prefix="/forecast", tags=["forecast"])

GroupBy = Literal["segment", "vertical", "close", "stage", "source", "owner", "architect"]
_PEOPLE = {"owner", "architect"}
_BLANK = {"segment": "Segment not set", "vertical": "Vertical not set", "stage": "Stage not set",
          "owner": "No seller", "architect": "No architect assigned", "close": "No close date"}
_SOURCE = {"crm": "CRM", "pre_opportunity": "Pre-opportunity"}
LEVELS = ("unenriched", "auto_low", "auto_high", "verified")


def _group(p, dim: str, hidden: bool) -> tuple[str, str, str | None]:
    """(key, label, value to filter by or None when it cannot be clicked through)."""
    if dim == "source":
        return p.source, _SOURCE.get(p.source, p.source), p.source
    if dim == "close":
        v = p.close_quarter or ""
        return (v or "?"), (v or _BLANK["close"]), (v or None)
    if hidden:
        return "nda", "NDA deals", None
    raw = {"segment": p.segment, "vertical": p.vertical, "stage": p.crm_stage, "owner": p.owner,
           "architect": p.solution_architect}[dim]
    raw = (raw or "").strip()
    if not raw:
        return "?", _BLANK[dim], None
    return raw.lower(), (raw.title() if dim in _PEOPLE else raw), raw


def _week_start(iso: str) -> date | None:
    try:
        d = datetime.strptime(iso[:10], "%Y-%m-%d").date()
    except ValueError:
        return None
    return d - timedelta(days=d.weekday())


@router.get("/pipeline")
def pipeline(group_by: GroupBy = "segment", weeks: int = Query(12, ge=4, le=52), f: Filters = Depends(_filters)):
    if group_by in _PEOPLE and not f.viewer.sees_all:
        raise HTTPException(status_code=403, detail="Breakdown by seller or architect is for Forecasting Management.")
    now_q = demand.current_quarter()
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
        urgent = lvl != "verified" and queue.urgency(p.close_quarter, now_q) >= 2.5
        if lvl in logic.COUNTED_ENRICHMENT:
            totals["counted_gbps"] += d["gbps"]
            totals["counted_fp"] += d["fp"]
        if lvl != "verified":
            totals["waiting_gbps"] += d["gbps"]
            totals["waiting_fp"] += d["fp"]
            totals["urgent_incomplete"] += urgent
            incomplete.append((queue.priority(p, d, now_q), p))
        else:
            when = max((s.verified_at or "" for s in d["n"].solutions), default="")
            wk = _week_start(when) if when else None
            if wk:
                weekly[wk] = weekly.get(wk, 0) + 1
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
    for g in groups.values():
        g["verified_share"] = g["by_level"]["verified"] / g["deals"] if g["deals"] else None
        g["not_complete"] = g["deals"] - g["by_level"]["verified"]
    totals["not_complete"] = totals["deals"] - totals["by_level"]["verified"]
    totals["verified_share"] = totals["by_level"]["verified"] / totals["deals"] if totals["deals"] else None

    this_week = date.today() - timedelta(days=date.today().weekday())
    trend = []
    for i in range(weeks - 1, -1, -1):
        wk = this_week - timedelta(weeks=i)
        trend.append({"week": wk.isoformat(), "verified": weekly.get(wk, 0)})

    incomplete.sort(key=lambda x: -x[0])
    top = []
    for score, p in incomplete[:10]:
        d = search._derive(p)
        top.append({**search.build_row(p, f.viewer), "priority": score, "state": queue.STATE_OF_LEVEL[d["level"]],
                    "reasons": [] if p.nda and not f.viewer.sees_nda else queue.reasons(p, d)})
    ranked = sorted(groups.values(), key=lambda g: (-g["not_complete"], g["label"]))
    if group_by == "close":
        ranked = sorted(groups.values(), key=lambda g: (g["value"] is None, g["value"] or ""))
    return {"group_by": group_by, "totals": totals, "groups": ranked, "weekly": trend, "top_incomplete": top,
            "as_of": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")}
