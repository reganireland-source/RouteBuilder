# ─────────────────────────────────────────────────────────────────────────────
# forecast/demand.py — demand lines and their aggregation (spec ALG-02,
# ALG-05, §6). Pure functions over already-loaded data.
#
# A SERVICE is one circuit option of one solution, carrying its weighted
# demand (ALG-01) in both units — lit Gbps and fibre pairs (FP). A solution
# with no options yet is one unrouted service at city-pair level (BR-16).
#
# Grouping decides what one service contributes:
#   segment       its full demand on every segment of every path (a protect
#                 path consumes capacity on its own segments — BR-07)
#   system        once per path per system it crosses (three segments of the
#                 same cable are one use of that cable)
#   city_pair, country_pair, subregion_pair, site, reason
#                 once per service (the customer buys one service)
#   pop           once at each PoP the service TERMINATES at (the first and
#                 last node of its primary route) — the customer demand signal
#   pop_route     once at every PoP on its route, primary and protect, end or
#                 transit (branching units excluded) — floor space, traffic,
#                 capacity and operations
#
# TWO BASES — always kept apart (spec §30). You SELL RouteWise; you BUILD and
# PLAN SegmentWise:
#   RouteWise     the capacity of the end-to-end circuit, counted once. A 100G
#                 circuit over 2 terrestrial and 2 wet hops is 100G RouteWise.
#   SegmentWise   the capacity of every segment the circuit uses, summed. The
#                 same circuit is 400G SegmentWise — 200G wet and 200G
#                 terrestrial. A protected circuit also counts its protect
#                 path's segments (it consumes capacity there, BR-07). A
#                 service with no route yet has RouteWise but no SegmentWise.
# The plain metrics (gbps, fp, eq_gbps, eq_fp) are RouteWise; the sw_* metrics
# are SegmentWise, converted segment by segment with each one's own design
# capacity. A group's SegmentWise covers the segments in its scope: a segment
# group is that segment alone, a system group that system's segments on the
# paths, every other group the whole footprint of its services.
#
# Units (the user's choice, spec §8.9):
#   separate  lit Gbps and fibre pairs side by side ("1.5 FP + 2 T lit")
#   gbps      everything as capacity: FP × design capacity per FP
#   fp        everything as fibre pairs: Gbps ÷ design capacity per FP
# Design capacity is the segment's own figure, else its system's. A city-pair
# or site figure uses the lowest design capacity along the option's primary
# path. Demand whose path has no design capacity cannot convert and is
# reported separately as "unconverted".
#
# Serviceability (ALG-05), per service: an end at a Target Site → no
# presence; a path over a Prospective Cable → not on system; no path yet →
# unrouted; else serviceable. Per segment and quarter, cumulative demand
# (as capacity) above the segment's Free capacity is "owned but full".
# What-if: assume_sites / assume_cables treat those Target Sites as popped
# out and those Prospective Cables (by system or segment id) as bought.
# ─────────────────────────────────────────────────────────────────────────────
from dataclasses import dataclass, field
from datetime import date
from typing import Iterable, Optional

from ..models import ForecastEndpoint, ForecastSettings, ForecastSolution, Project
from . import logic
from . import markets, subregions
from .local_loops import LOOP_SYSTEM, is_loop, loop_ends

BANDS = ("firm", "likely", "speculative", "won", "watchlist")
ROUTE_METRICS = ("gbps", "fp", "eq_gbps", "eq_fp", "unconv_gbps", "unconv_fp")
SEG_METRICS = ("sw_gbps", "sw_fp", "sw_eq_gbps", "sw_eq_fp")
METRICS = (*ROUTE_METRICS, *SEG_METRICS)
SEG_KINDS = ("wet", "terrestrial")
GROUPINGS = ("system", "segment", "city_pair", "country_pair", "subregion_pair", "site", "pop", "pop_route", "reason", "customer", "customer_segment",
             "vertical", "owner", "architect")
ATTRIBUTE_GROUPINGS = ("customer", "customer_segment", "vertical", "owner", "architect")
REASONS = ("serviceable", "unrouted", "no_presence", "not_on_system")


# ── Quarters ─────────────────────────────────────────────────────────────────

def q_index(q: str) -> int:
    y, n = q.split("-Q")
    return int(y) * 4 + int(n) - 1


def q_label(i: int) -> str:
    return f"{i // 4}-Q{i % 4 + 1}"


def current_quarter(today: Optional[date] = None) -> str:
    d = today or date.today()
    return f"{d.year}-Q{(d.month - 1) // 3 + 1}"


def window(start: Optional[str], end: Optional[str], horizon: int) -> list[str]:
    a = q_index(start or current_quarter())
    b = q_index(end) if end else a + horizon - 1
    if b < a:
        a, b = b, a
    return [q_label(i) for i in range(a, min(b, a + 59) + 1)]


# ── Network context ──────────────────────────────────────────────────────────

@dataclass
class Network:
    nodes: dict
    segments: dict
    systems: dict
    sites: dict
    capacity: dict          # segment id → SegmentCapacity
    _markets: Optional[dict] = field(default=None, init=False, repr=False, compare=False)

    def market_for(self, city: Optional[str], country: Optional[str], lat: Optional[float] = None, lng: Optional[float] = None) -> str:
        """The market of a city named in a deal or on a Target Site (forecast/markets.py): the market of the nodes in that city, else the city."""
        if self._markets is None:
            self._markets = markets.lookup(self.nodes.values())
        return markets.market_for_city(self._markets, city, country, lat, lng)

    def design_t(self, seg_id: str) -> Optional[float]:
        seg = self.segments.get(seg_id)
        if seg is None:
            return None
        if seg.design_capacity_per_fp_t:
            return seg.design_capacity_per_fp_t
        sy = self.systems.get(seg.system_id)
        return sy.design_capacity_per_fp_t if sy else None

    def system_design_t(self, system_id: str) -> Optional[float]:
        sy = self.systems.get(system_id)
        return sy.design_capacity_per_fp_t if sy else None


@dataclass
class End:
    key: str
    label: str
    city: str
    country: str
    target_site: Optional[str]      # unpromoted Target Site id at this end


def resolve_end(ep: Optional[ForecastEndpoint], net: Network) -> Optional[End]:
    if ep is None:
        return None
    if ep.level == "pop":
        n = net.nodes.get(ep.node_id)
        return End(f"pop:{ep.node_id}", f"{ep.node_id} · {n.name}" if n else str(ep.node_id),
                   markets.market_of(n) if n else "?", n.country if n else "?", None)
    if ep.level == "target_site":
        s = net.sites.get(ep.target_site_id)
        if s is None:
            return End(f"site:{ep.target_site_id}", str(ep.target_site_id), "?", "?", ep.target_site_id)
        if s.promoted_to_node_id:            # BR-12: demand follows the site to its PoP
            n = net.nodes.get(s.promoted_to_node_id)
            return End(f"pop:{s.promoted_to_node_id}", f"{s.promoted_to_node_id} · {n.name if n else s.name}",
                       net.market_for(s.city, s.country, getattr(s, "lat", None), getattr(s, "lng", None)), s.country, None)
        return End(f"site:{s.id}", f"{s.id} · {s.name}", net.market_for(s.city, s.country, getattr(s, "lat", None), getattr(s, "lng", None)), s.country, s.id)
    return End(f"city:{ep.city}|{ep.country}", f"{ep.city} (city)", net.market_for(ep.city, ep.country), ep.country or "?", None)


# ── Services (demand lines before grouping) ──────────────────────────────────

@dataclass
class Service:
    opp: Project
    sol: ForecastSolution
    solution_id: str
    option_id: Optional[str]
    gbps: float
    fp: float
    quarter: str
    band: str
    reason: str
    a: Optional[End]
    z: Optional[End]
    paths: list = field(default_factory=list)          # [(role, [(segment_id, system_id, ownership)])]
    design_t: Optional[float] = None
    target_cables: list = field(default_factory=list)  # segment ids
    summary_text: str = ""
    provisional: bool = False     # auto-enriched (high confidence), not yet verified
    loops: list = field(default_factory=list)       # assumed local loops its paths use (spec §32): virtual, never owned
    ends: list = field(default_factory=list)       # node ids the service terminates at (first and last node of its primary route); a PoP end point when unrouted
    route_nodes: list = field(default_factory=list)  # every node on its primary AND protect route, end or transit, no branching units; its PoP end points when unrouted
    commercial: str = "lease"        # the solution's: lease (monthly) or iru (paid up front) — spec §31
    price_basis: str = "monthly"     # one_off for an IRU


def _quarter_of(iso: Optional[str]) -> Optional[str]:
    if not iso or len(iso) < 7:
        return None
    try:
        return f"{iso[:4]}-Q{(int(iso[5:7]) - 1) // 3 + 1}"
    except ValueError:
        return None


def band_of(p: float, settings: ForecastSettings) -> str:
    if p >= settings.band_firm:
        return "firm"
    return "likely" if p >= settings.band_likely else "speculative"


def _path(snapshot: Optional[dict], net: Network) -> list[tuple[str, str, str]]:
    out = []
    for s in (snapshot or {}).get("segments") or []:
        sid = s.get("segment_id")
        live = net.segments.get(sid)
        system = live.system_id if live else s.get("system_id")
        own = live.ownership if live else s.get("ownership")
        out.append((sid, system, str(getattr(own, "value", own))))
    return out


def _terminating_nodes(c, a: Optional[End], z: Optional[End]) -> list[str]:
    """Where a service terminates, single-ended: the first and last node of its primary route; an unrouted service has only its PoP end points."""
    nodes = ((c.route_snapshot or {}).get("nodes") if c is not None and isinstance(c.route_snapshot, dict) else None) or []
    if nodes:
        return list(dict.fromkeys([nodes[0], nodes[-1]]))
    return list(dict.fromkeys(e.key[4:] for e in (a, z) if e is not None and e.key.startswith("pop:")))


def _route_nodes(snaps: Iterable[Optional[dict]], a: Optional[End], z: Optional[End], net: Network) -> list[str]:
    """Every node a service uses, end or transit: all nodes of its primary and protect route (a protect path consumes PoP
    capacity too), each once, branching units left out (a passive undersea junction, not a building). An unrouted service
    has only its PoP end points."""
    nodes = [nid for snap in snaps if isinstance(snap, dict) for nid in snap.get("nodes") or [] if nid]
    if not nodes:
        nodes = [e.key[4:] for e in (a, z) if e is not None and e.key.startswith("pop:")]
    return [nid for nid in dict.fromkeys(nodes)
            if not (nid in net.nodes and str(getattr(net.nodes[nid].type, "value", net.nodes[nid].type)) == "branching_unit")]


def _quantity_text(sol) -> str:
    if sol.service_type == "fibre":
        return f"{sol.quantity} × fibre pair"
    if sol.service_type == "spectrum":
        return f"{sol.quantity} × {round((sol.spectrum_fraction or 0) * 100)}% FP spectrum"
    bw = sol.bandwidth_gbps or 0
    return f"{sol.quantity} × {bw / 1000:g}T" if bw >= 1000 else f"{sol.quantity} × {bw:g}G"


def services(projects: Iterable[Project], net: Network, settings: ForecastSettings, *,
             include_won: bool = False, assume_sites: Iterable[str] = (), assume_cables: Iterable[str] = (),
             today: Optional[date] = None, include_watchlist: bool = False) -> list[Service]:
    """Counted demand only: solutions that are verified or auto-enriched
    with high confidence (spec §4a, BR-18). See coverage() for the rest."""
    assume_sites, assume_cables = set(assume_sites), set(assume_cables)
    now_q = current_quarter(today)
    out: list[Service] = []
    for raw in projects:
        p = logic.normalise(raw)
        watch = (not p.in_forecast and include_watchlist and p.status == "open" and p.source == "pre_opportunity")
        if (not p.in_forecast and not watch) or p.status not in ("open", "won") or (p.status == "won" and not include_won):
            continue
        summ = logic.summary(p)
        p_opp = logic.opportunity_probability(p)
        for sol in p.solutions:
            if sol.enrichment not in logic.COUNTED_ENRICHMENT:
                continue
            s_sum = summ["solutions"][sol.solution_id]
            band = "won" if p.status == "won" else band_of(p_opp * sol.probability, settings)
            if watch:
                band = "watchlist"        # upside: shown only when asked for, never in the firm bands
            quarter = sol.rfs_quarter or _quarter_of(p.need_by_date) or p.close_quarter or now_q
            a, z = resolve_end(sol.a_end, net), resolve_end(sol.z_end, net)
            no_presence = any(e is not None and e.target_site and e.target_site not in assume_sites for e in (a, z))
            options = logic.options_of(p, sol.solution_id)
            entries = [(c, s_sum["options"][c.circuit_id]) for c in options] or [(None, s_sum)]
            for c, fig in entries:
                paths = []
                if c is not None:
                    paths.append(("primary", _path(c.route_snapshot, net)))
                    if sol.protected and c.protect_route_snapshot:
                        paths.append(("protect", _path(c.protect_route_snapshot, net)))
                target = [sid for _, segs in paths for sid, sys_id, own in segs
                          if own == "target" and sid not in assume_cables and sys_id not in assume_cables]
                if no_presence:
                    reason = "no_presence"
                elif target:
                    reason = "not_on_system"
                elif c is None:
                    reason = "unrouted"
                else:
                    reason = "serviceable"
                snaps = [c.route_snapshot, c.protect_route_snapshot if sol.protected else None] if c is not None else []
                designs = [net.design_t(sid) for sid, _, _ in (paths[0][1] if paths else [])]
                designs = [d for d in designs if d]
                out.append(Service(
                    opp=p, sol=sol, solution_id=sol.solution_id, option_id=c.circuit_id if c else None,
                    gbps=fig["weighted_gbps"], fp=fig["weighted_fp"], quarter=quarter, band=band,
                    reason=reason, a=a, z=z, paths=paths, design_t=min(designs) if designs else None, ends=_terminating_nodes(c, a, z),
                    route_nodes=_route_nodes(snaps, a, z, net),
                    target_cables=sorted(set(target)),
                    summary_text=f"{_quantity_text(sol)} · {quarter}" + (" · auto" if sol.enrichment == "auto_high" else ""),
                    provisional=sol.enrichment == "auto_high", commercial=sol.commercial,
                    loops=sorted({sid for _, segs in paths for sid, _, _ in segs if is_loop(sid)}),
                    price_basis="one_off" if sol.commercial == "iru" else "monthly",
                ))
    return out


# ── Records (one service's contribution to one group) ────────────────────────

def _kind_of(net: Optional[Network], sid: str) -> str:
    if is_loop(sid):
        return "terrestrial"          # an assumed local loop is a terrestrial hop (spec §32)
    seg = net.segments.get(sid) if net else None
    return "terrestrial" if seg is not None and str(getattr(seg.type, "value", seg.type)) == "terrestrial" else "wet"


def _seg_zero() -> dict:
    return {m: 0.0 for m in SEG_METRICS}


@dataclass
class Record:
    """One service's contribution to one group. `segs` are the segments (with repeats: a segment on both the primary
    and the protect path is used twice) that count towards the group's SegmentWise, and `net` types and converts
    them; without them the record has RouteWise only."""
    key: str
    label: str
    svc: Service
    design_t: Optional[float]
    segs: tuple = ()
    net: Optional[Network] = None
    _split: Optional[dict] = field(default=None, repr=False, compare=False)

    def split(self) -> dict:
        """SegmentWise by medium: {"wet": {sw_*}, "terrestrial": {sw_*}} — each segment converted with its own design capacity."""
        if self._split is None:
            out = {k: _seg_zero() for k in SEG_KINDS}
            g, f = self.svc.gbps, self.svc.fp
            for sid in self.segs:
                d = self.net.design_t(sid) if self.net else None
                v = out[_kind_of(self.net, sid)]
                v["sw_gbps"] += g
                v["sw_fp"] += f
                v["sw_eq_gbps"] += g + (f * d * 1000 if d else 0.0)
                v["sw_eq_fp"] += f + (g / (d * 1000) if d else 0.0)
            self._split = out
        return self._split

    def values(self) -> dict:
        g, f, d = self.svc.gbps, self.svc.fp, self.design_t
        sp = self.split()
        return {
            "gbps": g, "fp": f,
            "eq_gbps": g + (f * d * 1000 if d else 0.0),
            "eq_fp": f + (g / (d * 1000) if d else 0.0),
            "unconv_gbps": 0.0 if d else g,
            "unconv_fp": 0.0 if d else f,
            **{m: sp["wet"][m] + sp["terrestrial"][m] for m in SEG_METRICS},
        }


def all_segments(s: Service) -> tuple:
    """Every segment the service's paths use (protect included), with repeats — its whole SegmentWise footprint."""
    return tuple(sid for _, segs in s.paths for sid, _, _ in segs)


def service_record(s: Service, net: Network, key: str = "", label: str = "") -> Record:
    """The whole service as one record: RouteWise at its own design capacity, SegmentWise over every segment it uses."""
    return Record(key, label, s, s.design_t, all_segments(s), net)


def loop_label(sid: str) -> str:
    a, b = loop_ends(sid)
    return f"Assumed local loop {a} → {b}"


def _pair(x: str, y: str) -> tuple[str, str]:
    a, b = sorted([x or "?", y or "?"])
    return f"{a}|{b}", f"{a} ↔ {b}"


def records(svcs: list[Service], group_by: str, net: Network, attr_of=None) -> list[Record]:
    """attr_of(kind, project) → (key, label) for the CRM-attribute groupings
    (customer, customer_segment, vertical, owner, architect); the API passes
    one that hides NDA deals' attributes from viewers without InfraDev NDA."""
    out: list[Record] = []
    for s in svcs:
        if group_by == "segment":
            for _, segs in s.paths:
                for sid, _, _ in segs:
                    seg = net.segments.get(sid)
                    out.append(Record(sid, seg.name if seg else (loop_label(sid) if is_loop(sid) else sid), s, net.design_t(sid), (sid,), net))
        elif group_by == "system":
            for _, segs in s.paths:
                seen = []
                for sid, sys_id, _ in segs:
                    if sys_id not in seen:
                        seen.append(sys_id)
                        sy = net.systems.get(sys_id)
                        sy_label = "Assumed local loops" if sys_id == LOOP_SYSTEM else (sy.name if sy else sys_id)
                        mine = tuple(x for x, y, _ in segs if y == sys_id)
                        out.append(Record(sys_id, sy_label, s,
                                          net.system_design_t(sys_id) or net.design_t(sid), mine, net))
        elif group_by == "city_pair":
            key, label = _pair(s.a.city if s.a else "?", s.z.city if s.z else "?")
            out.append(service_record(s, net, key, label))
        elif group_by == "subregion_pair":
            key, label = _pair(subregions.subregion_of(s.a.country if s.a else None), subregions.subregion_of(s.z.country if s.z else None))
            out.append(service_record(s, net, key, label))
        elif group_by == "country_pair":
            key, label = _pair(s.a.country if s.a else "?", s.z.country if s.z else "?")
            out.append(service_record(s, net, key, label))
        elif group_by == "site":
            ends = [e for e in (s.a, s.z) if e is not None]
            for i, e in enumerate(ends):
                if i == 1 and e.key == ends[0].key:
                    continue
                out.append(service_record(s, net, e.key, e.label))
        elif group_by == "pop":
            for nid in s.ends:
                node = net.nodes.get(nid)
                out.append(service_record(s, net, "pop:" + nid, node.name if node else nid))
        elif group_by == "pop_route":
            for nid in s.route_nodes:
                node = net.nodes.get(nid)
                out.append(service_record(s, net, "pop:" + nid, node.name if node else nid))
        elif group_by == "reason":
            out.append(service_record(s, net, s.reason, s.reason))
        elif group_by in ATTRIBUTE_GROUPINGS:
            key, label = attr_of(group_by, s.opp) if attr_of else ("?", "?")
            out.append(service_record(s, net, key, label))
        else:
            raise ValueError(f"Unknown grouping {group_by!r}")
    return out


def _zero(n: int) -> dict:
    return {m: {b: [0.0] * n for b in BANDS} for m in METRICS}


def aggregate(recs: list[Record], quarters: list[str]) -> dict[str, dict]:
    """Per group: label, series[mode][metric][band][i], carried_in (demand
    that started before the window), deal count."""
    idx = {q: i for i, q in enumerate(quarters)}
    first, last = q_index(quarters[0]), q_index(quarters[-1])
    groups: dict[str, dict] = {}
    for r in recs:
        g = groups.setdefault(r.key, {"key": r.key, "label": r.label, "new": _zero(len(quarters)),
                                      "carried_in": {m: {b: 0.0 for b in BANDS} for m in METRICS},
                                      "segment_split": {k: _seg_zero() for k in SEG_KINDS},
                                      "deals": set()})
        qi = q_index(r.svc.quarter)
        if qi > last:
            continue
        g["deals"].add(r.svc.opp.id)
        for kind, part in r.split().items():
            for m, v in part.items():
                g["segment_split"][kind][m] += v
        vals = r.values()
        for m, v in vals.items():
            if qi < first:
                g["carried_in"][m][r.svc.band] += v
            else:
                g["new"][m][r.svc.band][idx[r.svc.quarter]] += v
    for g in groups.values():
        cum = _zero(len(quarters))
        for m in METRICS:
            for b in BANDS:
                running = g["carried_in"][m][b]
                for i, v in enumerate(g["new"][m][b]):
                    running += v
                    cum[m][b][i] = running
        g["cumulative"] = cum
        g["deals"] = len(g["deals"])
        g["total"] = {m: sum(cum[m][b][-1] for b in BANDS) for m in METRICS}
    return groups


def segment_extras(groups: dict[str, dict], net: Network) -> None:
    """Free capacity, headroom and 'owned but full' excess per quarter."""
    for sid, g in groups.items():
        seg = net.segments.get(sid)
        cap = net.capacity.get(sid)
        own = str(getattr(seg.ownership, "value", seg.ownership)) if seg else None
        g["ownership"] = own
        g["system_id"] = seg.system_id if seg else None
        g["design_t"] = net.design_t(sid)
        g["free_gbps"] = cap.available_capacity_t * 1000 if cap else None
        g["reserved_gbps"] = cap.reserved_capacity_t * 1000 if cap else None
        g["total_gbps"] = cap.total_capacity_t * 1000 if cap else None
        totals = [sum(g["cumulative"]["eq_gbps"][b][i] for b in BANDS if b not in ("won", "watchlist"))
                  for i in range(len(g["cumulative"]["eq_gbps"]["firm"]))]
        if cap is None or own == "target":
            g["excess_gbps"] = [0.0] * len(totals)
        else:
            free = cap.available_capacity_t * 1000
            g["excess_gbps"] = [max(0.0, t - free) for t in totals]


# ── Drill-down ───────────────────────────────────────────────────────────────

def contributors(recs: list[Record], key: str, quarter: str, mode: str, bands: set[str]) -> dict:
    """Per opportunity: what it contributes to one group at one quarter."""
    qi = q_index(quarter)
    per: dict[str, dict] = {}
    for r in recs:
        if r.key != key or r.svc.band not in bands:
            continue
        si = q_index(r.svc.quarter)
        if (mode == "cumulative" and si > qi) or (mode == "new" and si != qi):
            continue
        entry = per.setdefault(r.svc.opp.id, {"project": r.svc.opp, "values": {m: 0.0 for m in METRICS},
                                               "bands": set(), "quarters": set(), "lines": []})
        for m, v in r.values().items():
            entry["values"][m] += v
        entry["bands"].add(r.svc.band)
        entry["quarters"].add(r.svc.quarter)
        if r.svc.summary_text not in entry["lines"]:
            entry["lines"].append(r.svc.summary_text)
    return per


def coverage(projects: Iterable[Project], include_won: bool = False) -> dict:
    """How much of the pipeline the forecast actually counts (spec §4a):
    deals per enrichment level, and the demand left out because it is
    unenriched or only a low-confidence reading. The goal is 100% verified."""
    levels = {lvl: {"deals": 0, "gbps": 0.0, "fp": 0.0} for lvl in logic.ENRICHMENT_LEVELS}
    counted = {"gbps": 0.0, "fp": 0.0}
    excluded = {"gbps": 0.0, "fp": 0.0, "solutions": 0}
    for raw in projects:
        p = logic.normalise(raw)
        if not p.in_forecast or p.status not in ("open", "won") or (p.status == "won" and not include_won):
            continue
        lvl = logic.enrichment_status(p)
        summ = logic.summary(p)
        levels[lvl]["deals"] += 1
        levels[lvl]["gbps"] += summ["weighted_gbps"]
        levels[lvl]["fp"] += summ["weighted_fp"]
        for s in p.solutions:
            fig = summ["solutions"][s.solution_id]
            bucket = counted if s.enrichment in logic.COUNTED_ENRICHMENT else excluded
            bucket["gbps"] += fig["weighted_gbps"]
            bucket["fp"] += fig["weighted_fp"]
            if bucket is excluded:
                excluded["solutions"] += 1
    total = sum(v["deals"] for v in levels.values())
    return {"levels": levels, "deals": total, "counted": counted, "excluded_low": excluded,
            "verified_share": (levels["verified"]["deals"] / total) if total else None}


# ── Locked vs fungible demand (spec §33) ─────────────────────────────────────
#
# A solution's circuit options are alternatives; the customer picks one. For a cable X, the demand of a solution that runs over X is
# EXPOSED to X. It is LOCKED to X when no option with demand avoids X (if X is not built, or not ours, that demand has nowhere to go),
# and FUNGIBLE when an option that avoids X exists (the share moves to it). A fallback that only exists on a Prospective cable that
# is not ready by the solution's quarter counts, but is flagged LATE (the customer would wait). A solution with a single option is
# locked, shown apart as "only one option modelled" — the cause may be that alternatives were never entered.

EXPOSURE_KINDS = ("locked", "locked_single", "fungible", "fungible_late")


def _systems_of(svc: Service) -> set:
    return {sys_id for _, segs in svc.paths for _, sys_id, _ in segs}


def _late(svc: Service, ready: dict) -> bool:
    """The option relies on a cable that is not ready (RFS) by the quarter the solution is needed."""
    need = q_index(svc.quarter)
    return any(ready.get(s) is not None and ready[s] > need for s in _systems_of(svc))


def cable_exposure(svcs: list[Service], net: Network, last_quarter: str, cable_ids: Optional[set] = None) -> dict:
    """Per cable system: its exposed demand split into locked / locked_single / fungible / fungible_late, each a metric dict
    (RouteWise and SegmentWise, see METRICS), plus how many solutions and deals are involved."""
    last = q_index(last_quarter)
    ready = {sid: (q_index(sy.rfs_quarter) if getattr(sy, "rfs_quarter", None) and str(getattr(sy.rfs_status, "value", sy.rfs_status)) == "planned" else None)
             for sid, sy in net.systems.items()}
    by_solution: dict = {}
    for s in svcs:
        if q_index(s.quarter) > last or not s.paths or (s.gbps + s.fp) <= 0:
            continue
        by_solution.setdefault((s.opp.id, s.solution_id), []).append(s)
    out: dict = {}
    for options in by_solution.values():
        for sid in {x for o in options for x in _systems_of(o)}:
            if cable_ids is not None and sid not in cable_ids:
                continue
            using = [o for o in options if sid in _systems_of(o)]
            others = [o for o in options if sid not in _systems_of(o)]
            if not others:
                kind = "locked_single" if len(options) == 1 else "locked"
            else:
                kind = "fungible" if any(not _late(o, ready) for o in others) else "fungible_late"
            row = out.setdefault(sid, {"deals": set(), "solutions": 0, "exposed": {m: 0.0 for m in METRICS},
                                       **{k: {m: 0.0 for m in METRICS} for k in EXPOSURE_KINDS}})
            row["deals"].add(using[0].opp.id)
            row["solutions"] += 1
            for o in using:
                mine = tuple(seg for _, segs in o.paths for seg, sy, _ in segs if sy == sid)
                vals = Record(sid, sid, o, o.design_t, mine, net).values()
                for m, v in vals.items():
                    row["exposed"][m] += v
                    row[kind][m] += v
    for row in out.values():
        row["deals"] = len(row["deals"])
    return out
