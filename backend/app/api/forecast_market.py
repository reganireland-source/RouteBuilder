# ─────────────────────────────────────────────────────────────────────────────
# forecast_market.py — the TeleGeography market data (business-rules BR-92). Route prefix /api/forecast.
#
#   GET    /forecast/market          what is loaded (source, years, sub-regions, who loaded it, when) — Forecasting / InfraDev NDA only
#   POST   /forecast/market          upload the TeleGeography Subregion-to-Subregion workbook (replaces what is loaded)
#   DELETE /forecast/market          remove it
#
# The comparison with our demand is GET /forecast/demand/market-share (forecast_analytics.py). The data is licensed (© TeleGeography):
# it is never in the repository and only Forecasting / InfraDev NDA load or see it.
# ─────────────────────────────────────────────────────────────────────────────
from fastapi import APIRouter, File, HTTPException, Request, UploadFile

from ..data_loader import delete_forecast_doc, load_forecast_docs, upsert_forecast_doc
from ..forecast import market, subregions
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import MarketData
from .forecast import _audit, _now
from .forecast_crm import MAX_IMPORT_BYTES, _require_all

router = APIRouter(prefix="/forecast", tags=["forecast"])
TABLE = "forecast_market_data"
DOC_ID = "telegeography"


def load_market() -> MarketData | None:
    return next(iter(load_forecast_docs(TABLE, MarketData)), None)


def _summary(md: MarketData | None) -> dict:
    notes = {"uncertain_countries": subregions.UNCERTAIN, "regions": subregions.REGION_OF}
    if md is None:
        return {"loaded": False, **notes}
    subs = sorted({x for r in md.rows for x in (r.sub1, r.sub2)})
    return {"loaded": True, "source": md.source, "report": md.report, "filename": md.filename, "uploaded_by": md.uploaded_by,
            "uploaded_at": md.uploaded_at, "years": md.years, "rows": len(md.rows), "subregions": subs, "unit": md.unit, "notes": md.notes, **notes}


@router.get("/market")
def market_status(request: Request):
    viewer = viewer_from_request(request)
    _require_all(viewer)
    return _summary(load_market())


@router.post("/market")
async def upload_market(request: Request, file: UploadFile = File(...)):
    viewer: Viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    content = await file.read(MAX_IMPORT_BYTES + 1)
    if not content:
        raise HTTPException(status_code=422, detail="The file is empty.")
    if len(content) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="The file is larger than 10 MB.")
    try:
        md = market.parse(file.filename or "upload.xlsx", content)
    except market.MarketFileError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    md = md.model_copy(update={"uploaded_by": viewer.user, "uploaded_at": _now()})
    before = load_market()
    upsert_forecast_doc(TABLE, md)
    _audit(viewer, "market_data", DOC_ID, [("rows", len(before.rows) if before else 0, len(md.rows)), ("filename", before.filename if before else None, md.filename)])
    return _summary(md)


@router.delete("/market")
def remove_market(request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    before = load_market()
    if before is not None:
        delete_forecast_doc(TABLE, DOC_ID)
        _audit(viewer, "market_data", DOC_ID, [("rows", len(before.rows), 0)])
    return _summary(None)
