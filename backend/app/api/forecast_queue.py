# ─────────────────────────────────────────────────────────────────────────────
# forecast_queue.py — the architect enrichment work queue (spec §25).
# Route prefix: /api/forecast.
#
#   GET  /forecast/queue                architect=me|<name>|unassigned — one page of
#                                       that architect's unverified deals, in
#                                       priority order, with progress counts
#   GET  /forecast/queue/architects     everyone's workload (Forecasting / InfraDev)
#   POST /forecast/queue/verify         confirm many ready deals at once
#
# An architect sees their own queue; Forecasting and InfraDev can open anyone's
# and the unassigned bucket. See forecast/queue.py for what is queued and how
# it is ordered.
#
# What this file is: only the HTTP side. The rules (what is queueable, the priority number, the
# reasons text, how a deal is verified) are all in forecast/queue.py, and the per-deal figures come
# from forecast/search.py `_derive` (cached per deal, so calling it for every deal here is cheap).
# The screen that uses this is the architect queue in RouteForecaster. The one idea: a queue is "one
# architect's open deals that are not yet verified". Verified deals are not listed, but they are
# counted, because the screen shows progress as verified out of all open deals.
# ─────────────────────────────────────────────────────────────────────────────
import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..data_loader import append_forecast_audit, load_projects, upsert_projects
from ..forecast import demand, queue, search
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import ForecastAudit

router = APIRouter(prefix="/forecast", tags=["forecast"])


def _target(viewer: Viewer, architect: str) -> str:
    """The architect name the queue is for ('' = unassigned); checks the viewer may look."""
    # "me" needs a name. In admin-key mode (no sign-in) the name is one the person typed in, so it
    # can be empty.
    if architect == "me":
        if not viewer.user:
            raise HTTPException(status_code=400, detail="Enter your name in Demand Forecast to see your queue.")
        return viewer.user
    if architect == queue.UNASSIGNED:
        who = ""
    else:
        who = architect.strip().lower()
    # Your own queue is always allowed. Anyone else's, and the unassigned bucket, needs a role that
    # sees every deal.
    if who != viewer.user and not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Only Forecasting Management can open another architect's queue.")
    return who


@router.get("/queue")
def get_queue(request: Request, architect: str = "me", state: Literal["all", "not_started", "needs_completing", "ready"] = "all",
              sort: Literal["priority", "close", "demand", "state", "asv"] = "priority",
              offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200)):
    viewer = viewer_from_request(request)
    who = _target(viewer, architect)
    now_q = demand.current_quarter()
    # Step 1: every open, in-forecast deal this architect owns and the viewer may edit. `who` is
    # lower case, same as architect_of.
    mine = [p for p in load_projects() if queue.architect_of(p) == who and queue.queueable(p, viewer)]
    # Step 2: walk the deals once. Verified ones only add to progress. The rest are counted by
    # state, and their weighted demand is added to `pending`, even when the `state` filter hides
    # them from the list (so the tab counts and the totals do not change when you switch tab).
    counts = {"not_started": 0, "needs_completing": 0, "ready": 0}
    verified = 0
    pending_gbps = pending_fp = 0.0
    week = queue.week_ago_iso()
    verified_7d = 0
    queued: list[dict] = []
    for p in mine:
        d = search._derive(p)
        lvl = d["level"]
        if lvl == "verified":
            verified += 1
            # The latest time any solution on the deal was verified. Used for the "verified in the
            # last 7 days" figure.
            when = max((s.verified_at or "" for s in d["n"].solutions), default="")
            if when >= week:
                verified_7d += 1
            continue
        st = queue.STATE_OF_LEVEL[lvl]
        counts[st] += 1
        pending_gbps += d["gbps"]
        pending_fp += d["fp"]
        # Only the rows the person asked for (the `state` filter) are built into full queue items.
        if state in ("all", st):
            queued.append(queue.item(p, viewer, now_q))
    # Step 3: sort, then take one page. `total` counts the whole filtered list, not just the page.
    queued.sort(key=queue.SORTS[sort])
    # Open deals = verified + still waiting. `share` is verified divided by that (None if there are
    # none).
    total_open = verified + sum(counts.values())
    return {
        "architect": who or None, "unassigned": who == "", "total": len(queued), "offset": offset, "limit": limit,
        "items": queued[offset:offset + limit], "counts": counts,
        "progress": {"verified": verified, "open_deals": total_open, "verified_last_7_days": verified_7d,
                     "share": (verified / total_open) if total_open else None},
        "pending": {"gbps": pending_gbps, "fp": pending_fp},
        # Ids the screen can hand to the bulk Verify call. Capped at 200, the most bulk_verify takes.
        "ready_ids": [it["id"] for it in queued if it["state"] == "ready" and it["ready"]][:200],
    }


@router.get("/queue/architects")
def architect_workload(request: Request):
    """Every architect's progress and what is waiting on them."""
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="The workload overview is for Forecasting Management.")
    now_q = demand.current_quarter()
    week = queue.week_ago_iso()
    # One row per architect, keyed by lower-case name. The empty name is the unassigned bucket and
    # is shown with architect None.
    rows: dict[str, dict] = {}
    for p in load_projects():
        if not queue.queueable(p, viewer):
            continue
        who = queue.architect_of(p)
        r = rows.setdefault(who, {"architect": who or None, "open_deals": 0, "verified": 0, "not_started": 0, "needs_completing": 0,
                                  "ready": 0, "pending_gbps": 0.0, "pending_fp": 0.0, "earliest_close": None,
                                  "verified_last_7_days": 0, "urgent": 0})
        d = search._derive(p)
        r["open_deals"] += 1
        if d["level"] == "verified":
            r["verified"] += 1
            if max((s.verified_at or "" for s in d["n"].solutions), default="") >= week:
                r["verified_last_7_days"] += 1
            continue
        r[queue.STATE_OF_LEVEL[d["level"]]] += 1
        r["pending_gbps"] += d["gbps"]
        r["pending_fp"] += d["fp"]
        if p.close_quarter and (r["earliest_close"] is None or p.close_quarter < r["earliest_close"]):
            r["earliest_close"] = p.close_quarter
        # Urgent means closing this quarter, already late, or next quarter (urgency 2.5 or 3).
        if queue.urgency(p.close_quarter, now_q) >= 2.5:
            r["urgent"] += 1
    out = []
    for r in rows.values():
        r["share"] = r["verified"] / r["open_deals"] if r["open_deals"] else None
        r["waiting"] = r["not_started"] + r["needs_completing"] + r["ready"]
        out.append(r)
    # Unassigned goes last, then the architect with the most deals waiting first.
    out.sort(key=lambda r: (r["architect"] is None, -r["waiting"]))
    total = {k: sum(r[k] for r in out) for k in ("open_deals", "verified", "not_started", "needs_completing", "ready", "waiting")}
    return {"architects": out, "totals": total}


# The most that can be verified in one go. The queue's `ready_ids` is capped at the same number.
class BulkVerifyIn(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=200)


@router.post("/queue/verify")
def bulk_verify(body: BulkVerifyIn, request: Request):
    """Confirm many deals' automatic readings at once — the architect's explicit
    statement that each is right. Deals that cannot be confirmed as they stand
    (no end point, no bandwidth) are skipped and reported, never changed."""
    viewer = viewer_from_request(request)
    # Verifying has to be a named person, because "verified" means a human looked (BR-20).
    require_identity(viewer)
    by_id = {p.id: p for p in load_projects()}
    now = queue.now_iso()
    done, skipped, updated = [], [], []
    # dict.fromkeys drops repeated ids and keeps the order.
    for pid in dict.fromkeys(body.ids):
        p = by_id.get(pid)
        # Same test as the queue itself, so you cannot verify a deal you could not see in a queue.
        if p is None or not queue.queueable(p, viewer):
            skipped.append({"id": pid, "reason": "not found or not yours to edit"})
            continue
        try:
            # Raises ValueError with the reason if a solution has no end point or no bandwidth. That
            # deal is skipped and nothing is changed on it.
            saved = queue.verify_all(p, viewer.user, now)
        except ValueError as exc:
            skipped.append({"id": pid, "reason": str(exc)})
            continue
        updated.append(saved.model_copy(update={"updated_at": now[:10]}))
        done.append(pid)
    # Save every verified deal in one write, then one audit row per deal.
    upsert_projects(updated)
    append_forecast_audit([ForecastAudit(id=uuid.uuid4().hex, at=now, user=viewer.user or "unknown", entity="opportunity",
                                         entity_id=pid, field="enrichment", before="auto", after="verified") for pid in done])
    return {"verified": done, "skipped": skipped}
