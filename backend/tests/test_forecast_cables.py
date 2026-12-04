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
