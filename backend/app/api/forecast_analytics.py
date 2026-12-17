# ─────────────────────────────────────────────────────────────────────────────
# forecast_analytics.py — Demand Forecasting Phase 3: views of the forecast
# (spec §6, ALG-02, ALG-05) plus Target Site / Prospective Cable promotion (BR-12).
#
# Route prefix: /api/forecast.
#
#   GET  /forecast/demand              grouped time series (system, segment,
#                                      city_pair, country_pair, site, pop (where circuits end),
#                                      pop_route (end or transit), reason,
#                                      customer) in every unit, both modes —
#                                      each in BOTH bases: RouteWise (the
#                                      end-to-end circuit, what we sell) and
#                                      SegmentWise (every segment it uses,
#                                      what we build and plan), spec §30
#   GET  /forecast/demand/segment-use   how one segment is consumed: end to end / one end / through, by city, country, sub-region pair (BR-93)
#   GET  /forecast/demand/segment-affinity  which segments are consumed together, and why (BR-94)
#   GET  /forecast/demand/market-share  our lit demand vs TeleGeography used capacity per sub-region pair, for one year (BR-92)
#   GET  /forecast/demand/projection   Monte Carlo low / expected / high per quarter for one group (the overlay on the bars)
#   GET  /forecast/demand/pyramid      the Demand Pyramid: total → country pair → city pair → wet segments + country backhaul (BR-89)
#   GET  /forecast/demand/drilldown    top contributing opportunities
#   GET  /forecast/cable-exposure      per cable system: its type (Available / Prospective / InfraDev NDA) and the demand exposed
#                                      to it, split LOCKED (no option avoids it) vs FUNGIBLE (another option exists), spec §32–33
#   GET  /forecast/unmet               unmet demand by reason, Target Site and
#                                      Prospective Cable rankings, full segments;
#                                      what-if via assume_sites/assume_cables
#   GET  /forecast/price-curve         demand by customer target price for one
#                                      route (supply/demand view)
#   POST /forecast/target-sites/{id}/promote      site → existing PoP
#   POST /forecast/target-cables/promote          Prospective Cable → commercial tier
#   GET  /forecast/audit?entity_id=               change history (BR-15)
#
# The one idea: every view runs the same pipeline. _filters builds a Filters object (who is
# asking, which deals, which bands). _network() gives the network as that person may see it.
# Filters.services() gives the demand lines (demand.Service). Then demand.records / aggregate group
# them and the handler shapes JSON. The maths is in forecast/demand.py. This file is the HTTP side:
# permission checks, redaction, and a small cache.
# Totals include NDA quantities for everyone (BR-09). Anything naming a deal
# (drill-down rows, price points, customer groups) is redacted on the server
# for viewers who may not see that deal.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from .. import future_builds
from ..data_loader import (
    load_capacity, load_future_builds, load_forecast_audit, load_forecast_docs, load_nodes, load_projects, load_segments, load_systems,
    load_target_sites, upsert_segment, upsert_target_site,
)
from ..forecast import cable_types, demand, logic, market, prices, projection, pyramid, redaction, search, segment_use, subregions
from ..forecast.access import FORECASTING, INFRADEV, Viewer, require_identity, require_role, viewer_from_request
from ..models import Ownership, PriceData
from .forecast import _audit
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])
# The stored latest-price document (see api/forecast_prices.py). Only its table name is needed here.
PRICE_TABLE = "forecast_price_data"

# What a demand view can be grouped by. The list matches demand.GROUPINGS.
# "segment" is a CABLE segment; the customer's segment from the CRM is "customer_segment".
Grouping = Literal["system", "segment", "city_pair", "country_pair", "subregion_pair", "site", "pop", "pop_route", "reason", "customer",
                   "customer_segment", "vertical", "owner", "architect", "terrestrial_country"]
# Groupings that name people or accounts: Forecasting / InfraDev only.
_PEOPLE_GROUPINGS = {"customer", "owner", "architect"}


# Built fresh for each request, because what a viewer may see differs per viewer. The result is
# a bundle of dicts keyed by id so the demand code can look things up quickly.
def _network(viewer: Optional[Viewer] = None) -> demand.Network:
    """The network as this viewer may see it. For anyone without InfraDev NDA a confidential cable, its segments and its landings keep their
    place (their demand still counts, spec §32) but carry OPAQUE ids and shareable names: the cable's code name where set, else "NDA cable N",
    its legs "<name> · leg k", a landing "NDA landing" (forecast/redaction.py, decision D2). The views are computed over this network and
    over the deals cloaked the same way (`_services_cached`), so every key they return is opaque and round-trips."""
    nodes, segments, systems, capacity, sites = redaction.network_lists(viewer)
    return demand.Network(
        nodes={n.id: n for n in nodes},
        segments={s.id: s for s in segments},
        systems={s.id: s for s in systems},
        sites={s.id: s for s in sites},
        capacity={c.segment_id: c for c in capacity},
        builds=future_builds.by_segment(redaction.cloak_for(viewer).future_builds(load_future_builds())),
    )


# Lists come in the query string as "a,b,c". This turns one into a list and drops blanks.
def _split(v: Optional[str]) -> list[str]:
    return [x.strip() for x in (v or "").split(",") if x.strip()]


# One of these per request. It holds who is asking, which demand lines to keep (service
# type, lease or IRU, bands, the what-if lists) and the deal filters. FastAPI makes it through
# _filters() below. The rule that stops a seller slicing by other people is in __init__.
class Filters:
    """Query filters shared by every view: the demand-line filters (service
    type, lease/IRU, confidence bands, what-if) plus the SAME deal filters as
    the Deals tab (search text, segment, vertical, seller, architect, stage …),
    so a slice in Analytics is exactly a set of deals you can list."""

    def __init__(self, request: Request, include_won: bool, service_type: Optional[str], commercial: Optional[str],
                 bands: Optional[str], assume_sites: Optional[str], assume_cables: Optional[str], deal: search.Filters):
        self.viewer = viewer_from_request(request)
        # Anyone with a forecasting role may open the analytics. What differs is what they may slice
        # by (checked at the bottom of this method) and what the rows show.
        require_role(self.viewer, "sales", FORECASTING, INFRADEV)
        self.include_won = include_won
        self.service_types = set(_split(service_type))
        self.commercial = set(_split(commercial))
        # No bands asked for means all of them. Won and watchlist demand is still left out unless
        # include_won / include_watchlist is on, because demand.services() is what decides that.
        self.bands = set(_split(bands)) or set(demand.BANDS)
        # The what-if lists. assume_sites are Target Sites we pretend are now PoPs. assume_cables are
        # Prospective Cables we pretend we have bought (ALG-05, BR-12).
        self.assume_sites = _split(assume_sites)
        self.assume_cables = _split(assume_cables)
        self.deal = deal
        redaction.cloak_for(self.viewer).resolve_filters(deal)       # opaque NDA cable / landing ids → real ones, server-side
        # _filters() switches this on after the object is built. Off by default, because the watchlist
        # is upside we show only when asked, never in the firm numbers (BR-36).
        self.include_watchlist = False
        # Slicing by people, stage or free text would let a seller read other people's pipeline out of the totals ("how much is the lego deal
        # worth?"). So when a seller slices like that, the slice counts only THEIR OWN deals (see allowed_ids): the filter works and nothing about
        # anyone else's deals can be read from it. Forecasting and InfraDev NDA slice across every deal.

    @property
    # True when the person has narrowed to some set of deals. When it is False we skip the deal
    # search completely and use every deal.
    def sliced(self) -> bool:
        d = self.deal
        return bool(d.q or d.owner or d.architect or d.stage or d.commit or d.status or d.level or d.source or d.segment
                    or d.vertical or d.quarter or d.service or d.prob_min is not None or d.prob_max is not None
                    or d.nda is not None or d.linked is not None or d.in_forecast is not None or d.protected is not None
                    or d.lead_family or d.lead_type or d.evidence or d.watchlist is not None or d.stale is not None
                    or d.on_segment or d.on_system or d.customer or d.place or d.city_pair or d.country_pair or d.subregion_pair or d.pop or d.pop_route or d.pipe or d.enrich)

    def allowed_ids(self) -> Optional[set]:
        """Opportunity ids the deal filters keep, or None when not slicing.
        Visibility is NOT applied (aggregate charts cover every deal, spec §3);
        NDA detail is: an NDA deal never matches a restricted filter."""
        if not self.sliced:
            return None
        # The same search code the Deals page uses, so a slice here is exactly a list of deals there. A filter that names no person (a pair, a
        # cable, a place...) covers every deal, like the unsliced charts do. A search, owner, architect, stage, commit or customer filter would
        # let a seller measure someone else's pipeline, so for a viewer without a forecasting role it counts only the deals they may see (their own).
        d = self.deal
        names_people = bool(d.q or d.owner or d.architect or d.stage or d.commit or d.customer)
        res = search.run(load_projects(), self.viewer, self.deal, facets=False, ignore_visibility=self.viewer.sees_all or not names_people)
        return {p.id for p, _, _ in res["matched"]}

    # The demand lines for this request. The expensive build is cached (_services_cached). The
    # slice, service type, lease / IRU and band filters are applied after it on every request, so
    # changing one of them does not rebuild the demand.
    def services(self, net: demand.Network, *, assume: bool = True) -> list[demand.Service]:
        svcs = _services_cached(net, self, assume)
        ids = self.allowed_ids()
        return [s for s in svcs
                if (ids is None or s.opp.id in ids)
                and (not self.service_types or s.sol.service_type in self.service_types)
                and (not self.commercial or s.commercial in self.commercial)
                and s.band in self.bands]


# The price book this viewer may use, or None. ASV is shown only to Forecasting / InfraDev NDA (the price file is licensed), only when the
# Settings switch is on, and only once a price file has been uploaded. Returns the stored price documents as well, because their identity
# goes into the cache key below: a new upload is a new object, so the demand lines are rebuilt with the new prices.
def price_book_for(viewer: Viewer, settings) -> tuple[Optional[prices.PriceBook], list]:
    docs = load_forecast_docs(PRICE_TABLE, PriceData)
    if not (viewer.roles & {FORECASTING, INFRADEV}) or not settings.show_asv or not docs:
        return None, docs
    return prices.book_for(docs[0]), docs


# Built demand lines, kept in memory. One copy per process, not shared between workers.
_svc_cache: dict = {}


# How the key works. The data lists are keyed by id(), their object identity, not their
# contents. data_loader hands back the same list objects until something is written, and a write
# gives new ones, so any edit changes the key and the old entry is never used again. Careful: if
# anyone copies one of those lists before it gets here, the key changes every time and the cache
# never hits. The other parts of the key are things that change the answer without changing the
# data: the settings, whether the viewer sees NDA (the deals are cloaked differently), the
# redaction salt (opaque ids change with it), and the what-if and include flags.
def _services_cached(net: demand.Network, f: Filters, assume: bool) -> list[demand.Service]:
    """Demand services depend on the deals, the network, the settings and the
    what-if — not on the view — so the same inputs are computed once (a slider
    drag or a tab switch re-asks with identical inputs). Keyed on the identity
    of the cached data lists, so any write that replaces one invalidates it."""
    projects = load_projects()
    settings = get_settings()
    book, price_docs = price_book_for(f.viewer, settings)
    key = (id(projects), id(load_nodes()), id(load_segments()), id(load_capacity()), id(load_target_sites()), id(load_systems()),
           settings.model_dump_json(), f.viewer.sees_nda, redaction._salt(), f.include_won, f.include_watchlist, tuple(f.assume_sites) if assume else (), tuple(f.assume_cables) if assume else (),
           id(price_docs) if book is not None else None)
    hit = _svc_cache.get(key)
    if hit is not None and hit[0] is projects:
        return hit[1]
    # Deals are cloaked like the network: a viewer without InfraDev NDA gets opaque ids for NDA cables and landings in every route.
    svcs = demand.services(redaction.cloak_for(f.viewer).projects(projects), net, settings, include_won=f.include_won, include_watchlist=f.include_watchlist,
                           assume_sites=f.assume_sites if assume else (), assume_cables=f.assume_cables if assume else (), prices=book)
    # A crude size cap. Past 6 entries we throw the lot away rather than track what was used last.
    if len(_svc_cache) > 6:
        _svc_cache.clear()
    _svc_cache[key] = (projects, svcs)
    return svcs


# The FastAPI dependency that turns the query string into a Filters object. The parameters
# mirror search.Filters (the Deals page filters) one for one, plus the ones that act on demand
# lines. Two names differ: `close` here is the close quarter (search calls it `quarter`), and
# prob_min / prob_max are percentages from 0 to 100. The stale limit comes from the settings.
def _filters(
    request: Request, include_won: bool = False, service_type: Optional[str] = None, commercial: Optional[str] = None,
    bands: Optional[str] = None, assume_sites: Optional[str] = None, assume_cables: Optional[str] = None,
    q: str = Query("", max_length=300), owner: list[str] = Query([]), architect: list[str] = Query([]),
    stage: list[str] = Query([]), commit: list[str] = Query([]), status: list[str] = Query([]),
    level: list[str] = Query([]), source: list[str] = Query([]), segment: list[str] = Query([]),
    vertical: list[str] = Query([]), close: list[str] = Query([]), service: list[str] = Query([]),
    prob_min: Optional[float] = Query(None, ge=0, le=100), prob_max: Optional[float] = Query(None, ge=0, le=100),
    nda: Optional[bool] = None, linked: Optional[bool] = None, in_forecast: Optional[bool] = None,
    protected: Optional[bool] = None,
    lead_family: list[str] = Query([]), lead_type: list[str] = Query([]), evidence: list[str] = Query([]),
    watchlist: Optional[bool] = None, stale: Optional[bool] = None, include_watchlist: bool = False,
    on_segment: list[str] = Query([]), on_system: list[str] = Query([]),
    customer: list[str] = Query([]), place: list[str] = Query([]),
    city_pair: list[str] = Query([]), country_pair: list[str] = Query([]), subregion_pair: list[str] = Query([]), pop: list[str] = Query([]),
    pop_route: list[str] = Query([]), pipe: list[str] = Query([]), enrich: list[str] = Query([]),
) -> Filters:
    deal = search.Filters(q=q, owner=owner, architect=architect, stage=stage, commit=commit, status=status, level=level,
                          source=source, segment=segment, vertical=vertical, quarter=close, service=service,
                          prob_min=prob_min, prob_max=prob_max, nda=nda, linked=linked, in_forecast=in_forecast,
                          protected=protected, lead_family=lead_family, lead_type=lead_type, evidence=evidence,
                          watchlist=watchlist, stale=stale, stale_days=get_settings().stale_days,
                          on_segment=on_segment, on_system=on_system, customer=customer, place=place,
                          city_pair=city_pair, country_pair=country_pair, subregion_pair=subregion_pair, pop=pop, pop_route=pop_route, pipe=pipe, enrich=enrich)
    f = Filters(request, include_won, service_type, commercial, bands, assume_sites, assume_cables, deal)
    f.include_watchlist = include_watchlist
    return f


# Gives demand.records a way to name the group for the CRM-attribute groupings (customer,
# customer segment, vertical, seller, architect). It returns a function, called once per deal.
# Without InfraDev NDA, an NDA deal goes into one "NDA deals" group, so that customer names do not
# leak through group labels (BR-09). A blank value gets its own "not set" group, key "?".
def _attr_of(viewer: Viewer):
    """Group key and label of one opportunity for the CRM-attribute groupings.
    A deal under NDA falls in "NDA deals" unless the viewer is InfraDev NDA."""
    def get(kind: str, p):
        if p.nda and not viewer.sees_nda:
            return "nda", "NDA deals"
        raw = {"customer": p.customer, "customer_segment": p.segment, "vertical": p.vertical,
               "owner": p.owner, "architect": p.solution_architect}[kind]
        name = (raw or "").strip()
        blank = {"customer": "Customer not set", "customer_segment": "Segment not set", "vertical": "Vertical not set",
                 "owner": "No seller", "architect": "No architect"}[kind]
        return (name.lower(), name.title() if kind in ("owner", "architect") else name) if name else ("?", blank)
    return get


# Turns services into records for one grouping. Sales may not group by customer, seller or
# architect, because the group labels would be other people's names and accounts.
def _records(f: Filters, group_by: str, net: demand.Network, svcs) -> list:
    if group_by in _PEOPLE_GROUPINGS and not f.viewer.sees_all:
        raise HTTPException(status_code=403, detail="Demand by customer, seller or architect is for Forecasting Management and InfraDev NDA.")
    return demand.records(svcs, group_by, net, attr_of=_attr_of(f.viewer))


# Reshapes one group from demand.aggregate for the browser: new and cumulative go under
# `series`, and where a group is a place we add its lat / lng so the map can draw it.
def _public_group(g: dict, net: demand.Network, group_by: str) -> dict:
    out = {k: v for k, v in g.items() if k not in ("new", "cumulative")}
    out["series"] = {"new": g["new"], "cumulative": g["cumulative"]}
    # design_t is the design capacity of one fibre pair, in Tbps. The screen needs it to convert
    # between fibre pairs and Gbps for a system.
    if group_by == "system":
        out["design_t"] = net.system_design_t(g["key"])
    if group_by == "site" and g["key"].startswith("site:"):
        site = net.sites.get(g["key"][5:])
        if site:
            out["lat"], out["lng"] = site.lat, site.lng
            out["target_site"] = True
    elif group_by in ("site", "pop", "pop_route") and g["key"].startswith("pop:"):
        node = net.nodes.get(g["key"][4:])
        if node and node.lat is not None:       # a confidential landing is not placed for a viewer without InfraDev NDA
            out["lat"], out["lng"] = node.lat, node.lng
    return out


# ── Demand ───────────────────────────────────────────────────────────────────

# The main chart endpoint. Steps: work out the quarter window, build the network for this
# viewer, get the filtered demand lines, group them and rank the groups. The grand totals are
# worked out separately, see the note further down.
@router.get("/demand")
def demand_view(group_by: Grouping = "system", start: Optional[str] = Query(None, alias="from"),
                end: Optional[str] = Query(None, alias="to"), limit: int = Query(50, ge=1, le=2000),
                basis: Literal["route", "segment"] = "route", f: Filters = Depends(_filters)):
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    svcs = f.services(net)
    groups = demand.aggregate(_records(f, group_by, net, svcs), quarters)
    if group_by == "segment":
        demand.segment_extras(groups, net, quarters)
    # `basis` picks which figures rank the groups. route is RouteWise (the circuit counted once, what
    # we sell). segment is SegmentWise (every segment it uses, what we build). Never mixed (BR-65).
    lead = ("sw_eq_gbps", "sw_fp") if basis == "segment" else ("eq_gbps", "fp")     # which basis ranks the groups
    ranked = sorted(groups.values(), key=lambda g: (g["total"][lead[0]], g["total"][lead[1]]), reverse=True)
    # The overall totals are taken by grouping on "reason" and adding those up. Every service has
    # exactly one reason, so each is counted once. Adding up the groups on screen would be wrong: a
    # circuit shows in every system or segment it crosses, and anything cut off by `limit` would
    # be missing.
    totals = demand.aggregate(_records(f, "reason", net, svcs), quarters)
    overall = {m: sum(g["total"][m] for g in totals.values()) for m in demand.METRICS}
    overall_split = {k: {m: sum(g["segment_split"][k][m] for g in totals.values()) for m in demand.SEG_METRICS} for k in demand.SEG_KINDS}
    unrouted = totals["unrouted"]["total"] if "unrouted" in totals else None
    return {
        "group_by": group_by, "quarters": quarters, "bands": list(demand.BANDS), "currency": settings.currency,
        "band_thresholds": {"firm": settings.band_firm, "likely": settings.band_likely},
        "groups": [_public_group(g, net, group_by) for g in ranked[:limit]],
        "group_count": len(ranked), "overall": overall, "overall_split": overall_split,
        # demand with no route yet: it has RouteWise but cannot have SegmentWise until it is routed
        "unrouted": unrouted, "basis": basis,
        "deals": len({s.opp.id for s in svcs}),
        # How much of the book is counted at all (verified or auto_high) against what is left out, so
        # the screen can say what the numbers do not include (BR-18).
        "coverage": demand.coverage(load_projects(), include_won=f.include_won),
    }


# Same filters and quarter window as the main view. Each tier is built by forecast/pyramid.py.
@router.get("/demand/pyramid")
def demand_pyramid(metric: str = "eq_gbps", start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                   f: Filters = Depends(_filters)):
    """The Demand Pyramid in one metric: RouteWise (`eq_gbps`, `eq_fp`, `gbps`, `fp`) or SegmentWise (`sw_*`). Each tier is a list of
    blocks with a parent key and a value; the first three tiers add up to the total, the segment / backhaul tier overlaps (BR-89)."""
    if metric not in demand.METRICS:
        raise HTTPException(status_code=422, detail="Unknown metric")
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    return pyramid.build(f.services(net), net, quarters, metric)


# This view and the next only take the RouteWise metrics (no sw_*), and ask for a segment id.
@router.get("/demand/segment-use")
def demand_segment_use(segment_id: str, metric: str = "eq_gbps", start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                       f: Filters = Depends(_filters)):
    """How one segment is consumed (BR-93; `segment_id` — `segment` is already the CRM customer-segment deal filter): of the demand on it, how much is end to end (the segment's own pair), one end (onward from one of its
    ends) or through (transit), and the end-to-end city / country / sub-region pairs that consume it. Segment ids are the opaque ones a viewer sees."""
    if metric not in ("eq_gbps", "eq_fp", "gbps", "fp"):
        raise HTTPException(status_code=422, detail="Unknown metric")
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    out = segment_use.consumption(f.services(net), net, quarters, segment_id, metric)
    if out is None:
        raise HTTPException(status_code=404, detail="No such segment.")
    return out


@router.get("/demand/segment-supply")
def demand_segment_supply(segment_id: str, start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                          f: Filters = Depends(_filters)):
    """Capacity against demand over time for ONE segment (Future Build Capacity). Per quarter: the cumulative demand on the segment by band (Gbps,
    the same SegmentWise figure the map's Serviceability uses, never won or watchlist) and the supply: today's Free plus the sellable part of each
    scheduled build due by the end of that quarter. `runs_short_from` is the first quarter demand goes above supply, or null. The segment's builds
    (all of them, with whether each is scheduled or due) come back too. Gbps throughout; segment ids are the opaque ones a viewer sees."""
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    seg = net.segments.get(segment_id)
    if seg is None:
        raise HTTPException(status_code=404, detail="No such segment.")
    recs = [r for r in _records(f, "segment", net, f.services(net)) if r.key == segment_id]
    group = demand.aggregate(recs, quarters).get(segment_id)
    bands = ("firm", "likely", "speculative")
    by_band = {b: ([group["cumulative"]["eq_gbps"][b][i] for i in range(len(quarters))] if group else [0.0] * len(quarters)) for b in bands}
    cap = net.capacity.get(segment_id)
    blds = net.builds.get(segment_id, [])
    series = future_builds.supply_series(cap.available_capacity_t if cap else None, blds, quarters)
    supply = [{"quarter": x["quarter"], "free_gbps": x["free_t"] * 1000, "build_gbps": x["sellable_build_t"] * 1000, "reserved_build_gbps": x["reserved_build_t"] * 1000,
               "supply_gbps": x["supply_t"] * 1000} for x in series]
    demand_total = [sum(by_band[b][i] for b in bands) for i in range(len(quarters))]
    short = next((quarters[i] for i, d in enumerate(demand_total) if d > supply[i]["supply_gbps"] + 1e-9), None) if (cap is not None or blds) else None
    sy = net.systems.get(seg.system_id)
    return {"segment": {"id": segment_id, "name": seg.name, "system": sy.name if sy else seg.system_id}, "quarters": quarters, "now": demand.current_quarter(),
            "has_capacity": cap is not None, "demand": {**by_band, "total": demand_total}, "supply": supply, "runs_short_from": short,
            "builds": [{"id": b.id, "timeframe": b.timeframe, "quarter": future_builds.quarter_of(b.timeframe), "status": future_builds.status_of(b.timeframe),
                        "build_gbps": b.build_capacity_t * 1000, "reserved_gbps": b.reserved_capacity_t * 1000} for b in blds]}


@router.get("/demand/segment-affinity")
def demand_segment_affinity(segment_id: Optional[str] = None, metric: str = "eq_gbps", wet_only: bool = True, min_share: float = Query(0.1, ge=0, le=1),
                            limit: int = Query(40, ge=1, le=200), sort: Literal["shared", "tied"] = "shared",
                            start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                            f: Filters = Depends(_filters)):
    """Which segments are consumed together (BR-94): pairs of segments whose circuits overlap, with the demand they share, each one's share of
    the other, and why (the end-to-end pairs behind it). Plan such segments together: if one is not there the demand on the other is stranded.
    With no `segment_id` every pair in the network is ranked, by shared demand or (`sort=tied`) by how tightly tied the two are."""
    if metric not in ("eq_gbps", "eq_fp", "gbps", "fp"):
        raise HTTPException(status_code=422, detail="Unknown metric")
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    return segment_use.affinity(f.services(net), net, quarters, metric, wet_only, segment_id or None, min_share, limit, sort)


@router.get("/subregions")
def subregion_centres(request: Request):
    """Where each TeleGeography sub-region is — the middle of its nodes (longitudes on the map's Pacific-normalised axis) — for drawing a
    sub-region pair as a line between two places on the map. Nodes a viewer may not see are not placed."""
    viewer = viewer_from_request(request)
    require_role(viewer, "sales", FORECASTING, INFRADEV)
    acc: dict[str, list] = {}
    for n in _network(viewer).nodes.values():
        sub = subregions.subregion_of(getattr(n, "country", None))
        if sub == subregions.UNASSIGNED or getattr(n, "lat", None) is None or getattr(n, "lng", None) is None:
            continue
        e = acc.setdefault(sub, [0.0, 0.0, 0])
        e[0] += n.lat
        # Longitudes west of 30W are pushed round by 360 so the Americas sit east of Asia. That keeps
        # the Pacific in one piece, which matters when we average over a region that crosses the
        # date line. The map uses the same axis.
        e[1] += n.lng + 360 if n.lng < -30 else n.lng
        e[2] += 1
    return {"subregions": [{"name": k, "region": subregions.region_of(k), "lat": round(v[0] / v[2], 3), "lng": round(v[1] / v[2], 3), "nodes": v[2]}
                           for k, v in sorted(acc.items())]}


# Compares our new lit demand with the market's growth for each sub-region pair. The market
# numbers come from the licensed TeleGeography file, which is uploaded and never committed, so
# this returns 404 until someone has uploaded it. Sales cannot see it.
@router.get("/demand/market-share")
def demand_market_share(from_year: int = Query(..., ge=2006, le=2100), to_year: Optional[int] = Query(None, ge=2006, le=2100), f: Filters = Depends(_filters)):
    """Our share of the market's NEW GROWTH per sub-region pair over a period of years (BR-92): our new lit demand landing in those years
    (probability-weighted Gbps, the circuit once, across the bands and slice that are on, border-crossing circuits only) against the growth in
    TeleGeography's used Gbps over the same years (end of the last year less the end of the year before the first). Forecasting / InfraDev NDA."""
    if not f.viewer.sees_all:
        raise HTTPException(status_code=403, detail="The market comparison is for Forecasting Management and InfraDev NDA.")
    to_year = to_year or from_year
    if to_year < from_year or to_year - from_year > 14:
        raise HTTPException(status_code=422, detail="Choose a period of 1 to 15 years.")
    from .forecast_market import load_market
    md = load_market()
    if md is None:
        raise HTTPException(status_code=404, detail="No market data is loaded. Upload the TeleGeography file first.")
    # The window is the whole period asked for, up to 60 quarters (15 years). It ignores the
    # horizon setting.
    quarters = demand.window(f"{from_year}-Q1", f"{to_year}-Q4", 60)
    net = _network(f.viewer)
    ours, domestic, unassigned = market.our_demand(f.services(net), net, quarters)
    rows = market.share_rows(md, ours, from_year, to_year)
    # The headline share only counts pairs where the market grew AND we have new demand of our own.
    matched = [r for r in rows if r["market_growth_gbps"] and r["market_growth_gbps"] > 0 and r["ours_new_gbps"]]
    tg, to = sum(r["market_growth_gbps"] for r in matched), sum(r["ours_new_gbps"] for r in matched)
    return {"from_year": from_year, "to_year": to_year, "quarters": quarters, "rows": rows, "source": md.source, "unit": "Gbps", "uploaded_at": md.uploaded_at,
            "totals": {"market_growth_gbps": tg, "ours_new_gbps": to, "share": (to / tg) if tg else None, "pairs": len(matched)},
            "ours_total_new_gbps": sum(r["ours_new_gbps"] for r in rows), "domestic_left_out_gbps": domestic, "unassigned_countries": sorted(unassigned)}


# The Monte Carlo view (BR-90). The seed is built from the request, so the same slice always
# gives the same picture and the bars do not shift when you refresh.
@router.get("/demand/projection")
def demand_projection(group_by: Grouping = "reason", key: Optional[str] = None, metrics: str = "eq_gbps",
                      start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                      f: Filters = Depends(_filters)):
    """The Projection for one group (or, with no `key`, for everything in the slice): per quarter and per requested metric the mean
    (expected), median and the low / high percentiles of a Monte Carlo of deal win / lose and slip — both the new-each-quarter and
    the cumulative bars. Settings: projection_runs / _slip / _low / _high."""
    settings = get_settings()
    wanted = [m for m in _split(metrics) if m in demand.METRICS]
    if not wanted:
        raise HTTPException(status_code=422, detail="Unknown metric")
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    recs = _records(f, group_by, net, f.services(net))
    if key is not None:
        recs = [r for r in recs if r.key == key]
    out = projection.simulate(recs, quarters, wanted, runs=settings.projection_runs, slip=settings.projection_slip,
                              low=settings.projection_low, high=settings.projection_high, seed=f"{group_by}|{key}|{','.join(wanted)}")
    out["group_by"], out["key"] = group_by, key
    return out


# How a deal is named in a drill-down row or a price point (BR-09). Three cases. The viewer may
# not see the deal at all: "hidden", and the caller folds it into "others" so the quantity still
# counts. An NDA deal without the NDA role: an opaque id and a generic name built from the
# (already cloaked) route lines. Otherwise the real details.
def _deal_label(p, viewer: Viewer, lines: list[str]) -> dict:
    if not logic.can_view(p, viewer):
        return {"hidden": True}
    if p.nda and not viewer.sees_nda:
        return {"id": logic._opaque(p.id), "name": "NDA deal · " + "; ".join(lines[:2]), "nda": True, "redacted": True}
    return {"id": p.id, "name": p.name, "customer": p.customer, "nda": p.nda, "redacted": False,
            "status": p.status, "close_quarter": p.close_quarter, "owner": p.owner,
            "code": p.pre_opportunity_id or p.opportunity_id}


@router.get("/demand/drilldown")
def demand_drilldown(group_by: Grouping, key: str, quarter: str,
                     mode: Literal["cumulative", "new"] = "cumulative", metric: str = "eq_gbps",
                     limit: int = Query(10, ge=1, le=100), f: Filters = Depends(_filters)):
    if metric not in demand.METRICS:
        raise HTTPException(status_code=422, detail="Unknown metric")
    try:
        demand.q_index(quarter)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network(f.viewer)
    recs = _records(f, group_by, net, f.services(net))
    per = demand.contributors(recs, key, quarter, mode, f.bands)
    total = {m: sum(e["values"][m] for e in per.values()) for m in demand.METRICS}
    rows = sorted(per.values(), key=lambda e: e["values"][metric], reverse=True)
    # Deals that are over the limit, or hidden from this viewer, are added up into one "others"
    # line so the rows still add up to the total.
    shown, others = [], {"count": 0, "values": {m: 0.0 for m in demand.METRICS}}
    for e in rows:
        label = _deal_label(e["project"], f.viewer, e["lines"])
        if label.get("hidden") or len(shown) >= limit:
            others["count"] += 1
            for m in demand.METRICS:
                others["values"][m] += e["values"][m]
            continue
        shown.append({**label, "values": e["values"], "bands": sorted(e["bands"]), "quarters": sorted(e["quarters"]),
                      "lines": e["lines"]})
    label = next((r.label for r in recs if r.key == key), key)
    return {"group_by": group_by, "key": key, "label": label, "quarter": quarter, "mode": mode,
            "total": total, "contributors": shown, "others": others, "deals": len(per)}


# ── Unmet demand and what-if ─────────────────────────────────────────────────

# The two lists on the Unmet screen. Target Sites are places customers want but where we have
# no PoP (reason no_presence). Prospective Cables are cables we do not have rights on yet (reason
# not_on_system). Each row adds up the demand of the services that want it, in every metric, and
# counts the deals. Won demand and anything past the window is skipped.
def _unmet_rankings(svcs, net: demand.Network, quarters: list[str]) -> dict:
    last = demand.q_index(quarters[-1])
    sites: dict[str, dict] = {}
    cables: dict[str, dict] = {}
    nodes = [n for n in net.nodes.values() if n.lat is not None]      # a hidden landing is never "the nearest PoP"
    for s in svcs:
        if demand.q_index(s.quarter) > last or s.band == "won":
            continue
        # The service's whole demand. That is the right figure for a Target Site. For a cable we only
        # want the part that is ON that cable, which is worked out further down.
        whole = demand.service_record(s, net)
        vals = whole.values()
        for e in (s.a, s.z):
            if e is not None and e.target_site and s.reason == "no_presence":
                row = sites.get(e.target_site)
                if row is None:
                    site = net.sites.get(e.target_site)
                    row = sites[e.target_site] = {
                        "id": e.target_site, "label": e.label, "deals": set(), "values": {m: 0.0 for m in demand.METRICS},
                        "lat": site.lat if site else None, "lng": site.lng if site else None,
                        "city": site.city if site else None, "country": site.country if site else None,
                        "nearest_on_net": logic.nearest_on_net(nodes, site.lat, site.lng) if site else None}
                row["deals"].add(s.opp.id)
                for m, v in vals.items():
                    row["values"][m] += v
        if s.reason == "not_on_system":
            # target_cables holds segment ids. Turn them into system ids. A segment we do not
            # know keeps its own id, so it still gets a row instead of vanishing.
            systems = {net.segments[sid].system_id if sid in net.segments else sid for sid in s.target_cables}
            for sys_id in systems:
                sy = net.systems.get(sys_id)
                row = cables.setdefault(sys_id, {"id": sys_id, "label": sy.name if sy else sys_id, "deals": set(),
                                                 "segments": set(), "values": {m: 0.0 for m in demand.METRICS}})
                row["deals"].add(s.opp.id)
                row["segments"].update(x for x in s.target_cables
                                       if (net.segments[x].system_id if x in net.segments else x) == sys_id)
                # RouteWise is the circuits that want this cable; SegmentWise is what they need ON it
                on_cable = demand.Record("", "", s, s.design_t, tuple(sid for sid in demand.all_segments(s)
                                         if (net.segments[sid].system_id if sid in net.segments else sid) == sys_id), net)
                for m, v in on_cable.values().items():
                    row["values"][m] += v
    # Sets do not go to JSON. Turn the deal sets into counts and sort the segment ids.
    for row in [*sites.values(), *cables.values()]:
        row["deals"] = len(row["deals"])
    for row in cables.values():
        row["segments"] = sorted(row["segments"])
    # Biggest RouteWise Gbps first, fibre pairs break ties.
    rank = lambda rows: sorted(rows, key=lambda r: (r["values"]["eq_gbps"], r["values"]["fp"]), reverse=True)  # noqa: E731
    return {"target_sites": rank(sites.values()), "target_cables": rank(cables.values())}


# The Unmet screen: demand we cannot serve yet. Steps: split by reason, find segments that will
# run out of room, then add the two rankings. With a what-if on we also send the same by-reason
# totals without the assumptions, so the screen can show what the what-if changes.
@router.get("/unmet")
def unmet_view(start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
               f: Filters = Depends(_filters)):
    settings = get_settings()
    quarters = demand.window(start, end, settings.horizon_quarters)
    net = _network(f.viewer)
    svcs = f.services(net)
    by_reason = demand.aggregate(_records(f, "reason", net, svcs), quarters)
    seg = demand.aggregate(_records(f, "segment", net, svcs), quarters)
    demand.segment_extras(seg, net, quarters)
    # "Owned but full" (ALG-05): segments where the counted demand, as Gbps, goes above the free
    # capacity. excess_gbps is a list with one number per quarter. We keep a segment if it is above
    # zero in any quarter and note the first quarter it is.
    full = [{"segment_id": k, "label": g["label"], "system_id": g["system_id"], "free_gbps": g["free_gbps"],
             "excess_gbps": g["excess_gbps"], "max_excess_gbps": max(g["excess_gbps"]),
             "first_full": next((quarters[i] for i, x in enumerate(g["excess_gbps"]) if x > 0), None)}
            for k, g in seg.items() if max(g["excess_gbps"] or [0]) > 0]
    out = {
        "quarters": quarters, "bands": list(demand.BANDS),
        "by_reason": {k: {"total": g["total"], "series": {"new": g["new"], "cumulative": g["cumulative"]}, "deals": g["deals"]}
                      for k, g in by_reason.items()},
        **_unmet_rankings(svcs, net, quarters),
        "full_segments": sorted(full, key=lambda r: r["max_excess_gbps"], reverse=True),
        "assumed": {"sites": f.assume_sites, "cables": f.assume_cables},
    }
    if f.assume_sites or f.assume_cables:
        base = demand.aggregate(_records(f, "reason", net, f.services(net, assume=False)), quarters)
        out["baseline_by_reason"] = {k: {"total": g["total"]} for k, g in base.items()}
    return out


# ── Cable exposure: locked vs fungible (spec §33) ────────────────────────────

# The four cable types the exposure screen totals up. An Available cable is split by whether
# it is contracted or only leasable. Prospective and InfraDev NDA are not split.
_TYPE_KEYS = ("available_contracted", "available_leasable", "prospective", "nda")


# Turns cable_types.system_type's answer into one of the keys above.
def _type_key(kind: dict) -> str:
    return f"available_{kind['state']}" if kind["type"] == "available" else kind["type"]


@router.get("/cable-exposure")
def cable_exposure_view(start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
                        f: Filters = Depends(_filters)):
    """For each cable system the demand runs over: its type, and the exposed demand split into LOCKED (every option with demand uses
    it — if it is not built, or not ours, that demand has nowhere to go), FUNGIBLE (another option exists) and the two flagged
    variants — locked because only one option was modelled, and fungible but only onto a cable that is late. Every figure is in
    both bases (RouteWise and SegmentWise). A confidential cable shows by its code name (else "NDA cable N"); its id is the real one for InfraDev NDA
    and an opaque one for everyone else."""
    settings = get_settings()
    quarters = demand.window(start, end, settings.horizon_quarters)
    net = _network(f.viewer)
    # The cloaked network: for a viewer without InfraDev NDA a confidential cable already has its opaque id and its shareable name.
    # TERRESTRIAL is the catch-all system that land segments belong to. It is not a real cable, so
    # it never gets a row here.
    systems = [s for s in net.systems.values() if s.id != "TERRESTRIAL"]
    segments = list(net.segments.values())
    exposure = demand.cable_exposure(f.services(net), net, quarters[-1], {s.id for s in systems})
    rows = []
    by_type = {k: {"cables": 0, **{m: {x: 0.0 for x in demand.METRICS} for m in ("exposed", *demand.EXPOSURE_KINDS)}} for k in _TYPE_KEYS}
    for sy in systems:
        ex = exposure.get(sy.id)
        kind = cable_types.system_type(sy, segments)
        if ex is None:
            continue
        # For an NDA cable the viewer may not see, the name is already the cloaked one and the
        # ready-for-service details are blanked.
        hidden = sy.confidential and not f.viewer.sees_nda
        row = {
            "id": sy.id, "name": sy.name if hidden else cable_types.display_name(sy, f.viewer.sees_nda), "type": kind["type"], "state": kind["state"],
            "label": cable_types.label_of(kind), "mixed": kind["mixed"],
            "rfs_status": None if hidden else str(getattr(sy.rfs_status, "value", sy.rfs_status)), "rfs_quarter": None if hidden else sy.rfs_quarter,
            "deals": ex["deals"], "solutions": ex["solutions"],
            **{k: ex[k] for k in ("exposed", *demand.EXPOSURE_KINDS)},
            # At risk = locked demand plus locked_single. This is demand with nowhere else to go if the
            # cable is not built or is not ours.
            "at_risk": {m: ex["locked"][m] + ex["locked_single"][m] for m in demand.METRICS},
        }
        rows.append(row)
        agg = by_type[_type_key(kind)]
        agg["cables"] += 1
        for k in ("exposed", *demand.EXPOSURE_KINDS):
            for m in demand.METRICS:
                agg[k][m] += ex[k][m]
    rows.sort(key=lambda r: (r["exposed"]["eq_gbps"], r["exposed"]["eq_fp"]), reverse=True)
    return {"quarters": quarters, "cables": rows, "by_type": by_type, "type_labels": cable_types.TYPE_LABEL}


# ── Price curve (demand by customer target price) ────────────────────────────

# Price of one unit of demand for one service, and which metric that unit is in. The price is
# per circuit (BR-22). It is the win price once the deal is won, else the target price. A lit
# service is priced per Gbps. A fibre service per fibre pair, and for spectrum we divide by the
# fraction of a pair it is, to get the price of a whole pair. To show a fibre price per Gbps (or a
# lit price per pair) we convert with the design capacity of the fibre pair; design_t is Tbps, so
# x 1000 is Gbps. The "eq_" metrics are those converted ("equivalent") figures. No price, no
# bandwidth or no design capacity means no point.
def _unit_price(s: demand.Service, unit: str, design_t: Optional[float]) -> tuple[Optional[float], Optional[str]]:
    """Price per unit of demand for one service: (price, quantity metric)."""
    sol = s.sol
    price = sol.win_price if (s.opp.status == "won" and sol.win_price is not None) else sol.target_price
    if price is None:
        return None, None
    lit = sol.service_type == "lit"
    if lit and not sol.bandwidth_gbps:
        return None, None
    per_gbps = price / sol.bandwidth_gbps if lit else None
    per_fp = price / (1.0 if sol.service_type == "fibre" else (sol.spectrum_fraction or 1)) if not lit else None
    if unit == "gbps":
        if lit:
            return per_gbps, "gbps"
        return (per_fp / (design_t * 1000), "eq_gbps") if design_t else (None, None)
    if unit == "fp":
        if not lit:
            return per_fp, "fp"
        return (per_gbps * design_t * 1000, "eq_fp") if design_t else (None, None)
    return (per_gbps, "gbps") if lit else (per_fp, "fp")


# The free capacity on the route, drawn as the supply line against the demand curve. The units
# are the curve's: available_capacity_t is Tbps, so x 1000 is Gbps, and for fibre pairs we divide
# by the Gbps per pair.
def _supply(group_by: str, key: str, net: demand.Network, recs: list, unit: str, quarter: Optional[str] = None) -> Optional[float]:
    """Free capacity on the route, in the curve's unit: a segment's own; a
    system's tightest segment; for city / country pairs the best routed
    option's bottleneck (what we could actually carry end to end). With a
    `quarter` it is the capacity there will be by the end of it: today's Free
    plus the sellable part of every scheduled build due by then (Future Build
    Capacity); with none it is today's Free."""
    to_unit = lambda free_g, d: free_g if unit in ("gbps", "lit") else (free_g / (d * 1000) if d else None)  # noqa: E731
    if group_by == "segment":
        free = net.free_t_at(key, quarter)
        return to_unit(free * 1000, net.design_t(key)) if free is not None else None
    if group_by == "system":
        frees = [(net.free_t_at(sid, quarter) * 1000, net.design_t(sid)) for sid, seg in net.segments.items()
                 if seg.system_id == key and net.free_t_at(sid, quarter) is not None]
        if not frees:
            return None
        free, d = min(frees, key=lambda x: x[0])
        return to_unit(free, d)
    # City and country pairs have no single capacity, so we take the best option. Each option is
    # limited by its tightest segment, and we skip an option if any of its segments has no capacity
    # data, because the minimum would then be a guess.
    best = None
    for r in recs:
        path = next((segs for role, segs in r.svc.paths if role == "primary"), [])
        frees = [net.free_t_at(sid, quarter) * 1000 for sid, _, _ in path if net.free_t_at(sid, quarter) is not None]
        if path and len(frees) == len(path):
            val = to_unit(min(frees), r.design_t)
            if val is not None and (best is None or val > best):
                best = val
    return best


# Supply and demand view for one route. Steps: pick the services on the route, make one point
# per solution (price, weighted quantity), sort by price and add a running total.
@router.get("/price-curve")
def price_curve(group_by: Grouping = "city_pair", key: str = Query(...),
                quarter: Optional[str] = None, unit: Literal["gbps", "fp", "lit", "fibre"] = "gbps",
                basis: Literal["monthly", "one_off"] = "monthly", won: bool = True, f: Filters = Depends(_filters)):
    """Each priced service on one route as a point (unit price, weighted
    quantity); sorted by price, highest first, the running total is the
    demand curve: how much demand is willing to pay at least that price.
    unit gbps/fp converts with design capacity; lit/fibre keeps one kind."""
    # Won deals have real prices (win_price), so they are in by default here.
    f.include_won = won or f.include_won
    settings = get_settings()
    net = _network(f.viewer)
    recs = [r for r in _records(f, group_by, net, f.services(net)) if r.key == key]
    if quarter:
        qi = demand.q_index(quarter)
        recs = [r for r in recs if demand.q_index(r.svc.quarter) <= qi]
    points, unpriced, hidden, other_basis = [], {"count": 0, "eq_gbps": 0.0}, 0, 0
    # One point per solution: a solution's options are alternatives, so their
    # weighted quantities add up to the solution's demand on this route.
    by_solution: dict = {}
    for r in recs:
        by_solution.setdefault((r.svc.opp.id, r.svc.solution_id), {})[r.svc.option_id] = r
    for options in by_solution.values():
        rs = list(options.values())
        # All options of a solution share its price and service, so the first one stands for them.
        r = rs[0]
        if r.svc.price_basis != basis:
            # A solution priced the other way (an IRU is paid once, a lease monthly) is not on this curve. We count them so the screen can say so.
            if _unit_price(r.svc, "gbps", r.design_t)[0] is not None:
                other_basis += 1
            continue
        if unit in ("lit", "fibre") and (r.svc.sol.service_type == "lit") != (unit == "lit"):
            continue
        price, metric = _unit_price(r.svc, {"lit": "lit", "fibre": "fibre"}.get(unit, unit), r.design_t)
        vals = [x.values() for x in rs]
        if price is None:
            unpriced["count"] += 1
            unpriced["eq_gbps"] += sum(v["eq_gbps"] for v in vals)
            continue
        p = r.svc.opp
        if p.nda and not f.viewer.sees_nda:
            hidden += 1
            continue                   # an NDA deal's price is deal detail (BR-09)
        qty = sum(v[metric] for v in vals)
        label = (p.name if logic.can_view(p, f.viewer) else "Other deal")
        points.append({"price": price, "quantity": qty, "band": r.svc.band, "label": label,
                       "lines": r.svc.summary_text, "status": p.status,
                       "id": p.id if logic.can_view(p, f.viewer) else None})
    points.sort(key=lambda x: x["price"], reverse=True)
    # The running total from the highest price down is the demand curve: how much demand would pay
    # at least that price.
    running = 0.0
    for pt in points:
        running += pt["quantity"]
        pt["cumulative"] = running
    supply = _supply(group_by, key, net, recs, unit, quarter or None)
    label = recs[0].label if recs else key
    return {"group_by": group_by, "key": key, "label": label, "unit": unit, "basis": basis,
            "currency": settings.currency, "points": points, "unpriced": unpriced, "nda_hidden": hidden,
            "other_basis": other_basis, "supply": supply}


# ── Promotion (BR-12) ────────────────────────────────────────────────────────

class PromoteSiteIn(BaseModel):
    node_id: str = Field(min_length=1)


# Forecasting Management or InfraDev may promote a site. We do not delete the site. We only
# record which PoP it became, and demand then resolves to that PoP (BR-12, BR-24).
@router.post("/target-sites/{site_id}/promote")
def promote_target_site(site_id: str, body: PromoteSiteIn, request: Request):
    """We popped out: the Target Site becomes an existing PoP. Demand at the
    site now resolves to the PoP; the site record stays for history."""
    viewer = viewer_from_request(request)
    require_identity(viewer)
    if FORECASTING not in viewer.roles and INFRADEV not in viewer.roles:
        raise HTTPException(status_code=403, detail="Only Forecasting Management can promote a Target Site.")
    site = next((s for s in load_target_sites() if s.id == site_id and not s.deleted), None)
    if site is None:
        raise HTTPException(status_code=404, detail="Target Site not found")
    if body.node_id not in {n.id for n in load_nodes()}:
        raise HTTPException(status_code=422, detail=f"No PoP '{body.node_id}'. Create it in Reference Data first.")
    upsert_target_site(site.model_copy(update={"promoted_to_node_id": body.node_id}))
    _audit(viewer, "target_site", site_id, [("promoted_to_node_id", site.promoted_to_node_id, body.node_id)])
    return {**site.model_dump(), "promoted_to_node_id": body.node_id}


class PromoteCableIn(BaseModel):
    system_id: Optional[str] = None
    segment_ids: list[str] = []
    ownership: Literal["offnet_resell", "integrated_lit_lease", "iru", "consortium", "owned"] = "offnet_resell"


# Stricter than the site promotion: InfraDev on its own is not enough, it needs the Forecasting
# role. Only segments that are still Prospective (ownership target) are touched, matched by
# system id or by the segment ids given. `ownership` is the commercial tier they move to.
@router.post("/target-cables/promote")
def promote_target_cable(body: PromoteCableIn, request: Request):
    """Leasing terms agreed: the Prospective Cable's segments move to a commercial
    tier and join route search. Saved options keep their segment ids, so the
    demand history follows (BR-12)."""
    viewer = viewer_from_request(request)
    require_identity(viewer)
    if FORECASTING not in viewer.roles:
        raise HTTPException(status_code=403, detail="Only Forecasting Management can promote a Prospective Cable.")
    segs = [s for s in load_segments() if str(getattr(s.ownership, "value", s.ownership)) == "target"
            and ((body.system_id and s.system_id == body.system_id) or s.id in body.segment_ids)]
    if not segs:
        raise HTTPException(status_code=404, detail="No Prospective Cable segments matched.")
    for s in segs:
        upsert_segment(s.model_copy(update={"ownership": Ownership(body.ownership)}))
    _audit(viewer, "target_cable", body.system_id or ",".join(body.segment_ids),
           [("ownership", "target", body.ownership)])
    return {"promoted": [s.id for s in segs], "ownership": body.ownership}


# ── Audit ────────────────────────────────────────────────────────────────────

@router.get("/audit")
def audit_log(request: Request, entity_id: Optional[str] = None, limit: int = Query(100, ge=1, le=1000)):
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="The change log is for Forecasting Management and InfraDev NDA.")
    events = load_forecast_audit()
    if entity_id:
        # An id also matches what is under it, so asking for a deal brings its solutions and options.
        events = [e for e in events if e.entity_id == entity_id or e.entity_id.startswith(entity_id + "/")]
    # Audit entity ids start with the deal id ("abc123/sol-1/..."). Without the NDA role we drop
    # every row whose deal is an NDA deal.
    if not viewer.sees_nda:
        nda_ids = {p.id for p in load_projects() if p.nda}
        events = [e for e in events if e.entity_id.split("/")[0] not in nda_ids]
    return [e.model_dump() for e in sorted(events, key=lambda e: e.at, reverse=True)[:limit]]
