"""
Demand Forecasting — Phase 1 acceptance tests (spec §14, T1.1–T1.7) plus the
persona rules of §3.

Runs the real FastAPI app (TestClient) against a throwaway copy of the JSON
data, in admin-key auth mode:

  * InfraDev  = holds the admin key (all three personas in this POC mode)
  * Forecasting = admin key + "view as forecasting" (downgrade only)
  * Sales     = no key, identified by a self-declared name

Run with:  pytest backend/tests/test_forecast_phase1.py -v
"""
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.testclient import TestClient

from app import data_loader

DATA = Path(__file__).resolve().parents[1] / "data"

INFRADEV = {"x-admin-token": "k", "x-forecast-user": "Ivy InfraDev"}
FORECASTING = {**INFRADEV, "x-forecast-user": "Fred Forecast", "x-forecast-view-as": "forecasting"}
SALES_A = {"x-forecast-user": "Sam Sales"}
SALES_B = {"x-forecast-user": "Bea Other"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    data = tmp_path / "data"
    # Reference data only: never inherit deals, sites or roles left in the
    # working data folder by a local run.
    shutil.copytree(DATA, data, ignore=shutil.ignore_patterns(
        "migrations", "*.sql", "projects.json", "target_sites.json", "forecast_*.json"))
    monkeypatch.setattr(data_loader, "DATA_DIR", data)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("AUTH_MODE", raising=False)
    monkeypatch.delenv("ALLOW_OPEN_WRITES", raising=False)
    monkeypatch.setenv("ADMIN_KEY", "k")
    data_loader._cache.clear()
    from app.main import app
    with TestClient(app) as c:
        c.data_dir = data
        yield c
    data_loader._cache.clear()


def _route(client, start, end, **extra):
    r = client.post("/api/routes", json={"start_node_id": start, "end_node_id": end, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def _a_route(client):
    """A real route snapshot between the two ends of the first segment."""
    seg = json.loads((client.data_dir / "segments.json").read_text())[0]
    routes = _route(client, seg["start_node_id"], seg["end_node_id"])["routes"]
    assert routes
    return seg, routes[0]


def _deal(client, headers, **body):
    r = client.post("/api/forecast/opportunities", headers=headers, json={"name": "Test deal", **body})
    assert r.status_code == 201, r.text
    return r.json()


def _solution(client, headers, deal_id, **body):
    r = client.post(f"/api/forecast/opportunities/{deal_id}/solutions", headers=headers,
                    json={"name": "SG–Tokyo 100G", "bandwidth_gbps": 100, **body})
    assert r.status_code == 201, r.text
    return r.json()["solutions"][-1]["solution_id"], r.json()


def _option(client, headers, deal_id, sid, route, **body):
    return client.post(f"/api/forecast/opportunities/{deal_id}/solutions/{sid}/options",
                       headers=headers, json={"route_snapshot": route, **body})


# ── T1.1 pre-opportunity IDs ────────────────────────────────────────────────

def test_pre_opportunities_get_unique_sequential_ids(client):
    a = _deal(client, SALES_A)
    b = _deal(client, SALES_A)
    assert a["pre_opportunity_id"].startswith("PRE-") and a["pre_opportunity_id"].endswith("-0001")
    assert b["pre_opportunity_id"].endswith("-0002")
    assert a["owner"] == "sam sales" and a["in_forecast"] and a["source"] == "pre_opportunity"


# ── T1.2 option shares ──────────────────────────────────────────────────────

def test_option_shares_split_evenly_and_cannot_exceed_100(client):
    _, route = _a_route(client)
    deal = _deal(client, SALES_A, crm_probability=0.5)
    sid, _ = _solution(client, SALES_A, deal["id"])
    for _ in range(3):
        assert _option(client, SALES_A, deal["id"], sid, route).status_code == 201
    body = client.get(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_A).json()
    opts = body["summary"]["solutions"][sid]["options"]
    assert all(abs(o["share"] - 1 / 3) < 1e-9 for o in opts.values())
    assert body["summary"]["weighted_gbps"] == pytest.approx(50.0)        # 100G × 50% × (3 × 1/3)

    cid = next(iter(opts))
    r = client.put(f"/api/forecast/opportunities/{deal['id']}/solutions/{sid}/options/{cid}", headers=SALES_A,
                   json={"route_snapshot": route, "share": 0.6, "share_overridden": True})
    assert r.status_code == 200
    shares = {k: v["share"] for k, v in r.json()["summary"]["solutions"][sid]["options"].items()}
    assert shares[cid] == 0.6 and sorted(round(v, 6) for k, v in shares.items() if k != cid) == [0.2, 0.2]

    other = [k for k in shares if k != cid][0]
    r = client.put(f"/api/forecast/opportunities/{deal['id']}/solutions/{sid}/options/{other}", headers=SALES_A,
                   json={"route_snapshot": route, "share": 0.5, "share_overridden": True})
    assert r.status_code == 422 and "cannot exceed 100%" in r.json()["detail"]


# ── T1.3 protected = two paths ──────────────────────────────────────────────

def test_protected_solution_needs_a_protect_path(client):
    _, route = _a_route(client)
    deal = _deal(client, SALES_A)
    sid, _ = _solution(client, SALES_A, deal["id"], protected=True)
    assert _option(client, SALES_A, deal["id"], sid, route).status_code == 422
    r = _option(client, SALES_A, deal["id"], sid, route, protect_route_snapshot=route)
    assert r.status_code == 201
    assert r.json()["circuits"][0]["protect_route_snapshot"] is not None


# ── T1.4 NDA redaction ──────────────────────────────────────────────────────

def test_nda_detail_never_reaches_anyone_without_infradev(client):
    _, route = _a_route(client)
    deal = _deal(client, INFRADEV, nda=True, customer="Bank Secretive", notes="board-level intel",
                 crm_probability=0.5)
    sid, _ = _solution(client, INFRADEV, deal["id"], name="Bank Secretive SG link")
    assert _option(client, INFRADEV, deal["id"], sid, route, label="Bank Secretive primary").status_code == 201

    # Forecasting: sees it, as quantities only.
    rows = client.get("/api/forecast/opportunities?scope=all", headers=FORECASTING)
    assert rows.status_code == 200
    assert "Secretive" not in rows.text and "board-level" not in rows.text
    nda = [r for r in rows.json() if r.get("redacted")]
    assert len(nda) == 1 and nda[0]["name"] == "NDA deal" and nda[0]["nda"] is True
    assert nda[0]["summary"]["weighted_gbps"] == pytest.approx(50.0)     # quantities still count
    opt_summary = next(iter(nda[0]["summary"]["solutions"].values()))["options"]
    assert list(opt_summary) == [nda[0]["circuits"][0]["circuit_id"]]      # option figures follow opaque ids
    assert next(iter(opt_summary.values()))["weighted_gbps"] == pytest.approx(50.0)
    assert nda[0]["id"] != deal["id"]                                        # real id hidden
    one = client.get(f"/api/forecast/opportunities/{nda[0]['id']}", headers=FORECASTING)
    assert one.status_code == 200 and "Secretive" not in one.text
    assert client.put(f"/api/forecast/opportunities/{nda[0]['id']}", headers=FORECASTING,
                      json={"name": "x"}).status_code == 403

    # Sales: not at all.
    assert "Secretive" not in client.get("/api/forecast/opportunities?scope=all", headers=SALES_A).text
    assert client.get(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_A).status_code == 404

    # The existing Projects API is covered too.
    assert "Secretive" not in client.get("/api/projects", headers=SALES_A).text
    assert "Secretive" not in client.get("/api/projects", headers=FORECASTING).text
    assert "Secretive" in client.get("/api/projects", headers=INFRADEV).text
    assert client.put(f"/api/projects/{deal['id']}", headers=FORECASTING, json={"name": "x"}).status_code == 404

    # InfraDev: everything.
    full = client.get(f"/api/forecast/opportunities/{deal['id']}", headers=INFRADEV).json()
    assert full["customer"] == "Bank Secretive" and full["can_edit"] is True


def test_only_infradev_can_flag_a_deal_nda(client):
    r = client.post("/api/forecast/opportunities", headers=SALES_A, json={"name": "x", "nda": True})
    assert r.status_code == 403
    deal = _deal(client, SALES_A)
    r = client.put(f"/api/forecast/opportunities/{deal['id']}", headers=FORECASTING, json={"nda": True})
    assert r.status_code == 403
    r = client.post("/api/projects", headers=FORECASTING, json={"id": "p-nda", "name": "x", "nda": True})
    assert r.status_code == 403


# ── T1.5 Target Sites ───────────────────────────────────────────────────────

SG3 = {"name": "Equinix SG3", "facility": "Equinix SG3", "operator": "Equinix", "city": "Singapore",
       "country": "sg", "lat": 1.3294, "lng": 103.6927}


def test_target_site_codes_duplicates_and_nearest_pop(client):
    a = client.post("/api/forecast/target-sites", headers=SALES_A, json=SG3)
    assert a.status_code == 201 and a.json()["id"] == "TGT-SG-SIN-001"
    assert a.json()["nearest_on_net"] is not None
    check = client.post("/api/forecast/target-sites/check", headers=SALES_B,
                        json={**SG3, "name": "SG3 Equinix", "lat": 1.3301, "lng": 103.6930})
    assert [d["site"]["id"] for d in check.json()["duplicates"]] == ["TGT-SG-SIN-001"]
    b = client.post("/api/forecast/target-sites", headers=SALES_B, json={**SG3, "lat": 1.40, "lng": 103.90})
    assert b.json()["id"] == "TGT-SG-SIN-002"
    # Tombstoned codes are never reused.
    assert client.delete("/api/forecast/target-sites/TGT-SG-SIN-002", headers=SALES_B).status_code == 204
    c = client.post("/api/forecast/target-sites", headers=SALES_B, json={**SG3, "lat": 1.45, "lng": 103.95})
    assert c.json()["id"] == "TGT-SG-SIN-003"
    # Someone else's site cannot be deleted by a salesperson.
    assert client.delete("/api/forecast/target-sites/TGT-SG-SIN-001", headers=SALES_B).status_code == 403


def test_target_site_in_use_cannot_be_deleted(client):
    site = client.post("/api/forecast/target-sites", headers=SALES_A, json=SG3).json()
    deal = _deal(client, SALES_A)
    _solution(client, SALES_A, deal["id"], a_end={"level": "target_site", "target_site_id": site["id"]},
              z_end={"level": "city", "city": "Tokyo", "country": "JP"})
    assert client.delete(f"/api/forecast/target-sites/{site['id']}", headers=SALES_A).status_code == 409


# ── T1.6 Target Cables are excluded from route search ──────────────────────

def test_route_search_excludes_target_cables_unless_asked(client):
    seg, route = _a_route(client)
    used = {s["segment_id"] for s in route["segments"]}
    segs = json.loads((client.data_dir / "segments.json").read_text())
    for s in segs:
        if s["id"] in used:
            s["ownership"] = "target"
    (client.data_dir / "segments.json").write_text(json.dumps(segs))
    data_loader._cache.clear()
    plain = _route(client, seg["start_node_id"], seg["end_node_id"])
    assert all(used.isdisjoint(s["segment_id"] for s in r["segments"]) for r in plain["routes"])
    modelled = _route(client, seg["start_node_id"], seg["end_node_id"], include_target_cables=True)
    assert any(not used.isdisjoint(s["segment_id"] for s in r["segments"]) for r in modelled["routes"])


# ── T1.7 existing Projects migrate without loss ────────────────────────────

def test_existing_project_circuits_become_solutions_without_loss(client):
    _, route = _a_route(client)
    legacy = {"id": "legacy-1", "name": "Old design", "owner": "sam sales",
              "circuits": [{"circuit_id": "c1", "label": "SG-HK 10G", "bandwidth": "10G", "route_snapshot": route}]}
    assert client.post("/api/projects", headers=INFRADEV, json=legacy).status_code == 201
    got = client.get("/api/forecast/opportunities/legacy-1", headers=SALES_A).json()
    assert got["in_forecast"] is False
    assert [s["solution_id"] for s in got["solutions"]] == ["sol-c1"]
    assert got["solutions"][0]["bandwidth_gbps"] == 10 and got["circuits"][0]["solution_id"] == "sol-c1"
    assert got["circuits"][0]["route_snapshot"] == route
    # Untouched in the Projects API until saved through forecasting.
    raw = [p for p in client.get("/api/projects", headers=INFRADEV).json() if p["id"] == "legacy-1"][0]
    assert raw["circuits"][0]["route_snapshot"] == route

    # Editing the circuit from the Projects screen keeps its forecast fields.
    client.put("/api/forecast/opportunities/legacy-1", headers=SALES_A, json={"in_forecast": True})
    circuit = {"circuit_id": "c1", "label": "renamed", "route_snapshot": route}
    r = client.put("/api/projects/legacy-1/circuits/c1", headers=INFRADEV, json=circuit)
    assert r.status_code == 200 and r.json()["circuits"][0]["solution_id"] == "sol-c1"


# ── Personas (§3) ───────────────────────────────────────────────────────────

def test_sales_edits_own_deals_only_and_forecasting_edits_all(client):
    deal = _deal(client, SALES_A)
    assert client.put(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_A,
                      json={"name": "Mine"}).status_code == 200
    assert client.put(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_B,
                      json={"name": "Not mine"}).status_code == 404
    assert client.get("/api/forecast/opportunities?scope=all", headers=SALES_B).json() == []
    assert client.put(f"/api/forecast/opportunities/{deal['id']}", headers=FORECASTING,
                      json={"name": "Fixed by forecasting"}).status_code == 200
    assert client.put(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_A,
                      json={"owner": "bea other"}).status_code == 403


def test_sales_writes_need_a_name_but_not_the_admin_key(client):
    assert client.post("/api/forecast/opportunities", json={"name": "x"}).status_code == 400
    assert client.post("/api/forecast/opportunities", headers=SALES_A, json={"name": "x"}).status_code == 201
    # The rest of the app keeps its admin-only write gate.
    assert client.post("/api/projects", headers=SALES_A, json={"id": "p1", "name": "x"}).status_code == 403


def test_probability_override_needs_a_reason_and_is_audited(client):
    deal = _deal(client, SALES_A, crm_probability=0.5)
    url = f"/api/forecast/opportunities/{deal['id']}"
    assert client.put(url, headers=SALES_A, json={"probability_override": 0.2}).status_code == 422
    r = client.put(url, headers=SALES_A, json={"probability_override": 0.2,
                                                "probability_override_reason": "Customer chose a rival"})
    assert r.status_code == 200 and r.json()["summary"]["probability"] == 0.2
    audit = json.loads((client.data_dir / "forecast_audit.json").read_text())
    assert any(a["field"] == "probability_override" and a["after"] == 0.2 and a["user"] == "sam sales" for a in audit)


def test_view_as_only_removes_roles(client):
    me = client.get("/api/forecast/me", headers={**SALES_A, "x-forecast-view-as": "infradev_nda"}).json()
    assert me["roles"] == []                       # a salesperson cannot view-as up
    me = client.get("/api/forecast/me", headers=FORECASTING).json()
    assert me["roles"] == ["forecasting"]
