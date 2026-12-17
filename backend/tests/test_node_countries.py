"""Filling the two-letter country code of nodes (app/node_countries.py and POST /api/nodes/fill-countries)."""
import sys
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import node_countries
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, client  # noqa: F401


def node(i, name, city, country):
    return NS(id=i, name=name, city=city, country=country)


def test_each_rule_fills_a_code_and_the_rest_is_listed_as_unresolved():
    nodes = [node("a", "Sydney", "Sydney", "AU"),                                  # already clean: untouched
             node("b", "Perth", "Perth", "Australia"),                              # a country name
             node("c", "Tokyo2", "Tokyo", "jp"),                                    # lower-case code
             node("d", "Tokyo CLS", "Tokyo", ""),                                   # blank, but another Tokyo node says JP
             node("t1", "Tokyo main", "Tokyo", "JP"),
             node("e", "Guam Landing", "", ""),                                      # its own name says Guam
             node("f", "Mystery", "Nowhere", ""),                                    # nothing to go on
             node("g", "Seoul", "Seoul", "Korea"),                                   # an alias
             NS(id="bu", name="EAC BU China Sea", city="", country="", type="branching_unit")]   # at sea: left alone
    out = node_countries.suggest(nodes)
    got = {f["id"]: f["proposed"] for f in out["fixes"]}
    assert got == {"b": "AU", "c": "JP", "d": "JP", "e": "GU", "g": "KR"}
    assert [u["id"] for u in out["unresolved"]] == ["f"]
    assert all(f["how"] for f in out["fixes"])


def test_a_city_whose_nodes_disagree_is_not_guessed():
    nodes = [node("x", "Georgetown A", "Georgetown", "US"), node("y", "Georgetown B", "Georgetown", "GY"), node("z", "Georgetown C", "Georgetown", "")]
    assert [u["id"] for u in node_countries.suggest(nodes)["unresolved"]] == ["z"]


# The endpoint: a preview changes nothing, apply saves, and a node nobody may see is never touched by someone without InfraDev NDA.
def test_the_endpoint_previews_first_then_applies_and_never_touches_a_node_the_caller_cannot_see(client):
    from app import data_loader
    c = client
    def mk(i, country, conf=False):
        return {"id": i, "name": f"Test {i}", "lat": 1.0, "lng": 103.0, "type": "landing_station", "country": country, "city": "Zzz City", "confidential": conf}
    assert c.post("/api/nodes", headers=INFRADEV, json=mk("ZCA1", "Australia")).status_code == 201
    assert c.post("/api/nodes", headers=INFRADEV, json=mk("ZCB1", "Australia", True)).status_code == 201
    try:
        pre = c.post("/api/nodes/fill-countries", headers=FORECASTING).json()                    # forecasting does not see NDA nodes
        assert pre["applied"] is False and {f["id"] for f in pre["fixes"]} >= {"ZCA1"} and "ZCB1" not in {f["id"] for f in pre["fixes"]}
        assert next(n for n in data_loader.load_nodes() if n.id == "ZCA1").country == "Australia"      # a preview changed nothing
        done = c.post("/api/nodes/fill-countries?apply=true", headers=FORECASTING).json()
        assert done["applied"] is True
        by = {n.id: n.country for n in data_loader.load_nodes()}
        assert by["ZCA1"] == "AU" and by["ZCB1"] == "Australia"                                   # the hidden node is left alone
        assert c.post("/api/nodes/fill-countries?apply=true", headers=INFRADEV).status_code == 200
        assert {n.id: n.country for n in data_loader.load_nodes()}["ZCB1"] == "AU"                # someone who can see it fixes it
    finally:
        for i in ("ZCA1", "ZCB1"):
            c.delete(f"/api/nodes/{i}", headers=INFRADEV)
