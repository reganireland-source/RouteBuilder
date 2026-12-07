"""
Demand Forecasting — the Projection overlay (forecast/projection.py, BR-90): a Monte Carlo of deal win / lose and quarter slip.

Synthetic records only. Run with:  pytest backend/tests/test_forecast_projection.py -v
"""
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import demand, projection
from tests.test_forecast_phase1 import INFRADEV, SALES_A, client  # noqa: F401

QS = ["2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"]


def _rec(deal, p_opp, size, quarter="2027-Q1", p_sol=1.0, status="open", sol="s1"):
    """One service of `size` Gbps if it happens, shown weighted (as the bars show it)."""
    opp = SimpleNamespace(id=deal, status=status, probability_override=p_opp, crm_probability=None)
    svc = SimpleNamespace(gbps=size * p_opp * p_sol, fp=0.0, quarter=quarter, band="firm", opp=opp,
                          sol=SimpleNamespace(probability=p_sol, solution_id=sol), paths=[])
    return demand.Record("g", "G", svc, None)


def _run(recs, **kw):
    args = {"runs": 4000, "slip": 0.0, "low": 0.1, "high": 0.9, "seed": "t"} | kw
    return projection.simulate(recs, QS, ["gbps"], **args)["series"]["gbps"]


def test_the_expected_line_is_the_weighted_figure_the_bars_stack():
    recs = [_rec("a", 0.5, 100), _rec("b", 0.8, 40, "2027-Q2"), _rec("c", 0.2, 200, "2027-Q2")]
    bars = demand.aggregate(recs, QS)["g"]
    mean = _run(recs)
    for mode in ("new", "cumulative"):
        for i in range(len(QS)):
            want = sum(bars[mode if mode == "cumulative" else "new"]["gbps"][b][i] for b in demand.BANDS) if mode == "cumulative" else sum(bars["new"]["gbps"][b][i] for b in demand.BANDS)
            assert mean[mode]["mean"][i] == pytest.approx(want, abs=6)


def test_one_big_deal_is_in_or_out_so_the_band_is_wide():
    s = _run([_rec("big", 0.5, 100)])["new"]
    assert s["low"][0] == 0 and s["high"][0] == 100          # all or nothing, never the 50 the bars show
    assert s["mean"][0] == pytest.approx(50, abs=3)
    assert s["low"][1] == s["high"][1] == 0                  # nothing lands in the next quarter without slip


def test_certain_demand_has_no_spread_and_a_won_deal_does_not_slip():
    s = _run([_rec("won", 1.0, 100, status="won")], slip=1.0)["cumulative"]
    assert s["low"] == s["mean"] == s["high"] == [100, 100, 100, 100]


def test_slip_moves_a_winning_deal_later_and_off_the_end_of_the_window():
    s = _run([_rec("a", 0.9, 100)], slip=1.0)
    assert s["new"]["mean"][0] == 0
    assert s["new"]["mean"][1] + s["new"]["mean"][2] == pytest.approx(90, abs=4)
    late = _run([_rec("a", 1.0, 100, "2027-Q4")], slip=1.0)
    assert late["cumulative"]["mean"][-1] == 0               # slipped past the window


def test_cumulative_grows_with_carried_in_demand_and_ignores_later_quarters():
    s = _run([_rec("old", 1.0, 30, "2026-Q4", status="won"), _rec("far", 1.0, 99, "2029-Q1")])
    assert s["cumulative"]["mean"] == [30, 30, 30, 30]


def test_the_same_inputs_give_the_same_picture():
    recs = [_rec("a", 0.5, 100), _rec("b", 0.3, 50)]
    assert _run(recs) == _run(recs)


def test_solutions_of_one_deal_win_or_lose_together_then_each_on_its_own_probability():
    recs = [_rec("d", 0.5, 100, p_sol=1.0, sol="s1"), _rec("d", 0.5, 60, p_sol=1.0, sol="s2")]
    s = _run(recs)["new"]
    assert s["low"][0] == 0 and s["high"][0] == 160 and s["mean"][0] == pytest.approx(80, abs=4)


def test_the_endpoint_returns_the_bands_and_rejects_an_unknown_metric(client):
    r = client.get("/api/forecast/demand/projection?group_by=reason&metrics=eq_gbps,sw_eq_gbps", headers=INFRADEV)
    assert r.status_code == 200
    body = r.json()
    assert set(body["series"]) == {"eq_gbps", "sw_eq_gbps"} and len(body["quarters"]) == len(body["series"]["eq_gbps"]["new"]["mean"])
    assert body["low"] == 0.1 and body["high"] == 0.9 and body["slip"] == 0.25
    assert client.get("/api/forecast/demand/projection?metrics=nope", headers=INFRADEV).status_code == 422
