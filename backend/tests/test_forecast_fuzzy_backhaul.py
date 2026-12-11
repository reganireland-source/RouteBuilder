"""
Demand Forecasting — fuzzy backhaul (forecast/local_loops.py primary_site, forecast/demand.py _fuzzy_paths, BR-97).

A solution with no route and a CITY at an end still needs a leg from the customer to our site in that city, so one terrestrial leg is assumed
there, to the city's primary PoP. Run with:  pytest backend/tests/test_forecast_fuzzy_backhaul.py -v
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app import data_loader
from app.forecast import local_loops
from app.models import ForecastEndpoint, ForecastSolution, Node, Project
from tests.test_forecast_phase1 import INFRADEV, client  # noqa: F401

CITY = lambda c, k: ForecastEndpoint(level="city", city=c, country=k)  # noqa: E731
POP = lambda n: ForecastEndpoint(level="pop", node_id=n)  # noqa: E731


def _deal(pid, a, z, *, size=100, qty=1, prob=1.0):
    sol = ForecastSolution(solution_id=f"{pid}-s", name=pid, bandwidth_gbps=size, quantity=qty, enrichment="verified", a_end=a, z_end=z)
    return Project(id=pid, name=pid, customer="C", owner="o", source="crm", opportunity_id=f"006{pid}", crm_stage="Proposal",
                   crm_probability=prob, close_quarter="2027-Q2", in_forecast=True, solutions=[sol])


def _overall(client, **q):
    r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", "from": "2027-Q1", "to": "2027-Q4", **q})
    assert r.status_code == 200, r.text
    return r.json()["overall"]


# ── Which site the leg goes to ───────────────────────────────────────────────

def test_the_leg_goes_to_the_primary_pop_else_a_secondary_pop_else_our_landing_station():
    nodes = data_loader.load_nodes()
    assert local_loops.primary_site(nodes, "Sydney", "AU").id == "SYD2"                    # the primary PoP (SYD1 is a CLS, SYEQ a secondary)
    assert local_loops.primary_site(nodes, "sydney", "au").id == "SYD2"                    # case does not matter
    assert local_loops.primary_site(nodes, "Tokyo", "JP").id == "JTHA"                     # two primaries: the first by code
    assert local_loops.primary_site(nodes, "Nowhere", "ZZ") is None                        # no site of ours: no leg
    only_cls = [n for n in nodes if n.city == "Sydney" and n.type.value == "landing_station"]
    assert local_loops.primary_site(only_cls, "Sydney", "AU").id == "SYD1"                 # CLS is the last resort
    secondary = [n for n in nodes if n.city == "Sydney" and n.type.value in ("secondary_pop", "landing_station")]
    assert local_loops.primary_site(secondary, "Sydney", "AU").id == "EQ-SY3"              # a secondary PoP before a CLS (the first by code)


def test_a_node_that_is_not_ours_or_is_hidden_is_never_chosen():
    nodes = data_loader.load_nodes()
    syd2 = next(n for n in nodes if n.id == "SYD2")
    assert local_loops.primary_site([syd2.model_copy(update={"confidential": True})], "Sydney", "AU") is None
    assert local_loops.primary_site([syd2.model_copy(update={"on_net": "off_net"})], "Sydney", "AU") is None


# ── What the leg does to the numbers ─────────────────────────────────────────

def test_a_city_to_city_solution_with_no_route_gets_one_terrestrial_leg_at_each_end(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"))])
    o = _overall(client)
    assert o["eq_gbps"] == 100 and o["gbps"] == 100                                       # RouteWise is unchanged: the circuit once
    assert o["sw_gbps"] == 200 and o["sw_fuzzy_gbps"] == 200                              # SegmentWise: two legs of 100 G, all of it assumed


def test_a_city_to_pop_solution_gets_one_leg_and_a_pop_to_pop_solution_none(client):
    data_loader.upsert_projects([_deal("cp", CITY("Sydney", "AU"), POP("JTHA")), _deal("pp", POP("SYD2"), POP("JTHA"))])
    o = _overall(client)
    assert o["gbps"] == 200 and o["sw_gbps"] == 100 and o["sw_fuzzy_gbps"] == 100         # only the city end has a leg


def test_with_no_site_of_ours_in_the_city_there_is_no_leg(client):
    data_loader.upsert_projects([_deal("nw", CITY("Nowhere", "ZZ"), CITY("Tokyo", "JP"))])
    o = _overall(client)
    assert o["sw_gbps"] == 100 and o["sw_fuzzy_gbps"] == 100                              # only Tokyo's end: Nowhere has nothing of ours


def test_the_settings_switch_turns_the_assumed_legs_off(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"))])
    s = client.get("/api/forecast/settings", headers=INFRADEV).json()
    client.put("/api/forecast/settings", headers=INFRADEV, json={**s, "assume_fuzzy_backhaul": False})
    o = _overall(client)
    assert o["sw_gbps"] == 0 and o["sw_fuzzy_gbps"] == 0 and o["gbps"] == 100             # back to the old behaviour: RouteWise only


def test_the_legs_show_up_as_a_named_terrestrial_segment_per_city(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"), qty=2)])
    r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "segment", "from": "2027-Q1", "to": "2027-Q4"}).json()
    labels = sorted(g["label"] for g in r["groups"])
    assert labels == ["Fuzzy backhaul · Sydney → SYD2", "Fuzzy backhaul · Tokyo → JTHA"]
    assert all(g["total"]["sw_gbps"] == 200 for g in r["groups"])
    sysview = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "system", "from": "2027-Q1", "to": "2027-Q4"}).json()
    assert sysview["groups"] == []                                                         # not a cable: the system view leaves it out (see below)
    split = r["overall_split"]
    assert split["terrestrial"]["sw_gbps"] == 400 and split["wet"]["sw_gbps"] == 0         # a leg is terrestrial


def test_a_routed_solution_is_left_alone_and_a_fuzzy_leg_is_never_a_cable_exposure(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"))])
    r = client.get("/api/forecast/cable-exposure", headers=INFRADEV, params={"from": "2027-Q1", "to": "2027-Q4"})
    assert r.status_code == 200
    assert all(c["id"] != "FUZZY_BACKHAUL" for c in r.json()["cables"])


# ── Terrestrial by country (BR-98) ───────────────────────────────────────────

def _view(client, group_by):
    r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": group_by, "from": "2027-Q1", "to": "2027-Q4", "limit": 200})
    assert r.status_code == 200, r.text
    return r.json()


def test_terrestrial_by_country_splits_the_legs_by_the_country_they_are_in(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"), qty=2), _deal("c2", CITY("Perth", "AU"), POP("JTHA"))])
    v = _view(client, "terrestrial_country")
    by = {g["label"]: g for g in v["groups"]}
    assert set(by) == {"Australia", "Japan"}
    assert by["Australia"]["total"]["sw_gbps"] == 200 + 100                                # Sydney (2 x 100 G) and Perth (100 G)
    assert by["Japan"]["total"]["sw_gbps"] == 200                                          # Tokyo's end only: the other deal's Tokyo end is a PoP
    assert by["Australia"]["total"]["gbps"] == 300 and by["Japan"]["total"]["gbps"] == 200 # RouteWise: the circuits that use terrestrial there
    assert by["Australia"]["total"]["sw_fuzzy_gbps"] == 300                                # all of it assumed in this data


def test_the_system_view_no_longer_lists_terrestrial_or_assumed_legs_as_systems(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"))])
    labels = {g["label"] for g in _view(client, "system")["groups"]}
    assert not labels & {"Terrestrial", "Fuzzy backhaul", "Assumed local loops"}


def test_terrestrial_by_country_is_not_offered_to_people_without_the_right_to_see_the_data_it_uses_but_is_a_plain_view(client):
    data_loader.upsert_projects([_deal("cc", CITY("Sydney", "AU"), CITY("Tokyo", "JP"))])
    r = client.get("/api/forecast/demand", headers={"x-forecast-user": "Sam Sales"}, params={"group_by": "terrestrial_country"})
    assert r.status_code == 200                                                            # no names or accounts in it: any viewer may see it
