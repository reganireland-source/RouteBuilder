# ─────────────────────────────────────────────────────────────────────────────
# forecast/demand.py — demand lines and their aggregation (spec ALG-02,
# ALG-05, §6). Pure functions over already-loaded data.
#
# A SERVICE is one circuit option of one solution, carrying its weighted
# demand (ALG-01) in both units — lit Gbps and fibre pairs (FP). A solution
# with no options yet is one unrouted service: RouteWise only, no segments (BR-16, now superseded by
# BR-18; it no longer sits at city-pair level).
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
# How to read this file, top to bottom.
#   1. Quarter helpers (q_index and friends). Quarters are strings like "2027-Q2".
#   2. Network: the nodes, segments, systems, sites and capacity the demand is worked out over.
#   3. services(): turns deals into Service objects. One Service per circuit option. This is the
#      step that decides what counts and what band it falls in.
#   4. Record and records(): one Service can land in several groups (a segment, a system, a city
#      pair ...). A Record is "this service's share in this group".
#   5. aggregate(): adds Records up per group, per quarter and band, into new / cumulative series.
#   6. segment_extras, contributors, coverage, cable_exposure: extras on top of the same objects.
# Called by api/forecast_analytics.py (the demand views), api/forecast_export.py, export.py,
# pyramid.py, market.py, projection.py, queue.py and segment_use.py. Nothing here touches HTTP or
# the database. It works on lists already loaded.
from dataclasses import dataclass, field
from datetime import date
from typing import Iterable, Optional

from .. import future_builds
from ..models import ForecastEndpoint, ForecastSettings, ForecastSolution, Project
from . import logic
from . import markets, places, subregions
from .local_loops import FUZZY_SYSTEM, LOOP_SYSTEM, fuzzy_id, is_fuzzy, is_loop, loop_ends, primary_site

# firm / likely / speculative come from probability (see band_of). "won" and "watchlist" are not
# probability bands: they are separate buckets so they never mix into the firm numbers (BR-14,
# BR-36).
BANDS = ("firm", "likely", "speculative", "won", "watchlist")
# Units: gbps is lit capacity, fp is fibre pairs. eq_* converts one into the other using the design
# capacity (eq_gbps = everything as Gbps, eq_fp = everything as fibre pairs). unconv_* is demand we
# could not convert because no design capacity is known. All of these are RouteWise.
# The last four are money, in USD a year (prices.py, BR-96): asv is Annual Sales Value, 12 x the market MRC, probability-weighted like the
# capacity. asv_est is the part of it that rests on an older or estimated price, asv_thin the part resting on fewer than 3 quotes. And
# unpriced_gbps is the lit capacity that could not be priced at all (an IRU, or a pair with no price), so the total never hides it.
ROUTE_METRICS = ("gbps", "fp", "eq_gbps", "eq_fp", "unconv_gbps", "unconv_fp", "asv", "asv_est", "asv_thin", "unpriced_gbps")
# Same four ideas but SegmentWise: summed over every segment the circuit uses.
SEG_METRICS = ("sw_gbps", "sw_fp", "sw_eq_gbps", "sw_eq_fp")
ASV_METRICS = ("asv", "asv_est", "asv_thin", "unpriced_gbps")
# SegmentWise capacity that comes from ASSUMED ("fuzzy") backhaul legs (BR-97), already inside the sw_* totals: the part of the numbers that is an
# assumption (a leg in a city where a solution has no route yet), so it can be shown and checked.
FUZZY_METRICS = ("sw_fuzzy_gbps",)
METRICS = (*ROUTE_METRICS, *SEG_METRICS, *FUZZY_METRICS)
# wet = undersea, terrestrial = on land (and assumed local loops). They are kept apart so we can say
# "200G wet + 200G terrestrial" for the same circuit.
SEG_KINDS = ("wet", "terrestrial")
# Everything the demand view can be grouped by. The caller picks one with `group_by`.
GROUPINGS = ("system", "segment", "city_pair", "country_pair", "subregion_pair", "site", "pop", "pop_route", "reason", "customer", "customer_segment",
             "vertical", "owner", "architect", "terrestrial_country")
# These group by something about the DEAL (who, which industry) not about the network. For NDA deals
# the API swaps the real value for an "NDA deals" bucket, see `attr_of` in records().
ATTRIBUTE_GROUPINGS = ("customer", "customer_segment", "vertical", "owner", "architect")
# Why a service can or cannot be served today (ALG-05). The first test that matches wins, in the
# order used in services(): no_presence, then not_on_system, then unrouted, else serviceable.
REASONS = ("serviceable", "unrouted", "no_presence", "not_on_system")


# ── Quarters ─────────────────────────────────────────────────────────────────

# Turns "2027-Q2" into a whole number (year x 4 + quarter - 1) so quarters can be compared and
# counted between. q_label is the way back.
def q_index(q: str) -> int:
    y, n = q.split("-Q")
    return int(y) * 4 + int(n) - 1


def q_label(i: int) -> str:
    return f"{i // 4}-Q{i % 4 + 1}"


def current_quarter(today: Optional[date] = None) -> str:
    d = today or date.today()
    return f"{d.year}-Q{(d.month - 1) // 3 + 1}"


# The list of quarters the screen shows. With no end given it runs `horizon` quarters from the
# start. If the dates are the wrong way round they are swapped. The list is capped at 60 quarters.
def window(start: Optional[str], end: Optional[str], horizon: int) -> list[str]:
    a = q_index(start or current_quarter())
    b = q_index(end) if end else a + horizon - 1
    if b < a:
        a, b = b, a
    return [q_label(i) for i in range(a, min(b, a + 59) + 1)]


# ── Network context ──────────────────────────────────────────────────────────

@dataclass
# Everything about the physical network that demand needs, held as dicts keyed by id. The caller builds it, and for viewers without InfraDev NDA it is built from the CLOAKED
# lists (see redaction.network_lists), so every id in the output is already opaque.
class Network:
    nodes: dict
    segments: dict
    systems: dict
    sites: dict
    capacity: dict          # segment id → SegmentCapacity
    # Scheduled capacity upgrades (Future Build Capacity, app/future_builds.py): segment id → its FutureBuilds. Kept apart from `capacity`.
    builds: dict = field(default_factory=dict)
    # Built the first time market_for() is called, then kept on this object.
    _markets: Optional[dict] = field(default=None, init=False, repr=False, compare=False)
    # Where each city's fuzzy backhaul goes (BR-97), worked out once per city on this network.
    _fuzzy_sites: dict = field(default_factory=dict, init=False, repr=False, compare=False)

    def free_t_at(self, sid: str, quarter: Optional[str] = None) -> Optional[float]:
        """Capacity that could be sold on a segment by the END of `quarter` (Tbps): today's Free plus the sellable part of every scheduled build due by
        then. With no quarter it is today's Free. None when the segment has neither a capacity record nor a build."""
        cap, blds = self.capacity.get(sid), self.builds.get(sid, [])
        if cap is None and not blds:
            return None
        base = cap.available_capacity_t if cap else 0.0
        return base + (future_builds.added_by(blds, quarter)["sellable_t"] if quarter else 0.0)

    def fuzzy_site(self, city: Optional[str], country: Optional[str]):
        """Our primary site in a city, the end of an assumed backhaul leg (local_loops.primary_site), or None."""
        key = ((city or "").strip().lower(), (country or "").strip().upper())
        if key not in self._fuzzy_sites:
            self._fuzzy_sites[key] = primary_site(self.nodes.values(), city, country)
        return self._fuzzy_sites[key]

    def market_for(self, city: Optional[str], country: Optional[str], lat: Optional[float] = None, lng: Optional[float] = None) -> str:
        """The market of a city named in a deal or on a Target Site (forecast/markets.py): the market of the nodes in that city, else the city."""
        if self._markets is None:
            self._markets = markets.lookup(self.nodes.values())
        return markets.market_for_city(self._markets, city, country, lat, lng)

    # Design capacity of ONE fibre pair on this segment, in Tbps. It is the segment's own figure if
    # it has one, otherwise its system's. None when neither is known. To get Gbps you multiply by
    # 1000.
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
# One end of a circuit, worked out from the solution's end point. `key` is what we group on:
# "pop:<node>", "site:<id>" or "city:<name>|<cc>". `city` is really the MARKET (see markets.py), so
# Chikura and Tokyo both read as Greater Tokyo.
class End:
    key: str
    label: str
    city: str
    country: str
    target_site: Optional[str]      # unpromoted Target Site id at this end


# Turns a solution end point (PoP, Target Site or city) into an End. A Target Site that has been
# promoted to a PoP counts as that PoP from then on (BR-12), so its demand moves with it.
def resolve_end(ep: Optional[ForecastEndpoint], net: Network) -> Optional[End]:
    if ep is None:
        return None
    if ep.level == "pop":
        n = net.nodes.get(ep.node_id)
        return End(f"pop:{ep.node_id}", places.node_label(ep.node_id, n.name) if n else str(ep.node_id),
                   markets.market_of(n) if n else "?", n.country if n else "?", None)
    if ep.level == "target_site":
        s = net.sites.get(ep.target_site_id)
        if s is None:
            return End(f"site:{ep.target_site_id}", str(ep.target_site_id), "?", "?", ep.target_site_id)
        if s.promoted_to_node_id:            # BR-12: demand follows the site to its PoP
            n = net.nodes.get(s.promoted_to_node_id)
            return End(f"pop:{s.promoted_to_node_id}", places.node_label(s.promoted_to_node_id, n.name if n else s.name),
                       net.market_for(s.city, s.country, getattr(s, "lat", None), getattr(s, "lng", None)), s.country, None)
        return End(f"site:{s.id}", places.node_label(s.id, s.name), net.market_for(s.city, s.country, getattr(s, "lat", None), getattr(s, "lng", None)), s.country, s.id)
    return End(f"city:{ep.city}|{ep.country}", f"{ep.city} (city)", net.market_for(ep.city, ep.country), ep.country or "?", None)


# ── Services (demand lines before grouping) ──────────────────────────────────

@dataclass
# One circuit option of one solution, with its weighted demand already worked out. Think of it as
# one demand line before grouping. A solution with no options gives one Service with no paths.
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
    # The lowest design capacity found along the primary path, or None.
    design_t: Optional[float] = None
    # Segments on the path that belong to a Prospective Cable (ownership "target") and are not
    # assumed bought.
    target_cables: list = field(default_factory=list)  # segment ids
    summary_text: str = ""
    provisional: bool = False     # auto-enriched (high confidence), not yet verified
    loops: list = field(default_factory=list)       # assumed local loops its paths use (spec §32): virtual, never owned
    ends: list = field(default_factory=list)       # node ids the service terminates at (first and last node of its primary route); a PoP end point when unrouted
    route_nodes: list = field(default_factory=list)  # every node on its primary AND protect route, end or transit, no branching units; its PoP end points when unrouted
    commercial: str = "lease"        # the solution's: lease (monthly) or iru (paid up front) — spec §31
    price_basis: str = "monthly"     # one_off for an IRU
    # Annual Sales Value in USD a year for this line (weighted by probability, like gbps), and the parts of it that are an estimate or
    # thin. unpriced_gbps is this line's lit capacity when it could not be priced. All zero when there is no price file, or the viewer
    # may not see ASV. See prices.py.
    asv: float = 0.0
    asv_est: float = 0.0
    asv_thin: float = 0.0
    unpriced_gbps: float = 0.0


def _quarter_of(iso: Optional[str]) -> Optional[str]:
    if not iso or len(iso) < 7:
        return None
    try:
        return f"{iso[:4]}-Q{(int(iso[5:7]) - 1) // 3 + 1}"
    except ValueError:
        return None


# p is opportunity probability x solution probability. At or above band_firm is firm, at or above
# band_likely is likely, anything lower is speculative. The cut-offs are settings (default 75% and
# 40%).
def band_of(p: float, settings: ForecastSettings) -> str:
    if p >= settings.band_firm:
        return "firm"
    return "likely" if p >= settings.band_likely else "speculative"


# Reads a saved route snapshot. We prefer the CURRENT segment's system and ownership over what the
# snapshot saved, so a segment that changed hands since the route was saved is judged by today's
# data. If the segment no longer exists we fall back to what the snapshot says.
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


# The heart of the file. Walks every deal and builds the list of Service objects. Steps:
#   1. Normalise the deal (old projects get their solutions), then decide if the deal counts at
#      all.
#   2. For each solution that counts, pick its band, its start quarter and its two ends.
#   3. For each circuit option, read its paths and decide the serviceability reason.
#   4. Build the Service.
# Only verified and high-confidence solutions are used (BR-18), and `logic.summary` has already done
# the probability maths, so here we only read its figures.
# The assumed backhaul of a solution with no route (BR-97). Where an end is only a CITY (no PoP, no route on the map), the circuit still has to
# get from the customer to our site in that city, so we assume one terrestrial leg there, to the city's primary PoP. Every city-level end gets
# its own leg (city to city = two), a PoP end gets none, a Target Site end gets none (we are not there). With no site of ours in the city the
# end gets no leg. Returns the path list a Service carries: one "fuzzy" path holding the legs, or nothing.
def _fuzzy_paths(a: Optional["End"], z: Optional["End"], net: "Network") -> list:
    legs = []
    for e in (a, z):
        if e is None or not e.key.startswith("city:"):
            continue
        # End.city holds the MARKET of the end (Greater Tokyo), so the city itself is read back from the key ("city:Tokyo|JP").
        city = e.key[len("city:"):].split("|")[0]
        site = net.fuzzy_site(city, e.country)
        if site is not None:
            legs.append((fuzzy_id(site.id, city, e.country), FUZZY_SYSTEM, "offnet_resell"))
    return [("fuzzy", legs)] if legs else []


# Prices one demand line (BR-96). Only a lit lease with a size and two different countries can be priced. The ASV is 12 x the monthly price of
# ONE circuit of this solution's size x the number of circuits, and the number of circuits is the line's weighted Gbps over the size (so it is
# already weighted by probability and by the option's share, exactly like the capacity). Returns (asv, asv_est, asv_thin, unpriced_gbps):
# the last is the line's lit capacity when it could not be priced, so the totals can say how much was left out.
def _price(book, sol: ForecastSolution, a: Optional[End], z: Optional[End], weighted_gbps: float) -> tuple[float, float, float, float]:
    if sol.service_type != "lit" or not weighted_gbps:
        return 0.0, 0.0, 0.0, 0.0
    if book is None:
        return 0.0, 0.0, 0.0, 0.0                   # no price file, or not for this viewer: nothing is computed, nothing is left out
    quote = None
    if sol.commercial == "lease" and sol.bandwidth_gbps and a is not None and z is not None:
        quote = book.quote(a.country, z.country, sol.bandwidth_gbps)
    if quote is None:
        return 0.0, 0.0, 0.0, weighted_gbps
    asv = 12.0 * quote.monthly * weighted_gbps / sol.bandwidth_gbps
    return asv, asv if quote.estimated else 0.0, asv if quote.thin else 0.0, 0.0


def services(projects: Iterable[Project], net: Network, settings: ForecastSettings, *,
             include_won: bool = False, assume_sites: Iterable[str] = (), assume_cables: Iterable[str] = (),
             today: Optional[date] = None, include_watchlist: bool = False, prices=None) -> list[Service]:
    """Counted demand only: solutions that are verified or auto-enriched
    with high confidence (spec §4a, BR-18). See coverage() for the rest."""
    # `prices` is a prices.PriceBook, or None when there is no price file or this viewer may not see ASV (then every ASV figure is 0).
    assume_sites, assume_cables = set(assume_sites), set(assume_cables)
    now_q = current_quarter(today)
    out: list[Service] = []
    for raw in projects:
        p = logic.normalise(raw)
        # A "watchlist" deal is a still-open lead we found ourselves that is switched out of the
        # forecast. It is only included when the caller asks for it (include_watchlist), and never
        # in the firm bands.
        watch = (not p.in_forecast and include_watchlist and p.status == "open" and p.source == "pre_opportunity")
        # Skip anything not in the forecast (unless it is a wanted watchlist deal), and anything
        # that is not open. Won deals only come through when asked for (BR-14).
        if (not p.in_forecast and not watch) or p.status not in ("open", "won") or (p.status == "won" and not include_won):
            continue
        summ = logic.summary(p)
        p_opp = logic.opportunity_probability(p)
        for sol in p.solutions:
            # Unverified, low-confidence readings are left out here. coverage() below reports what
            # was left out.
            if sol.enrichment not in logic.COUNTED_ENRICHMENT:
                continue
            s_sum = summ["solutions"][sol.solution_id]
            # The order of the next lines matters. Won beats the probability band, and watchlist
            # beats both.
            band = "won" if p.status == "won" else band_of(p_opp * sol.probability, settings)
            if watch:
                band = "watchlist"        # upside: shown only when asked for, never in the firm bands
            # When the demand starts, first one that exists: the solution's RFS quarter, the quarter
            # of its need-by date, the deal's close quarter, else the quarter we are in now (BR-37).
            quarter = sol.rfs_quarter or _quarter_of(p.need_by_date) or p.close_quarter or now_q
            a, z = resolve_end(sol.a_end, net), resolve_end(sol.z_end, net)
            # True when either end is a Target Site that has not been promoted and is not in the
            # what-if list. We cannot serve it because we have no PoP there yet.
            no_presence = any(e is not None and e.target_site and e.target_site not in assume_sites for e in (a, z))
            # One entry per circuit option. A solution with no options gets one entry of (None,
            # whole-solution figures), which becomes the single "unrouted" service.
            options = logic.options_of(p, sol.solution_id)
            entries = [(c, s_sum["options"][c.circuit_id]) for c in options] or [(None, s_sum)]
            for c, fig in entries:
                paths = []
                # No route yet: assume a backhaul leg at each end that is only a city (BR-97), unless the Settings switch is off.
                if c is None and getattr(settings, "assume_fuzzy_backhaul", True):
                    paths = _fuzzy_paths(a, z, net)
                if c is not None:
                    paths.append(("primary", _path(c.route_snapshot, net)))
                    if sol.protected and c.protect_route_snapshot:
                        paths.append(("protect", _path(c.protect_route_snapshot, net)))
                # Segments on the path that sit on a Prospective Cable (a cable we do not own yet),
                # unless the what-if says to treat that segment or its system as bought.
                target = [sid for _, segs in paths for sid, sys_id, own in segs
                          if own == "target" and sid not in assume_cables and sys_id not in assume_cables]
                # First match wins, as listed at REASONS.
                if no_presence:
                    reason = "no_presence"
                elif target:
                    reason = "not_on_system"
                elif c is None:
                    reason = "unrouted"
                else:
                    reason = "serviceable"
                # The primary and (for a protected solution) protect routes, used to list the PoPs
                # the service passes.
                snaps = [c.route_snapshot, c.protect_route_snapshot if sol.protected else None] if c is not None else []
                # The design capacity figure of the service is the LOWEST one found along the
                # primary path, and segments with no figure are ignored. If none has one, design_t
                # is None and the service cannot be converted between Gbps and fibre pairs (it shows
                # up as unconv_*).
                designs = [net.design_t(sid) for sid, _, _ in (paths[0][1] if paths else [])]
                designs = [d for d in designs if d]
                asv, asv_est, asv_thin, unpriced = _price(prices, sol, a, z, fig["weighted_gbps"])
                out.append(Service(
                    opp=p, sol=sol, solution_id=sol.solution_id, option_id=c.circuit_id if c else None,
                    gbps=fig["weighted_gbps"], fp=fig["weighted_fp"], quarter=quarter, band=band,
                    reason=reason, a=a, z=z, paths=paths, design_t=min(designs) if designs else None, ends=_terminating_nodes(c, a, z),
                    route_nodes=_route_nodes(snaps, a, z, net),
                    target_cables=sorted(set(target)),
                    summary_text=f"{_quantity_text(sol)} · {quarter}" + (" · auto" if sol.enrichment == "auto_high" else ""),
                    provisional=sol.enrichment == "auto_high", commercial=sol.commercial,
                    loops=sorted({sid for _, segs in paths for sid, _, _ in segs if is_loop(sid) and not is_fuzzy(sid)}),
                    price_basis="one_off" if sol.commercial == "iru" else "monthly",
                    asv=asv, asv_est=asv_est, asv_thin=asv_thin, unpriced_gbps=unpriced,
                ))
    return out


# ── Records (one service's contribution to one group) ────────────────────────

# "Systems" that are not cables: the reference data's catch-all system for every terrestrial segment, the assumed local loops and the assumed
# (fuzzy) backhaul. SegmentWise needs a system on every segment, so they exist, but a person asking "which cable system" does not mean them,
# so the system grouping leaves them out (terrestrial has its own view, by country: group_by "terrestrial_country").
PSEUDO_SYSTEMS = frozenset({"TERRESTRIAL", LOOP_SYSTEM, FUZZY_SYSTEM})


def segment_country(net: Network, sid: str) -> str:
    """Where a terrestrial segment is: the country of its start node (an assumed local loop or fuzzy leg: of its first end, our site). '?' if unknown."""
    if is_loop(sid):
        n = net.nodes.get(loop_ends(sid)[0])
    else:
        seg = net.segments.get(sid)
        n = net.nodes.get(seg.start_node_id) if seg else None
    return n.country if n is not None and n.country else "?"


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
    # The group this one sits under, for a list that should be shown grouped: a city pair or country pair sits under its sub-region pair
    # ("East Asia ↔ Oceania"). Empty for groupings with no parent.
    parent: str = ""
    _split: Optional[dict] = field(default=None, repr=False, compare=False)

    # Computed once per record and kept in `_split`. The loop adds the service's demand ONCE PER
    # SEGMENT in `segs`, so a segment that appears twice (primary and protect) counts twice. That is
    # the SegmentWise rule.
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
                # Each segment is converted with its OWN design capacity, not an average. With no
                # design capacity the other unit contributes 0.
                v["sw_eq_gbps"] += g + (f * d * 1000 if d else 0.0)
                v["sw_eq_fp"] += f + (g / (d * 1000) if d else 0.0)
            self._split = out
        return self._split

    # The full set of numbers for this record. The first four are RouteWise: the service counted
    # once, at this record's design capacity. unconv_* is the demand that could not be converted.
    # The last four are SegmentWise: wet plus terrestrial.
    def values(self) -> dict:
        g, f, d = self.svc.gbps, self.svc.fp, self.design_t
        sp = self.split()
        return {
            "gbps": g, "fp": f,
            "eq_gbps": g + (f * d * 1000 if d else 0.0),
            "eq_fp": f + (g / (d * 1000) if d else 0.0),
            "unconv_gbps": 0.0 if d else g,
            "unconv_fp": 0.0 if d else f,
            # getattr with a 0 default: a Service always has these, but the tests build lightweight stand-ins that predate them.
            **{m: getattr(self.svc, m, 0.0) for m in ASV_METRICS},
            # SegmentWise capacity that sits on assumed (fuzzy) legs: already in sw_*, shown apart so the assumption is visible.
            "sw_fuzzy_gbps": g * sum(1 for sid in self.segs if is_fuzzy(sid)),
            **{m: sp["wet"][m] + sp["terrestrial"][m] for m in SEG_METRICS},
        }


def all_segments(s: Service) -> tuple:
    """Every segment the service's paths use (protect included), with repeats — its whole SegmentWise footprint."""
    return tuple(sid for _, segs in s.paths for sid, _, _ in segs)


def service_record(s: Service, net: Network, key: str = "", label: str = "", parent: str = "") -> Record:
    """The whole service as one record: RouteWise at its own design capacity, SegmentWise over every segment it uses."""
    return Record(key, label, s, s.design_t, all_segments(s), net, parent)


# The sub-region pair a service runs between, as a label ("East Asia ↔ Oceania"), for grouping city pairs and country pairs under it.
def _subregion_label(s: Service) -> str:
    return _pair(subregions.subregion_of(s.a.country if s.a else None), subregions.subregion_of(s.z.country if s.z else None))[1]


# An assumed local loop is not a real segment, so its name is made from its two ends.
def loop_label(sid: str) -> str:
    a, b = loop_ends(sid)
    if is_fuzzy(sid):
        return f"Fuzzy backhaul · {b.split('|')[0]} → {a}"          # a fuzzy leg: the city, and our site it goes to
    return f"Assumed local loop {a} → {b}"


# Sorted so A to B and B to A give the same key. Used for every "pair" grouping.
def _pair(x: str, y: str) -> tuple[str, str]:
    a, b = sorted([x or "?", y or "?"])
    return f"{a}|{b}", f"{a} ↔ {b}"


# Turns services into Records for one grouping. This is where the rules for each grouping live (see
# the table in the header). In short: segment, system and pop_route spread one service over several
# records, pop and site spread it over its ends, and every other grouping makes one record.
def records(svcs: list[Service], group_by: str, net: Network, attr_of=None) -> list[Record]:
    """attr_of(kind, project) → (key, label) for the CRM-attribute groupings
    (customer, customer_segment, vertical, owner, architect); the API passes
    one that hides NDA deals' attributes from viewers without InfraDev NDA."""
    out: list[Record] = []
    for s in svcs:
        # Segment: one record per segment per path, full demand on each. A segment used by both the
        # primary and protect path is therefore counted twice.
        if group_by == "segment":
            for _, segs in s.paths:
                for sid, _, _ in segs:
                    seg = net.segments.get(sid)
                    out.append(Record(sid, seg.name if seg else (loop_label(sid) if is_loop(sid) else sid), s, net.design_t(sid), (sid,), net))
        # System: one record per system per path. Three segments of one cable are ONE use of that
        # cable. `mine` lists just that system's segments on this path, so SegmentWise covers only
        # those.
        elif group_by == "system":
            for _, segs in s.paths:
                seen = []
                for sid, sys_id, _ in segs:
                    if sys_id in PSEUDO_SYSTEMS:
                        continue                 # not a cable: terrestrial and assumed legs have their own view
                    if sys_id not in seen:
                        seen.append(sys_id)
                        sy = net.systems.get(sys_id)
                        sy_label = {LOOP_SYSTEM: "Assumed local loops", FUZZY_SYSTEM: "Fuzzy backhaul"}.get(sys_id) or (sy.name if sy else sys_id)
                        mine = tuple(x for x, y, _ in segs if y == sys_id)
                        out.append(Record(sys_id, sy_label, s,
                                          net.system_design_t(sys_id) or net.design_t(sid), mine, net))
        # Terrestrial, by country (BR-98): one record per country per path, holding that country's terrestrial legs (real terrestrial segments,
        # assumed local loops and fuzzy backhaul). RouteWise is the circuits that use terrestrial in the country (once each), SegmentWise is the
        # capacity on those legs. Wet segments are not here.
        elif group_by == "terrestrial_country":
            for _, segs in s.paths:
                by_country: dict[str, list[str]] = {}
                for sid, _sys, _own in segs:
                    if _kind_of(net, sid) == "terrestrial":
                        by_country.setdefault(segment_country(net, sid), []).append(sid)
                for cc, sids in by_country.items():
                    out.append(Record(cc, places.country_name(cc) if cc != "?" else "Unknown country", s, None, tuple(sids), net))
        elif group_by == "city_pair":
            key, label = _pair(s.a.city if s.a else "?", s.z.city if s.z else "?")
            out.append(service_record(s, net, key, label, _subregion_label(s)))
        elif group_by == "subregion_pair":
            key, label = _pair(subregions.subregion_of(s.a.country if s.a else None), subregions.subregion_of(s.z.country if s.z else None))
            out.append(service_record(s, net, key, label))
        elif group_by == "country_pair":
            key, label = _pair(s.a.country if s.a else "?", s.z.country if s.z else "?")
            out.append(service_record(s, net, key, label, _subregion_label(s)))
        # Site: once at each end. If both ends have the same key, the second is skipped so the
        # service is not counted twice there.
        elif group_by == "site":
            ends = [e for e in (s.a, s.z) if e is not None]
            for i, e in enumerate(ends):
                if i == 1 and e.key == ends[0].key:
                    continue
                out.append(service_record(s, net, e.key, e.label))
        # Handoff traffic: where the circuit ENDS. A circuit passing through a PoP does not count
        # here.
        elif group_by == "pop":
            for nid in s.ends:
                node = net.nodes.get(nid)
                out.append(service_record(s, net, "pop:" + nid, places.node_label(nid, node.name) if node else nid))
        # Every PoP the circuit touches, ending or passing through.
        elif group_by == "pop_route":
            for nid in s.route_nodes:
                node = net.nodes.get(nid)
                out.append(service_record(s, net, "pop:" + nid, places.node_label(nid, node.name) if node else nid))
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


# Adds records up per group. For each group and metric and band it keeps:
#   new          demand that STARTS in each quarter of the window
#   carried_in   demand that started before the window (so it is already there on day one)
#   cumulative   carried_in plus the running sum of new, quarter by quarter
#   total        the cumulative value at the last quarter, summed over the bands
# Records that start after the last quarter are dropped. `deals` ends up as a count of distinct
# deals.
def aggregate(recs: list[Record], quarters: list[str]) -> dict[str, dict]:
    """Per group: label, series[mode][metric][band][i], carried_in (demand
    that started before the window), deal count."""
    idx = {q: i for i, q in enumerate(quarters)}
    first, last = q_index(quarters[0]), q_index(quarters[-1])
    groups: dict[str, dict] = {}
    for r in recs:
        g = groups.setdefault(r.key, {"key": r.key, "label": r.label, "parent": r.parent, "new": _zero(len(quarters)),
                                      "carried_in": {m: {b: 0.0 for b in BANDS} for m in METRICS},
                                      "segment_split": {k: _seg_zero() for k in SEG_KINDS},
                                      "deals": set()})
        qi = q_index(r.svc.quarter)
        # A record that starts after the window is ignored completely.
        if qi > last:
            continue
        g["deals"].add(r.svc.opp.id)
        # segment_split is the SegmentWise by wet / terrestrial for the whole group, not split by
        # quarter.
        for kind, part in r.split().items():
            for m, v in part.items():
                g["segment_split"][kind][m] += v
        vals = r.values()
        for m, v in vals.items():
            # Started before the window: it goes into carried_in. Otherwise it goes into its own
            # quarter.
            if qi < first:
                g["carried_in"][m][r.svc.band] += v
            else:
                g["new"][m][r.svc.band][idx[r.svc.quarter]] += v
    # Second pass: turn "new" into the running total. The running sum starts from carried_in, so
    # demand that began before the window is included in every quarter.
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


# Used on the segment grouping only. Adds each segment's capacity numbers (Tbps in the data, so
# x1000 to Gbps here) and the "owned but full" excess: how far the cumulative demand goes above the
# Free capacity.
def segment_extras(groups: dict[str, dict], net: Network, quarters: Optional[list[str]] = None) -> None:
    """Free capacity, headroom and 'owned but full' excess per quarter. With `quarters`, also the capacity over time: today's Free plus the sellable
    part of each scheduled build, per quarter (`free_gbps_by_quarter`), and the builds themselves (`builds`) for a badge or a tooltip."""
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
        # Capacity over time (Future Build Capacity). A build is extra capacity that does not exist yet: it adds to what could be sold from the
        # end of its quarter, less the part reserved. Due builds (their quarter has passed) no longer add anything.
        blds = net.builds.get(sid, [])
        by_q = [net.free_t_at(sid, q) for q in quarters] if quarters else []
        g["free_gbps_by_quarter"] = [None if v is None else v * 1000 for v in by_q]
        g["builds"] = [{"timeframe": b.timeframe, "quarter": future_builds.quarter_of(b.timeframe), "status": future_builds.status_of(b.timeframe),
                        "build_gbps": b.build_capacity_t * 1000, "reserved_gbps": b.reserved_capacity_t * 1000} for b in blds]
        # Cumulative demand in each quarter, as Gbps, across every band EXCEPT won and watchlist.
        # Won deals must not change capacity (BR-14), and the watchlist is only upside.
        totals = [sum(g["cumulative"]["eq_gbps"][b][i] for b in BANDS if b not in ("won", "watchlist"))
                  for i in range(len(g["cumulative"]["eq_gbps"]["firm"]))]
        # No capacity record means we cannot say how full it is. A Prospective Cable (ownership
        # "target") is one we do not own yet. Both give no excess (0).
        if (cap is None and not blds) or own == "target":
            g["excess_gbps"] = [0.0] * len(totals)
        elif by_q:
            g["excess_gbps"] = [max(0.0, t - (v or 0.0) * 1000) for t, v in zip(totals, by_q)]       # against the capacity there will be by then
        else:
            g["excess_gbps"] = [max(0.0, t - cap.available_capacity_t * 1000) for t in totals]


# ── Drill-down ───────────────────────────────────────────────────────────────

# The drill-down: which deals sit behind one bar. "cumulative" counts every record starting up to
# that quarter, "new" only those starting exactly then.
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


# The "gap" report that goes with every demand view (BR-18): how many deals and how much demand sit
# at each enrichment level, and how much was left out of the counted figures. `counted` here is the
# same set of solutions that services() keeps.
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
    # An assumed backhaul leg is not a cable anyone could build or lose, so it is not an "exposure".
    return {sys_id for _, segs in svc.paths for _, sys_id, _ in segs if sys_id != FUZZY_SYSTEM}


def _late(svc: Service, ready: dict) -> bool:
    """The option relies on a cable that is not ready (RFS) by the quarter the solution is needed."""
    need = q_index(svc.quarter)
    return any(ready.get(s) is not None and ready[s] > need for s in _systems_of(svc))


# Steps, for each solution (all its options together):
#   1. Group the services by (deal, solution) so options of the same solution are seen together.
#   2. For each cable system the solution touches, look at the options that do NOT use it.
#   3. None avoid it: the demand is locked to this cable (locked_single when there was only one
#      option, since the alternatives may never have been entered).
#   4. Some avoid it: it is fungible. It is fungible_late if every alternative relies on a cable
#      that is not ready by the quarter the demand is needed.
def cable_exposure(svcs: list[Service], net: Network, last_quarter: str, cable_ids: Optional[set] = None) -> dict:
    """Per cable system: its exposed demand split into locked / locked_single / fungible / fungible_late, each a metric dict
    (RouteWise and SegmentWise, see METRICS), plus how many solutions and deals are involved."""
    last = q_index(last_quarter)
    # `ready` is, for each system, the quarter index when it is ready for service, but only for a
    # cable still marked "planned". Anything else is None, meaning "no waiting".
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
            # For each option that uses the cable, only the segments ON that cable count for its
            # SegmentWise.
            for o in using:
                mine = tuple(seg for _, segs in o.paths for seg, sy, _ in segs if sy == sid)
                vals = Record(sid, sid, o, o.design_t, mine, net).values()
                for m, v in vals.items():
                    row["exposed"][m] += v
                    row[kind][m] += v
    for row in out.values():
        row["deals"] = len(row["deals"])
    return out
