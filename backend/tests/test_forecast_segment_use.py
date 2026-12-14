"""
Demand Forecasting — how a segment is consumed, and which segments are consumed together (forecast/segment_use.py, BR-93, BR-94).

Synthetic network and services. Run with:  pytest backend/tests/test_forecast_segment_use.py -v
"""
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import demand, segment_use
from tests.test_forecast_phase1 import INFRADEV, SALES_A, client  # noqa: F401

Q = "2027-Q1"


def _net():
    node = lambda i, city, cc: SimpleNamespace(id=i, name=i, city=city, country=cc, market=None, lat=0.0, lng=0.0)  # noqa: E731
    seg = lambda sid, a, b: SimpleNamespace(id=sid, name=sid, type="wet", system_id="SYS", start_node_id=a, end_node_id=b, design_capacity_per_fp_t=None, ownership="owned")
    return demand.Network(
        nodes={n.id: n for n in (node("SGC", "Singapore", "SG"), node("PHC", "Manila", "PH"), node("JPC", "Tokyo", "JP"), node("HKC", "Hong Kong", "HK"))},
        segments={s.id: s for s in (seg("SG-PH", "SGC", "PHC"), seg("PH-JP", "PHC", "JPC"), seg("SG-HK", "SGC", "HKC"), seg("HK-JP", "HKC", "JPC"))},
        systems={"SYS": SimpleNamespace(id="SYS", name="Sys", design_capacity_per_fp_t=None)}, sites={}, capacity={})


def _end(city, cc):
    return demand.End(f"city:{city}", city, city, cc, None)


def _svc(a, z, gbps, primary, protect=None, deal="d"):
    paths = [("primary", [(s, "SYS", "owned") for s in primary])]
    if protect:
        paths.append(("protect", [(s, "SYS", "owned") for s in protect]))
    return SimpleNamespace(gbps=gbps, fp=0.0, quarter=Q, band="firm", reason="serviceable", design_t=None, a=_end(*a), z=_end(*z),
                           opp=SimpleNamespace(id=deal), paths=paths)


SG, PH, JP, HK, ID = ("Singapore", "SG"), ("Manila", "PH"), ("Tokyo", "JP"), ("Hong Kong", "HK"), ("Jakarta", "ID")


def test_a_segments_demand_is_split_into_end_to_end_one_end_and_through():
    svcs = [_svc(SG, PH, 60, ["SG-PH"], deal="a"), _svc(SG, JP, 40, ["SG-PH", "PH-JP"], deal="b"), _svc(ID, JP, 20, ["SG-PH", "PH-JP"], deal="c")]
    out = segment_use.consumption(svcs, _net(), [Q], "SG-PH")
    assert out["total"] == pytest.approx(120) and out["deals"] == 3
    assert out["classes"] == {"end_to_end": pytest.approx(60), "one_end": pytest.approx(40), "through": pytest.approx(20)}
    by = {r["label"]: r for r in out["levels"]["city_pair"]}
    assert by["Manila ↔ Singapore"]["class"] == "end_to_end" and by["Singapore ↔ Tokyo"]["class"] == "one_end" and by["Jakarta ↔ Tokyo"]["class"] == "through"
    assert by["Singapore ↔ Tokyo"]["share"] == pytest.approx(40 / 120) and by["Singapore ↔ Tokyo"]["key"] == "Singapore|Tokyo"    # the key places it on the map
    assert [r["label"] for r in out["levels"]["country_pair"]][0] == "PH ↔ SG"                      # the biggest consumer first
    assert {r["label"] for r in out["levels"]["subregion_pair"]} == {"East Asia ↔ East Asia"}      # all of it is East Asia (South-East Asia included)


def test_a_protect_path_uses_the_segment_again_so_it_counts_again():
    out = segment_use.consumption([_svc(SG, PH, 50, ["SG-PH"], protect=["SG-HK", "HK-PH"])], _net(), [Q], "SG-PH")
    assert out["total"] == pytest.approx(50)
    out2 = segment_use.consumption([_svc(SG, PH, 50, ["SG-PH"], protect=["SG-PH"])], _net(), [Q], "SG-PH")
    assert out2["total"] == pytest.approx(100)


def test_an_unknown_segment_has_no_consumption():
    assert segment_use.consumption([], _net(), [Q], "NOPE") is None


def test_segments_used_together_share_demand_and_the_stranded_part_is_each_ones_share():
    svcs = [_svc(SG, PH, 60, ["SG-PH"], deal="a"), _svc(SG, JP, 40, ["SG-PH", "PH-JP"], deal="b"), _svc(ID, JP, 20, ["SG-PH", "PH-JP"], deal="c")]
    out = segment_use.affinity(svcs, _net(), [Q])
    assert out["count"] == 1
    p = out["pairs"][0]
    assert {p["a"]["id"], p["b"]["id"]} == {"SG-PH", "PH-JP"} and p["shared"] == pytest.approx(60)
    ab = {p["a"]["id"]: p["share_a"], p["b"]["id"]: p["share_b"]}
    assert ab["SG-PH"] == pytest.approx(60 / 120) and ab["PH-JP"] == pytest.approx(1.0)               # all of PH-JP's demand also needs SG-PH
    assert p["relation"] == "in series" and p["deals"] == 2
    assert [w["label"] for w in p["why"]] == ["Singapore ↔ Tokyo", "Jakarta ↔ Tokyo"]


def test_a_primary_and_protect_pair_is_a_protect_pair_and_a_segment_filter_narrows_the_list():
    svcs = [_svc(SG, JP, 100, ["SG-PH", "PH-JP"], protect=["SG-HK", "HK-JP"])]
    out = segment_use.affinity(svcs, _net(), [Q], min_share=0.0)
    rel = {frozenset((r["a"]["id"], r["b"]["id"])): r["relation"] for r in out["pairs"]}
    assert rel[frozenset(("SG-PH", "SG-HK"))] == "protect pair" and rel[frozenset(("SG-PH", "PH-JP"))] == "in series"
    only = segment_use.affinity(svcs, _net(), [Q], segment="SG-HK", min_share=0.0)
    assert all("SG-HK" in (r["a"]["id"], r["b"]["id"]) for r in only["pairs"]) and only["count"] == 3


def test_every_pair_is_ranked_by_shared_demand_or_by_how_tightly_tied():
    # A big pair that half overlaps (100G shared out of 200G on SG-PH), and a small pair that always travels together (5G, 5G).
    svcs = [_svc(SG, JP, 100, ["SG-PH", "PH-JP"], deal="a"), _svc(SG, PH, 100, ["SG-PH"], deal="b"), _svc(SG, JP, 5, ["SG-HK", "HK-JP"], deal="c")]
    by_demand = segment_use.affinity(svcs, _net(), [Q], min_share=0.0)
    by_tie = segment_use.affinity(svcs, _net(), [Q], min_share=0.0, sort="tied")
    first = lambda out: {out["pairs"][0]["a"]["id"], out["pairs"][0]["b"]["id"]}      # noqa: E731
    assert first(by_demand) == {"SG-PH", "PH-JP"} and by_demand["sort"] == "shared"
    assert first(by_tie) == {"SG-HK", "HK-JP"} and by_tie["pairs"][0]["jaccard"] == pytest.approx(1.0) and by_tie["sort"] == "tied"


def test_demand_beyond_the_window_is_not_counted():
    late = _svc(SG, PH, 30, ["SG-PH"])
    late.quarter = "2030-Q1"
    out = segment_use.consumption([late, _svc(SG, PH, 10, ["SG-PH"])], _net(), [Q], "SG-PH")
    assert out["total"] == pytest.approx(10)


def test_the_endpoints_return_the_consumption_and_the_affinity_and_reject_bad_input(client):
    seg = client.get("/api/segments", headers=INFRADEV).json()[0]["id"]
    r = client.get("/api/forecast/demand/segment-use", headers=INFRADEV, params={"segment_id": seg})
    assert r.status_code == 200 and set(r.json()["classes"]) == {"end_to_end", "one_end", "through"} and set(r.json()["levels"]) == {"city_pair", "country_pair", "subregion_pair"}
    assert client.get("/api/forecast/demand/segment-use", headers=INFRADEV, params={"segment_id": "NOPE"}).status_code == 404
    assert client.get("/api/forecast/demand/segment-use", headers=INFRADEV, params={"segment_id": seg, "metric": "x"}).status_code == 422
    a = client.get("/api/forecast/demand/segment-affinity", headers=SALES_A)
    assert a.status_code == 200 and {"pairs", "count", "wet_only"} <= set(a.json())
    assert client.get("/api/forecast/demand/segment-affinity", headers=SALES_A, params={"sort": "tied"}).status_code == 200
    assert client.get("/api/forecast/demand/segment-affinity", headers=SALES_A, params={"sort": "nonsense"}).status_code == 422


def test_a_crm_segment_filter_is_a_deal_filter_and_does_not_get_mistaken_for_the_segment(client):
    """`segment` on these endpoints is the CRM customer-segment filter shared by every view; the cable segment is `segment_id`."""
    seg = client.get("/api/segments", headers=INFRADEV).json()[0]["id"]
    r = client.get("/api/forecast/demand/segment-use", headers=INFRADEV, params={"segment_id": seg, "segment": "Enterprise"})
    assert r.status_code == 200 and r.json()["segment"]["id"] == seg
