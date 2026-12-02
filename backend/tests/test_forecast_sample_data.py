"""
Demand Forecasting — simulated demand (app/forecast/sample_data.py): loading
it through the real import path, the week-2 snapshot, and clean removal.
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import INFRADEV, SALES_A, client  # noqa: F401


def _all(client):
    return client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json()


def test_sample_data_loads_a_realistic_mix_and_removes_cleanly(client):
    assert client.post("/api/forecast/sample-data", headers=SALES_A).status_code == 403
    t0 = time.time()
    r = client.post("/api/forecast/sample-data", headers=INFRADEV)
    assert r.status_code == 202, r.text
    while True:                                  # the load runs in the background; poll like the page does
        job = client.get("/api/forecast/sample-data", headers=INFRADEV).json()["job"]
        assert job["state"] != "error", job["error"]
        if job["state"] == "done":
            break
        assert time.time() - t0 < 400, job
        time.sleep(2)
    out = job["result"]
    print(f"seeded in {time.time() - t0:.1f}s, {out['route_searches']} route searches", out["by_enrichment"], out["notes"])
    assert out["crm_deals"] >= 40 and out["pre_opportunities"] >= 12 and out["target_sites"] == 6
    assert not out["notes"], out["notes"]
    # every enrichment level is represented so each feature can be tried
    assert set(out["by_enrichment"]) == {"unenriched", "auto_low", "auto_high", "verified"}
    assert client.post("/api/forecast/sample-data", headers=INFRADEV).status_code == 409

    deals = _all(client)
    names = {d["name"] for d in deals if not d["redacted"]}
    assert "Meridian Global Bank - Global Network Services RFP 2027" in names
    kinds = {s["service_type"] for d in deals for s in d["solutions"]}
    assert kinds == {"lit", "fibre", "spectrum"}
    assert any(d["nda"] for d in deals)
    assert any(d["status"] == "won" for d in deals) and any(d["status"] == "lost" for d in deals)

    # classification, history and intel (spec §27)
    classes = client.get("/api/forecast/lead-classes", headers=INFRADEV).json()
    assert classes["stats"]["types"] and sum(t["signals"] for t in classes["stats"]["types"].values()) >= 40
    assert any(t["converted"] and t["retired"] for t in classes["stats"]["types"].values())
    intel = client.get("/api/forecast/intel", headers=INFRADEV, params={"limit": 200}).json()
    assert intel["total"] >= 14 and len(intel["families"]) >= 3
    la = client.get("/api/forecast/lead-analytics", headers=INFRADEV).json()
    assert la["watchlist"]["deals"] >= 2 and la["families"] and la["evidence"][0]["code"] == "confirmed_written"
    assert client.get("/api/forecast/deals", headers=INFRADEV, params={"watchlist": "true"}).json()["total"] >= 2

    # linked RFP counts once
    groups = client.get("/api/forecast/linked-groups", headers=INFRADEV).json()
    assert len(groups) == 1 and not groups[0]["errors"] and len(groups[0]["members"]) == 3

    # analytics have something to show on every view
    q = "from=2026-Q1&to=2028-Q4"
    for group_by in ("system", "segment", "city_pair", "country_pair", "site", "reason", "customer"):
        v = client.get(f"/api/forecast/demand?group_by={group_by}&{q}", headers=INFRADEV)
        assert v.status_code == 200 and v.json()["groups"], group_by
    unmet = client.get(f"/api/forecast/unmet?{q}", headers=INFRADEV).json()
    assert unmet["target_sites"] and {"no_presence", "not_on_system"} <= set(unmet["by_reason"])
    assert unmet["target_cables"][0]["id"] == "SIM-TGT-JAVA"
    cov = client.get(f"/api/forecast/demand?group_by=reason&{q}", headers=INFRADEV).json()["coverage"]
    assert 0 < cov["verified_share"] < 1 and cov["levels"]["unenriched"]["deals"] > 0

    # week 2: changes, absences, a new deal, and an automatic merge
    snap = client.get("/api/forecast/sample-data/crm-snapshot?week=2", headers=INFRADEV)
    assert snap.status_code == 200 and "text/csv" in snap.headers["content-type"]
    prev = client.post("/api/forecast/import/validate", headers=INFRADEV, files={"file": ("w2.csv", snap.content, "text/csv")}).json()
    assert prev["counts"]["changed"] > 3 and prev["counts"]["absent"] == 3 and prev["counts"]["new"] == 3
    assert any(n["match"] and n["match"]["explicit"] for n in prev["new"] if n.get("match"))
    applied = client.post("/api/forecast/import/apply", headers=INFRADEV, files={"file": ("w2.csv", snap.content, "text/csv")}).json()
    assert len(applied["merged"]) == 1 and len(applied["absent"]) == 3

    # removal leaves nothing behind
    removed = client.delete("/api/forecast/sample-data", headers=INFRADEV).json()
    assert removed["projects"] >= 55 and removed["target_sites"] == 6 and removed["segments"] == 1 and removed["intel"] >= 14
    assert client.get("/api/forecast/intel", headers=INFRADEV).json()["total"] == 0
    assert _all(client) == []
    assert client.get("/api/forecast/target-sites", headers=INFRADEV).json() == []
    systems = client.get("/api/systems").json()
    assert not [s for s in systems if s["id"].startswith("SIM-")]
    assert all(s.get("design_capacity_per_fp_t") is None for s in systems)
    assert client.get("/api/forecast/sample-data", headers=INFRADEV).json()["loaded"] is False
