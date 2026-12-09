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
# ─────────────────────────────────────────────────────────────────────────────
from datetime import date
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response

from ..data_loader import load_projects
from ..forecast import demand, export, redaction
from .forecast import _audit
from .forecast_analytics import Filters, _attr_of, _filters, _network
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])

_MEDIA = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "csv": "application/zip",
}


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


@router.get("/export/master")
def export_master(request: Request, format: Literal["xlsx", "csv"] = "xlsx",
                  start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                  f: Filters = Depends(_filters)):
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    bands = [b for b in demand.BANDS if b in f.bands and (b not in ("won", "watchlist") or (b == "won" and f.include_won) or (b == "watchlist" and f.include_watchlist))]
    projects = load_projects()
    inputs = export.Inputs(
        viewer=f.viewer, projects=projects, net=net, settings=settings, svcs=f.services(net), quarters=quarters, bands=bands,
        attr_of=_attr_of(f.viewer), include_won=f.include_won, include_watchlist=f.include_watchlist,
        allowed_ids=f.allowed_ids(), filters_text=_filters_text(f), stale_days=settings.stale_days, cloak=redaction.cloak_for(f.viewer),
    )
    sheets = export.build_master(inputs)
    body = export.to_xlsx(sheets) if format == "xlsx" else export.to_csv_zip(sheets)
    rows = sum(len(b.rows) for s in sheets if s.kind != "guide" for b in s.blocks)
    _audit(f.viewer, "export", "master", [("download", None, f"{format} · {len(sheets)} tabs · {rows} rows" + (f" · {inputs.filters_text}" if inputs.filters_text else ""))])
    name = f"RouteForecaster-Master-Export-{date.today().isoformat()}.{'xlsx' if format == 'xlsx' else 'zip'}"
    return Response(content=body, media_type=_MEDIA[format],
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "X-Export-Tabs": str(len(sheets)), "X-Export-Rows": str(rows),
                             "Access-Control-Expose-Headers": "Content-Disposition, X-Export-Tabs, X-Export-Rows", "Cache-Control": "no-store"})
