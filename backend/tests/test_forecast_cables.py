"""
Cable types (spec §32) and locked vs fungible demand (spec §33).

Three kinds of cable system: Available (contracted or leasable), Prospective (publicly known, no rights — formerly "Target Cable") and
InfraDev NDA (confidential, code-named). A system's type is derived from its segments. Demand on a cable is LOCKED when no option of the
solution avoids it, FUNGIBLE when one does.
"""
import sys
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import cable_types, demand
from tests.test_forecast_phase1 import INFRADEV, SALES_A, client  # noqa: F401
from tests.test_forecast_phase2_4 import _routed_deal

Q = "2027-Q1"


def _seg(sid, system, own="owned", kind="wet"):
    return NS(id=sid, system_id=system, ownership=own, type=kind, design_capacity_per_fp_t=None, name=sid)


def _sys(sid, confidential=False, rfs_status="in_service", rfs_quarter=None, code_name=None):
    return NS(id=sid, name=sid.title(), confidential=confidential, rfs_status=rfs_status, rfs_quarter=rfs_quarter, code_name=code_name,
              design_capacity_per_fp_t=None)


# ── the type of a system is derived from its segments ─────────────────────────

def test_a_systems_type_is_derived_from_the_rights_on_its_segments():
    segs = [_seg("a1", "A", "owned"), _seg("a2", "A", "target"), _seg("l1", "L", "leasable"), _seg("p1", "P", "target"), _seg("p2", "P", "target")]
    a = cable_types.system_type(_sys("A"), segs)
    assert (a["type"], a["state"], a["mixed"], a["prospective_segments"]) == ("available", "contracted", True, ["a2"])      # a mixed cable
    assert cable_types.system_type(_sys("L"), segs)["state"] == "leasable"
    assert cable_types.system_type(_sys("P"), segs)["type"] == "prospective"
    nda = cable_types.system_type(_sys("P", confidential=True), segs)
    assert nda["type"] == "nda" and cable_types.label_of(nda) == "InfraDev NDA"
    assert cable_types.label_of(a) == "Available · Contracted"


def test_a_confidential_cable_shows_its_code_name_only_to_infradev_nda():
    sy = _sys("SECRET", confidential=True, code_name="Project Kestrel")
    assert cable_types.display_name(sy, True) == "Project Kestrel"
    assert cable_types.display_name(sy, False, {"SECRET": 3}) == "NDA cable 3"
    assert cable_types.display_name(_sys("PLAIN"), False) == "Plain"


# ── locked vs fungible ────────────────────────────────────────────────────────

def _net():
    systems = {s.id: s for s in (_sys("X"), _sys("Y"), _sys("P", rfs_status="planned", rfs_quarter="2028-Q2"))}
    segs = {s.id: s for s in (_seg("x1", "X"), _seg("y1", "Y"), _seg("p1", "P", "target"))}
    return demand.Network(nodes={}, segments=segs, systems=systems, sites={}, capacity={})


def _opt(opp, sol, option, seg, system, gbps, quarter=Q):
    return NS(opp=NS(id=opp), solution_id=sol, option_id=option, gbps=gbps, fp=0.0, quarter=quarter, band="firm", reason="serviceable",
              design_t=None, paths=[("primary", [(seg, system, "owned")])])


def _exposure(svcs, last="2027-Q4"):
    return demand.cable_exposure(svcs, _net(), last)


def test_demand_is_fungible_when_another_option_avoids_the_cable():
    ex = _exposure([_opt("d", "s", "o1", "x1", "X", 60.0), _opt("d", "s", "o2", "y1", "Y", 40.0)])
    assert ex["X"]["exposed"]["gbps"] == pytest.approx(60) and ex["X"]["fungible"]["gbps"] == pytest.approx(60)
    assert ex["X"]["locked"]["gbps"] == 0 and ex["Y"]["fungible"]["gbps"] == pytest.approx(40)


def test_demand_is_locked_when_every_option_uses_the_cable_and_a_single_option_is_flagged():
    two = _exposure([_opt("d", "s", "o1", "x1", "X", 50.0), _opt("d", "s", "o2", "x1", "X", 50.0)])
    assert two["X"]["locked"]["gbps"] == pytest.approx(100) and two["X"]["locked_single"]["gbps"] == 0
    one = _exposure([_opt("d", "s", "o1", "x1", "X", 100.0)])
    assert one["X"]["locked_single"]["gbps"] == pytest.approx(100) and one["X"]["locked"]["gbps"] == 0


def test_a_fallback_on_a_cable_that_is_late_counts_but_is_flagged():
    late = _exposure([_opt("d", "s", "o1", "x1", "X", 60.0), _opt("d", "s", "o2", "p1", "P", 40.0)])       # P is ready 2028-Q2, needed 2027-Q1
    assert late["X"]["fungible_late"]["gbps"] == pytest.approx(60) and late["X"]["fungible"]["gbps"] == 0
    on_time = _exposure([_opt("d", "s", "o1", "x1", "X", 60.0, quarter="2028-Q3"), _opt("d", "s", "o2", "p1", "P", 40.0, quarter="2028-Q3")], "2028-Q4")
    assert on_time["X"]["fungible"]["gbps"] == pytest.approx(60) and on_time["X"]["fungible_late"]["gbps"] == 0


def test_each_solution_is_judged_on_its_own_options_and_zero_demand_options_are_not_fallbacks():
    ex = _exposure([_opt("d", "s1", "o1", "x1", "X", 50.0), _opt("d", "s1", "o2", "y1", "Y", 50.0),
                    _opt("d", "s2", "o3", "x1", "X", 30.0), _opt("e", "s3", "o4", "x1", "X", 20.0), _opt("e", "s3", "o5", "y1", "Y", 0.0)])
    assert ex["X"]["fungible"]["gbps"] == pytest.approx(50)                  # s1 has Y to fall back on
    assert ex["X"]["locked_single"]["gbps"] == pytest.approx(30 + 20)        # s2 has one option; s3's other option carries no demand
    assert ex["X"]["deals"] == 2 and ex["X"]["solutions"] == 3


def test_segmentwise_exposure_counts_only_the_segments_on_that_cable():
    svc = _opt("d", "s", "o1", "x1", "X", 100.0)
    svc.paths = [("primary", [("x1", "X", "owned"), ("y1", "Y", "owned")])]
    ex = _exposure([svc])
    assert ex["X"]["exposed"]["gbps"] == pytest.approx(100) and ex["X"]["exposed"]["sw_gbps"] == pytest.approx(100)    # RouteWise once; its own segment
    assert ex["Y"]["exposed"]["sw_gbps"] == pytest.approx(100)


# ── through the API ───────────────────────────────────────────────────────────

def test_the_exposure_view_reports_a_single_option_deal_as_locked_with_the_cables_type(client):
    deal, seg, route = _routed_deal(client, SALES_A)
    out = client.get(f"/api/forecast/cable-exposure?from={Q}&to=2027-Q4", headers=INFRADEV).json()
    used = {s["system_id"] for s in route["segments"]} - {"TERRESTRIAL"}
    assert used and {c["id"] for c in out["cables"]} == used
    for c in out["cables"]:
        assert c["locked_single"]["gbps"] == pytest.approx(100) and c["fungible"]["gbps"] == 0 and c["at_risk"]["gbps"] == pytest.approx(100)
        assert c["type"] in ("available", "prospective") and c["name"]
    assert set(out["by_type"]) == {"available_contracted", "available_leasable", "prospective", "nda"}


# ── InfraDev NDA cables: confidential, never routed or shown without InfraDev NDA (spec §32) ──

FORECASTING = {**INFRADEV, "x-forecast-user": "Fred Forecast", "x-forecast-view-as": "forecasting"}
NDA_SYSTEM, NDA_SEGMENT = "PROJKESTREL", "PROJKESTREL-SG-HK"


def _make_nda_cable(client):
    """A confidential cable between Singapore (KTLS) and Hong Kong (HKCC), made by InfraDev NDA."""
    r = client.post("/api/systems", headers=INFRADEV, json={
        "id": NDA_SYSTEM, "name": "Real Secret Name", "description": "confidential", "confidential": True, "code_name": "Project Kestrel"})
    assert r.status_code == 201, r.text
    r = client.post("/api/segments", headers=INFRADEV, json={
        "id": NDA_SEGMENT, "name": "Kestrel SG-HK", "system_id": NDA_SYSTEM, "start_node_id": "KTLS", "end_node_id": "HKCC", "type": "wet",
        "length_km": 2600, "reliability": 0.99, "cost_weight": 1, "ownership": "target"})
    assert r.status_code == 201, r.text


def test_only_infradev_nda_can_make_a_confidential_cable(client):
    r = client.post("/api/systems", headers=FORECASTING, json={"id": "SNEAKY", "name": "x", "description": "x", "confidential": True})
    assert r.status_code == 403
    _make_nda_cable(client)
    assert client.put(f"/api/systems/{NDA_SYSTEM}", headers=FORECASTING, json={"description": "peek"}).status_code == 403


def test_the_public_network_lists_leave_out_a_confidential_cable_for_anyone_without_infradev_nda(client):
    _make_nda_cable(client)
    ids = lambda path, h: {x.get("id") or x.get("segment_id") for x in client.get(path, headers=h).json()}  # noqa: E731
    assert NDA_SYSTEM in ids("/api/systems", INFRADEV) and NDA_SEGMENT in ids("/api/segments", INFRADEV)
    assert NDA_SYSTEM not in ids("/api/systems", FORECASTING) and NDA_SEGMENT not in ids("/api/segments", FORECASTING)
    assert NDA_SYSTEM not in ids("/api/systems", {}) and NDA_SEGMENT not in ids("/api/segments", {})


def test_a_confidential_cable_is_never_routed_over_unless_infradev_nda_asks(client):
    _make_nda_cable(client)
    ask = {"start_node_id": "KTLS", "end_node_id": "HKCC", "must_include_systems": [NDA_SYSTEM], "include_nda_cables": True}
    plain = client.post("/api/routes", json={"start_node_id": "KTLS", "end_node_id": "HKCC", "include_target_cables": True}).json()
    assert all(s["system_id"] != NDA_SYSTEM for r in plain["routes"] for s in r["segments"])
    denied = client.post("/api/routes", headers=FORECASTING, json=ask)
    assert denied.status_code != 200 or not denied.json()["routes"]
    allowed = client.post("/api/routes", headers=INFRADEV, json=ask).json()
    assert allowed["routes"] and any(s["system_id"] == NDA_SYSTEM for s in allowed["routes"][0]["segments"])


def _nda_deal(client):
    from tests.test_forecast_phase1 import _deal, _solution
    route = client.post("/api/routes", headers=INFRADEV, json={
        "start_node_id": "KTLS", "end_node_id": "HKCC", "must_include_systems": [NDA_SYSTEM], "include_nda_cables": True}).json()["routes"][0]
    deal = _deal(client, INFRADEV, crm_probability=1.0)
    sid, _ = _solution(client, INFRADEV, deal["id"], bandwidth_gbps=100, rfs_quarter=Q)
    return deal, sid, route


def test_an_option_on_a_confidential_cable_is_infradev_nda_only_and_makes_the_deal_an_nda_deal(client):
    from tests.test_forecast_phase1 import _option
    _make_nda_cable(client)
    deal, sid, route = _nda_deal(client)
    assert _option(client, FORECASTING, deal["id"], sid, route).status_code in (403, 404)       # not theirs to add
    r = _option(client, INFRADEV, deal["id"], sid, route)
    assert r.status_code == 201, r.text
    assert client.get(f"/api/forecast/opportunities/{deal['id']}", headers=INFRADEV).json()["nda"] is True


def test_demand_on_a_confidential_cable_is_counted_but_named_only_for_infradev_nda(client):
    from tests.test_forecast_phase1 import _option
    _make_nda_cable(client)
    deal, sid, route = _nda_deal(client)
    assert _option(client, INFRADEV, deal["id"], sid, route).status_code == 201
    q = f"from={Q}&to=2027-Q4"
    mine = client.get(f"/api/forecast/cable-exposure?{q}", headers=INFRADEV).json()["cables"]
    theirs = client.get(f"/api/forecast/cable-exposure?{q}", headers=FORECASTING).json()["cables"]
    kestrel = next(c for c in mine if c["type"] == "nda")
    assert kestrel["name"] == "Project Kestrel" and kestrel["id"] == NDA_SYSTEM
    anon = next(c for c in theirs if c["type"] == "nda")
    # Decisions D1/D2: the code name is the shareable display name, the id an opaque one (never the real id), the real names stay hidden.
    assert anon["name"] == "Project Kestrel" and anon["id"].startswith("nda-") and anon["id"] != NDA_SYSTEM
    assert anon["exposed"]["gbps"] == pytest.approx(kestrel["exposed"]["gbps"])
    for view in ("system", "segment"):
        groups = client.get(f"/api/forecast/demand?group_by={view}&{q}&limit=500", headers=FORECASTING).json()["groups"]
        text = " ".join(g["label"] for g in groups)
        assert "Project Kestrel" in text and "Real Secret" not in text and "SG-HK" not in text
        assert NDA_SYSTEM not in " ".join(g["key"] for g in groups) and NDA_SEGMENT not in " ".join(g["key"] for g in groups)


# ── assumed local loops for leased landings (spec §32) ───────────────────────

def _node(nid, city, owner, kind="landing_station", country="XX", on_net="on_net"):
    """A node. `on_net` is the ownership flag that says whether the site is ours (decision D7): the owner string plays no part."""
    from app.models import Node
    return Node(id=nid, name=nid, lat=1.0, lng=1.0, type=kind, country=country, city=city, owner=owner, on_net=on_net)


def _lease_seg(sid, a, b, own="offnet_resell"):
    from app.models import CableSegment
    return CableSegment(id=sid, name=sid, system_id="PARTNER", start_node_id=a, end_node_id=b, type="wet", length_km=1000,
                        reliability=0.99, cost_weight=1, ownership=own)


def test_a_leased_cables_partner_landing_gets_a_loop_to_each_of_our_sites_in_that_city():
    from app.forecast.local_loops import assumed_loops, is_loop, loop_ends
    nodes = [_node("PCLS", "Jakarta", "Telkom", on_net="off_net"), _node("FAR", "Elsewhere", "Telkom", country="YY", on_net="off_net"),
             _node("OURCLS", "Jakarta", "Telstra"), _node("OURP1", "Jakarta", "Telstra International", "primary_pop"),
             _node("OURP2", "Jakarta", "Telstra", "secondary_pop"), _node("OUREXT", "Jakarta", "Telstra", "extension_pop"),
             _node("THEIRS", "Jakarta", "Equinix", "primary_pop", on_net="off_net")]
    loops = assumed_loops(nodes, [_lease_seg("s1", "PCLS", "FAR")])
    assert {s.id for s in loops} == {"LOOP:PCLS>OURCLS", "LOOP:PCLS>OURP1", "LOOP:PCLS>OURP2"}       # our CLS, primary and secondary PoPs only
    one = loops[0]
    assert is_loop(one.id) and loop_ends(one.id)[0] == "PCLS" and one.type.value == "terrestrial"
    assert one.ownership.value == "offnet_resell" and one.system_id == "LOCAL_LOOP"                    # never counted as owned
    assert all(s.cost_weight > 10 for s in loops)                                                       # dear: real backhaul wins


def test_no_loop_without_a_site_of_ours_in_the_city_or_for_landings_that_are_not_a_leased_partners():
    from app.forecast.local_loops import assumed_loops
    base = [_node("PCLS", "Jakarta", "Telkom", on_net="off_net"), _node("FAR", "Elsewhere", "Telkom", country="YY", on_net="off_net")]
    assert assumed_loops(base, [_lease_seg("s1", "PCLS", "FAR")]) == []                                  # none of ours there: stays "no presence"
    ours = [*base, _node("OUR", "Jakarta", "Telstra", "primary_pop")]
    assert assumed_loops(ours, [_lease_seg("s1", "PCLS", "FAR", own="owned")]) == []                     # an owned cable needs no assumption
    assert assumed_loops(ours, [_lease_seg("s1", "PCLS", "FAR", own="consortium")]) == []
    assert [s.id for s in assumed_loops(ours, [_lease_seg("s1", "PCLS", "FAR", own="leasable")])] == ["LOOP:PCLS>OUR"]
    mine = [_node("MYCLS", "Jakarta", "Telstra"), _node("OUR", "Jakarta", "Telstra", "primary_pop"), _node("FAR", "Elsewhere", "Telkom", country="YY", on_net="off_net")]
    assert assumed_loops(mine, [_lease_seg("s1", "MYCLS", "FAR")]) == []                                 # we already own that landing


def test_whose_sites_are_ours_is_read_off_the_nodes_ownership_flag_not_an_owner_list():
    from app.forecast.local_loops import is_ours
    assert is_ours(_node("A", "Jakarta", "Acme Telecom", on_net="on_net"))                              # flagged on-net: ours, whatever the owner says
    assert not is_ours(_node("B", "Jakarta", "Telstra", on_net="off_net"))                              # flagged off-net: a partner's, even owned by "Telstra"
    assert is_ours(_node("C", "Jakarta", "", on_net=None))                                              # no flag, a real site: ours
    assert is_ours(_node("D", "Jakarta", "Anyone", on_net=None))
    assert not is_ours(_node("E", "Jakarta", "Telstra", kind="off_net", on_net=None))                   # no flag, but typed off-net: not ours


def test_a_landing_flagged_off_net_gets_a_loop_to_our_on_net_site_in_the_same_city_and_an_on_net_landing_does_not():
    from app.forecast.local_loops import assumed_loops
    nodes = [_node("PARTNER", "Jakarta", "Telkom", on_net="off_net"), _node("MINE", "Jakarta", "Telkom", on_net="on_net"),
             _node("OURPOP", "Jakarta", "Telstra", "primary_pop", on_net="on_net"), _node("FAR", "Elsewhere", "Telkom", country="YY", on_net="off_net")]
    loops = assumed_loops(nodes, [_lease_seg("s1", "PARTNER", "FAR"), _lease_seg("s2", "MINE", "FAR")])
    # PARTNER (off-net) loops to each on-net site of the city; MINE (on-net, although its owner is the partner's name) needs none.
    assert {s.id for s in loops} == {"LOOP:PARTNER>MINE", "LOOP:PARTNER>OURPOP"}
    assert not any(s.start_node_id == "MINE" for s in loops)


def test_the_retired_our_owners_setting_is_accepted_in_config_and_ignored(client):
    r = client.put("/api/config", headers=INFRADEV, json={"our_owners": ["Acme"]})
    assert r.status_code == 200, r.text
    assert "our_owners" not in client.get("/api/config").json() or client.get("/api/config").json()["our_owners"] != ["Acme"]
    assert client.put("/api/config", headers=INFRADEV, json={"our_owners": "not even a list"}).status_code == 200      # no longer validated
    from app.forecast.local_loops import assumed_loops
    nodes = [_node("PCLS", "Jakarta", "Telkom", on_net="off_net"), _node("OUR", "Jakarta", "Acme Telecom", "primary_pop"), _node("FAR", "E", "Telkom", country="YY", on_net="off_net")]
    assert [s.id for s in assumed_loops(nodes, [_lease_seg("s", "PCLS", "FAR")])] == ["LOOP:PCLS>OUR"]


def test_route_search_uses_assumed_loops_only_when_asked_and_a_loop_is_a_terrestrial_hop(client):
    # PBAT (PLDT's landing) is a partner's; NSGU in the same city is ours. Ours is the on_net flag (the seed data states none).
    assert client.put("/api/nodes/PBAT", headers=INFRADEV, json={"on_net": "off_net"}).status_code == 200
    base = {"start_node_id": "PBAT", "end_node_id": "NSGU"}
    plain = client.post("/api/routes", json=base).json()
    assert all(not s["segment_id"].startswith("LOOP:") for r in plain["routes"] for s in r["segments"])
    asked = client.post("/api/routes", json={**base, "include_assumed_loops": True}).json()
    loop_routes = [r for r in asked["routes"] if any(s["segment_id"].startswith("LOOP:") for s in r["segments"])]
    assert loop_routes
    seg = next(s for s in loop_routes[0]["segments"] if s["segment_id"].startswith("LOOP:"))
    assert seg["type"] == "terrestrial" and seg["ownership"] == "offnet_resell" and seg["system_id"] == "LOCAL_LOOP"


def test_segmentwise_counts_a_loop_as_terrestrial_and_the_demand_views_label_it():
    from app.forecast.local_loops import LOOP_SYSTEM
    net = demand.Network(nodes={}, segments={}, systems={}, sites={}, capacity={})
    svc = NS(opp=NS(id="d"), solution_id="s", option_id="o", gbps=100.0, fp=0.0, quarter=Q, band="firm", reason="serviceable", design_t=None,
             paths=[("primary", [("LOOP:PCLS>OUR", LOOP_SYSTEM, "offnet_resell")])], a=None, z=None)
    seg = demand.aggregate(demand.records([svc], "segment", net), [Q])["LOOP:PCLS>OUR"]
    assert seg["label"] == "Assumed local loop PCLS → OUR" and seg["segment_split"]["terrestrial"]["sw_gbps"] == pytest.approx(100)
    # An assumed loop is not a cable: the system view leaves it out (BR-98), and the terrestrial view counts it (here the node is unknown, so no country).
    assert demand.aggregate(demand.records([svc], "system", net), [Q]) == {}
    terr = demand.aggregate(demand.records([svc], "terrestrial_country", net), [Q])
    assert terr["?"]["label"] == "Unknown country" and terr["?"]["segment_split"]["terrestrial"]["sw_gbps"] == pytest.approx(100)


def test_only_infradev_nda_can_make_or_change_a_confidential_landing(client):
    node = {"id": "NDAL1", "name": "Secret Landing", "lat": 1.0, "lng": 103.0, "type": "landing_station", "country": "SG", "confidential": True}
    assert client.post("/api/nodes", headers=FORECASTING, json=node).status_code == 403
    assert client.post("/api/nodes", headers=INFRADEV, json=node).status_code == 201
    # Anyone can still edit an ordinary node, and a PUT that does not mention `confidential` is not an NDA request.
    assert client.put("/api/nodes/KTLS", headers=FORECASTING, json={"description": "ok"}).status_code == 200
    assert client.put("/api/nodes/KTLS", headers=FORECASTING, json={"confidential": True}).status_code == 403
    assert client.put("/api/nodes/NDAL1", headers=FORECASTING, json={"description": "peek"}).status_code == 403
    assert client.put("/api/nodes/NDAL1", headers=INFRADEV, json={"description": "fine"}).status_code == 200
    ids = lambda h: {n["id"] for n in client.get("/api/nodes", headers=h).json()}  # noqa: E731
    assert "NDAL1" in ids(INFRADEV) and "NDAL1" not in ids(FORECASTING)
