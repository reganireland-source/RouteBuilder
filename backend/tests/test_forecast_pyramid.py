"""
Demand Forecasting — the Demand Pyramid (forecast/pyramid.py, BR-89): total → country pair → city pair → wet segments + country backhaul.

Synthetic services only. Run with:  pytest backend/tests/test_forecast_pyramid.py -v
"""
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import demand, pyramid
from tests.test_forecast_phase1 import INFRADEV, client  # noqa: F401

Q = "2027-Q1"


def _net():
    node = lambda i, c: SimpleNamespace(id=i, name=i, country=c)  # noqa: E731
    seg = lambda sid, kind, a, system: SimpleNamespace(id=sid, name=sid, type=kind, system_id=system, start_node_id=a,
                                                         design_capacity_per_fp_t=None, ownership="owned")
    return demand.Network(
        nodes={n.id: n for n in (node("SY", "AU"), node("SYC", "AU"), node("TK", "JP"), node("TKC", "JP"))},
        segments={s.id: s for s in (seg("T-AU", "terrestrial", "SY", "T"), seg("W1", "wet", "SYC", "A"), seg("W2", "wet", "SYC", "A"),
                                    seg("T-JP", "terrestrial", "TKC", "T"))},
        systems={}, sites={}, capacity={})


def _end(city, country):
    return demand.End(f"pop:{city}", city, city, country, None)


def _svc(gbps, z=("Tokyo", "JP"), paths=None, deal="d"):
    paths = [("primary", [(s, "A", "owned") for s in ("T-AU", "W1", "W2", "T-JP")])] if paths is None else paths
    return SimpleNamespace(gbps=gbps, fp=0.0, quarter=Q, band="firm", reason="serviceable", design_t=None, a=_end("Sydney", "AU"),
                           z=_end(*z), opp=SimpleNamespace(id=deal), paths=paths)


def _by_key(rows):
    return {r["key"]: r for r in rows}


def test_routewise_tiers_add_up_to_the_total_and_the_bottom_tier_overlaps():
    out = pyramid.build([_svc(100, deal="a"), _svc(40, deal="b", z=("Osaka", "JP"))], _net(), [Q], "gbps")
    assert out["total"]["value"] == pytest.approx(140)
    assert sum(r["value"] for r in out["countries"]) == pytest.approx(140) and len(out["countries"]) == 1
    assert sum(r["value"] for r in out["cities"]) == pytest.approx(140) and len(out["cities"]) == 2
    tokyo = next(r for r in out["cities"] if r["value"] == pytest.approx(100))
    blocks = [b for b in out["blocks"] if b["parent"] == tokyo["key"]]
    assert {b["label"] for b in blocks} == {"W1", "W2", "Backhaul · AU", "Backhaul · JP"}
    assert all(b["value"] == pytest.approx(100) for b in blocks)             # the full circuit under every block it uses
    assert {b["kind"] for b in blocks} == {"wet", "backhaul"}


def test_segmentwise_every_tier_adds_up_to_the_segmentwise_total():
    out = pyramid.build([_svc(100)], _net(), [Q], "sw_gbps")
    assert out["total"]["value"] == pytest.approx(400)                         # four segments
    assert sum(b["value"] for b in out["blocks"]) == pytest.approx(400)
    assert sum(r["value"] for r in out["cities"]) == pytest.approx(400)


def test_a_protect_path_over_the_same_wet_segment_counts_twice_segmentwise_once_routewise():
    paths = [("primary", [("W1", "A", "owned")]), ("protect", [("W1", "A", "owned")])]
    sw = pyramid.build([_svc(100, paths=paths)], _net(), [Q], "sw_gbps")
    rw = pyramid.build([_svc(100, paths=paths)], _net(), [Q], "gbps")
    assert sw["blocks"][0]["value"] == pytest.approx(200) and rw["blocks"][0]["value"] == pytest.approx(100)


def test_an_unrouted_circuit_has_a_block_so_the_tiers_reconcile_and_a_cable_system_is_never_a_tier():
    out = pyramid.build([_svc(50, paths=[])], _net(), [Q], "gbps")
    assert out["blocks"][0]["label"] == "No route yet" and out["blocks"][0]["kind"] == "none"
    assert set(out) == {"metric", "quarters", "total", "subregions", "countries", "cities", "blocks"}


def test_a_backhaul_block_is_per_country_of_the_segment():
    paths = [("primary", [("T-AU", "T", "owned"), ("T-JP", "T", "owned")])]
    out = pyramid.build([_svc(10, paths=paths)], _net(), [Q], "gbps")
    assert {b["label"] for b in out["blocks"]} == {"Backhaul · AU", "Backhaul · JP"}


def test_backhaul_counts_only_for_the_circuits_of_that_city_pair():
    """Looking at Sydney ↔ Tokyo must not pick up the backhaul of a circuit that is Sydney ↔ Osaka, or any other pair."""
    sydney_tokyo = _svc(100, deal="a")
    sydney_osaka = _svc(7, deal="b", z=("Osaka", "JP"), paths=[("primary", [("T-JP", "T", "owned")])])
    out = pyramid.build([sydney_tokyo, sydney_osaka], _net(), [Q], "sw_gbps")
    tokyo = next(c for c in out["cities"] if "Tokyo" in c["label"])
    jp = next(b for b in out["blocks"] if b["parent"] == tokyo["key"] and b["label"] == "Backhaul · JP")
    assert jp["value"] == pytest.approx(100)                                  # not 107
    osaka = next(c for c in out["cities"] if "Osaka" in c["label"])
    assert [b["value"] for b in out["blocks"] if b["parent"] == osaka["key"]] == [pytest.approx(7)]


def test_in_segmentwise_the_bottom_tier_adds_up_to_its_city_pair_so_it_can_line_up_under_it():
    out = pyramid.build([_svc(100, deal="a"), _svc(40, deal="b", z=("Osaka", "JP"))], _net(), [Q], "sw_gbps")
    for city in out["cities"]:
        assert sum(b["value"] for b in out["blocks"] if b["parent"] == city["key"]) == pytest.approx(city["value"])


def test_the_endpoint_returns_the_pyramid_and_rejects_an_unknown_metric(client):
    r = client.get("/api/forecast/demand/pyramid?metric=sw_eq_gbps", headers=INFRADEV)
    assert r.status_code == 200 and {"total", "subregions", "countries", "cities", "blocks"} <= set(r.json())
    assert client.get("/api/forecast/demand/pyramid?metric=nope", headers=INFRADEV).status_code == 422


def test_a_sub_region_pair_sits_above_its_country_pairs_and_adds_up_to_the_total():
    net = _net()
    out = pyramid.build([_svc(100, deal="a"), _svc(40, deal="b", z=("Singapore", "SG")), _svc(10, deal="c", z=("Auckland", "NZ"))], net, [Q], "gbps")
    assert out["total"]["value"] == pytest.approx(150)
    assert sum(r["value"] for r in out["subregions"]) == pytest.approx(150)
    by = {r["label"]: r for r in out["subregions"]}
    # Sydney (AU, Oceania) to Tokyo (JP) and Singapore (SG) are both East Asia; to Auckland (NZ) it stays inside Oceania
    assert by["East Asia ↔ Oceania"]["value"] == pytest.approx(140) and by["Oceania ↔ Oceania"]["value"] == pytest.approx(10)
    assert all(r["parent"] is None for r in out["subregions"])
    parents = {c["label"]: c["parent"] for c in out["countries"]}
    assert parents["AU ↔ JP"] == parents["AU ↔ SG"] == by["East Asia ↔ Oceania"]["key"] and parents["AU ↔ NZ"] == by["Oceania ↔ Oceania"]["key"]
