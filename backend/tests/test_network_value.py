"""
Network Value (forecast/network_value.py): the best way to consume capacity, solved as a linear programme. These tests use tiny networks whose answers can
be worked out by hand. Run with:  pytest backend/tests/test_network_value.py -v
"""
import sys
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import network_value as nv


def seg(i, a, b, own="owned", km=100):
    return NS(id=i, start_node_id=a, end_node_id=b, length_km=km, ownership=own)


def run(segs, caps, ends, value, pipeline=None, market=None, region=None, **kw):
    inp = nv.Inputs(segments=segs, caps_gbps=caps, ends=ends, value_per_gbps=value, region_of=region or {p: "R" for p in value},
                    market_caps=market, pipeline=pipeline or {}, **kw)
    return nv.analyse(inp)


def pair(out, p):
    return next(x for x in out["pairs"] if x["pair"] == p)


# A line A - B - C. A circuit A to C uses BOTH segments, so selling it takes capacity from A to B and B to C.
LINE = [seg("AB", "A", "B"), seg("BC", "B", "C")]
ENDS = {("a", "AA"): "A", ("b", "BB"): "B", ("c", "CC"): "C"}


def test_one_long_circuit_beats_two_short_ones_only_when_it_pays_more_than_both_together():
    caps = {"AB": 100, "BC": 100}
    dear = run(LINE, caps, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 5}, protection_multiplier=0)
    assert pair(dear, "AA|CC")["perfect"]["gbps"] == pytest.approx(100) and "AA|BB" not in {p["pair"] for p in dear["pairs"] if p["perfect"]["gbps"] > 1}
    assert dear["stranding"]["perfect"]["max_value"]["value"] == pytest.approx(500)
    cheap = run(LINE, caps, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 3}, protection_multiplier=0)
    assert pair(cheap, "AA|BB")["perfect"]["gbps"] == pytest.approx(100) and pair(cheap, "BB|CC")["perfect"]["gbps"] == pytest.approx(100)
    assert cheap["stranding"]["perfect"]["max_value"]["value"] == pytest.approx(400)


def test_each_pair_lists_the_routes_the_allocation_uses_with_their_segments():
    out = run(LINE, {"AB": 100, "BC": 100}, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 5}, protection_multiplier=0)
    routes = pair(out, "AA|CC")["perfect"]["routes"]
    assert len(routes) == 1 and routes[0]["segs"] == ["AB", "BC"] and routes[0]["gbps"] == pytest.approx(100) and routes[0]["km"] == 200
    assert (routes[0]["a_market"], routes[0]["z_market"]) == ("a", "c") and routes[0]["protect_segs"] is None
    assert pair(out, "AA|CC")["demand"]["routes"] == []                                          # nothing in the pipeline, so no routes in the demand case


def test_the_shadow_price_of_a_segment_is_what_one_more_gbps_there_would_earn():
    caps = {"AB": 100, "BC": 100}
    out = run(LINE, caps, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 3}, protection_multiplier=0)
    assert {s["id"]: s["perfect"]["shadow"] for s in out["segments"]} == pytest.approx({"AB": 2.0, "BC": 2.0})
    big = run(LINE, caps, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 5}, protection_multiplier=0)
    shadow = {s["id"]: s["perfect"]["shadow"] for s in big["segments"]}
    assert shadow["AB"] + shadow["BC"] == pytest.approx(5.0) and min(shadow.values()) >= 2.0 - 1e-6              # the 5 a Gbps is shared between the two segments, each worth at least 2


def test_the_market_limit_caps_the_perfect_case_and_shares_it_across_the_country_pairs_in_its_region_pair():
    caps = {"AB": 100, "BC": 100}
    out = run(LINE, caps, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 5}, market={"R": 30}, protection_multiplier=0)
    assert sum(p["perfect"]["gbps"] for p in out["pairs"]) == pytest.approx(30)                              # 30 Gbps in all, whichever pair pays most
    assert pair(out, "AA|CC")["perfect"]["gbps"] == pytest.approx(30)


def test_the_demand_profile_is_limited_by_the_weighted_pipeline_and_the_gap_shows_where_to_drive_demand():
    caps = {"AB": 100, "BC": 100}
    out = run(LINE, caps, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 5}, pipeline={"AA|BB": {"unprotected": 40, "protected": 0}}, market={"R": 100}, protection_multiplier=0)
    ab = pair(out, "AA|BB")
    assert ab["demand"]["gbps"] == pytest.approx(40) and ab["pipeline_gbps"] == 40
    ac = pair(out, "AA|CC")
    assert ac["perfect"]["gbps"] == pytest.approx(100) and ac["demand"]["gbps"] == 0 and ac["gap_gbps"] == pytest.approx(100) and ac["gap_value"] == pytest.approx(500)


def test_stranding_can_be_the_better_answer_and_the_cost_of_avoiding_it_is_a_number():
    # A hub H with three spokes of 100 Gbps each. A to B pays 10 a Gbps, the other two pairs pay 1.
    segs = [seg("SA", "H", "A"), seg("SB", "H", "B"), seg("SC", "H", "C")]
    ends = {("a", "AA"): "A", ("b", "BB"): "B", ("c", "CC"): "C"}
    out = run(segs, {"SA": 100, "SB": 100, "SC": 100}, ends, {"AA|BB": 10, "BB|CC": 1, "AA|CC": 1}, protection_multiplier=0)
    best, least = out["stranding"]["perfect"]["max_value"], out["stranding"]["perfect"]["min_stranded"]
    assert best["value"] == pytest.approx(1000) and best["stranded_segments"] == 1 and best["stranded_gbps"] == pytest.approx(100)     # C's spoke is left idle
    assert least["stranded_gbps"] == pytest.approx(0, abs=1e-3) and least["value"] == pytest.approx(600)                              # every spoke full, but it earns less
    assert out["stranding"]["perfect"]["cost_of_avoiding_stranding"] == pytest.approx(400)


def test_circuits_only_run_between_two_different_countries_over_simple_paths_not_too_long():
    segs = [seg("AB", "A", "B"), seg("BC", "B", "C"), seg("AC", "A", "C", km=1000)]
    ends = {("a", "AA"): "A", ("a2", "AA"): "B", ("c", "CC"): "C"}                                       # two markets in the SAME country AA
    gr = nv.build_graph(segs, {"AB": 10, "BC": 10, "AC": 10}, ends)
    routes = nv.candidate_routes(gr, k=5, max_detour=1.5)
    assert routes and all(r.country_pair == "AA|CC" for r in routes)                                       # nothing between the two AA markets (no AA-AA)
    assert all(len(set(r.segs)) == len(r.segs) and len(set(r.nodes)) == len(r.nodes) for r in routes)       # no segment or node twice: no loops
    by_ends = {}
    for r in routes:
        by_ends.setdefault((r.a_node, r.z_node), []).append(r.km)
    assert by_ends == {("A", "C"): [200.0], ("B", "C"): [100.0]}                                             # the 1,000 km way round (and B to C via A) are silly detours: dropped


def test_leased_segments_carry_no_capacity_and_make_no_routes():
    gr = nv.build_graph([seg("AB", "A", "B", own="offnet_resell"), seg("BC", "B", "C")], {"AB": 10, "BC": 10}, ENDS)
    assert set(gr.caps) == {"BC"} and nv.candidate_routes(gr) == [] or all("AB" not in r.segs for r in nv.candidate_routes(gr))


def test_a_protected_circuit_needs_two_fully_diverse_routes_and_takes_capacity_on_both():
    segs = [seg("AB", "A", "B"), seg("BC", "B", "C"), seg("AD", "A", "D"), seg("DC", "D", "C")]
    gr = nv.build_graph(segs, {s.id: 100 for s in segs}, {("a", "AA"): "A", ("c", "CC"): "C"})
    opts = nv.options_for(nv.candidate_routes(gr, k=3, max_detour=3))
    prot = [o for o in opts if o.protect]
    assert len(prot) == 1 and set(prot[0].segs) == {"AB", "BC", "AD", "DC"}                                  # both paths, so all four segments
    # a 1.4 multiplier on 2x the capacity: with the segments free for it, protected earns 1.4 a Gbps on four segments, unprotected 1 on two
    out = run(segs, {s.id: 100 for s in segs}, {("a", "AA"): "A", ("c", "CC"): "C"}, {"AA|CC": 1.0}, protection_multiplier=1.4, max_detour=3)
    assert pair(out, "AA|CC")["perfect"]["gbps"] == pytest.approx(200) and pair(out, "AA|CC")["perfect"]["protected_gbps"] == pytest.approx(0)      # unprotected wins
    cheap = run(segs, {s.id: 100 for s in segs}, {("a", "AA"): "A", ("c", "CC"): "C"}, {"AA|CC": 1.0}, protection_multiplier=2.5, max_detour=3)
    assert cheap["stranding"]["perfect"]["max_value"]["value"] == pytest.approx(250)                         # at 2.5x, 100 protected earns 250 against 200 unprotected


# ── The endpoint: real network, synthetic prices ─────────────────────────────

from app import data_loader                                                         # noqa: E402
from app.models import MarketData, MarketRow                                        # noqa: E402
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client      # noqa: E402,F401
from tests.test_forecast_prices import _deal, _upload                               # noqa: E402

URL = "/api/forecast/network-value?quarter=2027-Q4"


def test_only_forecasting_and_infradev_may_ask_and_it_needs_the_price_file_first(client):
    assert client.get(URL, headers=SALES_A).status_code == 403
    r = client.get(URL, headers=FORECASTING)
    assert r.status_code == 200 and r.json()["ready"] is False and r.json()["needs"] == "prices"


def test_the_real_network_gives_circuits_between_countries_and_a_gap_against_the_pipeline(client):
    _upload(client, INFRADEV)                                                      # the synthetic TeleGeography prices
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1", qty=2)])              # a 2 x 100G deal Sydney (AU) to Osaka (JP)
    r = client.get(URL, headers=FORECASTING)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["ready"] and out["routes_considered"] > 0 and out["options_considered"] >= out["routes_considered"]
    assert any("No TeleGeography market file" in n for n in out["notes"])           # no market file loaded: the Perfect case is uncapped, and it says so
    pairs = {p["pair"]: p for p in out["pairs"]}
    assert all("|" in k and k.split("|")[0] != k.split("|")[1] for k in pairs)       # every pair is two different countries: no SG-SG
    aj = pairs["AU|JP"]
    for case in ("perfect", "demand"):                                                           # every route says which cables and segments it uses, by name
        for r in aj[case]["routes"]:
            assert r["segments"] and all(x["name"] and x["system"] for x in r["segments"]) and r["gbps"] > 0 and r["a_label"] and r["z_label"]
            assert all(x["kind"] == "wet" or x["kind"] == "terrestrial" for x in r["segments"]) and isinstance(r["systems"], list)
    assert aj["pipeline_gbps"] > 0 and aj["demand"]["gbps"] <= aj["pipeline_gbps"] + 1e-6           # the demand case never sells more than the pipeline
    assert out["stranding"]["perfect"]["max_value"]["value"] >= out["stranding"]["demand"]["max_value"]["value"] - 1e-6     # capacity-only can't earn less
    assert all(0 <= s["perfect"]["used"] <= s["capacity_gbps"] + 1e-6 for s in out["segments"])


def test_pipeline_that_cannot_be_priced_or_carried_is_listed_pair_by_pair_with_the_reason(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1", qty=2)])
    out = client.get(URL, headers=FORECASTING).json()
    left = out["pipeline_unpriced"]
    assert [r["gbps"] for r in left] == sorted((r["gbps"] for r in left), reverse=True)      # biggest first
    assert abs(sum(r["gbps"] for r in left) - out["pipeline_unpriced_gbps"]) < 1e-6          # the list adds up to the headline number
    assert all(r["label"] and r["reason"] for r in left)


def test_a_market_limit_caps_the_perfect_case_and_the_settings_levers_change_the_answer(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1", qty=2)])
    md = MarketData(rows=[MarketRow(sub1="East Asia", sub2="Oceania", values={"2027": 100.0}), MarketRow(sub1="East Asia", sub2="East Asia", values={"2027": 100.0}),
                          MarketRow(sub1="East Asia", sub2="South-East Asia", values={"2027": 100.0})])
    data_loader.upsert_forecast_doc("forecast_market_data", md)
    out = client.get(URL, headers=FORECASTING).json()
    assert out["params"]["market_loaded"] is True
    eao = sum(p["perfect"]["gbps"] for p in out["pairs"] if p["region_pair"] == "East Asia|Oceania")
    assert eao <= 0.10 * 100.0 + 1e-6                                              # 10% of the 100 Gbps market for that sub-region pair
    s = client.get("/api/forecast/settings", headers=INFRADEV).json()
    client.put("/api/forecast/settings", headers=FORECASTING, json={**s, "nv_market_share": 0.5})
    bigger = client.get(URL, headers=FORECASTING).json()
    assert sum(p["perfect"]["gbps"] for p in bigger["pairs"] if p["region_pair"] == "East Asia|Oceania") > eao
    client.put("/api/forecast/settings", headers=FORECASTING, json={**s, "nv_protection_multiplier": 0})
    assert client.get(URL, headers=FORECASTING).json()["params"]["protection_multiplier"] == 0


def test_an_nda_cable_never_appears_in_network_value_for_anyone_without_infradev_nda(client):
    from tests.test_nda_redaction import SECRETS, _world
    _world(client)                                                                   # a confidential cable; NDA cables are Prospective (not on-net), so they carry no capacity here
    _upload(client, INFRADEV)
    body = client.get(URL, headers=FORECASTING).text.lower()
    assert not any(secret in body for secret in SECRETS)


# A country qualifies when on-net capacity reaches it. The site at the end need not be a PoP, nor flagged ours: here Australia is reached only at an
# off-net extension site and the US only at a landing station, and both still get an end. A branching unit never does.
def test_a_country_qualifies_by_on_net_reach_not_by_pop_status():
    from app.api.forecast_network_value import _end_nodes
    def node(i, typ, country, city, on_net=None):
        return NS(id=i, type=typ, country=country, city=city, on_net=on_net, confidential=False, lat=None, lng=None)
    nodes = {n.id: n for n in (node("au", "extension_pop", "AU", "Sydney", "off_net"), node("us", "landing_station", "US", "Los Angeles"),
                               node("jp", "primary_pop", "JP", "Tokyo"), node("bu", "branching_unit", "JP", "Tokyo"), node("far", "primary_pop", "NZ", "Auckland"))}
    net = NS(nodes=nodes, market_for=lambda city, country, lat, lng: city)
    ends = _end_nodes(net, {"au", "us", "jp", "bu"})                       # NZ is not on the graph, so it gets no end
    assert ends == {("Sydney", "AU"): "au", ("Los Angeles", "US"): "us", ("Tokyo", "JP"): "jp"}


# An on-net cable with no capacity record carries nothing, and the Left out reason names the cable and says what to add.
def test_the_reason_names_an_on_net_cable_that_has_no_capacity_record():
    from app.api.forecast_network_value import _missing_record_hint
    net = NS(nodes={"a": NS(country="AU"), "b": NS(country="NZ")}, systems={"S": NS(name="Southern Cross NEXT")})
    seg_ = NS(start_node_id="a", end_node_id="b", system_id="S")
    assert "Southern Cross NEXT is on-net there but has no capacity record" in _missing_record_hint(net, [seg_], ["AU"])
    assert _missing_record_hint(net, [seg_], ["US"]) == ""


def test_sites_that_can_never_be_a_circuit_end_are_found():
    from app.api.forecast_network_value import _unusable_ends
    def node(i, name, city, country, typ="primary_pop"):
        return NS(id=i, name=name, city=city, country=country, type=typ, confidential=False)
    nodes = {n.id: n for n in (node("ok", "OK", "Sydney", "AU"), node("nocity", "NoCity", "", "AU"), node("longname", "LongName", "Perth", "Australia"),
                               node("blank", "Blank", "Perth", ""), node("bu", "BU", "", "", "branching_unit"))}
    assert _unusable_ends(NS(nodes=nodes), {"ok", "nocity", "longname", "blank", "bu"}) == ["Blank", "LongName"]       # a blank CITY is fine, a bad COUNTRY is not


# A site with no city filled in (many landing stations) is still a circuit end: it is known by its name, as everywhere else in RouteForecaster.
def test_a_site_with_no_city_is_still_a_circuit_end_known_by_its_name():
    from app.api.forecast_network_value import _end_nodes
    n = NS(id="auck", name="Auckland", type="landing_station", country="NZ", city="", on_net=None, confidential=False, lat=None, lng=None, market=None)
    net = NS(nodes={"auck": n}, market_for=lambda *a: "never used with a blank city")
    assert _end_nodes(net, {"auck"}) == {("Auckland", "NZ"): "auck"}


# No silly circuits: a route far longer than the straight line between its ends (UK to Greece by way of Asia) is dropped, however well it pays.
def test_a_route_much_longer_than_the_straight_line_between_its_ends_is_dropped():
    segs = [seg("AB", "A", "B", km=9000)]
    coords = {"A": (51.5, -0.1), "B": (37.9, 23.7)}                                  # London and Athens: about 2,400 km apart
    far = run(segs, {"AB": 100}, {("a", "AA"): "A", ("b", "BB"): "B"}, {"AA|BB": 5}, protection_multiplier=0, coords=coords, max_circuity=2.0)
    assert "AA|BB" not in {p["pair"] for p in far["pairs"]}
    ok = run([seg("AB", "A", "B", km=3500)], {"AB": 100}, {("a", "AA"): "A", ("b", "BB"): "B"}, {"AA|BB": 5}, protection_multiplier=0, coords=coords, max_circuity=2.0)
    assert pair(ok, "AA|BB")["perfect"]["gbps"] == pytest.approx(100)                # 3,500 km is under twice the straight line


# A pair the market file has no figure for is not left unlimited in the Perfect case: it is limited to the pipeline already seen for it.
def test_a_pair_with_no_market_figure_is_limited_to_its_pipeline_in_the_perfect_case():
    out = run(LINE, {"AB": 100, "BC": 100}, ENDS, {"AA|BB": 2, "BB|CC": 2, "AA|CC": 5}, protection_multiplier=0, market={"R": 1000.0},
              region={"AA|BB": "R", "BB|CC": "R", "AA|CC": "OTHER"}, pipeline={"AA|CC": {"unprotected": 30.0, "protected": 0.0}})
    assert pair(out, "AA|CC")["perfect"]["gbps"] == pytest.approx(30)                 # no figure for OTHER: only the 30 Gbps of pipeline


# A price far out of line with the rest is a mistake in the price data: it is left out, and a pair of ordinary price is kept.
def test_a_price_far_out_of_line_with_the_rest_is_flagged():
    from app.api.forecast_network_value import _implausible_prices
    value = {f"A{i}|B{i}": 4000.0 + i for i in range(10)}
    value["UK|GR"] = 37_500_000.0
    assert set(_implausible_prices(value, {}, 100)) == {"UK|GR"}
    assert _implausible_prices({"X|Y": 9e9}, {}, 100) == {}                           # too few pairs to judge by
