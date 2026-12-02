# ─────────────────────────────────────────────────────────────────────────────
# forecast_analytics.py — Demand Forecasting Phase 3: views of the forecast
# (spec §6, ALG-02, ALG-05) plus Target Site / Target Cable promotion (BR-12).
#
# Route prefix: /api/forecast.
#
#   GET  /forecast/demand              grouped time series (system, segment,
#                                      city_pair, country_pair, site, reason,
#                                      customer) in every unit, both modes
#   GET  /forecast/demand/drilldown    top contributing opportunities
#   GET  /forecast/unmet               unmet demand by reason, Target Site and
#                                      Target Cable rankings, full segments;
#                                      what-if via assume_sites/assume_cables
#   GET  /forecast/price-curve         demand by customer target price for one
#                                      route (supply/demand view)
#   POST /forecast/target-sites/{id}/promote      site → existing PoP
#   POST /forecast/target-cables/promote          Target Cable → commercial tier
#   GET  /forecast/audit?entity_id=               change history (BR-15)
#
# Totals include NDA quantities for everyone (BR-09). Anything naming a deal
# (drill-down rows, price points, customer groups) is redacted on the server
# for viewers who may not see that deal.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..data_loader import (
    load_forecast_docs, load_capacity, load_forecast_audit, load_nodes, load_projects, load_segments, load_systems,
    load_target_sites, upsert_segment, upsert_target_site,
)
from ..forecast import crm_import, demand, logic, wizard
from ..forecast.access import FORECASTING, INFRADEV, Viewer, require_identity, require_role, viewer_from_request
from ..models import AliasRule, ForecastSolution, Ownership
from .forecast import _audit
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])

Grouping = Literal["system", "segment", "city_pair", "country_pair", "site", "reason", "customer"]


def _network() -> demand.Network:
    return demand.Network(
        nodes={n.id: n for n in load_nodes()},
        segments={s.id: s for s in load_segments()},
        systems={s.id: s for s in load_systems()},
        sites={s.id: s for s in load_target_sites()},
        capacity={c.segment_id: c for c in load_capacity()},
    )


def _split(v: Optional[str]) -> list[str]:
    return [x.strip() for x in (v or "").split(",") if x.strip()]


class Filters:
    """Query filters shared by every view."""

    def __init__(self, request: Request, include_won: bool, service_type: Optional[str], commercial: Optional[str],
                 source: Optional[str], bands: Optional[str], assume_sites: Optional[str], assume_cables: Optional[str]):
        self.viewer = viewer_from_request(request)
        require_role(self.viewer, "sales", FORECASTING, INFRADEV)
        self.include_won = include_won
        self.service_types = set(_split(service_type))
        self.commercial = set(_split(commercial))
        self.sources = set(_split(source))
        self.bands = set(_split(bands)) or set(demand.BANDS)
        self.assume_sites = _split(assume_sites)
        self.assume_cables = _split(assume_cables)

    def services(self, net: demand.Network, *, assume: bool = True) -> list[demand.Service]:
        svcs = demand.services(load_projects(), net, get_settings(), include_won=self.include_won,
                               assume_sites=self.assume_sites if assume else (),
                               assume_cables=self.assume_cables if assume else (),
                               provisional=_provisional(net))
        return [s for s in svcs
                if (not self.service_types or s.sol.service_type in self.service_types)
                and (not self.commercial or s.sol.commercial in self.commercial)
                and (not self.sources or s.opp.source in self.sources)
                and s.band in self.bands]


def _provisional(net: demand.Network):
    """Solutions the Enrichment Wizard reads from an unenriched deal's CRM
    text, used only where both end points are recognised (BR-16)."""
    gaz = wizard.Gazetteer(list(net.nodes.values()), list(net.sites.values()), list(net.systems.values()),
                           load_forecast_docs("forecast_alias_rules", AliasRule))

    def guess(p) -> list[ForecastSolution]:
        out = []
        for i, prop in enumerate(wizard.propose(p, gaz, crm_import.parse_quarter)):
            if not (prop["a_end"]["endpoint"] and prop["z_end"]["endpoint"]):
                continue
            try:
                out.append(ForecastSolution(
                    solution_id=f"prov-{i}", name=prop["name"], a_end=prop["a_end"]["endpoint"],
                    z_end=prop["z_end"]["endpoint"], service_type=prop["service_type"],
                    bandwidth_gbps=prop["bandwidth_gbps"], spectrum_fraction=prop["spectrum_fraction"],
                    quantity=prop["quantity"], protected=prop["protected"], commercial=prop["commercial"],
                    rfs_quarter=prop["rfs_quarter"]))
            except ValueError:
                continue
        return out
    return guess


def _filters(request: Request, include_won: bool = False, service_type: Optional[str] = None,
             commercial: Optional[str] = None, source: Optional[str] = None, bands: Optional[str] = None,
             assume_sites: Optional[str] = None, assume_cables: Optional[str] = None) -> Filters:
    return Filters(request, include_won, service_type, commercial, source, bands, assume_sites, assume_cables)


def _customer_of(viewer: Viewer):
    def label(p):
        if p.nda and not viewer.sees_nda:
            return "nda", "NDA deals"
        name = (p.customer or "").strip()
        return (name.lower(), name) if name else ("?", "Customer not set")
    return label


def _records(f: Filters, group_by: str, net: demand.Network, svcs) -> list:
    if group_by == "customer" and not f.viewer.sees_all:
        raise HTTPException(status_code=403, detail="Demand by customer is for Forecasting Management and InfraDev NDA.")
    return demand.records(svcs, group_by, net, customer_of=_customer_of(f.viewer))


def _public_group(g: dict, net: demand.Network, group_by: str) -> dict:
    out = {k: v for k, v in g.items() if k not in ("new", "cumulative")}
    out["series"] = {"new": g["new"], "cumulative": g["cumulative"]}
    if group_by == "site" and g["key"].startswith("site:"):
        site = net.sites.get(g["key"][5:])
        if site:
            out["lat"], out["lng"] = site.lat, site.lng
            out["target_site"] = True
    elif group_by == "site" and g["key"].startswith("pop:"):
        node = net.nodes.get(g["key"][4:])
        if node:
            out["lat"], out["lng"] = node.lat, node.lng
    return out


# ── Demand ───────────────────────────────────────────────────────────────────

@router.get("/demand")
def demand_view(request: Request, group_by: Grouping = "system", start: Optional[str] = Query(None, alias="from"),
                end: Optional[str] = Query(None, alias="to"), limit: int = Query(50, ge=1, le=2000),
                include_won: bool = False, service_type: Optional[str] = None, commercial: Optional[str] = None,
                source: Optional[str] = None, bands: Optional[str] = None,
                assume_sites: Optional[str] = None, assume_cables: Optional[str] = None):
    f = _filters(request, include_won, service_type, commercial, source, bands, assume_sites, assume_cables)
    settings = get_settings()
    try:
        quarters = demand.window(start, end, settings.horizon_quarters)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network()
    svcs = f.services(net)
    groups = demand.aggregate(_records(f, group_by, net, svcs), quarters)
    if group_by == "segment":
        demand.segment_extras(groups, net)
    ranked = sorted(groups.values(), key=lambda g: (g["total"]["eq_gbps"], g["total"]["fp"]), reverse=True)
    totals = demand.aggregate(_records(f, "reason", net, svcs), quarters)
    overall = {m: sum(g["total"][m] for g in totals.values()) for m in demand.METRICS}
    return {
        "group_by": group_by, "quarters": quarters, "bands": list(demand.BANDS), "currency": settings.currency,
        "band_thresholds": {"firm": settings.band_firm, "likely": settings.band_likely},
        "groups": [_public_group(g, net, group_by) for g in ranked[:limit]],
        "group_count": len(ranked), "overall": overall,
        "deals": len({s.opp.id for s in svcs}),
    }


def _deal_label(p, viewer: Viewer, lines: list[str]) -> dict:
    if not logic.can_view(p, viewer):
        return {"hidden": True}
    if p.nda and not viewer.sees_nda:
        return {"id": logic._opaque(p.id), "name": "NDA deal · " + "; ".join(lines[:2]), "nda": True, "redacted": True}
    return {"id": p.id, "name": p.name, "customer": p.customer, "nda": p.nda, "redacted": False,
            "status": p.status, "close_quarter": p.close_quarter, "owner": p.owner,
            "code": p.pre_opportunity_id or p.opportunity_id}


@router.get("/demand/drilldown")
def demand_drilldown(request: Request, group_by: Grouping, key: str, quarter: str,
                     mode: Literal["cumulative", "new"] = "cumulative", metric: str = "eq_gbps",
                     limit: int = Query(10, ge=1, le=100), include_won: bool = False,
                     service_type: Optional[str] = None, commercial: Optional[str] = None,
                     source: Optional[str] = None, bands: Optional[str] = None,
                     assume_sites: Optional[str] = None, assume_cables: Optional[str] = None):
    f = _filters(request, include_won, service_type, commercial, source, bands, assume_sites, assume_cables)
    if metric not in demand.METRICS:
        raise HTTPException(status_code=422, detail="Unknown metric")
    try:
        demand.q_index(quarter)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    net = _network()
    recs = _records(f, group_by, net, f.services(net))
    per = demand.contributors(recs, key, quarter, mode, f.bands)
    total = {m: sum(e["values"][m] for e in per.values()) for m in demand.METRICS}
    rows = sorted(per.values(), key=lambda e: e["values"][metric], reverse=True)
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

def _unmet_rankings(svcs, net: demand.Network, quarters: list[str]) -> dict:
    last = demand.q_index(quarters[-1])
    sites: dict[str, dict] = {}
    cables: dict[str, dict] = {}
    nodes = list(net.nodes.values())
    for s in svcs:
        if demand.q_index(s.quarter) > last or s.band == "won":
            continue
        vals = demand.Record("", "", s, s.design_t).values()
        for e in (s.a, s.z):
            if e is not None and e.target_site and s.reason == "no_presence":
                site = net.sites.get(e.target_site)
                row = sites.setdefault(e.target_site, {
                    "id": e.target_site, "label": e.label, "deals": set(), "values": {m: 0.0 for m in demand.METRICS},
                    "lat": site.lat if site else None, "lng": site.lng if site else None,
                    "city": site.city if site else None, "country": site.country if site else None,
                    "nearest_on_net": logic.nearest_on_net(nodes, site.lat, site.lng) if site else None})
                row["deals"].add(s.opp.id)
                for m, v in vals.items():
                    row["values"][m] += v
        if s.reason == "not_on_system":
            systems = {net.segments[sid].system_id if sid in net.segments else sid for sid in s.target_cables}
            for sys_id in systems:
                sy = net.systems.get(sys_id)
                row = cables.setdefault(sys_id, {"id": sys_id, "label": sy.name if sy else sys_id, "deals": set(),
                                                 "segments": set(), "values": {m: 0.0 for m in demand.METRICS}})
                row["deals"].add(s.opp.id)
                row["segments"].update(x for x in s.target_cables
                                       if (net.segments[x].system_id if x in net.segments else x) == sys_id)
                for m, v in vals.items():
                    row["values"][m] += v
    for row in [*sites.values(), *cables.values()]:
        row["deals"] = len(row["deals"])
    for row in cables.values():
        row["segments"] = sorted(row["segments"])
    rank = lambda rows: sorted(rows, key=lambda r: (r["values"]["eq_gbps"], r["values"]["fp"]), reverse=True)  # noqa: E731
    return {"target_sites": rank(sites.values()), "target_cables": rank(cables.values())}


@router.get("/unmet")
def unmet_view(request: Request, start: Optional[str] = Query(None, alias="from"), end: Optional[str] = Query(None, alias="to"),
               include_won: bool = False, service_type: Optional[str] = None, commercial: Optional[str] = None,
               source: Optional[str] = None, bands: Optional[str] = None,
               assume_sites: Optional[str] = None, assume_cables: Optional[str] = None):
    f = _filters(request, include_won, service_type, commercial, source, bands, assume_sites, assume_cables)
    settings = get_settings()
    quarters = demand.window(start, end, settings.horizon_quarters)
    net = _network()
    svcs = f.services(net)
    by_reason = demand.aggregate(_records(f, "reason", net, svcs), quarters)
    seg = demand.aggregate(_records(f, "segment", net, svcs), quarters)
    demand.segment_extras(seg, net)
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


# ── Price curve (demand by customer target price) ────────────────────────────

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


@router.get("/price-curve")
def price_curve(request: Request, group_by: Grouping = "city_pair", key: str = Query(...),
                quarter: Optional[str] = None, unit: Literal["gbps", "fp", "lit", "fibre"] = "gbps",
                basis: Literal["monthly", "one_off"] = "monthly", include_won: bool = True,
                service_type: Optional[str] = None, commercial: Optional[str] = None, source: Optional[str] = None,
                bands: Optional[str] = None):
    """Each priced service on one route as a point (unit price, weighted
    quantity); sorted by price, highest first, the running total is the
    demand curve: how much demand is willing to pay at least that price.
    unit gbps/fp converts with design capacity; lit/fibre keeps one kind."""
    f = _filters(request, include_won, service_type, commercial, source, bands)
    settings = get_settings()
    net = _network()
    recs = [r for r in _records(f, group_by, net, f.services(net)) if r.key == key]
    if quarter:
        qi = demand.q_index(quarter)
        recs = [r for r in recs if demand.q_index(r.svc.quarter) <= qi]
    points, unpriced, hidden = [], {"count": 0, "eq_gbps": 0.0}, 0
    seen: set = set()
    for r in recs:
        sid = (r.svc.opp.id, r.svc.solution_id, r.svc.option_id)
        if sid in seen:
            continue                   # a service on several segments of this group counts once
        seen.add(sid)
        if r.svc.sol.price_basis != basis:
            continue
        if unit in ("lit", "fibre") and (r.svc.sol.service_type == "lit") != (unit == "lit"):
            continue
        price, metric = _unit_price(r.svc, {"lit": "lit", "fibre": "fibre"}.get(unit, unit), r.design_t)
        vals = r.values()
        if price is None:
            unpriced["count"] += 1
            unpriced["eq_gbps"] += vals["eq_gbps"]
            continue
        p = r.svc.opp
        if p.nda and not f.viewer.sees_nda:
            hidden += 1
            continue                   # an NDA deal's price is deal detail (BR-09)
        qty = vals[metric]
        label = (p.name if logic.can_view(p, f.viewer) else "Other deal")
        points.append({"price": price, "quantity": qty, "band": r.svc.band, "label": label,
                       "lines": r.svc.summary_text, "status": p.status,
                       "id": p.id if logic.can_view(p, f.viewer) else None})
    points.sort(key=lambda x: x["price"], reverse=True)
    running = 0.0
    for pt in points:
        running += pt["quantity"]
        pt["cumulative"] = running
    supply = None
    if group_by == "segment":
        cap = net.capacity.get(key)
        d = net.design_t(key)
        if cap:
            free = cap.available_capacity_t * 1000
            supply = free if unit in ("gbps", "lit") else (free / (d * 1000) if d else None)
    elif group_by == "system":
        frees = [(net.capacity[sid].available_capacity_t * 1000, net.design_t(sid))
                 for sid, seg in net.segments.items() if seg.system_id == key and sid in net.capacity]
        if frees:
            free, d = min(frees, key=lambda x: x[0])
            supply = free if unit in ("gbps", "lit") else (free / (d * 1000) if d else None)
    label = recs[0].label if recs else key
    return {"group_by": group_by, "key": key, "label": label, "unit": unit, "basis": basis,
            "currency": settings.currency, "points": points, "unpriced": unpriced, "nda_hidden": hidden,
            "supply": supply}


# ── Promotion (BR-12) ────────────────────────────────────────────────────────

class PromoteSiteIn(BaseModel):
    node_id: str = Field(min_length=1)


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


@router.post("/target-cables/promote")
def promote_target_cable(body: PromoteCableIn, request: Request):
    """Leasing terms agreed: the Target Cable's segments move to a commercial
    tier and join route search. Saved options keep their segment ids, so the
    demand history follows (BR-12)."""
    viewer = viewer_from_request(request)
    require_identity(viewer)
    if FORECASTING not in viewer.roles:
        raise HTTPException(status_code=403, detail="Only Forecasting Management can promote a Target Cable.")
    segs = [s for s in load_segments() if str(getattr(s.ownership, "value", s.ownership)) == "target"
            and ((body.system_id and s.system_id == body.system_id) or s.id in body.segment_ids)]
    if not segs:
        raise HTTPException(status_code=404, detail="No Target Cable segments matched.")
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
        events = [e for e in events if e.entity_id == entity_id or e.entity_id.startswith(entity_id + "/")]
    if not viewer.sees_nda:
        nda_ids = {p.id for p in load_projects() if p.nda}
        events = [e for e in events if e.entity_id.split("/")[0] not in nda_ids]
    return [e.model_dump() for e in sorted(events, key=lambda e: e.at, reverse=True)[:limit]]
