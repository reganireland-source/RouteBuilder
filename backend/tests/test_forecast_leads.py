"""
Demand Forecasting — lead classification, watchlist, lifecycle, conversion
analytics and market intel (spec §27).
"""
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, SALES_B, client  # noqa: F401
from tests.test_forecast_search import _import, _row

TODAY = date.today().isoformat()
SG = {"level": "city", "city": "Singapore", "country": "SG"}
HK = {"level": "city", "city": "Hong Kong", "country": "HK"}


def _signal(client, headers=SALES_A, **body):
    r = client.post("/api/forecast/opportunities", headers=headers, json={"name": "Signal", **body})
    return r


def _ok(client, headers=SALES_A, **body):
    r = _signal(client, headers, **body)
    assert r.status_code == 201, r.text
    return r.json()


# ── The classification itself ───────────────────────────────────────────────

def test_catalogue_lists_families_types_evidence_and_reasons(client):
    c = client.get("/api/forecast/lead-classes", headers=SALES_A).json()
    fams = {f["code"]: f for f in c["families"]}
    assert set(fams) == {"customer_procurement", "account_lifecycle", "customer_project", "market_ecosystem", "competitor",
                         "channel_referral", "weak_speculative"}
    types = [t for f in c["families"] for t in f["types"]]
    assert 25 <= len(types) <= 40 and len({t["code"] for t in types}) == len(types)
    assert {t["kind"] for t in types} == {"demand", "intel", "both"}
    assert all(t["watchlist"] for t in fams["weak_speculative"]["types"])
    assert [e["code"] for e in c["evidence"]] == ["confirmed_written", "confirmed_verbal", "third_party", "inference", "rumour"]
    assert {d["code"] for d in c["date_basis"]} == {"hard", "customer_quarter", "estimate", "placeholder"}
    assert "went_to_competitor" in {r["code"] for r in c["retire_reasons"]}


def test_a_signal_is_classified_validated_and_dated(client):
    s = _ok(client, customer="Acme", lead_type="rfp_prealert", evidence="confirmed_verbal", evidence_source="J. Smith, CTO",
            decision_date="2027-05-20", date_basis="customer_quarter", need_by_date="2027-11-01")
    assert s["lead_family"] == "customer_procurement" and s["heard_on"] == TODAY
    assert s["close_quarter"] == "2027-Q2"                       # follows the manual decision date
    assert s["in_forecast"] is True and s["source"] == "pre_opportunity"
    # What a type "needs" is advice shown on the form, never a reason to refuse a save: a busy
    # salesperson must be able to jot a signal down with only a name.
    assert _signal(client, lead_type="rfp_prealert").status_code == 201
    assert _signal(client, lead_type="nonsense", customer="x").status_code == 422
    assert _signal(client, lead_type="growth", customer="x", evidence="hunch").status_code == 422
    assert _signal(client, lead_type="growth", customer="x", decision_date="20/05/2027").status_code == 422
    assert _signal(client, lead_type="comp_contract_expiry", customer="x").status_code == 201     # competitor is advice only
    ok = _ok(client, lead_type="comp_contract_expiry", customer="x", competitors=["Rival Net"])
    assert ok["competitors"] == ["Rival Net"]


def test_editing_the_class_revalidates(client):
    s = _ok(client, customer="Acme", lead_type="growth")
    r = client.put(f"/api/forecast/opportunities/{s['id']}", headers=SALES_A, json={"lead_type": "contract_expiry"})
    assert r.status_code == 200 and r.json()["lead_family"] == "account_lifecycle"              # missing date is not an error
    assert client.put(f"/api/forecast/opportunities/{s['id']}", headers=SALES_A, json={"decision_date": "soon"}).status_code == 422   # a wrong value still is
    r = client.put(f"/api/forecast/opportunities/{s['id']}", headers=SALES_A, json={"lead_type": "contract_expiry", "decision_date": "2027-02-01"})
    assert r.status_code == 200 and r.json()["close_quarter"] == "2027-Q1" and r.json()["lead_family"] == "account_lifecycle"


# ── Watchlist ───────────────────────────────────────────────────────────────

def test_weak_and_rumour_entries_start_on_the_watchlist(client):
    assert _ok(client, lead_type="rumour")["in_forecast"] is False
    assert _ok(client, lead_type="whitespace")["in_forecast"] is False
    assert _ok(client, customer="x", lead_type="growth", evidence="rumour")["in_forecast"] is False      # rumour-grade evidence
    assert _ok(client, customer="x", lead_type="growth", evidence="confirmed_written")["in_forecast"] is True
    assert _ok(client, lead_type="rumour", in_forecast=True)["in_forecast"] is True                      # included on purpose
    assert _ok(client)["in_forecast"] is True                                                            # unclassified: as before


def test_watchlist_demand_shows_only_when_asked_for(client):
    s = _ok(client, lead_type="rumour", customer="Gossip Co", decision_date="2027-02-01")
    sol = client.post(f"/api/forecast/opportunities/{s['id']}/solutions", headers=SALES_A, json={
        "name": "SG-HK 100G", "a_end": SG, "z_end": HK, "bandwidth_gbps": 100}).json()
    assert sol["in_forecast"] is False
    base = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "city_pair", "from": "2027-Q1", "to": "2027-Q4"}).json()
    assert base["overall"]["gbps"] == 0
    up = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "city_pair", "from": "2027-Q1", "to": "2027-Q4", "include_watchlist": "true"}).json()
    assert up["overall"]["gbps"] > 0
    g = up["groups"][0]
    assert g["total"]["gbps"] > 0 and g["series"]["cumulative"]["gbps"]["watchlist"][-1] > 0
    assert sum(g["series"]["cumulative"]["gbps"][b][-1] for b in ("firm", "likely", "speculative")) == 0   # never in the firm bands
    assert client.get("/api/forecast/deals", headers=INFRADEV, params={"watchlist": "true"}).json()["total"] == 1


# ── Lifecycle: close-out and reopen ─────────────────────────────────────────

def test_closing_out_needs_a_reason_and_can_be_reopened(client):
    s = _ok(client, customer="Acme", lead_type="growth")
    url = f"/api/forecast/opportunities/{s['id']}"
    assert client.post(url + "/close-out", headers=SALES_A, json={"outcome": "lost", "reason": "made-up"}).status_code == 422
    r = client.post(url + "/close-out", headers=SALES_A, json={"outcome": "lost", "reason": "went_to_competitor", "note": "Rival undercut by 20%"})
    assert r.status_code == 200 and r.json()["status"] == "lost" and r.json()["retired_reason"] == "went_to_competitor"
    assert "Rival undercut" in r.json()["notes"]
    assert client.post(url + "/close-out", headers=SALES_A, json={"outcome": "retired", "reason": "cancelled"}).status_code == 422   # already closed
    assert client.post(url + "/reopen", headers=SALES_A).json()["status"] == "open"
    # not someone else's, and never a CRM deal
    assert client.post(url + "/close-out", headers=SALES_B, json={"outcome": "retired", "reason": "cancelled"}).status_code == 404
    _import(client, [_row(1, "CRM deal", "Acme", "Enterprise", "BFSI", "priya nair", "rahul mehta", desc="Singapore to Tokyo 100G")])
    crm = next(d for d in client.get("/api/forecast/deals", headers=INFRADEV, params={"source": "crm"}).json()["items"])
    assert client.post(f"/api/forecast/opportunities/{crm['id']}/close-out", headers=INFRADEV, json={"outcome": "lost", "reason": "cancelled"}).status_code == 422


# ── Conversion statistics ───────────────────────────────────────────────────

def _history(client):
    """Six decided signals of one type plus an open one, via direct writes."""
    from app import data_loader
    from app.models import Project
    crm_won = Project(id="crm-w", name="CRM won", source="crm", opportunity_id="006W", status="won", in_forecast=True)
    crm_lost = Project(id="crm-l", name="CRM lost", source="crm", opportunity_id="006L", status="lost", in_forecast=True)
    crm_open = Project(id="crm-o", name="CRM open", source="crm", opportunity_id="006O", status="open", in_forecast=True)
    base = dict(source="pre_opportunity", lead_type="rfp_prealert", lead_family="customer_procurement", customer="c")
    ps = [crm_won, crm_lost, crm_open,
          Project(id="s1", name="s1", status="merged", merged_into="crm-w", heard_on=(date.today() - timedelta(days=60)).isoformat(),
                  updated_at=TODAY, **base),
          Project(id="s2", name="s2", status="merged", merged_into="crm-w", heard_on=(date.today() - timedelta(days=20)).isoformat(), updated_at=TODAY, **base),
          Project(id="s3", name="s3", status="merged", merged_into="crm-l", updated_at=TODAY, **base),
          Project(id="s4", name="s4", status="merged", merged_into="crm-o", updated_at=TODAY, **base),
          Project(id="s5", name="s5", status="retired", retired_reason="went_to_competitor", **base),
          Project(id="s6", name="s6", status="lost", retired_reason="cancelled", **base),
          Project(id="s7", name="s7", status="open", **base)]
    data_loader.upsert_projects(ps)


def test_conversion_and_win_rate_per_class_with_a_sample_size_guard(client):
    _history(client)
    c = client.get("/api/forecast/lead-classes", headers=SALES_A).json()
    st = c["stats"]["types"]["rfp_prealert"]
    assert st["signals"] == 7 and st["open"] == 1 and st["retired"] == 1 and st["lost"] == 1
    assert st["converted"] == 4 and st["converted_won"] == 2 and st["converted_lost"] == 1 and st["converted_in_progress"] == 1
    assert st["resolved"] == 5                                    # converted-and-decided + retired + lost (open and in-progress excluded)
    assert st["conversion_rate"] == pytest.approx(3 / 5)          # converted(decided) 3 of resolved 5
    assert st["wins"] == 2 and st["losses"] == 2 and st["win_rate"] == pytest.approx(0.5)
    assert st["enough_for_guidance"] is False                     # 4 decided cases < MIN_SAMPLE
    assert st["avg_days_to_convert"] == pytest.approx(40, abs=2)  # (60 + 20) / 2 where dates are known
    assert st["reasons"] == {"went_to_competitor": 1, "cancelled": 1}
    fam = c["stats"]["families"]["customer_procurement"]
    assert fam["signals"] == 7 and fam["wins"] == 2


def test_lead_analytics_breaks_down_open_signals(client):
    _ok(client, customer="a", lead_type="rfp_prealert", decision_date="2027-03-01", evidence="confirmed_written", date_basis="hard")
    _ok(client, customer="b", lead_type="growth", evidence="inference", date_basis="placeholder")
    _ok(client, lead_type="rumour", evidence="rumour", date_basis="estimate")
    _ok(client)                                                    # not classified
    a = client.get("/api/forecast/lead-analytics", headers=INFRADEV).json()
    assert a["open_signals"] == 4 and a["unclassified"] == 1
    fam = {f["code"]: f["deals"] for f in a["families"]}
    assert fam["customer_procurement"] == 1 and fam["account_lifecycle"] == 1 and fam["weak_speculative"] == 1 and fam["none"] == 1
    ev = {e["code"]: e["deals"] for e in a["evidence"]}
    assert ev["confirmed_written"] == 1 and ev["rumour"] == 1 and ev["none"] == 1 and ev["inference"] == 1
    assert a["watchlist"]["deals"] == 1 and a["untrusted_dates"]["deals"] == 2     # placeholder + estimate
    sliced = client.get("/api/forecast/lead-analytics", headers=INFRADEV, params={"lead_family": "customer_procurement"}).json()
    assert sliced["open_signals"] == 1


def test_stale_signals_are_flagged_by_age(client):
    from app import data_loader
    s = _ok(client, customer="a", lead_type="growth")
    p = next(x for x in data_loader.load_projects() if x.id == s["id"])
    data_loader.upsert_project(p.model_copy(update={"updated_at": (date.today() - timedelta(days=90)).isoformat()}))
    a = client.get("/api/forecast/lead-analytics", headers=INFRADEV).json()
    assert a["stale"]["deals"] == 1 and a["stale"]["items"][0]["stale"] is True
    row = client.get("/api/forecast/deals", headers=INFRADEV, params={"stale": "true"}).json()
    assert row["total"] == 1 and row["items"][0]["days_idle"] >= 90
    assert client.get("/api/forecast/deals", headers=INFRADEV, params={"stale": "false"}).json()["total"] == 0


# ── Searching and filtering by class; NDA ───────────────────────────────────

def test_search_and_filters_use_the_class(client):
    _ok(client, name="RFP one", customer="a", lead_type="rfp_prealert", decision_date="2027-03-01", evidence="confirmed_written")
    _ok(client, name="Gossip", lead_type="rumour", evidence="rumour")
    names = lambda **p: sorted(i["name"] for i in client.get("/api/forecast/deals", headers=INFRADEV, params=p).json()["items"])  # noqa: E731
    assert names(lead_type="rfp_prealert") == ["RFP one"] and names(lead_family="weak_speculative") == ["Gossip"]
    assert names(evidence="rumour") == ["Gossip"]
    assert names(q="lead:pre-alert") == ["RFP one"] and names(q="evidence:rumour") == ["Gossip"] and names(q="family:weak") == ["Gossip"]
    facets = client.get("/api/forecast/deals", headers=INFRADEV).json()["facets"]
    assert {f["value"] for f in facets["lead_type"]} == {"rfp_prealert", "rumour"}


def test_an_nda_deals_class_is_hidden_from_forecasting(client):
    _ok(client, headers=INFRADEV, name="Secret", customer="Hidden", lead_type="growth", nda=True)
    full = client.get("/api/forecast/deals", headers=INFRADEV, params={"lead_type": "growth"}).json()
    assert full["total"] == 1 and full["items"][0]["lead_type"] == "growth"
    red = client.get("/api/forecast/deals", headers=FORECASTING, params={"lead_type": "growth"}).json()
    assert red["total"] == 0                                         # restricted dimension
    row = client.get("/api/forecast/deals", headers=FORECASTING).json()["items"][0]
    assert row["redacted"] and "lead_type" not in row and "evidence" not in row


# ── Market intel ────────────────────────────────────────────────────────────

def _intel(client, headers=SALES_A, **body):
    base = {"title": "Rival cuts price", "type": "comp_pricing", "competitors": ["Rival Net"], "evidence": "third_party"}
    return client.post("/api/forecast/intel", headers=headers, json={**base, **body})


def test_intel_is_validated_by_its_type(client):
    assert _intel(client, type="growth").status_code == 422                       # a demand-only type
    assert _intel(client, competitors=[]).status_code == 422 and "competitor" in _intel(client, competitors=[]).json()["detail"]
    r = _intel(client, type="new_cable")
    assert r.status_code == 422 and "place" in r.json()["detail"]
    r = _intel(client, type="new_cable", places=[SG], system_ids=["APG"], impact="threat", effective_date="2028-06-01")
    assert r.status_code == 201 and r.json()["id"].startswith("INT-") and r.json()["family"] == "market_ecosystem"
    assert _intel(client, evidence="hunch").status_code == 422 and _intel(client, impact="huge").status_code == 422


def test_intel_visibility_editing_and_nda(client):
    a = _intel(client).json()
    assert [i["id"] for i in client.get("/api/forecast/intel", headers=SALES_B).json()["items"]] == [a["id"]]    # shared knowledge
    assert client.put(f"/api/forecast/intel/{a['id']}", headers=SALES_B, json={"title": "x", "type": "comp_pricing", "competitors": ["R"]}).status_code == 403
    assert client.put(f"/api/forecast/intel/{a['id']}", headers=FORECASTING, json={"title": "Edited", "type": "comp_pricing", "competitors": ["R"]}).status_code == 200
    secret = _intel(client, headers=INFRADEV, title="Secret", nda=True).json()
    assert secret["nda"] is True
    assert secret["id"] not in [i["id"] for i in client.get("/api/forecast/intel", headers=FORECASTING).json()["items"]]
    assert secret["id"] in [i["id"] for i in client.get("/api/forecast/intel", headers=INFRADEV).json()["items"]]
    assert _intel(client, headers=SALES_A, nda=True).status_code == 403
    assert client.get("/api/forecast/intel", headers=SALES_A, params={"q": "edited", "competitor": "R"}).json()["total"] == 1
    assert client.delete(f"/api/forecast/intel/{a['id']}", headers=SALES_A).status_code == 204


def test_related_intel_matches_customers_places_and_systems(client):
    _intel(client, title="At Acme", type="comp_win_loss", customers=["Acme"])
    _intel(client, title="SG cable", type="new_cable", places=[SG], impact="threat")
    _intel(client, title="On APG", type="new_cable", system_ids=["APG"])
    _intel(client, title="Elsewhere", type="comp_pricing", competitors=["Z"], status="expired")
    rel = lambda **p: sorted(i["title"] for i in client.get("/api/forecast/intel/related", headers=SALES_A, params=p).json())  # noqa: E731
    assert rel(customer="acme") == ["At Acme"] and rel(cities="Singapore,Tokyo") == ["SG cable"] and rel(systems="APG") == ["On APG"]
    assert rel(customer="acme", cities="Singapore") == ["At Acme", "SG cable"]


def test_spawning_a_signal_from_intel_links_both_ways(client):
    i = _intel(client, type="dc_opening", title="New campus opens", places=[SG], customers=["Acme"], evidence="confirmed_verbal",
               evidence_source="Press briefing").json()
    r = client.post(f"/api/forecast/intel/{i['id']}/spawn", headers=SALES_A, json={"name": "Acme at the new campus", "lead_type": "dc_region_launch",
                                                                                  "customer": "Acme"})
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["source_intel_id"] == i["id"] and s["evidence"] == "confirmed_verbal" and s["lead_type"] == "dc_region_launch"
    after = client.get("/api/forecast/intel", headers=SALES_A).json()["items"][0]
    assert after["status"] == "actioned" and after["spawned_ids"] == [s["id"]]
    assert client.post(f"/api/forecast/intel/{i['id']}/spawn", headers=SALES_A, json={"name": "x", "lead_type": "comp_pricing"}).status_code == 422   # not a demand type


def test_merging_a_signal_carries_its_class_to_the_crm_deal(client):
    s = _ok(client, name="Acme APAC", customer="Acme", lead_type="rfp_in_prep", decision_date="2027-02-01", evidence="confirmed_written",
            evidence_source="RFP doc")
    _import(client, [_row(1, "Acme APAC", "Acme", "Enterprise", "BFSI", "priya nair", "rahul mehta", desc="Singapore to Tokyo 100G")])
    crm = next(d for d in client.get("/api/forecast/deals", headers=INFRADEV, params={"source": "crm"}).json()["items"])
    r = client.post(f"/api/forecast/opportunities/{s['id']}/merge", headers=SALES_A, json={"crm_opportunity": crm["id"]})
    assert r.status_code in (200, 403, 404)
    if r.status_code != 200:
        r = client.post(f"/api/forecast/opportunities/{s['id']}/merge", headers=INFRADEV, json={"crm_opportunity": crm["id"]})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["lead_type"] == "rfp_in_prep" and out["evidence"] == "confirmed_written" and out["evidence_source"] == "RFP doc"
    c = client.get("/api/forecast/lead-classes", headers=SALES_A).json()["stats"]["types"]["rfp_in_prep"]
    assert c["converted"] == 1 and c["converted_in_progress"] == 1                 # the merged signal is a conversion in progress


def test_gazetteer_skips_waypoint_nodes_with_a_city_but_no_country():
    """A branching unit named for a strait can carry a city and no country; the
    wizard (and so the simulation) must not try to make a city end point of it."""
    from app.data_loader import load_nodes
    from app.forecast.wizard import Gazetteer
    nodes = load_nodes()
    waypoint = nodes[0].model_copy(update={"id": "ZZ99", "name": "Luzon Strait BU", "city": "Luzon Strait", "country": ""})
    g = Gazetteer([*nodes, waypoint], [], [], [])
    assert "luzon strait" not in g.cities
