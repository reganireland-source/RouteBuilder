# ──────────────────────────────────────────────────────────────────
# forecast_network_value.py — Network Value (business-rules BR-101). Route prefix /api/forecast.
#
#   GET /forecast/network-value   the best way to consume the capacity we hold, against the demand we have: for each country pair what the Perfectly
#                                 Optimal and Demand Profile allocations sell, the gap, and for each segment what is used, stranded and the shadow price.
#
# Forecasting and InfraDev NDA only (it uses the licensed TeleGeography prices and market file). This file gathers the inputs and shapes the answer; the
# mathematics is in forecast/network_value.py. The inputs:
#   capacity   Free now plus the sellable part of every scheduled build due by the chosen quarter (Future Build Capacity), on-net segments only
#   value      the TeleGeography monthly price of a circuit of the reference size, as USD a year per Gbps, for each country pair
#   market     a share (a setting) of TeleGeography's used capacity for the pair's sub-region pair, at the chosen quarter's year: the Perfect case's limit
#   pipeline   the probability-weighted demand per country pair up to the chosen quarter, protected and unprotected apart, with the usual slice and bands
# The answer is kept in memory per set of inputs, because solving takes a second or two and the screen asks again for every toggle.
# ──────────────────────────────────────────────────────────────────
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query

from ..data_loader import (
    load_capacity, load_forecast_docs, load_future_builds, load_nodes, load_projects, load_segments, load_systems, load_target_sites,
)
from ..forecast import demand, local_loops, market, markets, network_value, places, prices, subregions
from ..models import MarketData, PriceData
from .forecast_analytics import Filters, _filters, _network
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])

_cache: dict = {}


# How much we like a node as the end of a circuit, best first. A PoP is best, then a landing station, then anything else on the network.
_END_RANK = {"primary_pop": 0, "secondary_pop": 1, "extension_pop": 2, "landing_station": 3}


def _end_nodes(net: demand.Network, in_graph: set) -> dict:
    """(market, country) -> the node a circuit ends at there. A country qualifies if on-net capacity reaches it: any node on the graph (the end of
    an on-net segment) counts, whatever its type or whether the site itself is flagged ours. Among the nodes of a market we prefer our own site, then
    a PoP over a landing station over anything else. Branching units are never an end. Hidden (confidential) nodes are left out."""
    best: dict = {}
    for n in net.nodes.values():
        if n.id not in in_graph or getattr(n, "confidential", False) or not (n.country or "").strip() or local_loops._type(n) == "branching_unit":
            continue
        # The market is found the way the rest of RouteForecaster finds a node's: the node's own market, else its city, else its NAME. A site with no
        # city filled in (many landing stations) is therefore still a place, not dropped.
        city = (n.city or "").strip()
        market = net.market_for(city, n.country, getattr(n, "lat", None), getattr(n, "lng", None)) if city else markets.market_of(n)
        key = (market, n.country.strip().upper())
        rank = (0 if local_loops.is_ours(n) else 1, _END_RANK.get(local_loops._type(n), 4), n.id)
        if key not in best or rank < best[key][0]:
            best[key] = (rank, n.id)
    return {k: v[1] for k, v in best.items()}


SUSPECT_TIMES = 25          # a pair whose price per Gbps is more than this many times the typical (median) pair is treated as a mistake in the price data


def _implausible_prices(value: dict, monthly: dict, ref: float) -> dict:
    """pair -> USD a year per Gbps for the pairs whose price is far out of line with the rest. Needs a handful of pairs to judge by."""
    if len(value) < 8:
        return {}
    ordered = sorted(value.values())
    median = ordered[len(ordered) // 2]
    return {p: v for p, v in value.items() if v > SUSPECT_TIMES * median}


def _missing_record_hint(net: demand.Network, no_record: list, countries: list) -> str:
    """When on-net segments touch a country but have no capacity record, say which cables: that is the usual reason an on-net cable seems not to count."""
    names = set()
    for seg in no_record:
        for nid in (seg.start_node_id, seg.end_node_id):
            n = net.nodes.get(nid)
            if n is not None and (n.country or "").strip().upper() in countries:
                sy = net.systems.get(seg.system_id)
                names.add(sy.name if sy else seg.system_id)
    return f" ({', '.join(sorted(names))} is on-net there but has no capacity record: add one in Ref data → Capacity)" if names else ""


def _unusable_ends(net: demand.Network, in_graph: set) -> list:
    """Sites on the on-net graph that can never be the end of a circuit because they have no country, or one that is not a 2-letter code (deals and
    prices use codes). A blank city is fine: the site is then known by its market or its name."""
    out = []
    for nid in sorted(in_graph):
        n = net.nodes.get(nid)
        if n is None or getattr(n, "confidential", False) or local_loops._type(n) == "branching_unit":
            continue
        if len((n.country or "").strip()) != 2:
            out.append(n.name or nid)
    return sorted(out)


def _pipeline(svcs: list, net: demand.Network, quarter: str) -> dict:
    """Weighted Gbps per country pair up to `quarter`, protected and unprotected apart. Circuits inside one country, or with an end we cannot place, are
    left out: a country pair needs two different countries."""
    qi = demand.q_index(quarter)
    out: dict = {}
    for s in svcs:
        a, z = (s.a.country if s.a else None), (s.z.country if s.z else None)
        if not a or not z or a == z or "?" in (a, z):
            continue
        try:
            if demand.q_index(s.quarter) > qi:
                continue
        except (ValueError, IndexError):
            continue
        g = demand.service_record(s, net).values()["eq_gbps"]
        if g <= 0:
            continue
        p = out.setdefault(network_value.pair_key(a.upper(), z.upper()), {"unprotected": 0.0, "protected": 0.0})
        p["protected" if s.sol.protected else "unprotected"] += g
    return out


def _market_caps(md: Optional[MarketData], share: float, year: int, region_pairs: set) -> tuple[Optional[dict], list]:
    """sub-region pair key -> Gbps the Perfect case may sell (a share of the market's used capacity at the end of `year`, or the nearest year before it).
    None when no market file is loaded at all. A sub-region pair the file does not have is left out of the dict; the Perfect case then limits those pairs to their pipeline."""
    if md is None or not md.rows:
        return None, ["No TeleGeography market file is loaded (Analytics → Market), so the Perfect case has no market limit: capacity goes to whichever pair pays most."]
    caps, missing = {}, []
    for r in md.rows:
        if r.network_type != "Total Used":
            continue
        years = sorted(int(y) for y in r.values if int(y) <= year)
        if years:
            caps[market._pair_key(r.sub1, r.sub2)[0]] = share * r.values[str(years[-1])]
    for g in sorted(region_pairs):
        if g not in caps:
            missing.append(g)
    notes = [f"{len(missing)} sub-region pairs have no market figure in the file, so the Perfect case counts only the pipeline we already see for them."] if missing else []
    return caps, notes


@router.get("/network-value")
def network_value_view(quarter: Optional[str] = Query(None, description="capacity and pipeline up to the end of this quarter, e.g. 2027-Q4"), f: Filters = Depends(_filters)):
    if not f.viewer.sees_all:
        raise HTTPException(status_code=403, detail="Network Value is for Forecasting Management and InfraDev NDA.")
    settings = get_settings()
    quarters = demand.window(None, None, settings.horizon_quarters)
    try:
        if quarter:
            demand.q_index(quarter)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=422, detail="Quarters look like 2027-Q3") from exc
    quarter = quarter or quarters[-1]
    price_docs = load_forecast_docs("forecast_price_data", PriceData)
    book = prices.book_for(price_docs[0]) if price_docs else None
    if book is None:
        return {"ready": False, "needs": "prices", "message": "Load the TeleGeography wavelength price file (Analytics → Market) first: it sets what a Gbps is worth on each country pair."}
    net = _network(f.viewer)
    svcs = f.services(net)
    md_docs = load_forecast_docs("forecast_market_data", MarketData)
    md = md_docs[0] if md_docs else None
    key = (id(load_capacity()), id(load_future_builds()), id(load_segments()), id(load_nodes()), id(load_systems()), id(load_projects()), id(load_target_sites()),
           id(price_docs), id(md_docs), settings.model_dump_json(), f.viewer.sees_nda, repr(f.deal), tuple(sorted(f.bands)), tuple(sorted(f.service_types or ())), tuple(sorted(f.commercial or ())),
           f.include_won, f.include_watchlist, tuple(f.assume_sites or ()), tuple(f.assume_cables or ()), quarter)
    hit = _cache.get(key)
    if hit is not None:
        return hit
    # 1. Capacity: on-net segments with a capacity figure.
    caps, no_record = {}, []
    for sid, seg in net.segments.items():
        if str(getattr(seg.ownership, "value", seg.ownership)) in network_value.ON_NET:
            free = net.free_t_at(sid, quarter)
            if free is not None:
                caps[sid] = free * 1000
            else:
                no_record.append(seg)                  # on-net, but no capacity record and no scheduled build: it can carry nothing until it has one
    in_graph = {n for s in net.segments.values() if s.id in caps for n in (s.start_node_id, s.end_node_id)}
    ends = _end_nodes(net, in_graph)
    notes_early = []
    bad = _unusable_ends(net, in_graph)
    if bad:
        notes_early.append(f"{len(bad)} on-net sites cannot be circuit ends because their country is blank or not a 2-letter code: {', '.join(bad[:8])}{' …' if len(bad) > 8 else ''}. Fix them in Ref data → Nodes.")
    if no_record:
        names = sorted({(net.systems.get(s.system_id).name if net.systems.get(s.system_id) else s.system_id) for s in no_record})
        notes_early.append(f"{len(no_record)} on-net segments have no capacity record, so they carry nothing: {', '.join(names[:8])}{' …' if len(names) > 8 else ''}. Add them in Ref data → Capacity.")
    # 2. Value: USD a year per Gbps for every country pair we have a market at both ends of and a price for.
    ref = settings.nv_reference_gbps
    countries = sorted({c for _m, c in ends})
    value, region_of, estimated, monthly = {}, {}, {}, {}
    for i, a in enumerate(countries):
        for b in countries[i + 1:]:
            q = book.quote(a, b, ref)
            if q is not None and q.monthly > 0:
                p = network_value.pair_key(a, b)
                value[p] = 12.0 * q.monthly / ref
                monthly[p] = q.monthly
                estimated[p] = q.estimated            # a region-pair average (or an older / scaled price) rather than this pair's own latest quote
                region_of[p] = market._pair_key(subregions.subregion_of(a), subregions.subregion_of(b))[0]
    suspect = _implausible_prices(value, monthly, ref)
    for p in suspect:
        value.pop(p), region_of.pop(p, None)               # a price that cannot be right is left out, not sold at, and listed on the screen
    pipeline = _pipeline(svcs, net, quarter)
    year = int(quarter.split("-Q")[0])
    caps_market, notes = _market_caps(md, settings.nv_market_share, year, set(region_of.values()))
    notes = notes_early + notes
    inp = network_value.Inputs(segments=list(net.segments.values()), caps_gbps=caps, ends=ends, value_per_gbps=value, region_of=region_of, market_caps=caps_market,
                               pipeline=pipeline, protection_multiplier=settings.nv_protection_multiplier, routes_per_pair=settings.nv_routes_per_pair,
                               max_detour=settings.nv_max_detour, coords={nid: (net.nodes[nid].lat, net.nodes[nid].lng) for nid in set(ends.values()) if nid in net.nodes},
                               max_circuity=settings.nv_max_circuity)
    out = network_value.analyse(inp)
    # 3. Names for the screen.
    for p in out["pairs"]:
        a, b = p["pair"].split("|")
        p["label"] = f"{places.country_name(a)} ↔ {places.country_name(b)}"
        p["price_estimated"] = estimated.get(p["pair"], False)
        p["price_monthly"] = monthly.get(p["pair"])           # what the price file says one circuit of the reference size costs a month
        p["market_cap_gbps"] = (caps_market or {}).get(p["region_pair"]) if caps_market is not None else None
    # The routes behind each pair: name every segment and cable, and the two ends, so the screen can show where the circuits would run.
    def seg_info(sid: str) -> dict:
        seg = net.segments.get(sid)
        sy = net.systems.get(seg.system_id) if seg else None
        return {"id": sid, "name": seg.name if seg else sid, "system": sy.name if sy else (seg.system_id if seg else ""),
                "kind": str(getattr(seg.type, "value", seg.type)) if seg else None}

    def node_label(nid: str) -> str:
        n = net.nodes.get(nid)
        return places.node_label(nid, n.name) if n else nid

    for p in out["pairs"]:
        for case in ("perfect", "demand"):
            for r in p[case]["routes"][:12]:
                r["segments"] = [seg_info(x) for x in r.pop("segs")]
                r["protect_segments"] = [seg_info(x) for x in r["protect_segs"]] if r["protect_segs"] else None
                r.pop("protect_segs", None)
                wet = [x["system"] for x in r["segments"] + (r["protect_segments"] or []) if x["kind"] == "wet" and x["system"]]
                r["systems"] = list(dict.fromkeys(wet))                        # the cables used, in order, each once
                r["a_label"], r["z_label"] = node_label(r.pop("a_node")), node_label(r.pop("z_node"))
            del p[case]["routes"][12:]
    for sg in out["segments"]:
        seg = net.segments.get(sg["id"])
        sy = net.systems.get(seg.system_id) if seg else None
        sg["name"] = seg.name if seg else sg["id"]
        sg["system"] = sy.name if sy else (seg.system_id if seg else "")
        sg["system_id"] = seg.system_id if seg else None
        sg["kind"] = str(getattr(seg.type, "value", seg.type)) if seg else None
    # Why each left-out pair is left out: no on-net capacity reaches a country (it cannot be carried at all), or the price file has no price for the pair.
    have = set(countries)
    for u in out["pipeline_unpriced"]:
        a, b = u["pair"].split("|")
        u["label"] = f"{places.country_name(a)} ↔ {places.country_name(b)}"
        absent = [c for c in (a, b) if c not in have]
        u["reason"] = f"No on-net capacity reaches {' or '.join(places.country_name(c) for c in absent)}{_missing_record_hint(net, no_record, absent)}" if absent else "No price for this pair or for its region pair in the price file"
    out["suspect_prices"] = [{"pair": p, "label": f"{places.country_name(p.split('|')[0])} ↔ {places.country_name(p.split('|')[1])}", "value_per_gbps": suspect[p],
                              "price_monthly": monthly[p], "estimated": estimated.get(p, False), "pipeline_gbps": sum(pipeline.get(p, {}).values())} for p in sorted(suspect, key=lambda k: -suspect[k])]
    if suspect:
        notes.append(f"{len(suspect)} country pair prices look wrong (more than {SUSPECT_TIMES}x the typical pair), so they are left out: "
                     + ", ".join(f"{s['label']} at {s['price_monthly']:,.0f} a month for {ref:g}G" for s in out["suspect_prices"][:4]) + ". Check the price file.")
    if out["pipeline_unpriced_gbps"] > 0:
        notes.append(f"{round(out['pipeline_unpriced_gbps'])} Gbps of weighted pipeline is between country pairs we cannot price or carry (no TeleGeography price, or no on-net capacity reaching an end), so it is left out.")
    out.update({"ready": True, "quarter": quarter, "notes": notes, "currency": "USD",
                "params": {"market_share": settings.nv_market_share, "reference_gbps": ref, "protection_multiplier": settings.nv_protection_multiplier,
                           "routes_per_pair": settings.nv_routes_per_pair, "max_detour": settings.nv_max_detour, "max_circuity": settings.nv_max_circuity, "market_loaded": caps_market is not None}})
    if len(_cache) > 6:
        _cache.clear()
    _cache[key] = out
    return out
