"""
Demand Forecasting — the architect enrichment work queue (spec §25).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401
from tests.test_forecast_search import _import, _row

RAHUL = {"x-forecast-user": "rahul mehta"}
HIRO = {"x-forecast-user": "hiro tanaka"}


def _rows():
    return [
        _row(1, "Clear Singapore Tokyo", "Acme Bank", "Enterprise", "BFSI", "priya nair", "rahul mehta", prob=60,
             desc="Singapore to Tokyo 2 x 100G protected", close="2027-01-10"),
        _row(2, "Sydney Melbourne no size", "Acme Bank", "Enterprise", "BFSI", "priya nair", "rahul mehta", prob=40,
             desc="Connectivity between Sydney and Melbourne to be sized", close="2027-02-10"),
        _row(3, "Vague refresh", "Acme Bank", "Enterprise", "BFSI", "priya nair", "rahul mehta", prob=20,
             desc="Network modernisation, scope to be defined", close="2027-09-10"),
        _row(4, "Hiro deal", "Beta Motors", "Enterprise", "Manufacturing", "kenji sato", "hiro tanaka", prob=50,
             desc="Tokyo to Singapore 10G", close="2027-03-10"),
        _row(5, "Nobody owns this", "Gamma Co", "Mid-Market", "Technology", "tom walker", "", prob=30,
             desc="Hong Kong to Singapore 100G", close="2027-04-10"),
        _row(6, "Secret deal", "Hidden Co", "Enterprise", "BFSI", "priya nair", "rahul mehta", prob=40,
             desc="Singapore to Perth 4 x 400G", nda="Yes", close="2027-02-20"),
        _row(7, "Lost deal", "Acme Bank", "Enterprise", "BFSI", "priya nair", "rahul mehta", stage="Closed Lost", prob=0,
             desc="Singapore to Seoul 100G"),
    ]


def _queue(client, headers=INFRADEV, **params):
    r = client.get("/api/forecast/queue", headers=headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _names(q):
    return [i["name"] for i in q["items"]]


def test_queue_lists_unverified_open_deals_with_state_and_reasons(client):
    _import(client, _rows())
    q = _queue(client, headers=RAHUL)                         # "me" is the default
    assert q["architect"] == "rahul mehta"
    assert set(_names(q)) == {"Clear Singapore Tokyo", "Sydney Melbourne no size", "Vague refresh"}   # no NDA (not InfraDev), no lost deal
    by = {i["name"]: i for i in q["items"]}
    assert by["Clear Singapore Tokyo"]["state"] == "ready" and by["Clear Singapore Tokyo"]["next_action"] == "Verify"
    assert by["Sydney Melbourne no size"]["state"] == "needs_completing"
    assert any("size" in r for r in by["Sydney Melbourne no size"]["reasons"])
    assert by["Vague refresh"]["state"] == "not_started" and by["Vague refresh"]["reasons"]
    assert q["counts"] == {"not_started": 1, "needs_completing": 1, "ready": 1}
    assert q["progress"]["verified"] == 0 and q["progress"]["open_deals"] == 3


def test_priority_puts_big_and_urgent_work_first_and_sorts_work(client):
    _import(client, _rows())
    q = _queue(client, headers=RAHUL)
    assert _names(q)[0] == "Clear Singapore Tokyo"            # closes first, has real demand
    assert _names(q)[-1] == "Vague refresh"                    # late, nothing read
    assert [i["priority"] for i in q["items"]] == sorted((i["priority"] for i in q["items"]), reverse=True)
    assert _names(_queue(client, headers=RAHUL, sort="close"))[0] == "Clear Singapore Tokyo"
    assert _names(_queue(client, headers=RAHUL, state="needs_completing")) == ["Sydney Melbourne no size"]


def test_who_may_open_whose_queue(client):
    _import(client, _rows())
    assert _names(_queue(client, headers=HIRO)) == ["Hiro deal"]                      # only mine
    r = client.get("/api/forecast/queue", headers=RAHUL, params={"architect": "hiro tanaka"})
    assert r.status_code == 403                                                        # a seller/architect cannot browse others
    assert _names(_queue(client, headers=FORECASTING, architect="hiro tanaka")) == ["Hiro deal"]
    assert _names(_queue(client, headers=FORECASTING, architect="unassigned")) == ["Nobody owns this"]
    assert client.get("/api/forecast/queue", headers=RAHUL, params={"architect": "unassigned"}).status_code == 403
    # NDA deals only reach InfraDev NDA
    assert "Secret deal" not in _names(_queue(client, headers=FORECASTING, architect="rahul mehta"))
    assert "Secret deal" in _names(_queue(client, headers=INFRADEV, architect="rahul mehta"))
    # nobody has to give a name to ask for "me" only when they have none
    assert client.get("/api/forecast/queue", params={"architect": "me"}).status_code == 400


def test_verifying_moves_a_deal_out_of_the_queue_and_into_progress(client):
    _import(client, _rows())
    deal = next(i for i in _queue(client, headers=RAHUL)["items"] if i["name"] == "Clear Singapore Tokyo")
    r = client.post(f"/api/forecast/opportunities/{deal['id']}/verify", headers=RAHUL, json={})
    assert r.status_code == 200, r.text
    q = _queue(client, headers=RAHUL)
    assert "Clear Singapore Tokyo" not in _names(q)
    assert q["progress"]["verified"] == 1 and q["progress"]["open_deals"] == 3 and q["progress"]["verified_last_7_days"] == 1
    assert q["progress"]["share"] == pytest.approx(1 / 3)


def test_bulk_verify_confirms_ready_deals_and_skips_the_rest(client):
    _import(client, _rows())
    items = _queue(client, headers=RAHUL)["items"]
    ids = [i["id"] for i in items]
    assert _queue(client, headers=RAHUL)["ready_ids"] == [next(i["id"] for i in items if i["state"] == "ready")]
    r = client.post("/api/forecast/queue/verify", headers=RAHUL, json={"ids": ids})
    assert r.status_code == 200, r.text
    out = r.json()
    assert len(out["verified"]) == 1
    reasons = {s["id"]: s["reason"] for s in out["skipped"]}
    assert len(reasons) == 2 and all(reasons.values())               # needs completing + not started are left alone
    after = _queue(client, headers=RAHUL)
    assert after["counts"] == {"not_started": 1, "needs_completing": 1, "ready": 0}
    # another architect's deals are not yours to confirm
    other = _queue(client, headers=HIRO)["items"][0]["id"]
    assert client.post("/api/forecast/queue/verify", headers=RAHUL, json={"ids": [other]}).json()["skipped"][0]["reason"].startswith("not found")


def test_assigning_an_architect_moves_a_deal_between_queues(client):
    _import(client, _rows())
    deal = _queue(client, headers=FORECASTING, architect="unassigned")["items"][0]
    r = client.put(f"/api/forecast/opportunities/{deal['id']}", headers=FORECASTING, json={"solution_architect": "Hiro Tanaka"})
    assert r.status_code == 200, r.text                              # allowed: the CRM left it blank
    assert _queue(client, headers=FORECASTING, architect="unassigned")["total"] == 0
    assert "Nobody owns this" in _names(_queue(client, headers=HIRO))


def test_workload_overview_for_forecasting(client):
    _import(client, _rows())
    assert client.get("/api/forecast/queue/architects", headers=RAHUL).status_code == 403
    w = client.get("/api/forecast/queue/architects", headers=FORECASTING).json()
    by = {r["architect"]: r for r in w["architects"]}
    assert by["rahul mehta"]["waiting"] == 3 and by["rahul mehta"]["ready"] == 1 and by["rahul mehta"]["not_started"] == 1
    assert by["hiro tanaka"]["open_deals"] == 1
    assert None in by and by[None]["waiting"] == 1                    # the unassigned bucket
    assert w["architects"][-1]["architect"] is None                   # unassigned listed last
    assert w["totals"]["waiting"] == 5                                # NDA deal not visible to Forecasting
    assert client.get("/api/forecast/queue/architects", headers=INFRADEV).json()["totals"]["waiting"] == 6


def test_queue_stays_fast_with_thousands_of_deals(client):
    import random, time
    from app import data_loader
    from app.models import ForecastSolution, Project
    rng = random.Random(3)
    projects = []
    for i in range(3000):
        lvl = rng.choice(["verified", "auto_high", "auto_low"])
        projects.append(Project(id=f"q-{i}", name=f"Deal {i}", solution_architect=f"architect {i % 50}", owner="s", source="crm",
                                opportunity_id=f"006Q{i}", in_forecast=True, close_quarter="2027-Q2", crm_probability=0.5,
                                solutions=[ForecastSolution(solution_id=f"s{i}", name="Singapore-Tokyo 100G", bandwidth_gbps=100, enrichment=lvl)]))
    data_loader.upsert_projects(projects)
    t = time.time()
    q = _queue(client, architect="architect 7")
    w = client.get("/api/forecast/queue/architects", headers=FORECASTING).json()
    assert time.time() - t < 4.0
    assert q["progress"]["open_deals"] == 60 and len(w["architects"]) == 50
