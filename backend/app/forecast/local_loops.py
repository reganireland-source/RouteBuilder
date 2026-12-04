# ─────────────────────────────────────────────────────────────────────────────
# forecast/local_loops.py — assumed local loops for leased landings (spec §32).
#
# A cable we LEASE (lit lease, off-net resale, or "leasable" from an existing partner) lands at the partner's cable landing station (CLS),
# and we would not own the backhaul into it. We assume we can get a LOCAL LOOP from that CLS to one of OUR sites in the same city: our own
# CLS, or a primary or secondary PoP. The loop is virtual — a terrestrial edge added to the routing graph for one search, never stored,
# never counted as owned (ownership "offnet_resell": the lowest tier) and marked by the id prefix "LOOP:". It exists only where we have a
# site in the city; with none, there is no loop and the demand stays "no presence".
#
# Whose sites are "ours" is the `our_owners` setting (default Telstra): a node whose owner starts with one of those names. A node with no
# owner stated is ours unless flagged off-net (the same negative rule the map's on-net filter uses).
# ─────────────────────────────────────────────────────────────────────────────
from typing import Iterable

from ..models import CableSegment, Node, Ownership, SegmentType
from .logic import haversine_km

LOOP_PREFIX = "LOOP:"
LOOP_SYSTEM = "LOCAL_LOOP"
#: Ownership tiers whose landings we do not own the backhaul into: we lease these cables.
LEASED = {"integrated_lit_lease", "offnet_resell", "leasable"}
#: The kinds of our site a loop can end at: our CLS, or a primary / secondary PoP in the same city.
OUR_SITE_TYPES = {"landing_station", "primary_pop", "secondary_pop"}
DEFAULT_OWNERS = ("Telstra",)


def is_loop(segment_id: str) -> bool:
    return str(segment_id).startswith(LOOP_PREFIX)


def loop_ends(segment_id: str) -> tuple[str, str]:
    """('JAK1', 'JKT2') from 'LOOP:JAK1>JKT2'."""
    a, _, b = str(segment_id)[len(LOOP_PREFIX):].partition(">")
    return a, b


def _type(n: Node) -> str:
    return str(getattr(n.type, "value", n.type))


def is_ours(node: Node, our_owners: Iterable[str]) -> bool:
    owner = (node.owner or "").strip().lower()
    if owner:
        return any(owner.startswith(o.strip().lower()) for o in our_owners if o.strip())
    return getattr(node, "on_net", None) != "off_net" and _type(node) != "off_net"


def assumed_loops(nodes: list[Node], segments: list[CableSegment], our_owners: Iterable[str] = DEFAULT_OWNERS) -> list[CableSegment]:
    """The virtual local-loop segments for every landing of a leased cable that is not ours, to each of our sites in the same city."""
    owners = list(our_owners) or list(DEFAULT_OWNERS)
    by_city: dict[tuple, list[Node]] = {}
    for n in nodes:
        if n.city and _type(n) in OUR_SITE_TYPES and is_ours(n, owners):
            by_city.setdefault((n.city.lower(), n.country), []).append(n)
    by_id = {n.id: n for n in nodes}
    landings: dict[str, Node] = {}
    for s in segments:
        if str(getattr(s.ownership, "value", s.ownership)) not in LEASED:
            continue
        for nid in (s.start_node_id, s.end_node_id):
            n = by_id.get(nid)
            if n is not None and _type(n) == "landing_station" and n.city and not is_ours(n, owners):
                landings[n.id] = n
    out: list[CableSegment] = []
    for n in sorted(landings.values(), key=lambda x: x.id):
        for site in by_city.get((n.city.lower(), n.country), []):
            if site.id == n.id:
                continue
            km = max(1.0, round(haversine_km(n.lat, n.lng, site.lat, site.lng) * 1.3, 1))       # road/fibre is longer than the crow flies
            out.append(CableSegment(
                id=f"{LOOP_PREFIX}{n.id}>{site.id}", name=f"Assumed local loop {n.id} → {site.id}", system_id=LOOP_SYSTEM,
                start_node_id=n.id, end_node_id=site.id, type=SegmentType.terrestrial, length_km=km, reliability=0.999, cost_weight=20.0,     # dear on purpose: a real backhaul always beats an assumed one,
                ownership=Ownership.offnet_resell, latency=round(km * 0.005, 3)))
    return out
