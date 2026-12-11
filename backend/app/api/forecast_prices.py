# ──────────────────────────────────────────────────────────────────
# forecast_prices.py — the TeleGeography wavelength prices behind ASV (business-rules BR-96). Route prefix /api/forecast.
#
#   GET    /forecast/prices   is ASV on for me, and what is loaded (who, when, newest quarter, pairs). Anyone signed in may ask: everyone
#                             else just gets `visible: false`. The details are for Forecasting / InfraDev NDA only.
#   POST   /forecast/prices   upload the TeleGeography wavelength price workbook (replaces what is loaded)
#   DELETE /forecast/prices   remove it
#
# The data is licensed (© TeleGeography): it is never in the repository and only Forecasting / InfraDev NDA load or see it.
# ──────────────────────────────────────────────────────────────────
# Where it sits: three small endpoints around two stored documents. Parsing and the price rules live in forecast/prices.py, and ASV
# itself is worked out when the demand lines are built (forecast/demand.py), using the book this file's upload feeds. This file only
# checks who is asking, stores or removes the documents, and writes the audit line.
# The one idea: an upload stores TWO documents. The small "latest" one is all the calculations read. The "history" one holds every
# quarter for a future Price Trend Analyser and is never read by the live figures, so it cannot slow them down.
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from starlette.concurrency import run_in_threadpool

from ..data_loader import delete_forecast_doc, load_forecast_docs, upsert_forecast_doc
from ..forecast import prices
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import PriceData, PriceHistory
from .forecast import _audit, _now
from .forecast_crm import MAX_IMPORT_BYTES, _require_all, get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])
TABLE = "forecast_price_data"
HISTORY_TABLE = "forecast_price_history"
# There is only ever one price document of each kind, so each has a fixed id and an upload replaces the last one.
DOC_ID = "telegeography_prices"


def load_prices() -> PriceData | None:
    return next(iter(load_forecast_docs(TABLE, PriceData)), None)


# What the screen needs: whether ASV shows for this viewer, and (for the people who may see it) what is loaded.
def _status(viewer: Viewer, pd: PriceData | None) -> dict:
    allowed = viewer.sees_all
    enabled = get_settings().show_asv
    out = {"enabled": enabled, "visible": bool(allowed and enabled and pd is not None)}
    if allowed:
        out.update(prices.summary(pd))
    return out


@router.get("/prices")
def prices_status(request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    return _status(viewer, load_prices())


@router.post("/prices")
# Steps:
#   1. Identity and role. Both are required, and _require_all means Forecasting or InfraDev NDA only.
#   2. Read at most MAX_IMPORT_BYTES plus one byte, so "exactly the limit" can be told from "too big".
#   3. Reject an empty file (422) and an oversize one (413).
#   4. Parse. A file that is not the right workbook comes back as a 422 with the reason.
#   5. Stamp who uploaded it and when, store the latest table and the history (each replaces the last), and write an audit line.
async def upload_prices(request: Request, file: UploadFile = File(...)):
    viewer: Viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    content = await file.read(MAX_IMPORT_BYTES + 1)
    if not content:
        raise HTTPException(status_code=422, detail="The file is empty.")
    if len(content) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="The file is larger than 10 MB.")
    try:
        # Reading the workbook takes seconds and storing it more. Both run on a worker thread, so the server keeps answering other requests
        # (and health checks) meanwhile instead of freezing until the upload is done.
        data, history = await run_in_threadpool(prices.parse, file.filename or "upload.xlsx", content)
    except prices.PriceFileError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    data = data.model_copy(update={"uploaded_by": viewer.user, "uploaded_at": _now()})
    before = load_prices()
    await run_in_threadpool(upsert_forecast_doc, TABLE, data)
    await run_in_threadpool(upsert_forecast_doc, HISTORY_TABLE, history)
    _audit(viewer, "price_data", DOC_ID, [("prices", len(before.rows) if before else 0, len(data.rows)), ("filename", before.filename if before else None, data.filename)])
    return _status(viewer, data)


@router.delete("/prices")
# Removing nothing is not an error. It just returns the "not loaded" status again, and only writes an audit line when something was there.
def remove_prices(request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    before = load_prices()
    if before is not None:
        delete_forecast_doc(TABLE, DOC_ID)
        delete_forecast_doc(HISTORY_TABLE, DOC_ID)
        _audit(viewer, "price_data", DOC_ID, [("prices", len(before.rows), 0)])
    return _status(viewer, None)
