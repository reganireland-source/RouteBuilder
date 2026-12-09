# ─────────────────────────────────────────────────────────────────────────────
# forecast/pyramid.py — the Demand Pyramid (business-rules BR-89).
#
#   Total demand
#     → Sub-region pair                  the two TeleGeography sub-regions its ends are in (forecast/subregions.py, BR-92)
#       → Country pair                   the circuit's two end countries, inside its sub-region pair
#         → City pair                    inside its country pair (a market pair, BR-91)
#           → Wet segments + backhaul    inside its city pair: one block per WET segment the circuits use, and one block per
#                                        country for ALL the terrestrial backhaul there ("Country backhaul total")
#
# Cable systems are deliberately not a tier: a system (the legacy ring assets especially) can span several country pairs, so
# it would not nest. Segments do (a wet segment sits between two landings; a terrestrial one inside one country).
#
# Both bases come from the same records as the rest of Analytics: RouteWise counts a circuit once wherever it appears (so the
# first three tiers each add up to the total); SegmentWise counts every segment it uses (so each tier adds up to the SegmentWise
# total, which is larger). The caller asks for the metric of each tier: the screen shows the first three in the chosen basis and
# ALWAYS the bottom tier in SegmentWise (a RouteWise share of a segment would mean nothing), so in RouteWise it asks twice. In
# SegmentWise the bottom tier adds up to its city pair, so it can line up under it.
#
# Everything is scoped to the circuit's own country pair and city pair: a block lives under the city pair of the circuits that
# use it, so the backhaul of a Sydney ↔ Osaka circuit is never counted under Sydney ↔ Tokyo.
# ─────────────────────────────────────────────────────────────────────────────
from collections import Counter
from typing import Optional

from . import demand, subregions
from .demand import Network, Record, Service, all_segments
from .local_loops import is_loop, loop_ends

MAX_BLOCKS = 3000          # the largest blocks of the bottom tier that are sent (the rest are counted in `other`)


def _country_of(net: Network, sid: str) -> str:
    """Where a terrestrial segment is: the country of its start node (an assumed local loop: of its first end)."""
    if is_loop(sid):
        n = net.nodes.get(loop_ends(sid)[0])
    else:
        seg = net.segments.get(sid)
        n = net.nodes.get(seg.start_node_id) if seg else None
    return (n.country if n is not None and n.country else "?")


def _name(net: Network, sid: str) -> str:
    seg = net.segments.get(sid)
    return seg.name if seg else (demand.loop_label(sid) if is_loop(sid) else sid)


def build(svcs: list[Service], net: Network, quarters: list[str], metric: str) -> dict:
    subs: list[Record] = []
    countries: list[Record] = []
    cities: list[Record] = []
    country_parent: dict[str, str] = {}
    blocks: list[Record] = []
    labels: dict[str, str] = {}
    for s in svcs:
        cp_key, cp_label = demand._pair(s.a.country if s.a else "?", s.z.country if s.z else "?")
        sp_key, sp_label = demand._pair(subregions.subregion_of(s.a.country if s.a else None), subregions.subregion_of(s.z.country if s.z else None))
        country_parent[cp_key] = sp_key
        ct_key, ct_label = demand._pair(s.a.city if s.a else "?", s.z.city if s.z else "?")
        city_node = f"{cp_key}>{ct_key}"
        labels[cp_key], labels[city_node] = cp_label, ct_label
        segs = all_segments(s)
        subs.append(Record(sp_key, sp_label, s, s.design_t, segs, net))
        countries.append(Record(cp_key, cp_label, s, s.design_t, segs, net))
        cities.append(Record(city_node, ct_label, s, s.design_t, segs, net))
        if not segs:
            blocks.append(Record(f"{city_node}>none", "No route yet", s, s.design_t, (), net))
            continue
        wet = Counter(sid for sid in segs if demand._kind_of(net, sid) == "wet")
        for sid, n in wet.items():
            blocks.append(Record(f"{city_node}>wet:{sid}", _name(net, sid), s, s.design_t, (sid,) * n, net))
        by_country: dict[str, list[str]] = {}
        for sid in segs:
            if demand._kind_of(net, sid) == "terrestrial":
                by_country.setdefault(_country_of(net, sid), []).append(sid)
        for cc, sids in by_country.items():
            blocks.append(Record(f"{city_node}>bh:{cc}", f"Backhaul · {cc}", s, s.design_t, tuple(sids), net))

    def tier(recs: list[Record]) -> dict:
        return demand.aggregate(recs, quarters)

    sg, cg, tg, bg = tier(subs), tier(countries), tier(cities), tier(blocks)

    def rows(groups: dict, parent_of, kind_of=None, limit: Optional[int] = None) -> list[dict]:
        out = [{"key": k, "label": g["label"], "parent": parent_of(k), "value": g["total"][metric], "deals": g["deals"],
                **({"kind": kind_of(k)} if kind_of else {})} for k, g in groups.items()]
        out = [r for r in out if r["value"] > 1e-9]
        out.sort(key=lambda r: -r["value"])
        return out[:limit] if limit else out

    sub_rows = rows(sg, lambda k: None)
    country_rows = rows(cg, lambda k: country_parent.get(k))
    return {
        "metric": metric, "quarters": quarters,
        "total": {"value": sum(r["value"] for r in country_rows), "deals": len({s.opp.id for s in svcs})},
        "subregions": sub_rows,
        "countries": country_rows,
        "cities": rows(tg, lambda k: k.split(">")[0]),
        "blocks": rows(bg, lambda k: ">".join(k.split(">")[:2]), lambda k: "backhaul" if ">bh:" in k else "none" if k.endswith(">none") else "wet", MAX_BLOCKS),
    }
