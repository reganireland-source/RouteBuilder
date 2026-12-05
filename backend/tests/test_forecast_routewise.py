"""
Demand Forecasting — RouteWise and SegmentWise demand (spec §30).

You SELL RouteWise (the capacity of the end-to-end circuit, counted once) and you BUILD and PLAN SegmentWise (the
capacity of every segment the circuit uses, summed, wet and terrestrial apart). A 100G circuit over 2 terrestrial and
2 wet hops is 100G RouteWise and 400G SegmentWise — 200G wet and 200G terrestrial. Both numbers are always reported.
"""
import json
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import demand
from tests.test_forecast_phase1 import INFRADEV, SALES_A, client  # noqa: F401
from tests.test_forecast_phase2_4 import _routed_deal

Q = "2027-Q1"


def _net():
    seg = lambda sid, kind, system, design=None: SimpleNamespace(  # noqa: E731
        id=sid, name=sid, type=kind, system_id=system, design_capacity_per_fp_t=design, ownership="owned")
    segments = {s.id: s for s in (seg("W1", "wet", "A"), seg("W2", "wet", "A"), seg("T1", "terrestrial", "T"), seg("T2", "terrestrial", "T"),
                                  seg("W3", "wet", "B", 10.0))}
    return demand.Network(nodes={}, segments=segments, systems={}, sites={}, capacity={})


def _svc(paths, gbps=100.0, fp=0.0, reason="serviceable"):
    return SimpleNamespace(gbps=gbps, fp=fp, quarter=Q, band="firm", reason=reason, design_t=None, a=None, z=None,
                           opp=SimpleNamespace(id="o1"), paths=paths)


def _path(*ids):
    return ("primary", [(i, {"W": "A", "T": "T"}[i[0]] if i[0] in "WT" else "?", "owned") for i in ids])


def _agg(svcs, group_by="reason"):
    return demand.aggregate(demand.records(svcs, group_by, _net()), [Q])


def test_a_100g_circuit_over_2_wet_and_2_terrestrial_hops_is_100g_routewise_and_400g_segmentwise():
    g = _agg([_svc([_path("W1", "T1", "W2", "T2")])])["serviceable"]
    assert g["total"]["gbps"] == pytest.approx(100)                       # RouteWise: the circuit, once
    assert g["total"]["sw_gbps"] == pytest.approx(400)                    # SegmentWise: all four segments
    assert g["segment_split"]["wet"]["sw_gbps"] == pytest.approx(200)
    assert g["segment_split"]["terrestrial"]["sw_gbps"] == pytest.approx(200)
    assert g["total"]["sw_eq_gbps"] == pytest.approx(400)


def test_a_protect_path_adds_its_own_segments_to_segmentwise_but_not_to_routewise():
    svc = _svc([_path("W1", "T1"), ("protect", _path("W2", "T2")[1])])
    g = _agg([svc])["serviceable"]
    assert g["total"]["gbps"] == pytest.approx(100) and g["total"]["sw_gbps"] == pytest.approx(400)


def test_unrouted_demand_has_routewise_but_no_segmentwise():
    g = _agg([_svc([], reason="unrouted")])["unrouted"]
    assert g["total"]["gbps"] == pytest.approx(100) and g["total"]["sw_gbps"] == 0


def test_the_segment_rows_add_up_to_segmentwise_not_routewise():
    svcs = [_svc([_path("W1", "T1", "W2", "T2")])]
    by_seg = _agg(svcs, "segment")
    assert {k: g["total"]["gbps"] for k, g in by_seg.items()} == {"W1": 100, "T1": 100, "W2": 100, "T2": 100}
    assert sum(g["total"]["sw_gbps"] for g in by_seg.values()) == pytest.approx(400)      # = SegmentWise of the circuit
    assert sum(g["total"]["gbps"] for g in by_seg.values()) == pytest.approx(400)         # so summing rows is never RouteWise
    assert _agg(svcs)["serviceable"]["total"]["gbps"] == pytest.approx(100)


def test_a_system_row_is_routewise_once_and_segmentwise_over_that_systems_segments():
    by_sys = _agg([_svc([_path("W1", "T1", "W2", "T2")])], "system")
    assert by_sys["A"]["total"]["gbps"] == pytest.approx(100) and by_sys["A"]["total"]["sw_gbps"] == pytest.approx(200)
    assert by_sys["A"]["segment_split"]["wet"]["sw_gbps"] == pytest.approx(200)
    assert by_sys["T"]["segment_split"]["terrestrial"]["sw_gbps"] == pytest.approx(200)


def test_segmentwise_fibre_converts_segment_by_segment_with_each_segments_own_design_capacity():
    svc = _svc([("primary", [("W3", "B", "owned"), ("W1", "A", "owned")])], gbps=0.0, fp=1.0)
    g = _agg([svc])["serviceable"]
    # W3 converts at 10T per FP; W1 has no design capacity, so only its fibre pairs count
    assert g["total"]["sw_fp"] == pytest.approx(2)
    assert g["total"]["sw_eq_gbps"] == pytest.approx(10000)
    assert g["total"]["sw_eq_fp"] == pytest.approx(2)


# ── through the API ──────────────────────────────────────────────────────────

def test_the_demand_view_reports_both_bases_with_the_wet_and_terrestrial_split(client):
    deal, seg, route = _routed_deal(client, SALES_A)                       # a 100G, 100% probability circuit
    segs = {s["id"]: s for s in json.loads((client.data_dir / "segments.json").read_text())}
    kinds = [segs[s["segment_id"]]["type"] for s in route["segments"]]
    view = client.get(f"/api/forecast/demand?group_by=city_pair&from={Q}&to=2027-Q4", headers=INFRADEV).json()
    assert view["overall"]["gbps"] == pytest.approx(100)                                  # RouteWise
    assert view["overall"]["sw_gbps"] == pytest.approx(100 * len(kinds))                  # SegmentWise
    split = view["overall_split"]
    assert split["wet"]["sw_gbps"] == pytest.approx(100 * kinds.count("wet"))
    assert split["terrestrial"]["sw_gbps"] == pytest.approx(100 * kinds.count("terrestrial"))
    g = view["groups"][0]
    assert g["total"]["gbps"] == pytest.approx(100) and g["total"]["sw_gbps"] == pytest.approx(100 * len(kinds))
    assert g["segment_split"]["wet"]["sw_gbps"] + g["segment_split"]["terrestrial"]["sw_gbps"] == pytest.approx(g["total"]["sw_gbps"])
    assert view["unrouted"] is None or view["unrouted"]["gbps"] == 0


def test_protected_circuit_doubles_segmentwise_footprint_and_not_routewise(client):
    from tests.test_forecast_phase1 import _deal, _option, _solution
    from tests.test_forecast_phase2_4 import _a_route
    _, route = _a_route(client)
    deal = _deal(client, SALES_A, crm_probability=1.0)
    sid, _ = _solution(client, SALES_A, deal["id"], bandwidth_gbps=100, rfs_quarter=Q, protected=True)
    assert _option(client, SALES_A, deal["id"], sid, route, protect_route_snapshot=route).status_code == 201
    view = client.get(f"/api/forecast/demand?group_by=reason&from={Q}&to=2027-Q4", headers=INFRADEV).json()
    n = len(route["segments"])
    assert view["overall"]["gbps"] == pytest.approx(100) and view["overall"]["sw_gbps"] == pytest.approx(100 * n * 2)


def test_ranking_can_follow_either_basis_and_drilldown_carries_both(client):
    deal, seg, route = _routed_deal(client, SALES_A)
    for basis in ("route", "segment"):
        r = client.get(f"/api/forecast/demand?group_by=city_pair&basis={basis}&from={Q}&to=2027-Q4", headers=INFRADEV)
        assert r.status_code == 200 and r.json()["basis"] == basis
    g = client.get(f"/api/forecast/demand?group_by=city_pair&from={Q}&to=2027-Q4", headers=INFRADEV).json()["groups"][0]
    dd = client.get(f"/api/forecast/demand/drilldown?group_by=city_pair&key={g['key']}&quarter={Q}&metric=sw_eq_gbps", headers=INFRADEV).json()
    c = dd["contributors"][0]["values"]
    assert c["gbps"] == pytest.approx(100) and c["sw_gbps"] == pytest.approx(g["total"]["sw_gbps"])


def test_the_unmet_view_keeps_both_bases(client):
    _routed_deal(client, SALES_A)
    out = client.get(f"/api/forecast/unmet?from={Q}&to=2027-Q4", headers=INFRADEV).json()
    served = out["by_reason"]["serviceable"]["total"]
    assert served["gbps"] == pytest.approx(100) and served["sw_gbps"] >= served["gbps"]


# ── a deal row names the cable systems the deal drives ───────────────────────

def test_a_deal_row_lists_its_top_cable_systems_wet_ones_first(client):
    deal, seg, route = _routed_deal(client, SALES_A)
    segs = {s["id"]: s for s in json.loads((client.data_dir / "segments.json").read_text())}
    wet = {s["system_id"] for s in route["segments"] if segs[s["segment_id"]]["type"] == "wet"}
    rows = client.get("/api/forecast/deals?page_size=200", headers=INFRADEV).json()["items"]
    row = next(r for r in rows if r["id"] == deal["id"])
    got = row["top_systems"]
    assert 1 <= len(got) <= 3 and {g["id"] for g in got} <= wet                   # wet systems only, at most three
    assert all(g["name"] and g["circuits"] > 0 for g in got)
    assert row["solution_count"] >= 1
