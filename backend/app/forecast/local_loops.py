# ─────────────────────────────────────────────────────────────────────────────
# forecast/local_loops.py — assumed local loops for leased landings (spec §32).
#
# A cable we LEASE (lit lease, off-net resale, or "leasable" from an existing partner) lands at the partner's cable landing station (CLS),
# and we would not own the backhaul into it. We assume we can get a LOCAL LOOP from that CLS to one of OUR sites in the same city: our own
# CLS, or a primary or secondary PoP. The loop is virtual — a terrestrial edge added to the routing graph for one search, never stored,
# never counted as owned (ownership "offnet_resell": the lowest tier) and marked by the id prefix "LOOP:". It exists only where we have a
# site in the city; with none, there is no loop and the demand stays "no presence".
#
# Whose sites are "ours" is read off the node's own ownership flag (decision D7), not from a configured list of owners: a node is ours when
# its `on_net` is "on_net", or when `on_net` is not stated and its type is not "off_net" (the same rule the map's on-net filter uses). The
# old `our_owners` setting is no longer read; a config file that still carries the key is accepted and ignored.
#
# Where it sits: route search (api/routes.py) calls `assumed_loops` only when the request sets `include_assumed_loops`, and
# adds the result to the segment list before it builds the graph. auto_enrich and the feasibility import ask for loops too.
# The Cable Wizard (cable_wizard.py) borrows `is_ours` and `OUR_SITE_TYPES`. The demand and pyramid code use `is_loop`,
# `loop_ends` and `LOOP_SYSTEM` to recognise a loop later and label it "Assumed local loops" (BR-69).
# The one idea: a loop is made up fresh for each search. Nothing is saved, so there is nothing to clean up or go stale.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

from ..models import CableSegment, Node, Ownership, SegmentType
from .logic import haversine_km

# Every loop segment id starts with LOOP_PREFIX and belongs to the made-up system LOOP_SYSTEM. Other code spots a loop by
# that id, so keep the format "LOOP:<landing>><our site>" (loop_ends below splits it back apart).
LOOP_PREFIX = "LOOP:"
LOOP_SYSTEM = "LOCAL_LOOP"
#: Ownership tiers whose landings we do not own the backhaul into: we lease these cables.
LEASED = {"integrated_lit_lease", "offnet_resell", "leasable"}
#: The kinds of our site a loop can end at: our CLS, or a primary / secondary PoP in the same city.
OUR_SITE_TYPES = {"landing_station", "primary_pop", "secondary_pop"}


# FUZZY BACKHAUL (BR-97). A solution that is only known down to a CITY at one end (no PoP, no route) still needs a leg from the customer
# to our site in that city, so we assume one: a virtual terrestrial leg from the city to the city's primary PoP. It is made up when the
# demand lines are built, never stored and never owned. It reuses everything above (a virtual terrestrial leg that real-segment code must
# skip), so it counts as a "loop" for is_loop() but has its own id prefix, its own made-up system and its own label.
FUZZY_PREFIX = "FUZZY:"
FUZZY_SYSTEM = "FUZZY_BACKHAUL"


# Demand code uses this to skip loops where it should only look at real cable (see segment_use). Loops are not real segments.
# A fuzzy backhaul leg is the same kind of thing, so it is a "loop" here too.
def is_loop(segment_id: str) -> bool:
    return str(segment_id).startswith((LOOP_PREFIX, FUZZY_PREFIX))


def is_fuzzy(segment_id: str) -> bool:
    return str(segment_id).startswith(FUZZY_PREFIX)


def fuzzy_id(site_id: str, city: str, country: str) -> str:
    """'FUZZY:SYD2>Sydney|AU': the leg from the city to our primary site there."""
    return f"{FUZZY_PREFIX}{site_id}>{city}|{country}"


def loop_ends(segment_id: str) -> tuple[str, str]:
    """('JAK1', 'JKT2') from 'LOOP:JAK1>JKT2'. For a fuzzy leg: (our site, 'city|country'), so the first part is always a node id."""
    # Cut off the prefix, then split on the first ">". For a loop the left part is the partner landing and the right part is our site.
    sid = str(segment_id)
    a, _, b = sid[len(FUZZY_PREFIX if is_fuzzy(sid) else LOOP_PREFIX):].partition(">")
    return a, b


# Node type may be an enum or a plain string, so read `.value` if it is there.
def _type(n: Node) -> str:
    return str(getattr(n.type, "value", n.type))


def is_ours(node: Node) -> bool:
    """Is this site ours? Derived from the node's ownership flag: `on_net` "on_net"; or no `on_net` stated and the node is not of type
    "off_net". Anything else (`on_net` "off_net", or an unknown value) is a partner's site."""
    # A node with no `on_net` value at all is treated as ours unless its type says off_net. This is the same rule the
    # map's on-net filter uses (decision D7), so the loops and the map agree on whose site is whose.
    on_net = getattr(node, "on_net", None)
    if on_net is None:
        return _type(node) != "off_net"
    return str(getattr(on_net, "value", on_net)) == "on_net"


# The one function route search calls. It returns made-up segments, so it never changes the stored
# network.
def assumed_loops(nodes: list[Node], segments: list[CableSegment]) -> list[CableSegment]:
    """The virtual local-loop segments for every landing of a leased cable that is not ours (its node is flagged off-net), to each of our
    sites (flagged on-net) in the same city."""
    # Step 1: index our own sites by (city, country). The loop has to stay inside one city, and the country is in the key
    # so two cities with the same name in different countries do not get joined. City is lower-cased so "Tokyo" == "tokyo".
    by_city: dict[tuple, list[Node]] = {}
    for n in nodes:
        if n.city and _type(n) in OUR_SITE_TYPES and is_ours(n):
            by_city.setdefault((n.city.lower(), n.country), []).append(n)
    # Step 2: find the landings that need a loop. Only look at segments of cables we lease (we own the backhaul on the
    # others), and only at landing stations that are not ours. A dict keyed by node id means a landing used by several
    # segments gets one set of loops, not several.
    by_id = {n.id: n for n in nodes}
    landings: dict[str, Node] = {}
    for s in segments:
        if str(getattr(s.ownership, "value", s.ownership)) not in LEASED:
            continue
        for nid in (s.start_node_id, s.end_node_id):
            n = by_id.get(nid)
            if n is not None and _type(n) == "landing_station" and n.city and not is_ours(n):
                landings[n.id] = n
    # Step 3: build one virtual segment from each such landing to each of our sites in the same city. We sort by id so the
    # output order is the same on every run. If the city has no site of ours, the inner list is empty and no loop is made.
    out: list[CableSegment] = []
    for n in sorted(landings.values(), key=lambda x: x.id):
        for site in by_city.get((n.city.lower(), n.country), []):
            if site.id == n.id:
                continue
            # Straight-line distance times 1.3, with a floor of 1 km. The 1.3 is a rough allowance for the road or fibre
            # route being longer than the straight line. It is an assumption, not a measured figure.
            km = max(1.0, round(haversine_km(n.lat, n.lng, site.lat, site.lng) * 1.3, 1))       # road/fibre is longer than the crow flies
            # The numbers on the loop: reliability 0.999 and latency of 0.005 per km are assumed values. cost_weight 20 is
            # what makes a real backhaul win over a loop in route search (BR-69). Ownership is the lowest tier, off-net resale.
            out.append(CableSegment(
                id=f"{LOOP_PREFIX}{n.id}>{site.id}", name=f"Assumed local loop {n.id} → {site.id}", system_id=LOOP_SYSTEM,
                start_node_id=n.id, end_node_id=site.id, type=SegmentType.terrestrial, length_km=km, reliability=0.999, cost_weight=20.0,     # dear on purpose: a real backhaul always beats an assumed one,
                ownership=Ownership.offnet_resell, latency=round(km * 0.005, 3)))
    return out


# Which site of ours a city-level end is assumed to back-haul to (BR-97): the city's primary PoP; failing that a secondary PoP; failing that
# our cable landing station. If there are several of the best kind, the first by code, so the answer never changes between runs. A node that
# is not ours, or is hidden behind an NDA, is never chosen (the same city must give every viewer the same answer). None when we have no
# such site in the city: the solution then stays without a leg ("no presence", as before).
_PREFERENCE = {"primary_pop": 0, "secondary_pop": 1, "landing_station": 2}


def primary_site(nodes, city: Optional[str], country: Optional[str]) -> Optional[Node]:
    c = (city or "").strip().lower()
    k = (country or "").strip().upper()
    if not c:
        return None
    best: Optional[tuple[int, str]] = None
    found: Optional[Node] = None
    for n in nodes:
        rank = _PREFERENCE.get(_type(n))
        if rank is None or getattr(n, "confidential", False) or not is_ours(n):
            continue
        if (n.city or "").strip().lower() != c or (k and (n.country or "").strip().upper() != k):
            continue
        if best is None or (rank, n.id) < best:
            best, found = (rank, n.id), n
    return found
