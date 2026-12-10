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

# Loading runs ~45 route searches (a minute or two), so it runs in a thread
# and the page polls. State is per process; the data itself is in storage.
_job: dict = {"state": "idle", "stage": "", "searches": 0, "started": 0.0, "result": None, "error": None}
_job_lock = threading.Lock()
_finder_ref: dict = {"finder": None}


def _run(viewer: Viewer, reset: bool, scale: bool) -> None:
    def progress(stage: str, finder=None) -> None:
        _job["stage"] = stage
        _finder_ref["finder"] = finder
    try:
        if reset and sample_data.is_loaded():
            _job["stage"] = "Removing the earlier simulation"
            sample_data.clear()
        _job["result"] = sample_data.load(viewer, run_import, progress=progress, scale=scale)
        _audit(viewer, "sample_data", "load", [("loaded", False, True)])
        _job["state"] = "done"
    except Exception as exc:  # noqa: BLE001 — surfaced to the page, never lost in the thread
        _job["state"], _job["error"] = "error", f"{type(exc).__name__}: {exc}"
        try:
            sample_data.clear()           # no half-loaded simulation left behind
        except Exception:  # noqa: BLE001
            log.exception("sample data: clearing a half-loaded simulation failed")


def _job_view() -> dict:
    finder = _finder_ref["finder"]
    searches = finder.searches if finder is not None else _job["searches"]
    return {"state": _job["state"], "stage": _job["stage"], "route_searches": searches,
            "seconds": round(time.time() - _job["started"]) if _job["state"] == "running" else None,
            "result": _job["result"] if _job["state"] == "done" else None,
            "error": _job["error"] if _job["state"] == "error" else None}


def _require_nda_persona(viewer: Viewer) -> None:
    require_identity(viewer)
    if not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can load or remove the simulated data (it includes NDA deals).")


@router.get("")
def status(request: Request):
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Sample data is managed by Forecasting Management and InfraDev NDA.")
    loaded = sample_data.is_loaded()
    return {"loaded": loaded, **(sample_data._counts() if loaded else {}), "job": _job_view()}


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


@router.delete("")
def remove(request: Request):
    viewer = viewer_from_request(request)
    _require_nda_persona(viewer)
    if _job["state"] == "running":
        raise HTTPException(status_code=409, detail="The simulation is still loading.")
    _job["state"] = "idle"
    out = sample_data.clear()
    _audit(viewer, "sample_data", "load", [("loaded", True, False)])
    return out


@router.get("/crm-snapshot")
def crm_snapshot(request: Request, week: int = Query(1, ge=1, le=2)):
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Only Forecasting Management and InfraDev NDA can download the sample snapshot.")
    codes = {}
    if week >= 2:
        merge = next((p for p in load_projects() if p.id.startswith(sample_data.PREFIX)
                      and p.name.startswith("Oriental Link - Seoul-Tokyo peering")), None)
        if merge and merge.pre_opportunity_id:
            codes["merge"] = merge.pre_opportunity_id
    scale = sum(1 for p in load_projects() if p.id.startswith(sample_data.PREFIX) and p.source == "crm") > 500
    name, content = sample_data.snapshot(week, pre_codes=codes, scale=scale)
    return Response(content=content, media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})
