"""
Demand Forecasting — acceptance tests for demand units, Phase 2 (CRM import,
wizard, merge), Phase 3 (analytics) and Phase 4 (linked deals).
Spec §14: T2.1–T2.4, T3.1–T3.4, T4.1–T4.2, plus units (§8.9) and price
curves (§6).

Same harness as test_forecast_phase1.py: the real app on a throwaway copy of
the JSON data, admin-key mode (key holder = all personas).

Run with:  pytest backend/tests/test_forecast_phase2_4.py -v
"""
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import (  # noqa: F401 — fixture re-export
    FORECASTING, INFRADEV, SALES_A, SALES_B, _deal, _option, _route, _solution, client,
)
from tests.test_forecast_phase1 import _a_route as _phase1_route


def _a_route(client):
    """A real route and the first segment it actually uses."""
    _, route = _phase1_route(client)
    first = route["segments"][0]
    return {"id": first["segment_id"], "system_id": first["system_id"]}, route

SG = {"level": "city", "city": "Singapore", "country": "SG"}
HK = {"level": "city", "city": "Hong Kong", "country": "HK"}


def _csv(rows: list[dict]) -> bytes:
    header = list(rows[0])
    out = io.StringIO()
    out.write(",".join(header) + "\n")
    for r in rows:
        out.write(",".join(f'"{r.get(h, "")}"' for h in header) + "\n")
    return out.getvalue().encode()


def _import(client, rows, apply=True, merges=None, headers=INFRADEV):
    url = "/api/forecast/import/apply" if apply else "/api/forecast/import/validate"
    data = {"merges": json.dumps(merges or {})} if apply else {}
    r = client.post(url, headers=headers, files={"file": ("snapshot.csv", _csv(rows), "text/csv")}, data=data)
    assert r.status_code == 200, r.text
    return r.json()


def _crm_deal(client, crm_id):
    deals = client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json()
    return next(d for d in deals if d["opportunity_id"] == crm_id and d["source"] == "crm")


ROWS = [
    {"Opportunity ID": "006A", "Opportunity Name": "Bank X APAC", "Account Name": "Bank X",
     "Opportunity Owner": "sam sales", "Stage": "Proposal", "Probability (%)": "60", "Close Date": "2027-03-15",
     "Forecast Category": "Best Case", "Description": "Singapore to Hong Kong 2 x 100G protected IRU",
     "Bandwidth": "", "A-End": "", "Z-End": ""},
    {"Opportunity ID": "006B", "Opportunity Name": "Media Co", "Account Name": "Media Co",
     "Opportunity Owner": "bea other", "Stage": "Negotiation", "Probability (%)": "80", "Close Date": "15/08/2027",
     "Forecast Category": "Commit", "Description": "", "Bandwidth": "400G", "A-End": "Sydney", "Z-End": "LAX"},
    {"Opportunity ID": "006B", "Opportunity Name": "Media Co", "Account Name": "Media Co",
     "Opportunity Owner": "bea other", "Stage": "Negotiation", "Probability (%)": "80", "Close Date": "15/08/2027",
     "Forecast Category": "Commit", "Description": "", "Bandwidth": "quarter spectrum", "A-End": "SG", "Z-End": "HKG"},
]


# ── Units (§8.9) ─────────────────────────────────────────────────────────────

def test_fibre_and_spectrum_demand_weighs_in_fibre_pairs(client):
    deal = _deal(client, SALES_A, crm_probability=0.5)
    r = client.post(f"/api/forecast/opportunities/{deal['id']}/solutions", headers=SALES_A,
                    json={"name": "DF", "service_type": "fibre", "quantity": 2})
    assert r.status_code == 201, r.text
    r = client.post(f"/api/forecast/opportunities/{deal['id']}/solutions", headers=SALES_A,
                    json={"name": "Spec", "service_type": "spectrum", "spectrum_fraction": 0.5})
    assert r.status_code == 201, r.text
    s = r.json()["summary"]
    assert s["weighted_fp"] == pytest.approx(0.5 * 2 + 0.5 * 0.5)    # unrouted solutions still count (BR-16)
    assert s["weighted_gbps"] == 0
    r = client.post(f"/api/forecast/opportunities/{deal['id']}/solutions", headers=SALES_A,
                    json={"name": "Bad", "service_type": "spectrum"})
    assert r.status_code == 422                                       # spectrum needs a fraction


def test_design_capacity_converts_units_on_segments(client):
    seg, route = _a_route(client)
    assert client.put(f"/api/systems/{seg['system_id']}", headers=INFRADEV,
                      json={"design_capacity_per_fp_t": 20}).status_code == 200
    deal = _deal(client, SALES_A)
    r = client.post(f"/api/forecast/opportunities/{deal['id']}/solutions", headers=SALES_A,
                    json={"name": "DF", "service_type": "fibre", "quantity": 1})
    sid = r.json()["solutions"][-1]["solution_id"]
    assert _option(client, SALES_A, deal["id"], sid, route).status_code == 201
    view = client.get("/api/forecast/demand?group_by=segment&limit=500", headers=INFRADEV).json()
    g = next(x for x in view["groups"] if x["key"] == seg["id"])
    assert g["total"]["fp"] == pytest.approx(1)
    assert g["total"]["eq_gbps"] == pytest.approx(20000)              # 1 FP × 20 T
    assert g["total"]["unconv_fp"] == 0


# ── Phase 2: CRM import ─────────────────────────────────────────────────────

def test_import_preview_maps_columns_and_groups_line_items(client):
    prev = _import(client, ROWS, apply=False)
    assert prev["opportunities"] == 2 and prev["counts"]["new"] == 2
    assert prev["mapping"]["opportunity_id"] == "Opportunity ID"
    assert prev["mapping"]["commit_status"] == "Forecast Category"
    b = next(x for x in prev["new"] if x["crm_id"] == "006B")
    assert b["lines"] == 2 and b["close_quarter"] == "2027-Q3" and b["crm_probability"] == pytest.approx(0.8)
    # validate writes nothing
    assert client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json() == []


def test_t2_1_reimport_never_changes_enrichment(client):
    _import(client, ROWS)
    deal = _crm_deal(client, "006A")
    assert deal["crm_commit_status"] == "Best Case" and deal["owner"] == "sam sales"
    assert deal["enrichment_status"] == "auto_high"                  # read automatically on import
    sid, enriched = _solution(client, INFRADEV, deal["id"])           # a person adds one → verified exists
    before = [s["solution_id"] for s in enriched["solutions"]]
    r = client.put(f"/api/forecast/opportunities/{deal['id']}", headers=INFRADEV,
                   json={"probability_override": 0.3, "probability_override_reason": "RFP is wide", "notes": "intel"})
    assert r.status_code == 200, r.text
    changed = [dict(r) for r in ROWS]
    changed[0]["Probability (%)"] = "70"
    changed[0]["Description"] = "Singapore to Tokyo 400G"            # new text must not re-read a verified deal
    out = _import(client, changed)
    assert out["changed"] == ["006A"]
    after = _crm_deal(client, "006A")
    assert after["crm_probability"] == pytest.approx(0.7)
    assert after["probability_override"] == pytest.approx(0.3) and after["notes"] == "intel"
    assert [s["solution_id"] for s in after["solutions"]] == before and sid in before
    assert out["auto_enriched"]["kept_verified"] == 1


def test_t2_2_missing_opportunity_goes_absent_and_returns(client):
    _import(client, ROWS)
    out = _import(client, ROWS[1:])
    assert out["absent"] == ["006A"]
    assert _crm_deal(client, "006A")["status"] == "absent"
    view = client.get("/api/forecast/demand?group_by=reason", headers=INFRADEV).json()
    assert view["deals"] == 1                                         # left the forecast
    out = _import(client, ROWS)
    assert out["reappeared"] == ["006A"] and _crm_deal(client, "006A")["status"] == "open"


def test_t2_3_wizard_proposes_end_points_units_and_learns_aliases(client):
    _import(client, ROWS)
    a = _crm_deal(client, "006A")
    r = client.post(f"/api/forecast/wizard/{a['id']}?with_routes=false", headers=INFRADEV)
    assert r.status_code == 200, r.text
    (p,) = r.json()["proposals"]
    assert p["a_end"]["endpoint"]["city"] == "Singapore" and p["z_end"]["endpoint"]["city"] == "Hong Kong"
    assert p["bandwidth_gbps"] == 100 and p["quantity"] == 2 and p["protected"] and p["commercial"] == "iru"

    b = _crm_deal(client, "006B")
    props = client.post(f"/api/forecast/wizard/{b['id']}?with_routes=false", headers=INFRADEV).json()["proposals"]
    lit, spec = props
    assert lit["bandwidth_gbps"] == 400 and lit["z_end"]["endpoint"]["city"] == "Los Angeles"
    assert spec["service_type"] == "spectrum" and spec["spectrum_fraction"] == 0.25
    assert spec["a_end"]["endpoint"]["city"] == "Singapore" and spec["z_end"]["confidence"] == "exact"

    # teach: "LAX" means the LAX2 PoP, not just the city
    r = client.post("/api/forecast/alias-rules", headers=INFRADEV,
                    json={"pattern": "LAX", "kind": "endpoint", "endpoint": {"level": "pop", "node_id": "LAX2"}})
    assert r.status_code == 201, r.text
    lit2 = client.post(f"/api/forecast/wizard/{b['id']}?with_routes=false", headers=INFRADEV).json()["proposals"][0]
    assert lit2["z_end"]["endpoint"] == {"level": "pop", "node_id": "LAX2", "target_site_id": None,
                                         "city": None, "country": None}
    assert lit2["z_end"]["confidence"] == "alias"


def test_wizard_apply_creates_solutions_with_route_options(client):
    _import(client, ROWS)
    a = _crm_deal(client, "006A")
    props = client.post(f"/api/forecast/wizard/{a['id']}", headers=INFRADEV).json()["proposals"]
    assert props[0]["options"], "a protected SG–HK route pair should be found"
    p = props[0]
    body = {"proposals": [{
        "name": p["name"], "a_end": p["a_end"]["endpoint"], "z_end": p["z_end"]["endpoint"],
        "service_type": p["service_type"], "bandwidth_gbps": p["bandwidth_gbps"], "quantity": p["quantity"],
        "protected": p["protected"], "commercial": p["commercial"], "options": p["options"],
    }]}
    r = client.post(f"/api/forecast/wizard/{a['id']}/apply", headers=INFRADEV, json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["enrichment_status"] == "verified" and out["routing_status"] == "complete"
    assert len(out["solutions"]) == 1                                 # replaced the automatic reading
    assert all(c["protect_route_snapshot"] for c in out["circuits"])


def test_t2_4_pre_opportunity_and_crm_count_once(client):
    pre = _deal(client, SALES_A, name="Bank X APAC", customer="Bank X", crm_probability=0.5)
    _solution(client, SALES_A, pre["id"], a_end=SG, z_end=HK)
    rows = [dict(ROWS[0], **{"RouteBuilder ID": pre["pre_opportunity_id"]})]
    prev = _import(client, rows, apply=False)
    assert prev["new"][0]["match"]["explicit"]
    out = _import(client, rows)
    assert out["merged"] == [f"{pre['pre_opportunity_id']} → 006A"]
    deals = client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json()
    assert [d["opportunity_id"] for d in deals] == ["006A"]          # the pre-opp no longer lists
    crm = deals[0]
    assert crm["pre_opportunity_id"] == pre["pre_opportunity_id"] and len(crm["solutions"]) == 1
    view = client.get("/api/forecast/demand?group_by=city_pair", headers=INFRADEV).json()
    assert view["deals"] == 1


def test_manual_merge_and_likely_match(client):
    pre = _deal(client, INFRADEV, name="Bank X APAC network", customer="Bank X")
    prev = _import(client, ROWS[:1], apply=False)
    match = prev["new"][0]["match"]
    assert match["id"] == pre["id"] and not match["explicit"]        # suggestion only
    _import(client, ROWS[:1])                                         # not confirmed → not merged
    crm = _crm_deal(client, "006A")
    r = client.post(f"/api/forecast/opportunities/{pre['id']}/merge", headers=INFRADEV,
                    json={"crm_opportunity": crm["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["pre_opportunity_id"] == pre["pre_opportunity_id"]


def test_import_needs_forecasting_and_reports_bad_files(client):
    r = client.post("/api/forecast/import/validate", headers=SALES_A,
                    files={"file": ("x.csv", _csv(ROWS), "text/csv")})
    assert r.status_code == 403
    r = client.post("/api/forecast/import/validate", headers=INFRADEV,
                    files={"file": ("x.csv", b"Name,Stage\nA,Open\n", "text/csv")})
    assert r.status_code == 422 and "opportunity ID" in r.json()["detail"]


def test_import_reads_xlsx(client):
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.append(list(ROWS[0]))
    ws.append(list(ROWS[0].values()))
    buf = io.BytesIO()
    wb.save(buf)
    r = client.post("/api/forecast/import/validate", headers=INFRADEV,
                    files={"file": ("snap.xlsx", buf.getvalue(), "application/octet-stream")})
    assert r.status_code == 200, r.text
    assert r.json()["new"][0]["close_quarter"] == "2027-Q1"


# ── Phase 3: analytics ──────────────────────────────────────────────────────

def _routed_deal(client, headers, prob=1.0, quarter="2027-Q1", bw=100, protected=False, **sol):
    seg, route = _a_route(client)
    deal = _deal(client, headers, crm_probability=prob)
    sid, _ = _solution(client, headers, deal["id"], bandwidth_gbps=bw, rfs_quarter=quarter, protected=protected, **sol)
    assert _option(client, headers, deal["id"], sid, route).status_code == 201
    return deal, seg, route


def test_t3_1_segment_demand_reconciles_with_options(client):
    deal, seg, route = _routed_deal(client, SALES_A, prob=0.5)
    view = client.get("/api/forecast/demand?group_by=segment&from=2027-Q1&to=2027-Q4&limit=500", headers=INFRADEV).json()
    for s in route["segments"]:
        g = next(x for x in view["groups"] if x["key"] == s["segment_id"])
        assert g["total"]["gbps"] == pytest.approx(50)
    sys_view = client.get("/api/forecast/demand?group_by=system&from=2027-Q1&to=2027-Q4", headers=INFRADEV).json()
    systems = {s["system_id"] for s in route["segments"]}
    for sy in systems:                                               # once per system, not per segment
        assert next(g for g in sys_view["groups"] if g["key"] == sy)["total"]["gbps"] == pytest.approx(50)


def test_t3_2_cumulative_is_running_sum_of_new(client):
    _routed_deal(client, SALES_A, quarter="2026-Q4")                 # before the window → carried in
    _routed_deal(client, SALES_A, quarter="2027-Q2", prob=0.5)
    view = client.get("/api/forecast/demand?group_by=reason&from=2027-Q1&to=2027-Q4", headers=INFRADEV).json()
    g = view["groups"][0]
    for b in view["bands"]:
        new, cum = g["series"]["new"]["gbps"][b], g["series"]["cumulative"]["gbps"][b]
        running = g["carried_in"]["gbps"][b]
        for n, c in zip(new, cum):
            running += n
            assert c == pytest.approx(running)
    assert g["series"]["cumulative"]["gbps"]["firm"][0] == pytest.approx(100)
    assert g["series"]["new"]["gbps"]["likely"][1] == pytest.approx(50)


def test_t3_3_drilldown_matches_element_and_hides_nda(client):
    deal, seg, _ = _routed_deal(client, INFRADEV)
    client.put(f"/api/forecast/opportunities/{deal['id']}", headers=INFRADEV, json={"nda": True, "customer": "Secret Co"})
    _routed_deal(client, SALES_A, prob=0.5)
    q = "2027-Q1"
    view = client.get(f"/api/forecast/demand?group_by=segment&from={q}&to={q}&limit=500", headers=FORECASTING).json()
    g = next(x for x in view["groups"] if x["key"] == seg["id"])
    dd = client.get(f"/api/forecast/demand/drilldown?group_by=segment&key={seg['id']}&quarter={q}",
                    headers=FORECASTING).json()
    assert dd["total"]["gbps"] == pytest.approx(g["total"]["gbps"]) == pytest.approx(150)
    nda_row = next(c for c in dd["contributors"] if c.get("nda"))
    assert nda_row["name"].startswith("NDA deal") and "customer" not in nda_row
    assert "Secret Co" not in json.dumps(dd)
    # Sales sees totals, but other people's deals only as "others"
    dd_sales = client.get(f"/api/forecast/demand/drilldown?group_by=segment&key={seg['id']}&quarter={q}",
                          headers=SALES_A).json()
    assert dd_sales["total"]["gbps"] == pytest.approx(150)
    assert len(dd_sales["contributors"]) == 1 and dd_sales["others"]["count"] == 1


def test_t3_4_unmet_reasons_and_what_if(client):
    site = client.post("/api/forecast/target-sites", headers=SALES_A, json={
        "name": "DC Nowhere", "city": "Singapore", "country": "SG", "lat": 1.30, "lng": 103.80}).json()
    deal = _deal(client, SALES_A)
    _solution(client, SALES_A, deal["id"], a_end={"level": "target_site", "target_site_id": site["id"]}, z_end=HK,
              rfs_quarter="2027-Q1")
    unrouted = _deal(client, SALES_A)
    _solution(client, SALES_A, unrouted["id"], a_end=SG, z_end=HK, rfs_quarter="2027-Q1")
    out = client.get("/api/forecast/unmet?from=2027-Q1&to=2027-Q2", headers=INFRADEV).json()
    assert out["by_reason"]["no_presence"]["total"]["gbps"] == pytest.approx(100)
    assert out["by_reason"]["unrouted"]["total"]["gbps"] == pytest.approx(100)
    assert out["target_sites"][0]["id"] == site["id"] and out["target_sites"][0]["deals"] == 1
    what_if = client.get(f"/api/forecast/unmet?from=2027-Q1&to=2027-Q2&assume_sites={site['id']}", headers=INFRADEV).json()
    assert "no_presence" not in what_if["by_reason"]
    assert what_if["baseline_by_reason"]["no_presence"]["total"]["gbps"] == pytest.approx(100)


def test_owned_but_full_flags_excess_over_free(client):
    seg, route = _a_route(client)
    r = client.put(f"/api/capacity/{seg['id']}", headers=INFRADEV,
                   json={"total_capacity_t": 2, "available_capacity_t": 1, "reserved_capacity_t": 0})
    assert r.status_code == 200, r.text
    _routed_deal(client, SALES_A, bw=1500)
    out = client.get("/api/forecast/unmet?from=2027-Q1&to=2027-Q2", headers=INFRADEV).json()
    row = next(r for r in out["full_segments"] if r["segment_id"] == seg["id"])
    assert row["max_excess_gbps"] == pytest.approx(500) and row["first_full"] == "2027-Q1"
    assert row["free_gbps"] == pytest.approx(1000)


def test_target_cable_demand_is_not_on_system(client):
    _, seg, _ = _routed_deal(client, SALES_A)
    assert client.put(f"/api/segments/{seg['id']}", headers=INFRADEV, json={"ownership": "target"}).status_code == 200
    out = client.get("/api/forecast/unmet?from=2027-Q1&to=2027-Q2", headers=INFRADEV).json()
    assert out["by_reason"]["not_on_system"]["total"]["gbps"] == pytest.approx(100)
    assert out["target_cables"][0]["id"] == seg["system_id"]
    r = client.post("/api/forecast/target-cables/promote", headers=FORECASTING, json={"segment_ids": [seg["id"]]})
    assert r.status_code == 200, r.text
    out = client.get("/api/forecast/unmet?from=2027-Q1&to=2027-Q2", headers=INFRADEV).json()
    assert "not_on_system" not in out["by_reason"]                   # demand history followed (BR-12)


def test_promoted_target_site_resolves_to_its_pop(client):
    site = client.post("/api/forecast/target-sites", headers=SALES_A, json={
        "name": "DC Soon", "city": "Singapore", "country": "SG", "lat": 1.31, "lng": 103.81}).json()
    deal = _deal(client, SALES_A)
    _solution(client, SALES_A, deal["id"], a_end={"level": "target_site", "target_site_id": site["id"]}, z_end=HK,
              rfs_quarter="2027-Q1")
    r = client.post(f"/api/forecast/target-sites/{site['id']}/promote", headers=FORECASTING, json={"node_id": "SGCH"})
    assert r.status_code == 200, r.text
    view = client.get("/api/forecast/demand?group_by=site&from=2027-Q1&to=2027-Q1", headers=INFRADEV).json()
    assert {g["key"] for g in view["groups"]} >= {"pop:SGCH"}


def test_customer_view_is_restricted_and_redacted(client):
    deal, _, _ = _routed_deal(client, INFRADEV)
    client.put(f"/api/forecast/opportunities/{deal['id']}", headers=INFRADEV, json={"nda": True, "customer": "Secret Co"})
    assert client.get("/api/forecast/demand?group_by=customer", headers=SALES_A).status_code == 403
    view = client.get("/api/forecast/demand?group_by=customer&from=2027-Q1&to=2027-Q1", headers=FORECASTING).json()
    assert [g["label"] for g in view["groups"]] == ["NDA deals"]
    view = client.get("/api/forecast/demand?group_by=customer&from=2027-Q1&to=2027-Q1", headers=INFRADEV).json()
    assert [g["label"] for g in view["groups"]] == ["Secret Co"]


def test_price_curve_orders_demand_by_target_price(client):
    seg, route = _a_route(client)
    client.put(f"/api/capacity/{seg['id']}", headers=INFRADEV,
               json={"total_capacity_t": 2, "available_capacity_t": 1, "reserved_capacity_t": 0})
    for price, bw in ((5000, 100), (12000, 100), (30000, 400)):
        deal = _deal(client, SALES_A)
        sid, _ = _solution(client, SALES_A, deal["id"], bandwidth_gbps=bw, rfs_quarter="2027-Q1", target_price=price)
        assert _option(client, SALES_A, deal["id"], sid, route).status_code == 201
    curve = client.get(f"/api/forecast/price-curve?group_by=segment&key={seg['id']}&unit=gbps",
                       headers=INFRADEV).json()
    prices = [p["price"] for p in curve["points"]]
    assert prices == sorted(prices, reverse=True) == [120.0, 75.0, 50.0]   # per Gbps per month
    assert [p["cumulative"] for p in curve["points"]] == [100, 500, 600]
    assert curve["supply"] == pytest.approx(1000)


# ── Phase 4: linked deals ───────────────────────────────────────────────────

def _linked(client):
    direct = _deal(client, INFRADEV, name="Bank X direct")
    _solution(client, INFRADEV, direct["id"], a_end=SG, z_end=HK, rfs_quarter="2027-Q1")
    partners = []
    for n in range(3):
        d = _deal(client, INFRADEV, name=f"Bank X via partner {n}")
        _solution(client, INFRADEV, d["id"], a_end=HK, z_end=SG, rfs_quarter="2027-Q1")
        partners.append(d)
    r = client.post("/api/forecast/linked-groups", headers=INFRADEV, json={
        "name": "Bank X RFP",
        "members": [{"opportunity_id": direct["id"], "role": "direct"},
                    *[{"opportunity_id": d["id"], "role": "indirect", "partner": f"P{i}"} for i, d in enumerate(partners)]],
    })
    assert r.status_code == 201, r.text
    return r.json(), direct, partners


def test_t4_2_linked_rfp_counts_once(client):
    group, direct, partners = _linked(client)
    assert not group["errors"]
    view = client.get("/api/forecast/demand?group_by=city_pair&from=2027-Q1&to=2027-Q1", headers=INFRADEV).json()
    assert view["overall"]["gbps"] == pytest.approx(100)              # not 400
    member = next(m for m in group["members"] if m["opportunity_id"] == partners[0]["id"])
    assert member["solutions"][0]["duplicates_solution"].startswith(direct["id"] + "/")
    assert member["solutions"][0]["channel_share"] == 0


def test_t4_1_channel_shares_over_100_are_rejected(client):
    group, direct, partners = _linked(client)
    d_sol = next(m for m in group["members"] if m["role"] == "direct")["solutions"][0]
    p_sol = next(m for m in group["members"] if m["opportunity_id"] == partners[0]["id"])["solutions"][0]
    url = f"/api/forecast/linked-groups/{group['id']}/shares"
    r = client.put(url, headers=INFRADEV, json={"items": [
        {"opportunity_id": partners[0]["id"], "solution_id": p_sol["solution_id"], "channel_share": 0.5,
         "duplicates_solution": p_sol["duplicates_solution"]}]})
    assert r.status_code == 422                                       # 100% + 50%
    r = client.put(url, headers=INFRADEV, json={"items": [
        {"opportunity_id": direct["id"], "solution_id": d_sol["solution_id"], "channel_share": 0.6},
        {"opportunity_id": partners[0]["id"], "solution_id": p_sol["solution_id"], "channel_share": 0.4,
         "duplicates_solution": p_sol["duplicates_solution"]}]})
    assert r.status_code == 200, r.text
    view = client.get("/api/forecast/demand?group_by=city_pair&from=2027-Q1&to=2027-Q1", headers=INFRADEV).json()
    assert view["overall"]["gbps"] == pytest.approx(100)
    # dissolving resets everyone to stand-alone
    assert client.delete(f"/api/forecast/linked-groups/{group['id']}", headers=INFRADEV).status_code == 204
    view = client.get("/api/forecast/demand?group_by=city_pair&from=2027-Q1&to=2027-Q1", headers=INFRADEV).json()
    assert view["overall"]["gbps"] == pytest.approx(400)


def test_linked_groups_need_forecasting(client):
    a = _deal(client, SALES_A)
    b = _deal(client, SALES_A)
    r = client.post("/api/forecast/linked-groups", headers=SALES_A, json={
        "name": "x", "members": [{"opportunity_id": a["id"], "role": "direct"},
                                 {"opportunity_id": b["id"], "role": "indirect"}]})
    assert r.status_code == 403


# ── Enrichment levels (spec §4a) ────────────────────────────────────────────

LOW_ROW = {"Opportunity ID": "006C", "Opportunity Name": "Vague RFP", "Account Name": "Corp C",
           "Opportunity Owner": "sam sales", "Stage": "Prospecting", "Probability (%)": "20",
           "Close Date": "2027-03-01", "Forecast Category": "Pipeline",
           "Description": "Singapore to Hong Kong capacity", "Bandwidth": "", "A-End": "", "Z-End": ""}


def test_only_verified_and_high_confidence_demand_counts(client):
    out = _import(client, [ROWS[0], LOW_ROW])
    assert out["auto_enriched"]["auto_high"] == 1 and out["auto_enriched"]["auto_low"] == 1
    low = _crm_deal(client, "006C")
    assert low["enrichment_status"] == "auto_low"                     # no size stated → low confidence
    q = "from=2027-Q1&to=2027-Q2"
    view = client.get(f"/api/forecast/demand?group_by=city_pair&{q}", headers=INFRADEV).json()
    assert view["deals"] == 1                                         # only the high-confidence deal
    cov = view["coverage"]
    assert cov["levels"]["auto_low"]["deals"] == 1 and cov["levels"]["auto_high"]["deals"] == 1
    assert cov["verified_share"] == 0

    # the architect completes and verifies the low reading
    sol = low["solutions"][0]
    body = {k: sol[k] for k in ("name", "a_end", "z_end", "service_type", "quantity", "protected", "commercial",
                                "rfs_quarter", "probability")}
    r = client.put(f"/api/forecast/opportunities/{low['id']}/solutions/{sol['solution_id']}", headers=INFRADEV,
                   json={**body, "bandwidth_gbps": 10})
    assert r.status_code == 200 and r.json()["enrichment_status"] == "auto_low"   # editing alone is not verifying
    r = client.post(f"/api/forecast/opportunities/{low['id']}/verify", headers=INFRADEV, json={})
    assert r.status_code == 200, r.text
    assert r.json()["enrichment_status"] == "verified"
    view = client.get(f"/api/forecast/demand?group_by=city_pair&{q}", headers=INFRADEV).json()
    assert view["deals"] == 2 and view["coverage"]["levels"]["verified"]["deals"] == 1


def test_unenriched_deals_do_not_count(client):
    _import(client, [dict(LOW_ROW, **{"Opportunity ID": "006D", "Description": "network refresh"})])
    d = _crm_deal(client, "006D")
    assert d["enrichment_status"] == "unenriched"
    view = client.get("/api/forecast/demand?group_by=city_pair&from=2027-Q1&to=2027-Q2", headers=INFRADEV).json()
    assert view["deals"] == 0 and view["coverage"]["levels"]["unenriched"]["deals"] == 1


def test_auto_enrich_on_request_respects_verified(client):
    _import(client, [LOW_ROW])
    low = _crm_deal(client, "006C")
    r = client.post(f"/api/forecast/opportunities/{low['id']}/verify", headers=INFRADEV, json={})
    assert r.status_code == 422 and "bandwidth" in r.json()["detail"]     # incomplete readings cannot be verified
    tally = client.post("/api/forecast/auto-enrich", headers=INFRADEV, json={}).json()
    assert tally == {"auto_high": 0, "auto_low": 1, "unenriched": 0, "kept_verified": 0}
    low = _crm_deal(client, "006C")
    sid, _ = _solution(client, INFRADEV, low["id"], a_end=SG, z_end=HK)  # a person adds a verified solution
    r = client.post(f"/api/forecast/opportunities/{low['id']}/auto-enrich", headers=INFRADEV)
    assert r.status_code == 409                                         # never overwrite a verified deal
    tally = client.post("/api/forecast/auto-enrich", headers=INFRADEV, json={}).json()
    assert tally["kept_verified"] == 1


# ── Commercial construct on the solution: lease (default) or IRU (spec §31) ──

def _only_solution(client, deal, headers=SALES_A):
    return client.get(f"/api/forecast/opportunities/{deal['id']}", headers=headers).json()["solutions"][0]


def test_a_solution_is_a_lease_unless_toggled_to_an_iru_and_an_iru_is_paid_up_front(client):
    deal, _, _ = _routed_deal(client, SALES_A)
    sol = _only_solution(client, deal)
    assert sol["commercial"] == "lease" and sol["price_basis"] == "monthly"
    q = "from=2027-Q1&to=2027-Q4"
    iru_view = lambda: client.get(f"/api/forecast/demand?group_by=reason&commercial=iru&{q}", headers=INFRADEV).json()["overall"]["gbps"]  # noqa: E731
    lease_view = lambda: client.get(f"/api/forecast/demand?group_by=reason&commercial=lease&{q}", headers=INFRADEV).json()["overall"]["gbps"]  # noqa: E731
    assert lease_view() == pytest.approx(100) and iru_view() == 0
    body = {k: sol[k] for k in ("name", "a_end", "z_end", "service_type", "bandwidth_gbps", "quantity", "protected", "rfs_quarter", "probability")}
    r = client.put(f"/api/forecast/opportunities/{deal['id']}/solutions/{sol['solution_id']}", headers=SALES_A, json={**body, "commercial": "iru"})
    assert r.status_code == 200, r.text
    sol = _only_solution(client, deal)
    assert sol["commercial"] == "iru" and sol["price_basis"] == "one_off"          # the basis follows the construct
    assert lease_view() == 0 and iru_view() == pytest.approx(100)
    bad = client.put(f"/api/forecast/opportunities/{deal['id']}/solutions/{sol['solution_id']}", headers=SALES_A, json={**body, "commercial": "rental"})
    assert bad.status_code == 422


def test_a_deal_can_hold_a_lease_and_an_iru_and_the_list_says_so(client):
    deal, _, route = _routed_deal(client, SALES_A)
    sid2, _ = _solution(client, SALES_A, deal["id"], bandwidth_gbps=10, rfs_quarter="2027-Q1", commercial="iru")
    assert _option(client, SALES_A, deal["id"], sid2, route).status_code == 201
    got = client.get(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_A).json()
    assert sorted(s["commercial"] for s in got["solutions"]) == ["iru", "lease"]
    row = next(r for r in client.get("/api/forecast/deals?scope=all", headers=INFRADEV).json()["items"] if r["id"] == deal["id"])
    assert row["commercials"] == ["iru", "lease"]


def test_old_solutions_with_no_commercial_are_leases_and_one_off_priced_ones_are_irus():
    from app.models import ForecastSolution
    assert ForecastSolution(solution_id="a", name="a", commercial="unknown").commercial == "lease"
    assert ForecastSolution(solution_id="a", name="a", commercial="unknown", price_basis="one_off").commercial == "iru"
    assert ForecastSolution(solution_id="a", name="a", commercial="lease", price_basis="one_off").price_basis == "monthly"


def test_iru_and_lease_are_searchable_words(client):
    deal, _, _ = _routed_deal(client, SALES_A)
    sol = _only_solution(client, deal)
    body = {k: sol[k] for k in ("name", "a_end", "z_end", "service_type", "bandwidth_gbps", "quantity", "protected", "rfs_quarter", "probability")}
    client.put(f"/api/forecast/opportunities/{deal['id']}/solutions/{sol['solution_id']}", headers=SALES_A, json={**body, "commercial": "iru"})
    by = lambda q: [r["id"] for r in client.get("/api/forecast/deals", headers=INFRADEV, params={"q": q, "scope": "all"}).json()["items"]]  # noqa: E731
    assert by("indefeasible") == [deal["id"]] and by("monthly") == []
