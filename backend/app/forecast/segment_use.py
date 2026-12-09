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
# ─────────────────────────────────────────────────────────────────────────────
from collections import Counter, defaultdict
from typing import Iterable, Optional

from . import demand, markets, subregions
from .demand import Network, Service
from .local_loops import is_loop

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


def _value(s: Service, net: Network, metric: str) -> float:
    return demand.service_record(s, net).values().get(metric, 0.0)


def _in_window(s: Service, last: int) -> bool:
    try:
        return demand.q_index(s.quarter) <= last
    except (ValueError, IndexError):
        return False


def _places(s: Service, level: str) -> tuple[str, str]:
    a, z = s.a, s.z
    if level == "city_pair":
        return (a.city if a else "?", z.city if z else "?")
    if level == "country_pair":
        return (a.country if a else "?", z.country if z else "?")
    return (subregions.subregion_of(a.country if a else None), subregions.subregion_of(z.country if z else None))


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
    ends = set(own)
    hit = sum(1 for p in pair if p in ends)
    if sorted(pair) == sorted(own) or (hit == 2 and len(ends) == 1):
        return "end_to_end"
    return "one_end" if hit >= 1 else "through"


def consumption(svcs: Iterable[Service], net: Network, quarters: list[str], segment: str, metric: str = "eq_gbps") -> Optional[dict]:
    """How `segment` is consumed: the split by class and the breakdown by end-to-end pair at each level. None for an unknown segment."""
    seg = net.segments.get(segment)
    if seg is None:
        return None
    last = demand.q_index(quarters[-1])
    own = {lv: (_node_places(net, seg.start_node_id, lv), _node_places(net, seg.end_node_id, lv)) for lv in LEVELS}
    classes = {c: 0.0 for c in CLASSES}
    rows: dict[str, dict[tuple[str, str], dict]] = {lv: {} for lv in LEVELS}
    deals: set = set()
    total = 0.0
    for s in svcs:
        n = _uses(s).get(segment, 0)
        if n == 0 or not _in_window(s, last):
            continue
        v = _value(s, net, metric) * n
        total += v
        deals.add(s.opp.id)
        classes[classify(own["city_pair"], _places(s, "city_pair"))] += v
        for lv in LEVELS:
            pair = tuple(sorted(_places(s, lv)))
            r = rows[lv].setdefault(pair, {"key": f"{pair[0]}|{pair[1]}", "label": f"{pair[0]} ↔ {pair[1]}", "value": 0.0, "deals": set(),
                                           "class": classify(own[lv], pair)})
            r["value"] += v
            r["deals"].add(s.opp.id)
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


def affinity(svcs: Iterable[Service], net: Network, quarters: list[str], metric: str = "eq_gbps", wet_only: bool = True,
             segment: Optional[str] = None, min_share: float = 0.1, limit: int = 40) -> dict:
    """Which segments are consumed together. A circuit's demand counts once for each distinct segment it uses and once for each pair of them.
    A pair's `share_a` is the part of A's demand that also uses B: the demand that is stranded on A if B is not there."""
    last = demand.q_index(quarters[-1])
    total: Counter = Counter()
    co: Counter = Counter()
    why: dict = defaultdict(Counter)
    deals: dict = defaultdict(set)
    protect: Counter = Counter()
    for s in svcs:
        if not _in_window(s, last):
            continue
        v = _value(s, net, metric)
        if v <= 0:
            continue
        roles: dict[str, set] = {}
        for role, segs in s.paths:
            for sid, _sys, _own in segs:
                if is_loop(sid) or (wet_only and demand._kind_of(net, sid) != "wet"):
                    continue
                roles.setdefault(sid, set()).add(role)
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
                if roles[x] != roles[y] and (roles[x] == {"protect"} or roles[y] == {"protect"}):
                    protect[(x, y)] += v

    def seg_info(sid: str) -> dict:
        sg = net.segments.get(sid)
        sy = net.systems.get(sg.system_id) if sg else None
        return {"id": sid, "name": sg.name if sg else sid, "system": sy.name if sy else (sg.system_id if sg else ""), "total": total[sid]}

    def nodes_of(sid: str) -> set:
        sg = net.segments.get(sid)
        return {sg.start_node_id, sg.end_node_id} if sg else set()

    rows = []
    for (x, y), shared in co.items():
        sa, sb = shared / total[x], shared / total[y]
        if max(sa, sb) < min_share:
            continue
        relation = "protect pair" if protect[(x, y)] > 0.5 * shared else ("in series" if nodes_of(x) & nodes_of(y) else "same routes")
        rows.append({"a": seg_info(x), "b": seg_info(y), "shared": shared, "share_a": sa, "share_b": sb,
                     "jaccard": shared / (total[x] + total[y] - shared), "deals": len(deals[(x, y)]), "relation": relation,
                     "why": [{"label": k, "value": v} for k, v in why[(x, y)].most_common(3)]})
    key = (lambda r: -(r["share_a"] if r["a"]["id"] == segment else r["share_b"] if r["b"]["id"] == segment else 0)) if segment else (lambda r: -r["shared"])
    rows.sort(key=key)
    return {"metric": metric, "quarters": quarters, "wet_only": wet_only, "segment": segment, "pairs": rows[:limit], "count": len(rows)}
