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
# Where it sits: api/forecast_analytics.py (GET /forecast/demand/pyramid) calls build() with the
# services for the current slice, and the Demand Pyramid screen draws the tiers. The one idea: the
# same set of services is added up four times at different zoom levels, and each level carries the
# key of its parent so the screen can nest them.
from collections import Counter
from typing import Optional

from . import demand, subregions
from .demand import Network, Record, Service, all_segments
from .local_loops import is_loop, loop_ends

MAX_BLOCKS = 3000          # only the largest blocks of the bottom tier are sent; the rest are cut off in build()


def _country_of(net: Network, sid: str) -> str:
    """Where a terrestrial segment is: the country of its start node (an assumed local loop: of its first end)."""
    if is_loop(sid):
        n = net.nodes.get(loop_ends(sid)[0])
    else:
        seg = net.segments.get(sid)
        n = net.nodes.get(seg.start_node_id) if seg else None
    return (n.country if n is not None and n.country else "?")


# Label of a wet block: the segment's name, or a made-up one for an assumed local loop, or the raw
# id.
def _name(net: Network, sid: str) -> str:
    seg = net.segments.get(sid)
    return seg.name if seg else (demand.loop_label(sid) if is_loop(sid) else sid)


# Steps:
#   1. For every service, make one Record for each tier it belongs to: sub-region pair, country
#      pair, city pair, and the bottom "blocks" (wet segments and country backhaul).
#   2. Keys are built so a child can find its parent: a city key is "<country pair>><city pair>",
#      and a block key starts with its city key.
#   3. Aggregate each tier with the same demand.aggregate the other views use.
#   4. Turn each tier into plain rows, drop empty ones and sort biggest first.
def build(svcs: list[Service], net: Network, quarters: list[str], metric: str) -> dict:
    subs: list[Record] = []
    countries: list[Record] = []
    cities: list[Record] = []
    # Remembers which sub-region pair each country pair sits under, so countries can point to their
    # parent.
    country_parent: dict[str, str] = {}
    blocks: list[Record] = []
    # Display names for the keys we build below, so rows can show "Japan ↔ Australia" and not a raw
    # key.
    labels: dict[str, str] = {}
    for s in svcs:
        cp_key, cp_label = demand._pair(s.a.country if s.a else "?", s.z.country if s.z else "?")
        sp_key, sp_label = demand._pair(subregions.subregion_of(s.a.country if s.a else None), subregions.subregion_of(s.z.country if s.z else None))
        country_parent[cp_key] = sp_key
        # The city pair key is prefixed with its country pair, so a block lives only under the city
        # pair of the circuits that use it (see the header: Sydney to Osaka backhaul never lands
        # under Sydney to Tokyo).
        ct_key, ct_label = demand._pair(s.a.city if s.a else "?", s.z.city if s.z else "?")
        city_node = f"{cp_key}>{ct_key}"
        labels[cp_key], labels[city_node] = cp_label, ct_label
        segs = all_segments(s)
        # The three upper tiers all get the whole service, with every segment it uses. The
        # difference is only the key they group on, so each tier adds up to the same total in its own basis (see the header).
        subs.append(Record(sp_key, sp_label, s, s.design_t, segs, net))
        countries.append(Record(cp_key, cp_label, s, s.design_t, segs, net))
        cities.append(Record(city_node, ct_label, s, s.design_t, segs, net))
        # A service with no route still counts in the upper tiers. It gets a "No route yet" block so
        # the bottom tier adds up as well.
        if not segs:
            blocks.append(Record(f"{city_node}>none", "No route yet", s, s.design_t, (), net))
            continue
        # Counter keeps repeats: a wet segment used by both primary and protect paths appears twice
        # and is counted twice, which is the SegmentWise rule.
        wet = Counter(sid for sid in segs if demand._kind_of(net, sid) == "wet")
        for sid, n in wet.items():
            blocks.append(Record(f"{city_node}>wet:{sid}", _name(net, sid), s, s.design_t, (sid,) * n, net))
        # All the land (terrestrial) segments of one service in one country become a single
        # "Backhaul" block, rather than one block per segment.
        by_country: dict[str, list[str]] = {}
        for sid in segs:
            if demand._kind_of(net, sid) == "terrestrial":
                by_country.setdefault(_country_of(net, sid), []).append(sid)
        for cc, sids in by_country.items():
            blocks.append(Record(f"{city_node}>bh:{cc}", f"Backhaul · {cc}", s, s.design_t, tuple(sids), net))

    def tier(recs: list[Record]) -> dict:
        return demand.aggregate(recs, quarters)

    # sg, cg, tg, bg: the aggregated sub-region, country, city and block tiers.
    sg, cg, tg, bg = tier(subs), tier(countries), tier(cities), tier(blocks)

    # Plain rows for the screen: key, label, parent key, value, deal count. A tier with a tiny value
    # (under 1e-9) is dropped, then the rest are sorted with the biggest first.
    def rows(groups: dict, parent_of, kind_of=None, limit: Optional[int] = None) -> list[dict]:
        out = [{"key": k, "label": g["label"], "parent": parent_of(k), "value": g["total"][metric], "deals": g["deals"],
                **({"kind": kind_of(k)} if kind_of else {})} for k, g in groups.items()]
        out = [r for r in out if r["value"] > 1e-9]
        out.sort(key=lambda r: -r["value"])
        return out[:limit] if limit else out

    sub_rows = rows(sg, lambda k: None)
    country_rows = rows(cg, lambda k: country_parent.get(k))
    # The total is taken from the country tier. The first three tiers each add up to it, as the
    # header says.
    return {
        "metric": metric, "quarters": quarters,
        "total": {"value": sum(r["value"] for r in country_rows), "deals": len({s.opp.id for s in svcs})},
        "subregions": sub_rows,
        "countries": country_rows,
        "cities": rows(tg, lambda k: k.split(">")[0]),
        # Blocks point at their city node: the first two parts of their key (country pair, city
        # pair). Their kind says what the block
        # is: backhaul, no route yet, or a wet segment.
        "blocks": rows(bg, lambda k: ">".join(k.split(">")[:2]), lambda k: "backhaul" if ">bh:" in k else "none" if k.endswith(">none") else "wet", MAX_BLOCKS),
    }
