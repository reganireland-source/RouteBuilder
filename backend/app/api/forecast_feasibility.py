# ─────────────────────────────────────────────────────────────────────────────
# forecast_feasibility.py — the feasibility import's second half (docs/routeforecaster/feasibility-import.md §6 and §9).
# Route prefix: /api/forecast. Forecasting and InfraDev NDA only.
#
#   GET  /forecast/unmapped-codes                 the Unmapped Node Codes list (open first, by uses)
#   POST /forecast/unmapped-codes/{code}/resolve  target_site | map | error | reopen → the affected deals are re-queued
#   GET  /forecast/enrichment/status              counts, the current / latest run, history, by pipe stage
#   POST /forecast/enrichment/start               scope pending|failed|all_unverified|ids (+ limit, min_asv) → a run
#   GET  /forecast/enrichment/runs                the runs, newest first
#   GET  /forecast/enrichment/runs/{id}
#   POST /forecast/enrichment/runs/{id}/pause | resume | cancel
#
# An enrichment run is a background thread over the pending opportunities in priority order (BR-31), in batches, committing after
# each batch. Its state is a stored document (`forecast_enrich_runs`) so a restart leaves it `interrupted`, resumable from where it
# stopped. One run at a time (409).
#
# In plain words: when we import the CRM feasibility file, the deals are only marked "pending". This file is the part that
# does the reading afterwards (feasibility.py and enrichment.py do the actual work; this is the HTTP layer and the thread
# that drives them). It also holds the list of node codes we could not recognise, so a person can fix them.
# Everything here is for forecasting managers and InfraDev NDA (`_require_all`). Writes also need a named user.
# The ideas to hold: a run lives in two places at once, a stored document (survives a restart) and, while it is working, a
# live copy in `_live` with its thread. And resolving a code does not fix any deal itself. It just puts the deals that use
# that code back to "pending", so the next run reads them again with the new rule in place.
# ─────────────────────────────────────────────────────────────────────────────
import threading
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..data_loader import (
    delete_forecast_doc, load_forecast_docs, load_nodes, load_projects, load_target_sites, upsert_forecast_doc, upsert_forecast_docs,
    upsert_projects, upsert_target_site,
)
from ..forecast import auto_enrich, demand, enrichment, logic
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import AliasRule, EnrichRun, ForecastEndpoint, Project, TargetSite, UnmappedCode
from .forecast import _audit, _now, _today
from .forecast_crm import _require_all, make_importer

router = APIRouter(prefix="/forecast", tags=["forecast"])

# Names of the two document tables (the JSONB tables, or the bundled JSON files when there is no database).
RUNS_TABLE = "forecast_enrich_runs"
CODES_TABLE = "forecast_unmapped_codes"
RUN_FALLBACKS = 800                 # route-finder calls per run (gaps in a chain); beyond it options are left for later
# How long pause / cancel waits for the worker thread to stop before it answers anyway. The thread only checks between deals,
# so a deal that is slow to read can make it take a while.
JOIN_SECONDS = 20


# ── Unmapped Node Codes ──────────────────────────────────────────────────────

# How a deal is named in the list of codes. Someone without NDA access gets an opaque id and the name "NDA deal", with no CRM id,
# so the list cannot be used to learn that a confidential deal exists or what it is called.
def _opp_label(p: Project, viewer: Viewer) -> dict:
    if p.nda and not viewer.sees_nda:
        return {"id": logic._opaque(p.id), "crm_id": None, "name": "NDA deal"}
    return {"id": p.id, "crm_id": p.opportunity_id, "name": p.name}


# One row of the list. The code stores at most 30 opportunity ids (the count next to it is exact), and we show only five of them.
# Ids that no longer match a deal are dropped quietly.
def _code_item(u: UnmappedCode, by_crm: dict[str, Project], viewer: Viewer) -> dict:
    opps = [_opp_label(by_crm[i], viewer) for i in u.opportunity_ids[:30] if i in by_crm][:5]
    return {"code": u.code, "status": u.status, "uses": u.uses, "opportunity_count": u.opportunity_count, "opportunities": opps,
            "first_seen": u.first_seen, "last_seen": u.last_seen, "resolution": u.resolution}


# GET the Unmapped Node Codes page data: the codes plus a count per status. Forecasting and InfraDev
# NDA only.
@router.get("/unmapped-codes")
def list_unmapped_codes(request: Request, status: Literal["open", "resolved", "all"] = "open", q: str = Query("", max_length=60)):
    # Counts always cover every code. Only `want` (the rows) is narrowed by the status and the search text.
    # "resolved" means anything that is not open (mapped, target site or error).
    viewer = viewer_from_request(request)
    _require_all(viewer)
    docs = load_forecast_docs(CODES_TABLE, UnmappedCode)
    counts = {"open": 0, "target_site": 0, "mapped": 0, "error": 0}
    for u in docs:
        counts[u.status] += 1
    want = [u for u in docs if status == "all" or (status == "open") == (u.status == "open")]
    if q.strip():
        want = [u for u in want if q.strip().lower() in u.code.lower()]
    # Open ones first, and within that the most used first, so the biggest problems are at the top.
    want.sort(key=lambda u: (u.status != "open", -u.uses, u.code))
    by_crm = {p.opportunity_id: p for p in load_projects() if p.opportunity_id and p.source == "crm"}
    return {"items": [_code_item(u, by_crm, viewer) for u in want], "counts": counts}


# The body of "resolve": the details of a brand new Target Site, when the person chooses to create one while resolving.
class NewSiteIn(BaseModel):
    name: str = Field(min_length=1)
    city: str = Field(min_length=1)
    country: str = Field(min_length=2, max_length=2)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    facility: Optional[str] = None


# What the person decided for a code. Four actions: attach it to a Target Site (existing or new), map it to one of our nodes,
# mark it as an error (a typo or junk), or reopen it. Only the fields for the chosen action are used.
class ResolveIn(BaseModel):
    action: Literal["target_site", "map", "error", "reopen"]
    target_site_id: Optional[str] = None
    new_target_site: Optional[NewSiteIn] = None
    node_id: Optional[str] = None
    note: Optional[str] = Field(default=None, max_length=300)


# It does not read any deal itself. It only flags deals for the next run. `resolve_code` and `reload_codes` are the callers.
def requeue_ids_using(codes: set[str], viewer: Viewer) -> list[str]:
    """Mark every opportunity that uses any of the codes `pending` again (never one an architect has verified, nor one that needs no
    reading). Returns the ids of the deals that were re-queued, each once however many of the codes it uses."""
    # We ask the importer which codes each deal carries, and put the deals that carry one of these back to "pending".
    # Merged deals and NDA deals the viewer cannot see are skipped, so resolving a code never touches a deal they have
    # no right to. `enrichment.mark` leaves a verified deal alone, or one that needs no reading, so only "pending" results
    # are saved and counted.
    imp = make_importer()
    today = _today()
    changed: list[Project] = []
    for p in load_projects():
        if p.status == "merged" or (p.nda and not viewer.sees_nda):
            continue
        if not codes & set(imp.codes_of(p)):
            continue
        out, kind, _ = enrichment.mark(p, today)
        if kind == "pending":
            changed.append(out)
    upsert_projects(changed)
    return [p.id for p in changed]


def requeue_users_of(code: str, viewer: Viewer) -> int:
    """The same for one code: how many opportunities were put back in the queue."""
    return len(requeue_ids_using({code}, viewer))


# Re-check the open codes against what we have NOW, for when a node was added, renamed or given an alias after the import. A code that is
# now one of our nodes (or has an alias rule) is closed as "mapped", the opportunities that use those codes (and only those) go back in the
# queue, and, unless asked not to, a run reads just them straight away. Nothing else is touched. It is a write, so it needs a named user.
class ReloadIn(BaseModel):
    run: bool = True


@router.post("/unmapped-codes/reload")
def reload_codes(body: ReloadIn, request: Request):
    # Steps: check who is asking; build a fresh catalogue of our nodes and alias rules; close every open code that now resolves; re-queue the
    # deals that use those codes; start a run over exactly those deals (unless one is already running); audit.
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    imp = make_importer()
    today = _today()
    open_docs = [u for u in load_forecast_docs(CODES_TABLE, UnmappedCode) if u.status == "open"]
    closed: list[UnmappedCode] = []
    for u in open_docs:
        ep, how = imp.cat.resolve_code(u.code.upper())
        if how in ("node", "alias"):
            closed.append(u.model_copy(update={"status": "mapped", "resolution": {
                "action": "auto", "node_id": getattr(ep, "node_id", None), "by": viewer.user or "reload", "at": today,
                "note": "found when the list was reloaded: the code is now one of our nodes or has an alias rule"}}))
    upsert_forecast_docs(CODES_TABLE, closed)
    ids = requeue_ids_using({u.code.upper() for u in closed}, viewer)
    run, blocked = None, False
    if body.run and ids:
        try:
            run = _start(StartIn(scope="ids", ids=ids), viewer)
        except HTTPException as exc:
            if exc.status_code != 409:
                raise
            blocked = True               # a run is already going: the deals stay queued for the next one
    for u in closed:
        _audit(viewer, "unmapped_code", u.code, [("status", "open", "mapped")])
    return {"checked": len(open_docs), "closed": [u.code for u in closed], "requeued": len(ids), "run": run, "blocked": blocked}


# POST a person's decision on one code. This is a write, so it needs a named user with a role
# (`require_identity`) as well as the all-deals check.
@router.post("/unmapped-codes/{code}/resolve")
def resolve_code(code: str, body: ResolveIn, request: Request):
    # A person settles one unmapped code. Steps: check who is asking, find the code, undo whatever an earlier decision did,
    # apply the new decision, save the code, put the deals that use it back in the queue, and write an audit line.
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    # Codes are matched ignoring case, so "syeq" finds "SYEQ".
    key = code.strip().upper()
    doc = next((u for u in load_forecast_docs(CODES_TABLE, UnmappedCode) if u.code.upper() == key), None)
    if doc is None:
        raise HTTPException(status_code=404, detail="That code is not in the list.")
    before = doc.status
    # `res` is the record of this decision. It is stored on the code, and `_undo` reads it later to take the decision back.
    res: dict = {"action": body.action, "by": viewer.user or "unknown", "at": _now(), "note": body.note}
    if body.action == "reopen":
        _undo(doc)
        upd = {"status": "open", "resolution": None}
    elif body.action == "error":
        _undo(doc)
        upd = {"status": "error", "resolution": res}
    elif body.action == "map":
        # Map: from now on this code means this node. Confidential nodes are refused here.
        node = next((n for n in load_nodes() if n.id == (body.node_id or "")), None)
        if node is None or node.confidential:
            raise HTTPException(status_code=422, detail="Choose one of our nodes to map this code to.")
        _undo(doc)
        rule = AliasRule(id=uuid.uuid4().hex[:10], pattern=doc.code, kind="endpoint",
                         endpoint=ForecastEndpoint(level="pop", node_id=node.id), created_by=viewer.user, created_at=_now())
        # A code can only have one rule. Compare the rules by their tokens (so spacing and case do not matter) and delete any
        # old one for the same text first, otherwise two rules would both claim the code.
        from ..forecast import wizard
        key_t = tuple(wizard.tokens(rule.pattern))
        for old in load_forecast_docs("forecast_alias_rules", AliasRule):
            if tuple(wizard.tokens(old.pattern)) == key_t:
                delete_forecast_doc("forecast_alias_rules", old.id)
        upsert_forecast_doc("forecast_alias_rules", rule)
        res.update(node_id=node.id, alias_rule_id=rule.id)
        upd = {"status": "mapped", "resolution": res}
    else:                                                    # target_site
        # Target site: the code stands for a place we do not have a node at yet. Either create a new Target Site from the
        # form, or pick an existing one that has not been deleted.
        sites = load_target_sites()
        created = False
        if body.new_target_site is not None:
            ns = body.new_target_site
            site = TargetSite(id=logic.next_target_site_code(sites, ns.country, ns.city), name=ns.name, facility=ns.facility,
                              city=ns.city, country=ns.country.upper(), lat=ns.lat, lng=ns.lng, created_by=viewer.user,
                              created_at=_now(), notes=f"Created from unmapped node code {doc.code}")
            upsert_target_site(site)
            created = True
        else:
            site = next((s for s in sites if s.id == body.target_site_id and not s.deleted), None)
            if site is None:
                raise HTTPException(status_code=422, detail="Choose an existing Target Site, or give the details of a new one.")
        _undo(doc)
        res.update(target_site_id=site.id, created_site=created)
        upd = {"status": "target_site", "resolution": res}
    # Save the code, then re-queue the deals. That second step is what makes the decision take effect: they will be read again
    # on the next run. The answer says how many were re-queued, so the page can show it.
    upsert_forecast_doc(CODES_TABLE, doc.model_copy(update=upd))
    requeued = requeue_users_of(doc.code.upper(), viewer)
    _audit(viewer, "unmapped_code", doc.code, [("status", before, upd["status"])])
    return {"code": doc.code, "status": upd["status"], "requeued": requeued}


# Called before every new decision, so changing your mind leaves no leftovers. A Target Site is only removed (soft delete)
# if this code created it and no other code points at it.
def _undo(doc: UnmappedCode) -> None:
    """Take back what an earlier resolution did: its alias rule, and a Target Site it created (when nothing else uses it)."""
    res = doc.resolution or {}
    if res.get("alias_rule_id"):
        delete_forecast_doc("forecast_alias_rules", res["alias_rule_id"])
    if res.get("created_site") and res.get("target_site_id"):
        others = [u for u in load_forecast_docs(CODES_TABLE, UnmappedCode)
                  if u.code != doc.code and (u.resolution or {}).get("target_site_id") == res["target_site_id"]]
        site = next((s for s in load_target_sites() if s.id == res["target_site_id"]), None)
        if site is not None and not others:
            upsert_target_site(site.model_copy(update={"deleted": True}))


# ── Enrichment runs ──────────────────────────────────────────────────────────

# Process-wide state for the background runs. It lives in memory, so it is per server process and is gone after a restart
# (the stored run documents are what survive).
# `_lock` guards starting, resuming and controlling a run. `_state_lock` is separate and only guards the hand-over at the end.
_live: dict[str, EnrichRun] = {}          # runs with a thread working now
_threads: dict[str, threading.Thread] = {}
_ctl: dict[str, str] = {}                 # run id → "pause" | "cancel"
_lock = threading.Lock()
_state_lock = threading.RLock()           # a run's final save and its leaving `_live` happen together, so a reader never sees it half-way (and never marks a finished run interrupted)


# What the browser gets for a run. The queue of ids and the NDA flag are internal, so they are left out.
def _public(run: EnrichRun) -> dict:
    out = run.model_dump(exclude={"ids", "include_nda"})
    out["remaining"] = max(0, run.total - run.done)
    return out


def _all_runs() -> list[EnrichRun]:
    """Stored runs, newest first, with a running one replaced by its live copy. A run stored as running with no thread (the process
    restarted) is `interrupted`."""
    # Careful: a plain read can write. If a stored run says "running" but has no live thread, the server must have restarted
    # while it worked, so we mark it interrupted and save that. Interrupted runs can be resumed from where they stopped.
    out = []
    with _state_lock:
        for r in load_forecast_docs(RUNS_TABLE, EnrichRun):
            if r.id in _live:
                r = _live[r.id]
            elif r.state == "running":
                r = r.model_copy(update={"state": "interrupted", "current": None})
                upsert_forecast_doc(RUNS_TABLE, r)
            out.append(r)
    out.sort(key=lambda r: r.started_at, reverse=True)
    return out


# One run by id, or a 404. It goes through `_all_runs` so it sees the live copy of a running run.
def _find(run_id: str) -> EnrichRun:
    r = next((x for x in _all_runs() if x.id == run_id), None)
    if r is None:
        raise HTTPException(status_code=404, detail="Run not found")
    return r


# The run that is working now, if any. Used to enforce "one run at a time".
def _running() -> Optional[EnrichRun]:
    return next((r for r in _all_runs() if r.state == "running"), None)


# What to read in a new run. `scope`: pending (the default), failed, all_unverified (every open deal with no
# architect-verified solution) or ids (exactly the ones listed). `limit` and `min_asv` narrow it. `batch_size` is how many
# deals are read between saves.
class StartIn(BaseModel):
    scope: Literal["pending", "failed", "all_unverified", "ids"] = "pending"
    ids: list[str] = []
    limit: Optional[int] = Field(default=None, ge=1)
    min_asv: Optional[float] = Field(default=None, ge=0)
    batch_size: int = Field(default=25, ge=1, le=200)


# Pick the deals for a run, highest priority first. Merged deals and NDA deals the viewer cannot see are never included.
# The limit is applied AFTER sorting, so "limit 50" means the 50 most important deals, not an arbitrary 50.
def _targets(body: StartIn, viewer: Viewer) -> list[Project]:
    wanted = set(body.ids)
    out = []
    for p in load_projects():
        if p.status == "merged" or (p.nda and not viewer.sees_nda):
            continue
        if body.scope == "pending":
            ok = p.enrich_status == "pending"
        elif body.scope == "failed":
            ok = p.enrich_status == "failed"
        elif body.scope == "ids":
            ok = p.id in wanted
        else:
            ok = p.status == "open" and p.in_forecast and not auto_enrich.has_verified(p)
        if ok and body.min_asv is not None and (p.asv or 0.0) < body.min_asv:
            ok = False
        if ok:
            out.append(p)
    ordered = enrichment.order(out, demand.current_quarter())
    return ordered[:body.limit] if body.limit else ordered


# POST: start a new run over the deals picked by `StartIn`. Returns the run straight away; the work
# happens on a background thread.
@router.post("/enrichment/start")
def start_run(body: StartIn, request: Request):
    # Only one run at a time (409 otherwise). The check and the creation happen under one lock so two clicks cannot both start.
    # The run is saved before its thread starts, so even a very early crash leaves a record. With nothing to read, we save
    # a run that is already "done" and start no thread.
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    return _start(body, viewer)


# The work of starting a run, for start_run and for the reload of the unmapped codes. Raises 409 if a run is already going.
def _start(body: StartIn, viewer: Viewer) -> dict:
    with _lock:
        if _running() is not None:
            raise HTTPException(status_code=409, detail="An enrichment run is already running — pause or cancel it first.")
        targets = _targets(body, viewer)
        run = EnrichRun(id=uuid.uuid4().hex[:12], started_by=viewer.user or "unknown", started_at=_now(),
                        scope=body.scope, total=len(targets), batch_size=body.batch_size, ids=[p.id for p in targets],
                        include_nda=viewer.sees_nda, min_asv=body.min_asv, limit=body.limit,
                        outcomes={"auto_high": 0, "auto_low": 0, "unenriched": 0, "kept_verified": 0, "skipped": 0, "failed": 0})
        if not targets:
            run = run.model_copy(update={"state": "done", "finished_at": _now()})
            upsert_forecast_doc(RUNS_TABLE, run)
            return _public(run)
        upsert_forecast_doc(RUNS_TABLE, run)
        _spawn(run)
    _audit(viewer, "enrichment", run.id, [("started", None, f"{run.scope}: {run.total}")])
    return _public(run)


# Start the worker thread for a run (new or resumed). It is a daemon thread, so it does not hold the server open on shutdown.
def _spawn(run: EnrichRun) -> None:
    _live[run.id] = run
    _ctl.pop(run.id, None)
    t = threading.Thread(target=_work, args=(run,), daemon=True, name=f"enrich-{run.id}")
    _threads[run.id] = t
    t.start()


# Write the run's state to its stored document. The worker calls this after every batch, and once
# more at the end.
def _save(run: EnrichRun) -> None:
    upsert_forecast_doc(RUNS_TABLE, run)


# The worker. It reads the run's deals in batches, and after each batch it saves the deals and the run, so a crash or a
# pause loses at most one batch of work. `run.done` is the number of deals already handled, which is also where a resumed
# run picks up. A pause or cancel is a note in `_ctl` that we look at before each deal, so the thread stops cleanly
# between deals rather than being killed.
# One deal failing never stops the run: it is counted as failed, its error is kept (capped), and we go on.
def _work(run: EnrichRun) -> None:
    stop: Optional[str] = None
    try:
        importer = make_importer(max_fallbacks=RUN_FALLBACKS)
        today = _today()
        while run.done < len(run.ids):
            # Reload the deals for every batch, so each batch starts from the current copies of the deals, not ones loaded when the run began.
            by_id = {p.id: p for p in load_projects()}
            changed: list[Project] = []
            for pid in run.ids[run.done:run.done + run.batch_size]:
                stop = _ctl.get(run.id)
                if stop:
                    break
                p = by_id.get(pid)
                # A deal that has gone since the run began (merged away or deleted) is just counted and passed over.
                if p is None:
                    run.done += 1
                    continue
                run.current = p.name
                try:
                    out, outcome, _note = enrichment.process(p, importer, today, _now())
                    changed.append(out)
                    run.outcomes[outcome] = run.outcomes.get(outcome, 0) + 1
                except Exception as exc:  # noqa: BLE001 — one deal failing never stops the run
                    run.outcomes["failed"] = run.outcomes.get("failed", 0) + 1
                    if len(run.errors) < enrichment.ERROR_CAP:
                        run.errors = [*run.errors, {"opportunity_id": p.opportunity_id or p.id, "message": f"{type(exc).__name__}: {exc}"[:300]}]
                    changed.append(p.model_copy(update={"enrich_status": "failed", "enrich_note": f"{type(exc).__name__}: {exc}"[:200]}))
                run.done += 1
            upsert_projects(changed)             # commit the batch (or what was done of it before a pause / cancel)
            run.stats = dict(importer.stats)
            _save(run)
            if stop:
                break
        # The loop is over. Work out why: a pause, a cancel, or we simply reached the end.
        if stop == "pause":
            run.state = "paused"
        elif stop == "cancel":
            run.state, run.finished_at = "cancelled", _now()
        else:
            run.state, run.finished_at = "done", _now()
    except Exception as exc:  # noqa: BLE001
        # Something outside a single deal went wrong (loading data, building the importer). The whole run is marked failed.
        run.state, run.finished_at = "failed", _now()
        run.errors = [*run.errors, {"opportunity_id": "", "message": f"{type(exc).__name__}: {exc}"[:300]}]
    finally:
        # Always leave the live tables, even after a failure. Saving the final state and leaving `_live` happen together under
        # `_state_lock`, so `_all_runs` never sees a finished run that is still in `_live` or a finished run it thinks was cut off.
        with _state_lock:
            run.current = None
            _save(run)
            _live.pop(run.id, None)
            _threads.pop(run.id, None)
            _ctl.pop(run.id, None)


# Pause, resume or cancel. Resume starts a new thread that carries on from `run.done`. Pause and cancel on a live run just leave
# a note for the worker and wait up to JOIN_SECONDS for it to stop. If there is no thread (the run is already paused, or
# interrupted by a restart), there is nothing to stop, so we only change the stored state.
def _control(run_id: str, action: str, viewer: Viewer) -> dict:
    with _lock:
        run = _find(run_id)
        if action == "resume":
            if run.state not in ("paused", "interrupted"):
                raise HTTPException(status_code=409, detail=f"A {run.state} run cannot be resumed.")
            if _running() is not None:
                raise HTTPException(status_code=409, detail="An enrichment run is already running.")
            run = run.model_copy(update={"state": "running", "finished_at": None})
            _save(run)
            _spawn(run)
            _audit(viewer, "enrichment", run.id, [("resumed", None, run.done)])
            return _public(run)
        if run.state in ("done", "cancelled", "failed"):
            raise HTTPException(status_code=409, detail=f"The run is already {run.state}.")
        thread = _threads.get(run.id)
        if thread is None or run.id not in _live:                # paused / interrupted, no thread: change the stored state
            if action == "pause":
                return _public(run)
            run = run.model_copy(update={"state": "cancelled", "finished_at": _now(), "current": None})
            _save(run)
            _audit(viewer, "enrichment", run.id, [("cancelled", None, run.done)])
            return _public(run)
        # The join is outside the lock on purpose. Waiting for a slow deal must not block every other run request.
        _ctl[run.id] = action
    thread.join(timeout=JOIN_SECONDS)
    _audit(viewer, "enrichment", run_id, [(action, None, _find(run_id).done)])
    return _public(_find(run_id))


# The pause, resume and cancel endpoints all do the same checks and then hand over to `_control`.
@router.post("/enrichment/runs/{run_id}/pause")
def pause_run(run_id: str, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    return _control(run_id, "pause", viewer)


@router.post("/enrichment/runs/{run_id}/resume")
def resume_run(run_id: str, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    return _control(run_id, "resume", viewer)


@router.post("/enrichment/runs/{run_id}/cancel")
def cancel_run(run_id: str, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    return _control(run_id, "cancel", viewer)


# GET the runs, newest first, and one run by id. These only read, so they need the all-deals check
# but no named user.
@router.get("/enrichment/runs")
def list_runs(request: Request, limit: int = Query(20, ge=1, le=100)):
    _require_all(viewer_from_request(request))
    return [_public(r) for r in _all_runs()[:limit]]


@router.get("/enrichment/runs/{run_id}")
def get_run(run_id: str, request: Request):
    _require_all(viewer_from_request(request))
    return _public(_find(run_id))


@router.get("/enrichment/status")
def enrichment_status(request: Request):
    # The numbers for the enrichment page. `counts` is by each deal's enrich status (merged deals are left out). `by_stage` splits
    # the pending and done ones by pipe stage (pre_opp, CRM opp, CRM opp + feasibility). `run` is the running run if there is
    # one, else the latest. `history` is the last ten.
    viewer = viewer_from_request(request)
    _require_all(viewer)
    counts = {"pending": 0, "done": 0, "skipped": 0, "failed": 0, "verified": 0, "total_open": 0}
    by_stage = {s: {"pending": 0, "done": 0} for s in logic.PIPE_STAGES}
    for p in load_projects():
        if p.status == "merged":
            continue
        if p.status == "open":
            counts["total_open"] += 1
        if p.enrich_status:
            counts[p.enrich_status] += 1
            if p.enrich_status in ("pending", "done"):
                by_stage[logic.pipe_stage(p)][p.enrich_status] += 1
        if auto_enrich.has_verified(p):
            counts["verified"] += 1
    runs = _all_runs()
    run = next((r for r in runs if r.state == "running"), runs[0] if runs else None)
    return {"counts": counts, "run": _public(run) if run else None, "history": [_public(r) for r in runs[:10]], "by_stage": by_stage}
