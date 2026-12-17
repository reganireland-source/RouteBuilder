# ──────────────────────────────────────────────────────────────────
# future_builds.py — Future Build Capacity: scheduled capacity upgrades on segments. Route prefix /api (the paths start with /future-builds).
#
#   GET    /future-builds           every build, with its status (scheduled / due) and sellable part. Anyone may read, as with capacity;
#                                   builds on an InfraDev NDA cable's segments are left out for anyone without InfraDev NDA.
#   POST   /future-builds           add a build (or replace the one for the same segment and timeframe)
#   PUT    /future-builds/{id}      change a build; changing its segment or timeframe moves it
#   DELETE /future-builds/{id}      remove a build
#   GET / POST / DELETE /future-builds/sample   the simulated builds (forecast/sample_builds.py): how many are loaded, load (replacing the last
#                                   set) or remove them. Separate from the simulated demand, which has its own buttons.
#   POST   /future-builds/import    a CSV or XLSX file: Segment, Build Capacity, Amount Reserved, Timeframe. Merges by segment and
#                                   timeframe: rows add or replace, rows not in the file are left alone.
#
# Writing is for Forecasting and InfraDev NDA, and a segment of an NDA cable needs InfraDev NDA. The rules (what counts, when a build is due)
# are in app/future_builds.py. This file is storage, checks and the file reader. Capacity is in Tbps, as in the capacity file.
# ──────────────────────────────────────────────────────────────────
import csv
import io
import re
from typing import Optional

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from .. import future_builds as fb
from .. import nda
from ..data_loader import delete_forecast_doc, load_forecast_docs, load_future_builds, load_segments, load_systems, upsert_forecast_doc, upsert_forecast_docs
from ..forecast import sample_builds
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import FutureBuild
from .forecast import _audit, _now
from .forecast_crm import MAX_IMPORT_BYTES, _require_all

router = APIRouter()
TABLE = "future_builds"


class FutureBuildIn(BaseModel):
    segment_id: str = Field(min_length=1)
    build_capacity_t: float = Field(gt=0)
    reserved_capacity_t: float = Field(default=0, ge=0)
    timeframe: str


def _key(value) -> str:
    return str(value or "").strip().upper()


def _out(b: FutureBuild) -> dict:
    return {**b.model_dump(), "quarter": fb.quarter_of(b.timeframe), "status": fb.status_of(b.timeframe), "sellable_t": fb.sellable_t(b)}


def _writer(request: Request) -> Viewer:
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    return viewer


def _segment_for(viewer: Viewer, ref: str):
    """The segment a row names (by id, else by exact name when only one has it), or None. A segment of an NDA cable is None for a viewer without
    InfraDev NDA, so it reads as unknown (no existence oracle)."""
    segs = nda.visible_segments(load_segments(), load_systems(), viewer.sees_nda)
    k = _key(ref)
    by_id = [s for s in segs if _key(s.id) == k]
    if by_id:
        return by_id[0]
    by_name = [s for s in segs if _key(s.name) == k]
    return by_name[0] if len(by_name) == 1 else None


def _build(viewer: Viewer, body: FutureBuildIn) -> FutureBuild:
    seg = _segment_for(viewer, body.segment_id)
    if seg is None:
        raise HTTPException(status_code=404, detail=f"No segment '{body.segment_id}'.")
    tf = fb.parse_timeframe(body.timeframe)
    if tf is None:
        raise HTTPException(status_code=422, detail="Timeframe must be a quarter like 2027-Q3 or a month like 2027-05.")
    try:
        return FutureBuild(id=fb.build_id(seg.id, tf), segment_id=seg.id, build_capacity_t=body.build_capacity_t, reserved_capacity_t=body.reserved_capacity_t,
                           timeframe=tf, updated_by=viewer.user or "unknown", updated_at=_now())
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()[0]["msg"].replace("Value error, ", "")) from exc


@router.get("/future-builds")
def list_future_builds(request: Request):
    viewer = viewer_from_request(request)
    allowed = nda.sees_nda(request) if request is not None else viewer.sees_nda
    visible = {s.id for s in nda.visible_segments(load_segments(), load_systems(), allowed)}
    return [_out(b) for b in load_future_builds() if b.segment_id in visible]


SAMPLE_USER = "sample-data"                       # the tag on simulated builds, so removing them leaves real ones alone


def _sample_ids() -> list[str]:
    return [b.id for b in load_future_builds() if b.updated_by == SAMPLE_USER]


@router.get("/future-builds/sample")
def sample_builds_status(request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    return {"loaded": len(_sample_ids())}


@router.post("/future-builds/sample", status_code=201)
def load_sample_builds(request: Request):
    """Load the simulated builds (owned / consortium / IRU wet segments, 200G to 2T, the next four quarters). Any earlier simulated set is replaced;
    builds that were entered or uploaded are never touched."""
    viewer = _writer(request)
    for bid in _sample_ids():
        delete_forecast_doc(TABLE, bid)
    builds = sample_builds.simulated_builds(load_segments(), load_systems(), None, SAMPLE_USER)
    upsert_forecast_docs(TABLE, builds)
    _audit(viewer, "future_build_sample", "load", [("builds", 0, len(builds))])
    return {"loaded": len(builds)}


@router.delete("/future-builds/sample")
def remove_sample_builds(request: Request):
    viewer = _writer(request)
    ids = _sample_ids()
    for bid in ids:
        delete_forecast_doc(TABLE, bid)
    if ids:
        _audit(viewer, "future_build_sample", "remove", [("builds", len(ids), 0)])
    return {"loaded": 0, "removed": len(ids)}


@router.post("/future-builds", status_code=201)
def add_future_build(body: FutureBuildIn, request: Request):
    viewer = _writer(request)
    b = _build(viewer, body)
    before = next((x for x in load_future_builds() if x.id == b.id), None)
    upsert_forecast_doc(TABLE, b)
    _audit(viewer, "future_build", b.id, [("build_capacity_t", before.build_capacity_t if before else None, b.build_capacity_t),
                                          ("reserved_capacity_t", before.reserved_capacity_t if before else None, b.reserved_capacity_t)])
    return _out(b)


@router.put("/future-builds/{build_id}")
def change_future_build(build_id: str, body: FutureBuildIn, request: Request):
    viewer = _writer(request)
    old = next((x for x in load_future_builds() if x.id == build_id), None)
    if old is None or _segment_for(viewer, old.segment_id) is None:
        raise HTTPException(status_code=404, detail="No such build.")
    b = _build(viewer, body)
    if b.id != old.id:
        delete_forecast_doc(TABLE, old.id)                    # the segment or timeframe changed, so it moves
    upsert_forecast_doc(TABLE, b)
    _audit(viewer, "future_build", b.id, [("build_capacity_t", old.build_capacity_t, b.build_capacity_t), ("reserved_capacity_t", old.reserved_capacity_t, b.reserved_capacity_t),
                                          ("timeframe", old.timeframe, b.timeframe)])
    return _out(b)


@router.delete("/future-builds/{build_id}")
def delete_future_build(build_id: str, request: Request):
    viewer = _writer(request)
    old = next((x for x in load_future_builds() if x.id == build_id), None)
    if old is None or _segment_for(viewer, old.segment_id) is None:
        raise HTTPException(status_code=404, detail="No such build.")
    delete_forecast_doc(TABLE, build_id)
    _audit(viewer, "future_build", build_id, [("build_capacity_t", old.build_capacity_t, None)])
    return {"deleted": build_id}


# ── The file ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

# What each column may be called. Headers are compared lower-cased with everything but letters and digits removed, so "Build Capacity (Tbps)"
# and "build_capacity_tbps" are the same.
_HEADERS = {
    "segment": ("segment", "segmentid", "segmentname"),
    "build": ("buildcapacity", "buildcapacitytbps", "buildcapacityt", "additionalcapacity", "capacity", "build", "newcapacity"),
    "reserved": ("amountreserved", "reserved", "reservedcapacity", "reservedcapacitytbps", "amountreservedtbps"),
    "timeframe": ("timeframe", "timeframes", "when", "quarter", "month", "date", "period"),
}


def _norm_header(h) -> str:
    return re.sub(r"[^a-z0-9]", "", str(h or "").lower())


def _read_rows(filename: str, content: bytes) -> list[list]:
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook
        ws = load_workbook(io.BytesIO(content), read_only=True, data_only=True).active
        return [list(r) for r in ws.iter_rows(values_only=True)]
    text = content.decode("utf-8-sig", errors="replace")
    return [list(r) for r in csv.reader(io.StringIO(text))]


def _number(v) -> Optional[float]:
    if v is None or str(v).strip() == "":
        return None
    try:
        return float(str(v).replace(",", "").strip())
    except ValueError:
        return None


def read_file(viewer: Viewer, filename: str, content: bytes) -> tuple[list[FutureBuild], list[dict]]:
    """(the builds the file holds, the rows skipped with the reason). Nothing is stored here."""
    rows = _read_rows(filename, content)
    if not rows:
        raise HTTPException(status_code=422, detail="The file is empty.")
    head = [_norm_header(h) for h in rows[0]]
    col = {}
    for field, names in _HEADERS.items():
        idx = next((i for i, h in enumerate(head) if h in names), None)
        if idx is not None:
            col[field] = idx
    missing = [f for f in ("segment", "build", "timeframe") if f not in col]
    if missing:
        raise HTTPException(status_code=422, detail="The first row must name the columns Segment, Build Capacity, Amount Reserved and Timeframe (Amount Reserved is optional). "
                                                  f"Missing: {', '.join(missing)}.")
    builds: dict[str, FutureBuild] = {}
    skipped: list[dict] = []
    for n, r in enumerate(rows[1:], start=2):
        if not any(str(c or "").strip() for c in r):
            continue
        cell = lambda f: r[col[f]] if f in col and col[f] < len(r) else None          # noqa: E731
        seg = _segment_for(viewer, str(cell("segment") or ""))
        cap, res = _number(cell("build")), _number(cell("reserved")) or 0.0
        tf = fb.parse_timeframe(cell("timeframe"))
        if seg is None:
            skipped.append({"line": n, "reason": f"No segment '{cell('segment')}'."})
        elif cap is None or cap <= 0:
            skipped.append({"line": n, "reason": "Build Capacity must be a number above zero."})
        elif tf is None:
            skipped.append({"line": n, "reason": f"Timeframe '{cell('timeframe')}' is not a quarter like 2027-Q3 or a month like 2027-05."})
        elif res < 0 or res > cap + 1e-9:
            skipped.append({"line": n, "reason": "Amount Reserved cannot be negative or more than the Build Capacity."})
        else:
            b = FutureBuild(id=fb.build_id(seg.id, tf), segment_id=seg.id, build_capacity_t=cap, reserved_capacity_t=res, timeframe=tf,
                            updated_by=viewer.user or "unknown", updated_at=_now())
            builds[b.id] = b                                          # a later line for the same segment and timeframe wins
    return list(builds.values()), skipped


@router.post("/future-builds/import")
async def import_future_builds(request: Request, file: UploadFile = File(...)):
    viewer = _writer(request)
    content = await file.read(MAX_IMPORT_BYTES + 1)
    if not content:
        raise HTTPException(status_code=422, detail="The file is empty.")
    if len(content) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="The file is larger than 10 MB.")
    try:
        builds, skipped = await run_in_threadpool(read_file, viewer, file.filename or "upload.csv", content)
    except HTTPException:
        raise
    except Exception as exc:                                            # an unreadable workbook: say so rather than a server error
        raise HTTPException(status_code=422, detail="That file could not be read as CSV or Excel.") from exc
    have = {b.id for b in load_future_builds()}
    added = sum(1 for b in builds if b.id not in have)
    if builds:
        await run_in_threadpool(upsert_forecast_docs, TABLE, builds)
        _audit(viewer, "future_build_import", file.filename or "upload", [("rows", 0, len(builds))])
    return {"added": added, "updated": len(builds) - added, "skipped": skipped[:50], "skipped_count": len(skipped)}
