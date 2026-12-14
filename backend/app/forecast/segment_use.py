# ─────────────────────────────────────────────────────────────────────────────
# forecast/segment_use.py — how a segment is CONSUMED, and which segments are consumed TOGETHER (business-rules BR-93, BR-94).
#
# SegmentWise demand on a segment is the sum of every circuit that uses it — but not all of it is demand FOR that segment. Take the segment
# Singapore ↔ Philippines: a Singapore ↔ Philippines circuit uses it because that is where the customer wants to go; a Singapore ↔ Japan
# circuit uses it because it is on the way to Japan. So each circuit that uses a segment is classed by where its own two ends are,
# against the segment's two ends (as markets, BR-91):
#
#   end to end   both ends of the circuit are the segment's two ends       (SG ↔ PH on the SG–PH segment): demand FOR the segment
#   one end      one end is at the segment, the circuit goes on past it    (SG ↔ JP on the SG–PH segment): onward demand, starts here
#   through      neither end is at the segment                             (ID ↔ JP passing over it): transit demand
#
# and the consumption is shown by the circuits' end-to-end pair at three levels: market pair, country pair, sub-region pair.
#
# AFFINITY is the other way round: the segments a circuit uses are used TOGETHER, so the demand they share can be counted. Two segments
# that share most of their demand have to be planned together — build or lose one and the capacity on the other is stranded.
#
# Where it sits: two functions, `consumption` and `affinity`. They are called by the two endpoints in api/forecast_analytics.py
# (`/demand/segment-use` and `/demand/segment-affinity`), which feed the Segment use panel on the map. Both take a list of
# Service objects (one per circuit, from demand.py) plus the Network, and return plain dicts that go straight out as JSON.
# They only read. Nothing is saved.
# Two things to keep in mind. "City pair" in here really means MARKET pair (BR-91), because the end's `city` is already
# resolved to its market. And assumed local loops are skipped everywhere: they are made up for route search, so they
# are not real segments that anyone could build or plan.
# ─────────────────────────────────────────────────────────────────────────────
from collections import Counter, defaultdict
from typing import Iterable, Optional

from . import demand, markets, subregions
from .demand import Network, Service
from .local_loops import is_loop

# The three classes from the header, and the three levels we break demand down by. The order here is the order of the output.
CLASSES = ("end_to_end", "one_end", "through")
LEVELS = ("city_pair", "country_pair", "subregion_pair")


def _uses(s: Service) -> Counter:
    """How many times a circuit uses each segment, over every path (a protect path uses its own, a repeated segment counts again)."""
    c: Counter = Counter()
    for _role, segs in s.paths:
        for sid, _sys, _own in segs:
            if not is_loop(sid):
                c[sid] += 1
    return c


# The circuit's demand in the chosen metric (default eq_gbps: lit Gbps plus fibre pairs converted to Gbps). It comes from the
# same service record the other demand views use. A metric the record does not have counts as 0.
def _value(s: Service, net: Network, metric: str) -> float:
    return demand.service_record(s, net).values().get(metric, 0.0)


# True if the circuit's quarter is on or before the last quarter of the window (`last` is that quarter as a number).
# Only the end of the window is used, so this is a running total up to the end quarter, not a count inside the window.
# A circuit with a quarter we cannot read is left out rather than crashing the whole request.
def _in_window(s: Service, last: int) -> bool:
    try:
        return demand.q_index(s.quarter) <= last
    except (ValueError, IndexError):
        return False


# The circuit's two end places at one level. An end we could not resolve shows as "?" (an unmapped country as "Unassigned").
def _places(s: Service, level: str) -> tuple[str, str]:
    a, z = s.a, s.z
    if level == "city_pair":
        return (a.city if a else "?", z.city if z else "?")
    if level == "country_pair":
        return (a.country if a else "?", z.country if z else "?")
    return (subregions.subregion_of(a.country if a else None), subregions.subregion_of(z.country if z else None))


# The same idea for ONE end of a segment. At city level it is the node's market (BR-91), not the physical town. It has to
# use the same place names as `_places` or the comparison in `classify` never matches.
def _node_places(net: Network, node_id: str, level: str) -> str:
    n = net.nodes.get(node_id)
    if n is None:
        return "?"
    if level == "city_pair":
        return markets.market_of(n)
    if level == "country_pair":
        return getattr(n, "country", None) or "?"
    return subregions.subregion_of(getattr(n, "country", None))


def classify(own: tuple[str, str], pair: tuple[str, str]) -> str:
    """end_to_end / one_end / through for a circuit's end places against a segment's two end places."""
    # `own` is the segment's two end places, `pair` is the circuit's. Count how many of the circuit's ends sit at the segment.
    # Same two places in either order is end to end. The second test covers a segment whose two ends are in one place.
    # Otherwise one matching end means the circuit goes on past the segment, and no match means it only passes over it.
    ends = set(own)
    hit = sum(1 for p in pair if p in ends)
    if sorted(pair) == sorted(own) or (hit == 2 and len(ends) == 1):
        return "end_to_end"
    return "one_end" if hit >= 1 else "through"


# Answers "who is this segment really for?". Tells the planner how much of a segment's load is
# demand FOR it (end to end) and how much is just passing through, which decides whether to build,
# lease or add capacity on it (BR-93).
def consumption(svcs: Iterable[Service], net: Network, quarters: list[str], segment: str, metric: str = "eq_gbps") -> Optional[dict]:
    """How `segment` is consumed: the split by class and the breakdown by end-to-end pair at each level. None for an unknown segment."""
    # Step 1: look the segment up, and work out its two end places at every level. An unknown id returns None, which the
    # endpoint turns into a 404.
    seg = net.segments.get(segment)
    if seg is None:
        return None
    last = demand.q_index(quarters[-1])
    own = {lv: (_node_places(net, seg.start_node_id, lv), _node_places(net, seg.end_node_id, lv)) for lv in LEVELS}
    # Step 2: set up the totals. `rows` has one bucket per level, keyed by the circuit's end-to-end pair.
    classes = {c: 0.0 for c in CLASSES}
    rows: dict[str, dict[tuple[str, str], dict]] = {lv: {} for lv in LEVELS}
    deals: set = set()
    total = 0.0
    # Step 3: go through every circuit. Skip those that do not use this segment or fall after the window. A circuit that
    # uses the segment twice (primary and protect) counts twice, because it really does take capacity twice (SegmentWise).
    for s in svcs:
        n = _uses(s).get(segment, 0)
        if n == 0 or not _in_window(s, last):
            continue
        v = _value(s, net, metric) * n
        total += v
        deals.add(s.opp.id)
        # The three-way split (end to end / one end / through) is always judged at market level.
        classes[classify(own["city_pair"], _places(s, "city_pair"))] += v
        # Then add the same demand to a row at each level. The pair is sorted so A to Z and Z to A land on the same row.
        # Each row remembers its own class, judged at that row's level.
        for lv in LEVELS:
            pair = tuple(sorted(_places(s, lv)))
            r = rows[lv].setdefault(pair, {"key": f"{pair[0]}|{pair[1]}", "label": f"{pair[0]} ↔ {pair[1]}", "value": 0.0, "deals": set(),
                                           "class": classify(own[lv], pair)})
            r["value"] += v
            r["deals"].add(s.opp.id)
    # Step 4: shape the answer. Rows are biggest first, and `share` is the row's part of the segment's total demand.
    # `deals` counts distinct deals (opportunities), not circuits, so ten circuits on one deal are one deal.
    sy = net.systems.get(seg.system_id)
    return {
        "segment": {"id": seg.id, "name": seg.name, "system_id": seg.system_id, "system": sy.name if sy else seg.system_id,
                    "kind": demand._kind_of(net, seg.id),
                    "start": {"node": seg.start_node_id, "place": own["city_pair"][0]}, "end": {"node": seg.end_node_id, "place": own["city_pair"][1]}},
        "metric": metric, "quarters": quarters, "total": total, "deals": len(deals), "classes": classes,
        "levels": {lv: sorted(({"key": r["key"], "label": r["label"], "value": r["value"], "deals": len(r["deals"]), "class": r["class"],
                                "share": (r["value"] / total) if total else 0.0} for r in rows[lv].values()), key=lambda x: -x["value"])
                   for lv in LEVELS},
    }


# Answers "which segments have to be planned together?". Used to avoid stranding capacity when one
# of a pair is built, leased or retired (BR-94).
def affinity(svcs: Iterable[Service], net: Network, quarters: list[str], metric: str = "eq_gbps", wet_only: bool = True,
             segment: Optional[str] = None, min_share: float = 0.1, limit: int = 40, sort: str = "shared") -> dict:
    """Which segments are consumed together. A circuit's demand counts once for each distinct segment it uses and once for each pair of them.
    A pair's `share_a` is the part of A's demand that also uses B: the demand that is stranded on A if B is not there."""
    # Step 1: the tallies. `total[seg]` is the demand on one segment. `co[(x, y)]` is the demand of circuits that use both.
    # `why` keeps the end-to-end pairs behind each pair, `deals` the deals, and `protect` the part of the shared demand where
    # one segment is only on the protect path.
    last = demand.q_index(quarters[-1])
    total: Counter = Counter()
    co: Counter = Counter()
    why: dict = defaultdict(Counter)
    deals: dict = defaultdict(set)
    protect: Counter = Counter()
    # Step 2: go through the circuits. Unlike `consumption`, a circuit counts ONCE per distinct segment, however many times
    # it uses it, because here we only ask "do these two segments carry the same circuit?".
    for s in svcs:
        if not _in_window(s, last):
            continue
        v = _value(s, net, metric)
        if v <= 0:
            continue
        # `roles` says which path(s) of this circuit use each segment (primary, protect). By default only wet segments are
        # looked at (`wet_only`), since the build / lease question is about cable, not the terrestrial backhaul.
        roles: dict[str, set] = {}
        for role, segs in s.paths:
            for sid, _sys, _own in segs:
                if is_loop(sid) or (wet_only and demand._kind_of(net, sid) != "wet"):
                    continue
                roles.setdefault(sid, set()).add(role)
        # Sorting the ids means each pair is always stored as (x, y) with x before y, so it is never counted both ways.
        # Totals are added for every segment even when `segment` is set, because the shares below divide by them.
        sids = sorted(roles)
        a, z = tuple(sorted(_places(s, "city_pair")))
        for sid in sids:
            total[sid] += v
        for i, x in enumerate(sids):
            for y in sids[i + 1:]:
                if segment and segment not in (x, y):
                    continue
                co[(x, y)] += v
                why[(x, y)][f"{a} ↔ {z}"] += v
                deals[(x, y)].add(s.opp.id)
                # One segment is only on this circuit's protect path and the other is not: a primary and its diverse path.
                if roles[x] != roles[y] and (roles[x] == {"protect"} or roles[y] == {"protect"}):
                    protect[(x, y)] += v

    # Small helpers for building the rows below. An id we cannot find in the network still gets a row, shown by its id.
    def seg_info(sid: str) -> dict:
        sg = net.segments.get(sid)
        sy = net.systems.get(sg.system_id) if sg else None
        return {"id": sid, "name": sg.name if sg else sid, "system": sy.name if sy else (sg.system_id if sg else ""), "total": total[sid]}

    def nodes_of(sid: str) -> set:
        sg = net.segments.get(sid)
        return {sg.start_node_id, sg.end_node_id} if sg else set()

    # Step 3: turn the tallies into rows. `sa` is the part of x's demand that also uses y, and `sb` the other way round.
    # A pair is dropped only if BOTH shares are under `min_share`: if either segment is tied to the other, that matters.
    # The relation is picked in order. Mostly protect traffic wins, then touching segments are "in series" (they share a
    # node, so they follow on from each other), and anything else just happens to carry the same circuits.
    # Jaccard is the shared demand over the demand of either, a single 0 to 1 "how alike are they" score.
    rows = []
    for (x, y), shared in co.items():
        sa, sb = shared / total[x], shared / total[y]
        if max(sa, sb) < min_share:
            continue
        relation = "protect pair" if protect[(x, y)] > 0.5 * shared else ("in series" if nodes_of(x) & nodes_of(y) else "same routes")
        rows.append({"a": seg_info(x), "b": seg_info(y), "shared": shared, "share_a": sa, "share_b": sb,
                     "jaccard": shared / (total[x] + total[y] - shared), "deals": len(deals[(x, y)]), "relation": relation,
                     "why": [{"label": k, "value": v} for k, v in why[(x, y)].most_common(3)]})
    # Step 4: sort and cut. With a segment chosen, the pairs that strand most of THAT segment's demand come first.
    # Without one, the biggest shared demand comes first. `count` is how many pairs there were before the `limit` cut.
    # With no segment the whole network is ranked, by the demand a pair shares (`sort="shared"`, the default) or by how tightly tied the two are
    # (`sort="tied"`: the Jaccard score, so a small pair that always travels together outranks a big pair that only half overlaps).
    key = (lambda r: -(r["share_a"] if r["a"]["id"] == segment else r["share_b"] if r["b"]["id"] == segment else 0)) if segment else (
        (lambda r: (-r["jaccard"], -r["shared"])) if sort == "tied" else (lambda r: -r["shared"]))
    rows.sort(key=key)
    return {"metric": metric, "quarters": quarters, "wet_only": wet_only, "segment": segment, "sort": sort, "pairs": rows[:limit], "count": len(rows)}
