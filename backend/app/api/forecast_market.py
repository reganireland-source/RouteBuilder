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
# Where it sits: three small endpoints around one stored document, the TeleGeography workbook.
# Parsing lives in forecast/market.py, and the comparison with our demand is in
# forecast_analytics.py. This file only checks who is asking, stores or removes the document, and
# writes the audit line.
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from starlette.concurrency import run_in_threadpool

from ..data_loader import delete_forecast_doc, load_forecast_docs, upsert_forecast_doc
from ..forecast import market, subregions
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import MarketData
from .forecast import _audit, _now
from .forecast_crm import MAX_IMPORT_BYTES, _require_all

router = APIRouter(prefix="/forecast", tags=["forecast"])
TABLE = "forecast_market_data"
# There is only ever one market document, so it has a fixed id and an upload replaces the last one.
DOC_ID = "telegeography"


def load_market() -> MarketData | None:
    return next(iter(load_forecast_docs(TABLE, MarketData)), None)


# What the screen needs to know about the loaded file, without sending its rows.
# `uncertain_countries` and `regions` ride along even when nothing is loaded, so the page can
# explain the sub-regions.
def _summary(md: MarketData | None) -> dict:
    notes = {"uncertain_countries": subregions.UNCERTAIN, "regions": subregions.REGION_OF}
    if md is None:
        return {"loaded": False, **notes}
    subs = sorted({x for r in md.rows for x in (r.sub1, r.sub2)})
    return {"loaded": True, "source": md.source, "report": md.report, "filename": md.filename, "uploaded_by": md.uploaded_by,
            "uploaded_at": md.uploaded_at, "years": md.years, "rows": len(md.rows), "subregions": subs, "unit": md.unit, "notes": md.notes,
            "import_report": md.import_report, **notes}


@router.get("/market")
def market_status(request: Request):
    viewer = viewer_from_request(request)
    _require_all(viewer)
    return _summary(load_market())


@router.post("/market")
# Steps:
#   1. Identity and role. Both are required, and _require_all means Forecasting or InfraDev NDA
#      only.
#   2. Read at most MAX_IMPORT_BYTES plus one byte. The extra byte lets us tell "exactly the
#      limit"
#      from "too big" without loading a huge upload into memory.
#   3. Reject an empty file (422) and an oversize one (413).
#   4. Parse. A file that is not the right workbook comes back as a 422 with the reason.
#   5. Stamp who uploaded it and when, store it (replacing what was there) and write an audit
#      line.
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
        md = await run_in_threadpool(market.parse, file.filename or "upload.xlsx", content)      # off the main thread: see forecast_prices.py
    except market.MarketFileError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    md = md.model_copy(update={"uploaded_by": viewer.user, "uploaded_at": _now()})
    before = load_market()
    upsert_forecast_doc(TABLE, md)
    _audit(viewer, "market_data", DOC_ID, [("rows", len(before.rows) if before else 0, len(md.rows)), ("filename", before.filename if before else None, md.filename)])
    return _summary(md)


@router.delete("/market")
# Removing nothing is not an error. It just returns the "not loaded" summary again, and only writes
# an audit line when something was actually there.
def remove_market(request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    before = load_market()
    if before is not None:
        delete_forecast_doc(TABLE, DOC_ID)
        _audit(viewer, "market_data", DOC_ID, [("rows", len(before.rows), 0)])
    return _summary(None)
