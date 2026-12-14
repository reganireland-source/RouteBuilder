# ──────────────────────────────────────────────────────────────────
# forecast_prices.py — the TeleGeography wavelength prices behind ASV (business-rules BR-96). Route prefix /api/forecast.
#
#   GET    /forecast/prices   is ASV on for me, and what is loaded (who, when, newest quarter, pairs). Anyone signed in may ask: everyone
#                             else just gets `visible: false`. The details are for Forecasting / InfraDev NDA only.
#   POST   /forecast/prices   upload the TeleGeography wavelength price workbook (replaces what is loaded)
#   DELETE /forecast/prices   remove it
#   POST   /forecast/prices/target-prices   fill target prices on deals from the loaded price book (forecast/price_fill.py)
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

from ..data_loader import (
    delete_forecast_doc, load_capacity, load_forecast_docs, load_nodes, load_projects, load_segments, load_systems, load_target_sites,
    upsert_forecast_doc, upsert_projects,
)
from ..forecast import demand, price_fill, prices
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


@router.post("/prices/target-prices")
# Gives deals a target price (monthly MRC per circuit) around the TeleGeography price, so the price graph for a country pair has points
# to draw: about a third above the market, a third about level and a third below (forecast/price_fill.py).
# Steps:
#   1. Forecasting or InfraDev NDA only, and a price file must be loaded.
#   2. Build the whole, un-cloaked network and read each solution's two countries from its own end points (counted or not).
#   3. Price each lit lease between two different countries. By default a price already set is kept; replace=true overwrites it.
#      An NDA deal is touched only by InfraDev NDA, so Forecasting cannot change what it cannot see.
#   4. Save the changed deals in one write and write an audit line per solution. Only counts go back, never deal detail.
def fill_target_prices(request: Request, replace: bool = False):
    viewer: Viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    pd = load_prices()
    book = prices.book_for(pd)
    if book is None:
        raise HTTPException(status_code=409, detail="Upload the TeleGeography price file first: the target prices are set around its prices.")
    settings = get_settings()
    # The TeleGeography prices are in US dollars, so target prices made from them are too. A deployment set to another currency is refused rather
    # than given dollar figures labelled as something else.
    if settings.currency.upper() != "USD":
        raise HTTPException(status_code=409, detail=f"Target prices are filled in USD (the TeleGeography currency) but the currency in Settings is {settings.currency}.")
    net = demand.Network(nodes={n.id: n for n in load_nodes()}, segments={s.id: s for s in load_segments()}, systems={s.id: s for s in load_systems()},
                         sites={s.id: s for s in load_target_sites()}, capacity={c.segment_id: c for c in load_capacity()})
    projects = load_projects()
    changed, counts = price_fill.fill(projects, net, book, replace=replace, include_nda=viewer.sees_nda)
    before = {(p.id, sol.solution_id): sol.target_price for p in projects for sol in p.solutions}
    for p in changed:
        _audit(viewer, "solution", p.id, [(f"target_price {sol.solution_id}", before.get((p.id, sol.solution_id)), sol.target_price) for sol in p.solutions])
    upsert_projects(changed)
    return {**counts, "deals": len(changed), "currency": settings.currency}
