# ──────────────────────────────────────────────────────────────────
# forecast/network_value.py — NETWORK VALUE: what is the best way to consume the capacity we hold, and how far is the demand we actually have from it?
#
# The idea. Capacity lives on SEGMENTS, but customers buy end-to-end CIRCUITS between two countries. A circuit uses a slice of EVERY segment on its
# route, so capacity used by Route A cannot be used by Route B. Selling the same Gbps on one route instead of another changes how much is left on the
# shared segments, which is why this is an allocation problem and not a sum. We solve it as a linear programme (scipy / HiGHS):
#
#     choose Gbps x(option) >= 0 for every route option                      (an option is one route, or a protected pair of two diverse routes)
#     to MAXIMISE  sum of  value per Gbps of the option's country pair  x  x(option)
#     so that      on every segment, Gbps allocated through it  <=  the capacity there is on it
#     and          a limit on how much of each country pair can be sold      (the limit is what makes the two cases differ)
#
#   PERFECTLY OPTIMAL   the limit is the market: a share of TeleGeography's used capacity for the pair's sub-region pair. Shows the best the network
#                       could earn if demand were there, and which country pairs it would sell to.
#   DEMAND PROFILE      the limit is the probability-weighted pipeline for the country pair (protected and unprotected counted apart). Shows the best
#                       the network can earn from the demand we actually have. The solver picks the routes, so it may move a circuit to free a segment.
#   Comparing the two by country pair shows where to drive more demand (the gap).
#
# Value. A Gbps on a country pair is worth the TeleGeography monthly price of a circuit of a reference size (default 100G) divided by that size, times 12
# (USD a year). A protected circuit takes capacity on TWO diverse routes and is worth `protection_multiplier` times as much (default 1.4, a setting), so the
# maths will usually favour unprotected circuits. All capacity is treated as costing the same: we have no cost data yet.
#
# Which routes. Only ON-NET segments (owned, consortium, IRU) carry capacity here; leases are bought back to back and are left out. A circuit must run
# between two DIFFERENT countries, along a SIMPLE path (no segment or node twice, so no loops), and no more than `max_detour` times as long as the
# shortest route between the same two markets. Ends are each market's primary site (a PoP, else a landing station). So there is no SG-SG, no circle and no
# silly detour. A protected option needs two routes with no segment and no intermediate node in common.
#
# Stranded. A segment is stranded when the best allocation leaves capacity on it unused. Three allocations are solved for each case so the question "is it
# better to leave some stranded?" has a number: the MAX VALUE allocation, the MIN STRANDED one (carry as much as possible, then the most valuable of those),
# and the difference between them is what it costs to avoid stranding. The shadow price of a segment (the dual of its capacity limit) is what one more Gbps
# there would earn, which is the number future build recommendations will need.
#
# Where it sits: pure logic (no storage, no HTTP). api/forecast_network_value.py gathers the inputs (capacity, builds, prices, market, pipeline) and calls
# `analyse`. Tested on tiny hand-worked networks in tests/test_network_value.py.
# ──────────────────────────────────────────────────────────────────
import itertools
import math
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional

import networkx as nx
import numpy as np
from scipy.optimize import linprog
from scipy.sparse import csr_matrix

ON_NET = ("owned", "consortium", "iru")
MID = "§"                                  # a segment is drawn as two half edges around a midpoint node named §<segment id>
EPS = 1e-6


def pair_key(a: str, b: str) -> str:
    x, y = sorted([a, b])
    return f"{x}|{y}"


@dataclass(frozen=True)
class Route:
    a_node: str
    z_node: str
    a_market: str
    z_market: str
    country_pair: str                      # "AU|SG", sorted
    segs: tuple                            # segment ids in order
    km: float
    nodes: tuple = ()                      # the real nodes along it, ends included (used to test that two routes are really diverse)


@dataclass(frozen=True)
class Option:
    """One thing the optimiser can sell: a route, or (when `protect` is set) a protected circuit on two diverse routes."""
    route: Route
    protect: Optional[Route] = None

    @property
    def segs(self) -> tuple:
        return self.route.segs + (self.protect.segs if self.protect else ())

    @property
    def pair(self) -> str:
        return self.route.country_pair


@dataclass
class Graph:
    g: nx.Graph
    caps: dict                             # segment id -> capacity in Gbps
    km: dict                               # segment id -> length
    ends: dict                             # (market, country) -> node id of that market's primary site


# ── The graph and the routes ───────────────────────────────────────────────────────────────────────────────────────────────────────

def build_graph(segments: Iterable, caps_gbps: dict, ends: dict) -> Graph:
    """On-net segments that have a capacity figure. Each segment is two half edges around a midpoint node, so two segments between the same pair of
    nodes stay two different things instead of collapsing into one edge."""
    g = nx.Graph()
    km = {}
    for s in segments:
        own = str(getattr(s.ownership, "value", s.ownership))
        if own not in ON_NET or s.id not in caps_gbps:
            continue
        length = float(s.length_km or 0.0)
        km[s.id] = length
        mid = MID + s.id
        g.add_edge(s.start_node_id, mid, sid=s.id, w=max(length, 1e-3) / 2)
        g.add_edge(mid, s.end_node_id, sid=s.id, w=max(length, 1e-3) / 2)
    return Graph(g, {sid: caps_gbps[sid] for sid in km}, km, {k: v for k, v in ends.items() if v in g})


def _segments_of(path: list) -> tuple:
    return tuple(n[len(MID):] for n in path if n.startswith(MID))


def _real_nodes(path: list) -> tuple:
    return tuple(n for n in path if not n.startswith(MID))


def candidate_routes(gr: Graph, wanted_pairs: Optional[set] = None, k: int = 3, max_detour: float = 1.5) -> list[Route]:
    """The few best routes for every pair of markets in different countries (only for the country pairs in `wanted_pairs`, when given). The best route is
    always kept; the next ones only if they are no more than `max_detour` times as long. Simple paths only."""
    out: list[Route] = []
    markets = sorted(gr.ends)
    for (ma, ca), (mb, cb) in itertools.combinations(markets, 2):
        if ca == cb:
            continue                                                         # never a circuit inside one country
        cp = pair_key(ca, cb)
        if wanted_pairs is not None and cp not in wanted_pairs:
            continue
        a, z = gr.ends[(ma, ca)], gr.ends[(mb, cb)]
        if a == z or not nx.has_path(gr.g, a, z):
            continue
        best = None
        for path in itertools.islice(nx.shortest_simple_paths(gr.g, a, z, weight="w"), k):
            segs = _segments_of(path)
            km = sum(gr.km[s] for s in segs)
            if best is None:
                best = max(km, 1e-9)
            elif km > max_detour * best:
                break                                                        # paths come shortest first, so the rest are longer still
            out.append(Route(a, z, ma, mb, cp, segs, km, _real_nodes(path)))
    return out


def options_for(routes: list[Route], protection: bool = True) -> list[Option]:
    """One option per route, and (with protection) one per fully diverse pair of routes between the same two markets: no segment in common and no node
    in common except the two ends."""
    opts = [Option(r) for r in routes]
    if not protection:
        return opts
    by_market: dict = {}
    for r in routes:
        by_market.setdefault((r.a_node, r.z_node), []).append(r)
    for rs in by_market.values():
        for r1, r2 in itertools.combinations(rs, 2):
            if set(r1.segs) & set(r2.segs):
                continue
            if _inner_nodes(r1) & _inner_nodes(r2):
                continue
            opts.append(Option(r1, r2))
    return opts


# The real nodes a route passes through, the two ends left out.
def _inner_nodes(r: Route) -> set:
    return set(r.nodes[1:-1])


# ── The linear programme ───────────────────────────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Solution:
    status: str                            # "optimal", "infeasible" or "failed"
    x: np.ndarray                          # Gbps allocated to each option
    value: float                           # USD a year
    used: dict                             # segment id -> Gbps allocated through it
    shadow: dict                           # segment id -> USD a year that one more Gbps there would earn


def solve(options: list[Option], caps: dict, value_per_option: np.ndarray, limits: list, objective: str = "value", floor_used: Optional[float] = None) -> Solution:
    """Maximise (objective "value": the money, or "carry": the segment-Gbps carried, a measure of how little is stranded) subject to the segment capacities and
    `limits`, a list of (indices of options, Gbps limit). `floor_used` (for the second pass of the min-stranded allocation) requires at least that much
    segment-Gbps carried."""
    n = len(options)
    sids = sorted(caps)
    row_of = {s: i for i, s in enumerate(sids)}
    rows, cols, vals = [], [], []
    for j, o in enumerate(options):
        for s in o.segs:
            if s in row_of:
                rows.append(row_of[s]); cols.append(j); vals.append(1.0)
    n_seg = len(sids)
    b = [caps[s] for s in sids]
    for r, (idx, limit) in enumerate(limits):
        for j in idx:
            rows.append(n_seg + r); cols.append(j); vals.append(1.0)
        b.append(limit)
    carried = np.array([len(o.segs) for o in options], dtype=float)           # segment-Gbps carried per Gbps sold on the option
    if floor_used is not None:                                                # -carried . x <= -floor
        for j in range(n):
            rows.append(n_seg + len(limits)); cols.append(j); vals.append(-carried[j])
        b.append(-floor_used)
    if n == 0:
        return Solution("optimal", np.zeros(0), 0.0, {}, {})
    A = csr_matrix((vals, (rows, cols)), shape=(len(b), n))
    c = -(value_per_option if objective == "value" else carried)
    res = linprog(c, A_ub=A, b_ub=np.array(b), bounds=(0, None), method="highs")
    if res.status != 0:
        return Solution("infeasible" if res.status == 2 else "failed", np.zeros(n), 0.0, {}, {})
    x = np.maximum(res.x, 0.0)
    used = {s: 0.0 for s in sids}
    for j, o in enumerate(options):
        if x[j] > EPS:
            for s in o.segs:
                if s in used:
                    used[s] += x[j]
    marg = res.ineqlin.marginals if hasattr(res, "ineqlin") else None
    shadow = {s: max(0.0, -float(marg[row_of[s]])) for s in sids} if (marg is not None and objective == "value") else {}
    return Solution("optimal", x, float(value_per_option @ x), used, shadow)


# ── Putting it together ────────────────────────────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Case:
    """One case (Perfect, or Demand profile) solved three ways, plus how it breaks down by country pair."""
    name: str
    best: Solution                         # the most valuable allocation
    min_strand: Solution                   # carry as much as possible, then the most valuable of those
    pairs: dict = field(default_factory=dict)     # country pair -> {"gbps", "protected_gbps", "value"}


def solve_case(name: str, options: list[Option], caps: dict, value: np.ndarray, limits: list) -> Case:
    best = solve(options, caps, value, limits, "value")
    carry = solve(options, caps, value, limits, "carry")
    if carry.status == "optimal" and best.status == "optimal":
        total_carried = sum(carry.used.values())
        min_strand = solve(options, caps, value, limits, "value", floor_used=total_carried * (1 - 1e-7))
    else:
        min_strand = carry
    case = Case(name, best, min_strand)
    case.pairs = by_pair(options, best, value)
    return case


def by_pair(options: list[Option], sol: Solution, value: np.ndarray) -> dict:
    """country pair -> {gbps, protected_gbps, value, routes}. `routes` is every route the allocation uses for the pair, most Gbps first: where the
    circuits would run (the two markets and their end nodes), the segments in order, and for a protected circuit its second, diverse route."""
    out: dict = {}
    for j, o in enumerate(options):
        g = float(sol.x[j]) if j < len(sol.x) else 0.0
        if g <= EPS:
            continue
        p = out.setdefault(o.pair, {"gbps": 0.0, "protected_gbps": 0.0, "value": 0.0, "routes": []})
        p["gbps"] += g
        if o.protect:
            p["protected_gbps"] += g
        p["value"] += g * float(value[j])
        r = o.route
        p["routes"].append({"a_market": r.a_market, "z_market": r.z_market, "a_node": r.a_node, "z_node": r.z_node, "segs": list(r.segs), "km": r.km,
                            "protect_segs": list(o.protect.segs) if o.protect else None, "protect_km": o.protect.km if o.protect else None,
                            "gbps": g, "value": g * float(value[j])})
    for p in out.values():
        p["routes"].sort(key=lambda x: -x["gbps"])
    return out


def stranded(caps: dict, sol: Solution, tol: float = 1e-3) -> dict:
    """segment id -> unused Gbps, for the segments with more than `tol` Gbps left over."""
    return {s: caps[s] - sol.used.get(s, 0.0) for s in caps if caps[s] - sol.used.get(s, 0.0) > tol}


# ── The whole analysis ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

@dataclass
class Inputs:
    segments: list                         # the network's segments (those that are on-net with a capacity figure are used)
    caps_gbps: dict                        # segment id -> Gbps that could be sold (Free now plus the sellable part of builds by the chosen quarter)
    ends: dict                             # (market, country) -> node id of the market's primary site
    value_per_gbps: dict                   # country pair -> USD a year per Gbps (priced pairs only)
    region_of: dict                        # country pair -> its sub-region pair key, for the market cap
    market_caps: Optional[dict]            # sub-region pair key -> Gbps the market could take for us in the Perfect case; None = no market data (uncapped)
    pipeline: dict                         # country pair -> {"unprotected": weighted Gbps, "protected": weighted Gbps}
    protection_multiplier: float = 1.4
    routes_per_pair: int = 3
    max_detour: float = 1.5
    # Where each end node is (node id -> (lat, lng)). With it, a route must also be no more than `max_circuity` times the straight-line distance between
    # its two ends (and never shorter than MIN_KM to measure against), which rules out silly circuits such as UK to Greece by way of Asia.
    coords: dict = field(default_factory=dict)
    max_circuity: float = 2.0


MIN_KM = 300.0         # a circuit between two sites closer than this is measured against 300 km, so a short hop is not rejected for a small detour


def _straight_km(a: tuple, b: tuple) -> float:
    """Great-circle distance in km between two (lat, lng) points."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742.0 * math.asin(math.sqrt(h))


def _sensible(routes: list, inp: "Inputs") -> list:
    """Drop routes that wander: longer than `max_circuity` times the straight line between their two ends. A route whose ends have no known
    position is kept (nothing to measure against)."""
    out = []
    for r in routes:
        a, b = inp.coords.get(r.a_node), inp.coords.get(r.z_node)
        if a is None or b is None or r.km <= inp.max_circuity * max(_straight_km(a, b), MIN_KM):
            out.append(r)
    return out


def _values(options: list[Option], inp: Inputs) -> np.ndarray:
    return np.array([inp.value_per_gbps[o.pair] * (inp.protection_multiplier if o.protect else 1.0) for o in options])


def _summ(sol: Solution, caps: dict) -> dict:
    left = stranded(caps, sol)
    return {"value": sol.value, "carried_gbps": sum(sol.used.values()), "stranded_gbps": sum(left.values()), "stranded_segments": len(left)}


def analyse(inp: Inputs) -> dict:
    """Solve the Perfect case and the Demand profile case and describe them. Everything is plain numbers and ids (the API adds names)."""
    gr = build_graph(inp.segments, inp.caps_gbps, inp.ends)
    priced = set(inp.value_per_gbps)
    # In the Perfect case a pair is in play unless the market file says its sub-region pair is zero. A pair the file does not mention is in play
    # too, but limited to its pipeline below.
    perfect_pairs = {p for p in priced if inp.market_caps is None or inp.market_caps.get(inp.region_of.get(p, ""), 1.0) > 0}
    demand_pairs = {p for p in priced if inp.pipeline.get(p, {}).get("unprotected", 0) + inp.pipeline.get(p, {}).get("protected", 0) > EPS}
    routes = _sensible(candidate_routes(gr, perfect_pairs | demand_pairs, inp.routes_per_pair, inp.max_detour), inp)
    opts = options_for(routes, protection=inp.protection_multiplier > 0)
    caps = gr.caps
    value = _values(opts, inp)

    # Perfect: the only limit is the market (a cap per sub-region pair, shared by its country pairs, protected or not).
    p_idx = [j for j, o in enumerate(opts) if o.pair in perfect_pairs]
    p_opts = [opts[j] for j in p_idx]
    # A pair whose sub-region pair the market file does not have is NOT left unlimited: with no figure for the market we only count what the
    # pipeline already shows for the pair (so the Perfect case is never smaller there than the Demand profile, but is not invented either).
    groups: dict = {}
    limits: dict = {}
    for n, o in enumerate(p_opts):
        g = inp.region_of.get(o.pair, "")
        if inp.market_caps is None:
            continue
        if g in inp.market_caps:
            groups.setdefault(g, []).append(n)
            limits[g] = inp.market_caps[g]
        else:
            key = "pair:" + o.pair
            groups.setdefault(key, []).append(n)
            limits[key] = inp.pipeline.get(o.pair, {}).get("unprotected", 0.0) + inp.pipeline.get(o.pair, {}).get("protected", 0.0)
    perfect = solve_case("perfect", p_opts, caps, value[p_idx], [(idx, limits[g]) for g, idx in groups.items()])

    # Demand profile: the limit is the weighted pipeline of the country pair, protected and unprotected apart.
    d_idx = [j for j, o in enumerate(opts) if o.pair in demand_pairs]
    d_opts = [opts[j] for j in d_idx]
    lim: dict = {}
    for n, o in enumerate(d_opts):
        lim.setdefault((o.pair, bool(o.protect)), []).append(n)
    d_limits = [(idx, inp.pipeline[pair]["protected" if prot else "unprotected"]) for (pair, prot), idx in lim.items()]
    demand = solve_case("demand", d_opts, caps, value[d_idx], d_limits)

    n_routes: dict = {}
    for r in routes:
        n_routes[r.country_pair] = n_routes.get(r.country_pair, 0) + 1
    pairs = []
    for p in sorted(priced):
        pe, de = perfect.pairs.get(p, {}), demand.pairs.get(p, {})
        pipe = inp.pipeline.get(p, {"unprotected": 0.0, "protected": 0.0})
        pipe_g = pipe["unprotected"] + pipe["protected"]
        # A priced pair is listed if it can be carried at all (it has a route) or has pipeline, so a price is never silently hidden.
        if not pe and not de and pipe_g <= EPS and not n_routes.get(p):
            continue
        pairs.append({"pair": p, "value_per_gbps": inp.value_per_gbps[p], "region_pair": inp.region_of.get(p),
                      "perfect": {"gbps": pe.get("gbps", 0.0), "protected_gbps": pe.get("protected_gbps", 0.0), "value": pe.get("value", 0.0), "routes": pe.get("routes", [])},
                      "demand": {"gbps": de.get("gbps", 0.0), "protected_gbps": de.get("protected_gbps", 0.0), "value": de.get("value", 0.0), "routes": de.get("routes", [])},
                      "routes_available": n_routes.get(p, 0), "pipeline_gbps": pipe_g, "pipeline_protected_gbps": pipe["protected"],
                      "gap_gbps": pe.get("gbps", 0.0) - de.get("gbps", 0.0), "gap_value": pe.get("value", 0.0) - de.get("value", 0.0)})
    segments = []
    for sid, cap in sorted(caps.items()):
        row = {"id": sid, "capacity_gbps": cap}
        for case in (perfect, demand):
            u = case.best.used.get(sid, 0.0)
            row[case.name] = {"used": u, "stranded": max(0.0, cap - u), "shadow": case.best.shadow.get(sid, 0.0), "min_strand_used": case.min_strand.used.get(sid, 0.0)}
        segments.append(row)
    stranding = {}
    for case in (perfect, demand):
        mv, ms = _summ(case.best, caps), _summ(case.min_strand, caps)
        stranding[case.name] = {"max_value": mv, "min_stranded": ms, "cost_of_avoiding_stranding": mv["value"] - ms["value"],
                                "status": {"best": case.best.status, "min_strand": case.min_strand.status}}
    return {"pairs": pairs, "segments": segments, "stranding": stranding, "routes_considered": len(routes), "options_considered": len(opts),
            "pipeline_unpriced_gbps": sum(v["unprotected"] + v["protected"] for p, v in inp.pipeline.items() if p not in priced),
            # The same pipeline pair by pair, biggest first, so the screen can show where it is.
            "pipeline_unpriced": sorted(({"pair": p, "gbps": v["unprotected"] + v["protected"]} for p, v in inp.pipeline.items() if p not in priced),
                                        key=lambda r: -r["gbps"])}
