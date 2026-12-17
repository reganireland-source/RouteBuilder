"""Capping the Free capacity of every segment of a cable (POST /api/capacity/limit-free)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import data_loader
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, client  # noqa: F401


def _free(system):
    ids = {s.id for s in data_loader.load_segments() if s.system_id == system}
    return {c.segment_id: c.available_capacity_t for c in data_loader.load_capacity() if c.segment_id in ids}


def test_a_preview_changes_nothing_and_apply_caps_free_without_raising_any(client):  # noqa: F811
    before = _free("AAE1")
    assert before and max(before.values()) > 0.1
    pre = client.post("/api/capacity/limit-free?system_id=AAE1&max_t=0.1", headers=FORECASTING).json()
    assert pre["applied"] is False and len(pre["changes"]) == len(before) and _free("AAE1") == before        # a preview changed nothing
    done = client.post("/api/capacity/limit-free?system_id=AAE1&max_t=0.1&apply=true", headers=FORECASTING).json()
    assert done["applied"] is True
    after = _free("AAE1")
    assert set(after) == set(before) and all(0 <= v <= 0.1 + 1e-9 for v in after.values())
    again = client.post("/api/capacity/limit-free?system_id=AAE1&max_t=0.1&apply=true", headers=FORECASTING).json()
    assert again["changes"] == [] and again["unchanged"] == len(before)                                   # nothing left to cap, and none raised


def test_an_unknown_cable_or_a_negative_limit_is_refused(client):  # noqa: F811
    assert client.post("/api/capacity/limit-free?system_id=NOPE&max_t=0.1", headers=FORECASTING).status_code == 404
    assert client.post("/api/capacity/limit-free?system_id=AAE1&max_t=-1", headers=FORECASTING).status_code == 422
