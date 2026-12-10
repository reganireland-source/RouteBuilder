# ─────────────────────────────────────────────────────────────────────────────
# forecast_sample.py — simulated demand for trying out Demand Forecasting.
# Route prefix: /api/forecast/sample-data. InfraDev NDA (or the admin key) only,
# because the simulation includes deals under NDA.
#
#   GET    /forecast/sample-data                 loaded? and what is in it
#   POST   /forecast/sample-data?reset=false     create it (reset=true replaces)
#   DELETE /forecast/sample-data                 remove everything it created
#   GET    /forecast/sample-data/crm-snapshot?week=1|2   the simulated weekly CRM export (CSV)
#
# See app/forecast/sample_data.py for what is created. Everything is fictional.
# Where it sits: the "Simulated demand" box in Settings (SettingsTab.tsx) calls these four routes.
# All the real work is in forecast/sample_data.py. This file only starts it in a background
# thread, remembers how far it got, and checks who is asking.
# The one idea: loading takes a minute or two, so POST returns at once (202) and the page polls
# GET until the job says done or error. The job state lives in this process only (see _job below),
# while the data it creates lives in storage like any other deal.
# ─────────────────────────────────────────────────────────────────────────────
import logging
import threading
import time

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from ..data_loader import load_projects
from ..forecast import sample_data
from ..forecast.access import Viewer, require_identity, viewer_from_request
from .forecast import _audit
from .forecast_crm import run_import

log = logging.getLogger(__name__)

router = APIRouter(prefix="/forecast/sample-data", tags=["forecast"])

# Job state for the one load that can run at a time. It is a plain dict kept in this process's
# memory, so a restart forgets a running job. Whatever it had already written to storage stays
# until someone removes it.
# _job_lock stops two people starting a load at the same moment. _finder_ref lets GET read the
# live route-search counter off the finder while the job is still running.
# Loading runs ~45 route searches (a minute or two), so it runs in a thread
# and the page polls. State is per process; the data itself is in storage.
_job: dict = {"state": "idle", "stage": "", "searches": 0, "started": 0.0, "result": None, "error": None}
_job_lock = threading.Lock()
_finder_ref: dict = {"finder": None}


# The background thread body. It reports progress by writing into _job and never lets an exception
# escape: a failure is turned into state="error" for the page to show. We then clear the
# simulation, so a half-loaded set of fake deals is never left lying around next to real data.
def _run(viewer: Viewer, reset: bool, scale: bool) -> None:
    # sample_data.load() calls this as it moves between stages. The finder is passed along once it
    # exists, so the counter in _job_view can show route searches as they happen.
    def progress(stage: str, finder=None) -> None:
        _job["stage"] = stage
        _finder_ref["finder"] = finder
    try:
        # reset=true means "replace it": remove the old simulation first, then load a fresh one.
        if reset and sample_data.is_loaded():
            _job["stage"] = "Removing the earlier simulation"
            sample_data.clear()
        _job["result"] = sample_data.load(viewer, run_import, progress=progress, scale=scale)
        # Logged like every other change (BR-15): who loaded it. The "loaded" before/after pair is
        # False then True.
        _audit(viewer, "sample_data", "load", [("loaded", False, True)])
        _job["state"] = "done"
    except Exception as exc:  # noqa: BLE001 — surfaced to the page, never lost in the thread
        _job["state"], _job["error"] = "error", f"{type(exc).__name__}: {exc}"
        try:
            sample_data.clear()           # no half-loaded simulation left behind
        except Exception:  # noqa: BLE001
            log.exception("sample data: clearing a half-loaded simulation failed")


# What the page sees. Seconds only counts while running. Result and error are only shown in their
# own state, so an old result never shows up next to a new run.
def _job_view() -> dict:
    finder = _finder_ref["finder"]
    searches = finder.searches if finder is not None else _job["searches"]
    return {"state": _job["state"], "stage": _job["stage"], "route_searches": searches,
            "seconds": round(time.time() - _job["started"]) if _job["state"] == "running" else None,
            "result": _job["result"] if _job["state"] == "done" else None,
            "error": _job["error"] if _job["state"] == "error" else None}


# Loading and removing need InfraDev NDA (or the admin key, which holds every role), because the
# simulation includes deals flagged NDA. A user with no identity is refused first by
# require_identity.
def _require_nda_persona(viewer: Viewer) -> None:
    require_identity(viewer)
    if not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can load or remove the simulated data (it includes NDA deals).")


# Is it loaded, what is in it, and how the job is doing. Forecasting and InfraDev can look, but
# only InfraDev can change anything.
@router.get("")
def status(request: Request):
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Sample data is managed by Forecasting Management and InfraDev NDA.")
    loaded = sample_data.is_loaded()
    return {"loaded": loaded, **(sample_data._counts() if loaded else {}), "job": _job_view()}


# Starts the load and returns straight away. If a load is already running we just return its
# current state (the second click is harmless). If data is already there and reset was not asked
# for, that is a 409, so one click cannot silently double the data.
@router.post("", status_code=202)
def create(request: Request, reset: bool = Query(False), scale: bool = Query(False)):
    """Start loading the simulation; poll GET for progress."""
    viewer = viewer_from_request(request)
    _require_nda_persona(viewer)
    with _job_lock:
        if _job["state"] == "running":
            return _job_view()
        if sample_data.is_loaded() and not reset:
            raise HTTPException(status_code=409, detail="Sample data is already loaded. Remove it first, or load again with reset.")
        _job.update(state="running", stage="Starting", searches=0, started=time.time(), result=None, error=None)
        _finder_ref["finder"] = None
        threading.Thread(target=_run, args=(viewer, reset, scale), daemon=True).start()
    return _job_view()


# Removes everything the simulation created. Refused while a load is running, because the thread
# would keep adding things behind the delete.
@router.delete("")
def remove(request: Request):
    viewer = viewer_from_request(request)
    _require_nda_persona(viewer)
    if _job["state"] == "running":
        raise HTTPException(status_code=409, detail="The simulation is still loading.")
    # Back to idle so the page stops showing the last result or error.
    _job["state"] = "idle"
    out = sample_data.clear()
    # Same audit entry as the load, with the before/after flipped.
    _audit(viewer, "sample_data", "load", [("loaded", True, False)])
    return out


# Download the fake weekly CRM export, to try the import by hand: week 1 matches what was loaded,
# week 2 is "next week" (some deals changed, some gone, some new, one that should merge).
@router.get("/crm-snapshot")
def crm_snapshot(request: Request, week: int = Query(1, ge=1, le=2)):
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Only Forecasting Management and InfraDev NDA can download the sample snapshot.")
    # Week 2 carries the RouteBuilder id of one pre-opportunity so the import merges it by itself
    # (BR-17). We look it up here by name because its id is made up at load time. If the name in
    # sample_data._manual_specs is changed, this lookup stops finding it and the merge demo
    # quietly stops working.
    codes = {}
    if week >= 2:
        merge = next((p for p in load_projects() if p.id.startswith(sample_data.PREFIX)
                      and p.name.startswith("Oriental Link - Seoul-Tokyo peering")), None)
        if merge and merge.pre_opportunity_id:
            codes["merge"] = merge.pre_opportunity_id
    # Work out whether the loaded set is the big one (more than 500 sample CRM deals), so the file
    # we hand out is generated at the same size as the data already in storage.
    scale = sum(1 for p in load_projects() if p.id.startswith(sample_data.PREFIX) and p.source == "crm") > 500
    name, content = sample_data.snapshot(week, pre_codes=codes, scale=scale)
    return Response(content=content, media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})
