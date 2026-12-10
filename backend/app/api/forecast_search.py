# ─────────────────────────────────────────────────────────────────────────────
# forecast_search.py — searching and filtering opportunities at scale.
# Route prefix: /api/forecast (spec §24).
#
#   GET /forecast/deals     paged, sorted, filtered slim rows + facet counts + totals
#
# The browser never loads every deal: it asks for one page at a time (50 by
# default) with a search query (see forecast/search.py for the language) and
# filters, and gets back the facet counts needed to fill the filter pickers.
# Rows are slim (no circuits or route snapshots); open one deal with
# GET /forecast/opportunities/{id}. Persona and NDA rules are applied on the
# server: sellers see their own deals, Forecasting everything, NDA deals as
# quantities, timing, city-level end points and an anonymised path
# (forecast/redaction.py) unless the viewer is InfraDev NDA.
# ─────────────────────────────────────────────────────────────────────────────
# Where it sits: this is the thin HTTP layer for the Deals list. It reads the query string, builds a
# search.Filters, and calls forecast/search.py, which does all the real work (matching, facets,
# sorting, redaction of rows). So the rules live there, not here. Rows are slim, one page at a time,
# so the browser never loads every deal.
from typing import Literal, Optional

from fastapi import APIRouter, Query, Request

from ..data_loader import load_projects
from ..forecast import redaction, search
from ..forecast.access import viewer_from_request
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])


@router.get("/deals")
# Parameter names mostly match search.Filters. Two differ: `close` is the close quarter (it goes in
# as `quarter`), and `sort` / `dir` / `offset` / `limit` are paging and ordering only. `limit` is
# capped at 200 per page. Every list parameter means "any of these values".
def search_deals(
    request: Request,
    q: str = Query("", max_length=300),
    scope: Literal["mine", "all"] = "all",
    owner: list[str] = Query([]), architect: list[str] = Query([]), stage: list[str] = Query([]),
    commit: list[str] = Query([]), status: list[str] = Query([]), level: list[str] = Query([]),
    source: list[str] = Query([]), segment: list[str] = Query([]), vertical: list[str] = Query([]),
    close: list[str] = Query([]), service: list[str] = Query([]),
    prob_min: Optional[float] = Query(None, ge=0, le=100), prob_max: Optional[float] = Query(None, ge=0, le=100),
    nda: Optional[bool] = None, linked: Optional[bool] = None, in_forecast: Optional[bool] = None,
    protected: Optional[bool] = None,
    lead_family: list[str] = Query([]), lead_type: list[str] = Query([]), evidence: list[str] = Query([]),
    watchlist: Optional[bool] = None, stale: Optional[bool] = None,
    on_segment: list[str] = Query([]), on_system: list[str] = Query([]),
    customer: list[str] = Query([]), place: list[str] = Query([]),
    city_pair: list[str] = Query([]), country_pair: list[str] = Query([]), subregion_pair: list[str] = Query([]), pop: list[str] = Query([]),
    pop_route: list[str] = Query([]), pipe: list[str] = Query([]), enrich: list[str] = Query([]),
    sort: str = "updated", dir: Literal["asc", "desc"] = "desc",
    offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200), facets: bool = True,
):
    # Steps:
    #   1. Work out who is asking. Visibility and NDA redaction depend on it.
    #   2. Build the filters. The stale threshold is a setting, so it is read here.
    viewer = viewer_from_request(request)
    stale_days = get_settings().stale_days
    f = search.Filters(q=q, scope=scope, owner=owner, architect=architect, stage=stage, commit=commit, status=status,
                       level=level, source=source, segment=segment, vertical=vertical, quarter=close, service=service,
                       prob_min=prob_min, prob_max=prob_max, nda=nda, linked=linked, in_forecast=in_forecast,
                       protected=protected, lead_family=lead_family, lead_type=lead_type, evidence=evidence,
                       watchlist=watchlist, stale=stale, stale_days=stale_days, on_segment=on_segment, on_system=on_system,
                       customer=customer, place=place, city_pair=city_pair, country_pair=country_pair, subregion_pair=subregion_pair, pop=pop, pop_route=pop_route, pipe=pipe, enrich=enrich)
    # 3. Opaque cable or landing ids (from clicking through a demand chart) are turned back into
    # real ones here, on the server, before searching. For an InfraDev NDA viewer this does nothing.
    redaction.cloak_for(viewer).resolve_filters(f)      # an opaque NDA cable / landing id from a click-through → the real one, server-side
    # 4. Find the matching deals, sort them, and cut out the requested page.
    res = search.run(load_projects(), viewer, f, facets=facets)
    ordered = search.sort_matched(res["matched"], sort, dir == "desc")
    page = ordered[offset:offset + limit]
    # 5. The response. `total` and `totals` cover the WHOLE match, not just this page. Only the rows
    # are limited to the page.
    out = {
        "total": len(ordered), "offset": offset, "limit": limit,
        "items": [search.build_row(p, viewer, stale_days) for p, _, _ in page],
        "totals": search.totals(ordered),
    }
    # Facet counts are only worked out when asked for, since they cost more than the plain search.
    if facets:
        out["facets"] = res["facets"]
        out["facet_blank"] = res["facet_blank"]
    return out
