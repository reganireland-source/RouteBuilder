# ─────────────────────────────────────────────────────────────────────────────
# forecast_export.py — the Master Export (spec §28.19).
#
# Route prefix: /api/forecast.
#
#   GET /forecast/export/master?format=xlsx|csv
#         one workbook (XLSX) or one zip of CSVs, a tab / file per level:
#         summaries (Overview, Country, Country Pair, City Pair, Cable System,
#         Segment, PoP, Customer) and raw data (Deals, Solutions, Circuit
#         Options, Demand Lines, reference lists).
#
# Takes the same optional query as the other demand views (from/to quarter,
# include_won, include_watchlist, and the deal filters), but the Export page
# asks for the whole thing: "master" means everything the caller may see. Who
# sees what is decided in forecast/export.py (the app's NDA / seller rules).
# Where it sits: this is only the web layer. The Export page calls it, it works out who is asking,
# the filters and the quarter window, then hands everything to forecast/export.py, which builds
# the sheets and writes the file. It does no demand maths of its own.
# The one idea: the numbers come from the same filter and network code the Analytics page uses
# (_filters, _network, f.services), so a summary tab matches what the screen shows (BR-58).
# ─────────────────────────────────────────────────────────────────────────────
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from ..data_loader import load_projects
from ..forecast import demand, export, redaction
from .forecast import _audit
from .forecast_analytics import Filters, _attr_of, _filters, _network, price_book_for
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])

# The CSV option is not one CSV, it is a zip with one CSV per tab, so it goes out as a zip.
_MEDIA = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "csv": "application/zip",
}


# Turns the active deal filters into one readable line, for example "seller: ana silva; stage:
# Negotiation". It ends up in two places: the Read me tab (so whoever opens the file can see it is
# a slice, not everything) and the audit line. An empty string means no filters. The (label,
# value) pairs are what the person would see on the Deals page, in the same words.
def _filters_text(f: Filters) -> str:
    d = f.deal
    parts = []
    for label, val in (("search", d.q), ("seller", d.owner), ("architect", d.architect), ("stage", d.stage), ("segment", d.segment),
                       ("vertical", d.vertical), ("customer", d.customer), ("place", d.place), ("city pair", d.city_pair), ("country pair", d.country_pair), ("sub-region pair", d.subregion_pair), ("PoP", d.pop), ("PoP on route", d.pop_route), ("pipe stage", d.pipe), ("auto-enrichment", d.enrich), ("on segment", d.on_segment),
                       ("on system", d.on_system), ("close quarter", d.quarter), ("service", d.service), ("status", d.status)):
        if val:
            parts.append(f"{label}: {', '.join(val) if isinstance(val, list) else val}")
    if f.service_types:
        parts.append("service type: " + ", ".join(sorted(f.service_types)))
    if f.commercial:
        parts.append("commercial: " + ", ".join(sorted(f.commercial)))
    return "; ".join(parts)


# The Master Export download (BR-58). "Master" means everything this caller may see, so the Export
# page sends no deal filters by default, but the same filter query as the other demand views is
# accepted and narrows it.
# Access is not decided here. Who sees which tab or row is settled in forecast/export.py from the
# viewer we pass in.
@router.get("/export/master")
def export_master(request: Request, format: Literal["xlsx", "csv"] = "xlsx",
                  start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                  f: Filters = Depends(_filters)):
    # Step 1: the quarter window. Bad quarter text is a 422 with an example, not a 500.
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    # Step 2: the network as this viewer may see it. For anyone without InfraDev NDA, confidential
    # cables and landings already carry opaque ids here, so the reference tabs cannot leak a name.
    net = _network(f.viewer)
    # The confidence bands that become columns. "won" and "watchlist" are extras that only appear
    # when the caller asked for them (include_won / include_watchlist). The other three are kept
    # if the band filter allows them.
    bands = [b for b in demand.BANDS if b in f.bands and (b not in ("won", "watchlist") or (b == "won" and f.include_won) or (b == "watchlist" and f.include_watchlist))]
    # All deals, unfiltered. The summaries count every deal (NDA quantities included, BR-09). The
    # raw tabs decide per deal what this viewer may see, using allowed_ids and the viewer.
    projects = load_projects()
    # Step 3: bundle what export.py needs. allowed_ids is None when no deal filter is set. cloak
    # swaps the real ids of NDA cables for opaque ones inside the routes of deals the viewer may
    # open, so a route cannot give a hidden cable name away.
    inputs = export.Inputs(
        viewer=f.viewer, projects=projects, net=net, settings=settings, svcs=f.services(net), quarters=quarters, bands=bands,
        attr_of=_attr_of(f.viewer), include_won=f.include_won, include_watchlist=f.include_watchlist,
        # ASV columns only for a viewer who gets a price book: the same rule that fills ASV in the demand lines (Forecasting / InfraDev,
        # Settings switch on, a price file uploaded). Anyone else gets the workbook exactly as it was.
        show_asv=price_book_for(f.viewer, settings)[0] is not None,
        allowed_ids=f.allowed_ids(), filters_text=_filters_text(f), stale_days=settings.stale_days, cloak=redaction.cloak_for(f.viewer),
    )
    # Step 4: build the sheets, then write them in the format asked for.
    sheets = export.build_master(inputs)
    body = export.to_xlsx(sheets) if format == "xlsx" else export.to_csv_zip(sheets)
    # Data rows over all tabs except the Read me. Only used for the audit line and the
    # X-Export-Rows header.
    rows = sum(len(b.rows) for s in sheets if s.kind != "guide" for b in s.blocks)
    # Step 5: every export is logged (BR-15), with the format, size and filters, because this file
    # can hold the whole book.
    _audit(f.viewer, "export", "master", [("download", None, f"{format} · {len(sheets)} tabs · {rows} rows" + (f" · {inputs.filters_text}" if inputs.filters_text else ""))])
    # Step 6: send it. The file name carries today's date.
    name = f"RouteForecaster-Master-Export-{date.today().isoformat()}.{'xlsx' if format == 'xlsx' else 'zip'}"
    # no-store, so no browser or proxy keeps a copy of a file that can hold NDA numbers. Browsers
    # hide custom response headers from page code unless they are listed in
    # Access-Control-Expose-Headers. The Export page (api/client.ts) reads the file name and the
    # two counts from them.
    return Response(content=body, media_type=_MEDIA[format],
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "X-Export-Tabs": str(len(sheets)), "X-Export-Rows": str(rows),
                             "Access-Control-Expose-Headers": "Content-Disposition, X-Export-Tabs, X-Export-Rows", "Cache-Control": "no-store"})
