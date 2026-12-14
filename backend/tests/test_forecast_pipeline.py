"""
Demand Forecasting — the global enrichment pipeline view (spec §26).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401
from tests.test_forecast_queue import RAHUL, _rows
from tests.test_forecast_search import _import


def _pipe(client, headers=INFRADEV, **params):
    r = client.get("/api/forecast/pipeline", headers=headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_totals_count_every_open_deal_by_enrichment_level(client):
    _import(client, _rows())
    p = _pipe(client)
    t = p["totals"]
    assert t["deals"] == 6                                   # 7 rows, one closed-lost is not pipeline
    assert sum(t["by_level"].values()) == 6
    assert t["by_level"]["verified"] == 0 and t["not_complete"] == 6 and t["verified_share"] == 0
    assert t["by_level"]["unenriched"] >= 1 and t["by_level"]["auto_high"] >= 1
    assert t["waiting_gbps"] > 0 and t["counted_gbps"] > 0
    assert len(p["weekly"]) == 12 and sum(w["verified"] for w in p["weekly"]) == 0


def test_verifying_moves_deals_to_complete_and_into_the_weekly_trend(client):
    _import(client, _rows())
    ready = next(i for i in client.get("/api/forecast/queue", headers=RAHUL).json()["items"] if i["state"] == "ready")
    assert client.post(f"/api/forecast/opportunities/{ready['id']}/verify", headers=RAHUL, json={}).status_code == 200
    p = _pipe(client)
    assert p["totals"]["by_level"]["verified"] == 1 and p["totals"]["not_complete"] == 5
    assert p["totals"]["verified_share"] == pytest.approx(1 / 6)
    assert p["weekly"][-1]["verified"] == 1                  # verified this week


def test_breakdowns_and_the_biggest_incomplete_deals(client):
    _import(client, _rows())
    by_seg = {g["label"]: g for g in _pipe(client, group_by="segment")["groups"]}
    assert by_seg["Enterprise"]["deals"] == 5 and by_seg["Mid-Market"]["deals"] == 1
    assert by_seg["Enterprise"]["not_complete"] == 5 and by_seg["Enterprise"]["value"] == "Enterprise"
    arch = {g["label"]: g for g in _pipe(client, group_by="architect")["groups"]}
    assert arch["Rahul Mehta"]["deals"] == 4 and arch["No architect assigned"]["deals"] == 1 and arch["No architect assigned"]["value"] is None
    close = _pipe(client, group_by="close")["groups"]
    assert [g["label"] for g in close] == sorted(g["label"] for g in close)           # in date order
    top = _pipe(client)["top_incomplete"]
    assert 1 <= len(top) <= 10 and [t["priority"] for t in top] == sorted((t["priority"] for t in top), reverse=True)
    assert all(t["state"] in ("ready", "needs_completing", "not_started") for t in top)
    assert _pipe(client, group_by="source")["groups"][0]["label"] == "CRM"


def test_slicing_uses_the_same_filters_as_the_deal_list(client):
    _import(client, _rows())
    sliced = _pipe(client, vertical="BFSI")
    assert sliced["totals"]["deals"] == 4
    assert client.get("/api/forecast/deals", headers=INFRADEV, params={"vertical": "BFSI", "status": "open"}).json()["total"] == 4
    assert _pipe(client, q="owner:priya")["totals"]["deals"] == 4


def test_people_breakdowns_nda_and_permissions(client):
    _import(client, _rows())
    assert client.get("/api/forecast/pipeline", headers=SALES_A, params={"group_by": "owner"}).status_code == 403
    # a search works for a seller but counts only their own deals (Sam Sales owns none of these)
    r = client.get("/api/forecast/pipeline", headers=SALES_A, params={"q": "bank"})
    assert r.status_code == 200 and r.json()["totals"]["deals"] == 0
    assert client.get("/api/forecast/pipeline", headers=SALES_A, params={"group_by": "segment"}).status_code == 200   # aggregates are open
    # counts include the NDA deal for everyone; its seller/segment is hidden from Forecasting
    assert _pipe(client, headers=FORECASTING)["totals"]["deals"] == _pipe(client)["totals"]["deals"]
    seg = {g["label"] for g in _pipe(client, headers=FORECASTING, group_by="segment")["groups"]}
    assert "NDA deals" in seg
    assert "NDA deals" not in {g["label"] for g in _pipe(client, group_by="segment")["groups"]}
    top_f = _pipe(client, headers=FORECASTING)["top_incomplete"]
    assert all(t["name"] == "NDA deal" for t in top_f if t["redacted"]) and not any(t.get("reasons") for t in top_f if t["redacted"])


def test_pipeline_stays_fast_with_thousands_of_deals(client):
    import random, time
    from app import data_loader
    from app.models import ForecastSolution, Project
    rng = random.Random(5)
    ps = []
    for i in range(3000):
        lvl = rng.choice(["verified", "auto_high", "auto_low"])
        ps.append(Project(id=f"p-{i}", name=f"Deal {i}", solution_architect=f"architect {i % 50}", owner=f"seller {i % 100}", source="crm",
                          segment=rng.choice(["Enterprise", "Mid-Market"]), vertical=rng.choice(["BFSI", "Technology"]), in_forecast=True,
                          close_quarter="2027-Q2", crm_probability=0.5, opportunity_id=f"006P{i}",
                          solutions=[ForecastSolution(solution_id=f"s{i}", name="SG-TYO 100G", bandwidth_gbps=100, enrichment=lvl,
                                                      verified_at="2026-12-01T00:00:00Z" if lvl == "verified" else None)]))
    data_loader.upsert_projects(ps)
    t = time.time()
    p = _pipe(client, group_by="architect")
    assert time.time() - t < 4.0 and len(p["groups"]) == 50 and p["totals"]["deals"] == 3000
