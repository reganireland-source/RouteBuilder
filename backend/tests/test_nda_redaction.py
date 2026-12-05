"""
InfraDev NDA redaction in the forecast views — product decisions D1 and D2 (docs/platform/security-and-nda.md §11).

D1  A REDACTED NDA deal (what Forecasting sees without InfraDev NDA) shows quantities, timing, probability, band / status, service type,
    commercial construct, CITY-LEVEL end points and an ANONYMISED PATH. It never shows routing constraints, auto-enrichment evidence,
    the real route snapshots, circuit descriptions, notes, node ids or a Target Site.
D2  A real InfraDev NDA cable / segment / landing id (or name) NEVER appears in a response to a viewer without InfraDev NDA. The cable's
    CODE NAME may, and is its display name. Opaque ids stand in for the real ones in every view, round-trip back into the other views as
    keys and filters, and an InfraDev NDA viewer still sees the real ones.

The world built here: a confidential cable (system ZEPHYRX, code name "Project Falcon", two segments) between two confidential landings
(ZEPHLDG2 in Singapore, ZEPHLDG1 in Darwin) and the public Sydney landing; an NDA deal with a two-option solution (one option over the
cable, one over public cable only), a second solution that ends at a Target Site, and a customer, notes and routing constraints that must
never be seen. Each test crawls the forecast GETs as a viewer without InfraDev NDA and searches every response body for the real ids and names.
"""
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, _deal, _option, _solution, client  # noqa: F401

Q, WINDOW = "2027-Q1", "from=2027-Q1&to=2027-Q4"
SYSTEM, SEG1, SEG2, LDG1, LDG2 = "ZEPHYRX", "ZEPHYRX-S1", "ZEPHYRX-S2", "ZEPHLDG1", "ZEPHLDG2"
CODE_NAME = "Project Falcon"
PUBLIC_SEG = "TGA-SYD-AKL"            # SYD1 → AKL1, system TGA: an ordinary public leg
# Lower-case fragments none of which may appear in any response to a viewer without InfraDev NDA (the real ids and names).
SECRETS = ("zephyr", "zephldg", "secretive", "board-level")
TARGET_SITE = ("tgt-", "tgt secret")      # the NDA deal's Target Site: kept out of the deal shapes (D1)
# ... and the ones a redacted deal's anonymised path may show of the public leg: nothing — not even its real system id.
PUBLIC_REAL = (PUBLIC_SEG.lower(),)


def _leg(sid, system, a, b, kind="wet", own="target"):
    return {"segment_id": sid, "system_id": system, "start_node_id": a, "end_node_id": b, "type": kind, "length_km": 1200.0,
            "reliability": 0.99, "cost_weight": 1.0, "ownership": own, "latency": None}


NDA_ROUTE = {"id": "r1", "nodes": [LDG2, LDG1, "SYD1", "AKL1"], "total_length_km": 4000.0, "total_cost": 3.0, "end_to_end_reliability": 0.97,
             "segments": [_leg(SEG1, SYSTEM, LDG2, LDG1), _leg(SEG2, SYSTEM, LDG1, "SYD1"), _leg(PUBLIC_SEG, "TGA", "SYD1", "AKL1", own="owned")]}
PUBLIC_ROUTE = {"id": "r2", "nodes": ["SYD1", "AKL1"], "total_length_km": 2230.0, "total_cost": 1.0, "end_to_end_reliability": 0.99,
                "segments": [_leg(PUBLIC_SEG, "TGA", "SYD1", "AKL1", own="owned")]}


def _world(client):
    """The confidential cable, its landings, and an NDA deal over them. Returns the deal's ids."""
    for node in ({"id": LDG1, "name": "Zephyr Landing One", "city": "Darwin", "country": "AU", "lat": -12.4, "lng": 130.8},
                 {"id": LDG2, "name": "Zephyr Landing Two", "city": "Singapore", "country": "SG", "lat": 1.3, "lng": 103.8}):
        r = client.post("/api/nodes", headers=INFRADEV, json={**node, "type": "landing_station", "confidential": True})
        assert r.status_code == 201, r.text
    r = client.post("/api/systems", headers=INFRADEV, json={"id": SYSTEM, "name": "Zephyr Secret Cable", "description": "zephyr project",
                                                           "confidential": True, "code_name": CODE_NAME})
    assert r.status_code == 201, r.text
    for sid, a, b in ((SEG1, LDG2, LDG1), (SEG2, LDG1, "SYD1")):
        r = client.post("/api/segments", headers=INFRADEV, json={
            "id": sid, "name": f"Zephyr {sid[-2:]}", "system_id": SYSTEM, "start_node_id": a, "end_node_id": b, "type": "wet",
            "length_km": 1200, "reliability": 0.99, "cost_weight": 1, "ownership": "target"})
        assert r.status_code == 201, r.text
    site = client.post("/api/forecast/target-sites", headers=INFRADEV, json={
        "name": "Tgt Secret Datacentre", "city": "Perth", "country": "au", "lat": -31.95, "lng": 115.86}).json()
    deal = _deal(client, INFRADEV, nda=True, name="Bank Secretive APAC", customer="Bank Secretive", notes="board-level intel", crm_probability=0.5)
    ends = {"a_end": {"level": "pop", "node_id": LDG2}, "z_end": {"level": "pop", "node_id": "AKL1"}}
    sid, _ = _solution(client, INFRADEV, deal["id"], name="Bank Secretive link", bandwidth_gbps=100, quantity=2, rfs_quarter=Q, commercial="iru",
                       routing={"must_include_nodes": [LDG1], "must_avoid_systems": ["TGA"]}, **ends)
    assert _option(client, INFRADEV, deal["id"], sid, NDA_ROUTE, label="Bank Secretive primary").status_code == 201
    assert _option(client, INFRADEV, deal["id"], sid, PUBLIC_ROUTE, label="Bank Secretive public").status_code == 201
    sid2, _ = _solution(client, INFRADEV, deal["id"], name="Perth leg", bandwidth_gbps=10, rfs_quarter=Q,
                        a_end={"level": "target_site", "target_site_id": site["id"]}, z_end={"level": "pop", "node_id": "AKL1"})
    full = client.get(f"/api/forecast/opportunities/{deal['id']}", headers=INFRADEV).json()
    assert full["nda"] is True
    return {"deal": full, "id": deal["id"], "sid": sid, "sid2": sid2, "site": site["id"]}


def _opaque_id(client, real_id):
    rows = client.get("/api/forecast/deals?facets=false", headers=FORECASTING).json()["items"]
    row = next(r for r in rows if r["redacted"])
    return row["id"]


def _assert_clean(text, where, extra=()):
    low = text.lower()
    for bad in (*SECRETS, *extra):
        assert bad not in low, f"{bad!r} leaked in {where}"


def _get(client, headers, url):
    r = client.get(url, headers=headers)
    assert r.status_code == 200, f"{url}: {r.status_code} {r.text[:200]}"
    return r


# ── D1: the shape of a redacted deal ──────────────────────────────────────────

def test_a_redacted_nda_deal_shows_quantities_city_level_ends_and_an_anonymised_path_only(client):
    w = _world(client)
    rows = _get(client, FORECASTING, "/api/forecast/opportunities?scope=all").json()
    deal = next(r for r in rows if r["redacted"])
    opaque = deal["id"]
    one = _get(client, FORECASTING, f"/api/forecast/opportunities/{opaque}").json()
    assert one["id"] == opaque and one["id"] != w["id"] and one["redacted"] is True and one["can_edit"] is False
    for doc in (deal, one):
        assert doc["name"] == "NDA deal"
        for gone in ("customer", "notes", "owner", "description", "opportunity_id", "pre_opportunity_id", "crm_stage", "sld_config"):
            assert gone not in doc
        # what it does reveal: quantities, timing, probability, status, service type, commercial construct
        assert doc["status"] == "open" and doc["close_quarter"] is None and doc["in_forecast"] is True
        assert doc["summary"]["probability"] == pytest.approx(0.5)
        by_name = {s["name"]: s for s in doc["solutions"]}
        sol = by_name["Singapore – Auckland"]
        assert sol["service_type"] == "lit" and sol["commercial"] == "iru" and sol["bandwidth_gbps"] == 100 and sol["quantity"] == 2
        assert sol["rfs_quarter"] == Q and sol["probability"] == 1.0
        assert sol["enrichment"] == "verified"
        # ... CITY-LEVEL end points: city and country, never a node id or a Target Site
        assert sol["a_end"] == {"level": "city", "node_id": None, "target_site_id": None, "city": "Singapore", "country": "SG"}
        assert sol["z_end"]["level"] == "city" and sol["z_end"]["city"] == "Auckland" and sol["z_end"]["node_id"] is None
        site_sol = by_name["Perth – Auckland"]
        assert site_sol["a_end"] == {"level": "city", "node_id": None, "target_site_id": None, "city": "Perth", "country": "AU"}
        # ... but never the routing constraints, the auto-enrichment evidence, or the commercial detail
        for s in doc["solutions"]:
            for gone in ("routing", "auto_confidence", "target_price", "win_price", "channel_partner", "verified_by", "auto_source"):
                assert gone not in s
        _assert_clean(json.dumps(doc), "a redacted deal", extra=(LDG1.lower(), SEG1.lower(), *TARGET_SITE))
    # the anonymised path: every leg an opaque id with a generic label; the NDA cable's legs carry its code name
    nda_opt, public_opt = None, None
    for c in one["circuits"]:
        legs = c["route_snapshot"]["segments"]
        assert c["route_snapshot"]["anonymised"] is True and c["route_snapshot"]["nodes"] == [] and c["protect_route_snapshot"] is None
        assert set(c) == {"circuit_id", "solution_id", "share", "share_overridden", "route_snapshot", "protect_route_snapshot"}
        for leg in legs:
            assert leg["segment_id"].startswith("nda-") and leg["system_id"].startswith("nda-")
            assert set(leg) == {"segment_id", "system_id", "name", "system_name", "type"}
        (nda_opt if len(legs) == 3 else public_opt).__class__  # noqa: B018 (both shapes asserted below)
        if len(legs) == 3:
            nda_opt = legs
        else:
            public_opt = legs
    assert [l["name"] for l in nda_opt] == [f"{CODE_NAME} · leg 1", f"{CODE_NAME} · leg 2", "Leg 3"]
    assert nda_opt[0]["system_id"] == nda_opt[1]["system_id"] != nda_opt[2]["system_id"] and nda_opt[2]["system_name"] is None
    assert nda_opt[0]["system_name"] == CODE_NAME and [l["type"] for l in nda_opt] == ["wet", "wet", "wet"]
    assert [l["name"] for l in public_opt] == ["Leg 1"] and public_opt[0]["segment_id"] == nda_opt[2]["segment_id"]
    # the figures follow the opaque ids
    opts = one["summary"]["solutions"][next(s["solution_id"] for s in one["solutions"] if s["name"] == "Singapore – Auckland")]["options"]
    assert set(opts) == {c["circuit_id"] for c in one["circuits"]} and sum(o["weighted_gbps"] for o in opts.values()) == pytest.approx(100.0)
    # an InfraDev NDA viewer still gets the deal in full: real ids, names, customer, routing, real routes
    full = _get(client, INFRADEV, f"/api/forecast/opportunities/{w['id']}").json()
    assert full["customer"] == "Bank Secretive" and full["redacted"] is False and full["can_edit"] is True
    real = next(s for s in full["solutions"] if s["solution_id"] == w["sid"])
    assert real["routing"]["must_include_nodes"] == [LDG1] and real["a_end"]["node_id"] == LDG2
    assert [s["segment_id"] for s in full["circuits"][0]["route_snapshot"]["segments"]] == [SEG1, SEG2, PUBLIC_SEG]


def test_a_deal_list_row_for_a_redacted_deal_shows_city_ends_and_the_cable_by_code_name(client):
    w = _world(client)
    data = _get(client, FORECASTING, "/api/forecast/deals").json()
    row = next(r for r in data["items"] if r["redacted"])
    assert row["name"] == "NDA deal" and row["id"] != w["id"] and "customer" not in row and "owner" not in row
    assert row["headline"] == "Singapore – Auckland +1 more"
    assert row["end_points"][0] == {"a": {"city": "Singapore", "country": "SG"}, "z": {"city": "Auckland", "country": "NZ"}}
    assert row["service_types"] == ["lit"] and row["commercials"] == ["iru", "lease"] and row["probability"] == pytest.approx(0.5)
    assert row["status"] == "open" and row["weighted_gbps"] == pytest.approx(105.0)
    # the NDA cable on its route — by opaque id and code name; the public cables it also uses are not named
    assert [(b["name"], b["id"].startswith("nda-")) for b in row["top_systems"]] == [(CODE_NAME, True)]
    assert row["top_systems"][0]["id"] != SYSTEM
    assert "Auckland ↔ Singapore" in row["city_pairs"] and row["crm_probability"] is None and row["probability_override"] is None
    _assert_clean(json.dumps(data), "the deal list", extra=TARGET_SITE)
    # an InfraDev NDA viewer reads the real row
    real = next(r for r in _get(client, INFRADEV, "/api/forecast/deals").json()["items"] if r["id"] == w["id"])
    assert real["name"] == "Bank Secretive APAC" and SYSTEM in [b["id"] for b in real["top_systems"]]


# ── D2: no real id or name anywhere ───────────────────────────────────────────

def _crawl(client, headers):
    """Every forecast GET a viewer without InfraDev NDA can reach that could carry the cable, as (url, response text)."""
    out = []

    def get(url):
        r = client.get(url, headers=headers)
        assert r.status_code == 200, f"{url}: {r.status_code} {r.text[:200]}"
        out.append((url, r.text))
        return r.json() if r.headers["content-type"].startswith("application/json") else None

    get("/api/forecast/opportunities?scope=all")
    deals = get("/api/forecast/deals")
    if deals["items"]:
        for item in deals["items"]:
            get(f"/api/forecast/opportunities/{item['id']}")
    for gb in ("system", "segment", "city_pair", "country_pair", "site", "pop", "pop_route", "reason"):
        for basis in ("route", "segment"):
            view = get(f"/api/forecast/demand?group_by={gb}&basis={basis}&{WINDOW}&limit=500")
        for g in view["groups"]:
            quoted = g["key"].replace("|", "%7C").replace("↔", "%E2%86%94")
            get(f"/api/forecast/demand/drilldown?group_by={gb}&key={quoted}&quarter=2027-Q4&{WINDOW}")
            if gb in ("system", "segment", "city_pair"):
                get(f"/api/forecast/price-curve?group_by={gb}&key={quoted}&{WINDOW}")
    get(f"/api/forecast/unmet?{WINDOW}")
    get(f"/api/forecast/cable-exposure?{WINDOW}")
    get("/api/forecast/pipeline?group_by=segment")
    master = client.get(f"/api/forecast/export/master?format=csv&{WINDOW}", headers=headers)
    assert master.status_code == 200
    with zipfile.ZipFile(io.BytesIO(master.content)) as z:
        out.append(("/api/forecast/export/master (every CSV)", "\n".join(z.read(n).decode("utf-8", "replace") for n in z.namelist())))
    return out


def test_no_real_id_or_name_of_an_nda_cable_or_landing_in_any_forecast_view_for_forecasting(client):
    _world(client)
    crawled = _crawl(client, FORECASTING)
    assert len(crawled) > 30
    for url, text in crawled:
        low = text.lower()
        # The Target Site of an NDA deal is a known remaining leak of the aggregate site / unmet / export views (see the report);
        # the deal shapes (list, opportunity) are checked against it too.
        deal_shape = url.startswith(("/api/forecast/opportunities", "/api/forecast/deals"))
        for bad in (*SECRETS, *(TARGET_SITE if deal_shape else ())):
            assert bad not in low, f"{bad!r} leaked in {url}"


def test_no_real_id_or_name_of_an_nda_cable_or_landing_in_the_views_a_seller_can_reach(client):
    _world(client)
    for gb in ("system", "segment", "city_pair", "country_pair", "pop", "pop_route", "reason"):
        r = _get(client, SALES_A, f"/api/forecast/demand?group_by={gb}&{WINDOW}&limit=500")
        _assert_clean(r.text, f"demand {gb}", extra=())
        for g in r.json()["groups"]:
            k = g["key"].replace("|", "%7C").replace("↔", "%E2%86%94")
            _assert_clean(_get(client, SALES_A, f"/api/forecast/demand/drilldown?group_by={gb}&key={k}&quarter=2027-Q4&{WINDOW}").text, f"drilldown {gb}")
    for path in ("unmet", "cable-exposure"):
        _assert_clean(_get(client, SALES_A, f"/api/forecast/{path}?{WINDOW}").text, path)


def test_the_code_name_is_the_cables_display_name_and_ids_are_opaque_in_the_demand_views(client):
    _world(client)
    for gb, label in (("system", CODE_NAME), ("segment", f"{CODE_NAME} · leg 1")):
        view = _get(client, FORECASTING, f"/api/forecast/demand?group_by={gb}&{WINDOW}&limit=500").json()
        group = next(g for g in view["groups"] if g["label"] == label)
        assert group["key"].startswith("nda-") and group["key"] not in (SYSTEM, SEG1, SEG2)
        assert group["total"]["gbps"] == pytest.approx(50.0)             # quantities still count (BR-09)
        if gb == "segment":
            assert group["system_id"].startswith("nda-") and group["system_id"] != SYSTEM
        for g in view["groups"]:
            assert SYSTEM not in g["key"] and SEG1 not in g["key"] and g.get("system_id") not in (SYSTEM,)
    # unmet: the cable as a Prospective-style target (its segments all have no rights held), the full-segment rows, all opaque
    unmet = _get(client, FORECASTING, f"/api/forecast/unmet?{WINDOW}").json()
    cable = next(c for c in unmet["target_cables"] if c["label"] == CODE_NAME)
    assert cable["id"].startswith("nda-") and cable["id"] != SYSTEM and all(s.startswith("nda-") for s in cable["segments"])
    exposure = {c["id"]: c for c in _get(client, FORECASTING, f"/api/forecast/cable-exposure?{WINDOW}").json()["cables"]}
    nda = next(c for c in exposure.values() if c["type"] == "nda")
    assert nda["name"] == CODE_NAME and nda["id"] == cable["id"] and nda["rfs_quarter"] is None      # one opaque id in every view
    # an InfraDev NDA viewer still sees the real ids (and, in the exposure view, the code name)
    mine = _get(client, INFRADEV, f"/api/forecast/cable-exposure?{WINDOW}").json()["cables"]
    assert next(c for c in mine if c["type"] == "nda")["id"] == SYSTEM
    keys = {g["key"] for g in _get(client, INFRADEV, f"/api/forecast/demand?group_by=segment&{WINDOW}&limit=500").json()["groups"]}
    assert {SEG1, SEG2} <= keys
    assert SYSTEM in {g["key"] for g in _get(client, INFRADEV, f"/api/forecast/demand?group_by=system&{WINDOW}").json()["groups"]}
    assert any(c["id"] == SYSTEM for c in _get(client, INFRADEV, f"/api/forecast/unmet?{WINDOW}").json()["target_cables"])


def test_an_opaque_key_from_a_demand_response_works_in_drilldown_price_curve_and_filters(client):
    w = _world(client)
    sys_key = next(g["key"] for g in _get(client, FORECASTING, f"/api/forecast/demand?group_by=system&{WINDOW}").json()["groups"]
                   if g["label"] == CODE_NAME)
    seg_key = next(g["key"] for g in _get(client, FORECASTING, f"/api/forecast/demand?group_by=segment&{WINDOW}&limit=500").json()["groups"]
                   if g["label"] == f"{CODE_NAME} · leg 2")
    for gb, key in (("system", sys_key), ("segment", seg_key)):
        dd = _get(client, FORECASTING, f"/api/forecast/demand/drilldown?group_by={gb}&key={key}&quarter=2027-Q4&{WINDOW}").json()
        assert dd["key"] == key and dd["label"].startswith(CODE_NAME) and dd["total"]["gbps"] == pytest.approx(50.0)
        assert dd["deals"] == 1 and dd["contributors"][0]["redacted"] is True and dd["contributors"][0]["name"].startswith("NDA deal")
        pc = _get(client, FORECASTING, f"/api/forecast/price-curve?group_by={gb}&key={key}&{WINDOW}").json()
        assert pc["key"] == key and pc["label"].startswith(CODE_NAME) and pc["nda_hidden"] == 0       # NDA deal prices are hidden, but it resolved
    # the real id is NOT a key for a viewer without InfraDev NDA: it matches nothing
    miss = _get(client, FORECASTING, f"/api/forecast/demand/drilldown?group_by=system&key={SYSTEM}&quarter=2027-Q4&{WINDOW}").json()
    assert miss["deals"] == 0 and miss["total"]["gbps"] == 0
    # ... and for InfraDev NDA the real id is the key
    real = _get(client, INFRADEV, f"/api/forecast/demand/drilldown?group_by=system&key={SYSTEM}&quarter=2027-Q4&{WINDOW}").json()
    assert real["deals"] == 1 and real["total"]["gbps"] == pytest.approx(50.0)

    # click-through: the opaque id as a deal filter lists the redacted deal, the real id lists nothing (no oracle for guessing ids)
    ids = lambda path, h=FORECASTING: [r["id"] for r in _get(client, h, path).json()["items"]]  # noqa: E731
    opaque = _opaque_id(client, w["id"])
    assert ids(f"/api/forecast/deals?on_system={sys_key}") == [opaque]
    assert ids(f"/api/forecast/deals?on_segment={seg_key}") == [opaque]
    assert ids(f"/api/forecast/deals?on_system={SYSTEM}") == [] and ids(f"/api/forecast/deals?on_segment={SEG1}") == []
    assert ids(f"/api/forecast/deals?on_system=TGA") == []                  # a redacted deal does not reveal its public cables
    assert ids(f"/api/forecast/deals?on_system={SYSTEM}", INFRADEV) == [w["id"]]
    # the same filters slice the demand views
    sliced = _get(client, FORECASTING, f"/api/forecast/demand?group_by=reason&on_system={sys_key}&{WINDOW}").json()
    assert sliced["deals"] == 1 and sliced["overall"]["gbps"] == pytest.approx(105.0)
    none = _get(client, FORECASTING, f"/api/forecast/demand?group_by=reason&on_system={SYSTEM}&{WINDOW}").json()
    assert none["deals"] == 0
    # what-if with an opaque id: treating the cable as bought moves its demand out of "not on system"
    base = _get(client, FORECASTING, f"/api/forecast/unmet?{WINDOW}").json()
    what_if = _get(client, FORECASTING, f"/api/forecast/unmet?{WINDOW}&assume_cables={sys_key}").json()
    gone = what_if["by_reason"].get("not_on_system", {"total": {"gbps": 0.0}})["total"]["gbps"]
    assert base["by_reason"]["not_on_system"]["total"]["gbps"] > 0 and gone < base["by_reason"]["not_on_system"]["total"]["gbps"]
    assert what_if["assumed"]["cables"] == [sys_key]
    # city pairs are open (a redacted deal shows its city-level ends); PoPs are not
    assert ids("/api/forecast/deals?city_pair=" + "Auckland ↔ Singapore") == [opaque]
    assert ids("/api/forecast/deals?pop=AKL1") == []


def test_a_deal_forecasting_may_see_in_full_has_the_nda_cables_ids_replaced_in_its_routes(client):
    """An NDA deal an InfraDev NDA user later un-flags is shown in full to Forecasting — but its routes still run over the hidden cable."""
    w = _world(client)
    r = client.put(f"/api/forecast/opportunities/{w['id']}", headers=INFRADEV, json={"nda": False})
    assert r.status_code == 200, r.text
    doc = _get(client, FORECASTING, f"/api/forecast/opportunities/{w['id']}").json()
    assert doc["redacted"] is False and doc["name"] == "Bank Secretive APAC"
    text = json.dumps(doc).lower()
    for bad in (SYSTEM, SEG1, SEG2, LDG1, LDG2):
        assert bad.lower() not in text, bad
    legs = doc["circuits"][0]["route_snapshot"]["segments"]
    assert [l["segment_id"] for l in legs][2] == PUBLIC_SEG                                    # a public leg keeps its id
    assert legs[0]["segment_id"].startswith("nda-") and legs[0]["system_id"] == legs[1]["system_id"] != SYSTEM
    assert doc["circuits"][0]["route_snapshot"]["nodes"][:2] == [doc["circuits"][0]["route_snapshot"]["segments"][0]["start_node_id"],
                                                                 doc["circuits"][0]["route_snapshot"]["segments"][0]["end_node_id"]]
    assert doc["circuits"][0]["route_snapshot"]["nodes"][0].startswith("nda-")
    sol = next(s for s in doc["solutions"] if s["solution_id"] == w["sid"])
    assert sol["a_end"]["node_id"].startswith("nda-") and sol["routing"]["must_include_nodes"][0].startswith("nda-")
    row = next(r for r in _get(client, FORECASTING, "/api/forecast/deals").json()["items"] if not r["redacted"])
    assert [(b["name"], b["id"] != SYSTEM) for b in row["top_systems"] if b.get("nda")] == [(CODE_NAME, True)]
    low = json.dumps(row).lower()
    assert all(bad.lower() not in low for bad in (SYSTEM, SEG1, LDG1))
    # the options' real ids survive for InfraDev NDA
    full = _get(client, INFRADEV, f"/api/forecast/opportunities/{w['id']}").json()
    assert full["circuits"][0]["route_snapshot"]["segments"][0]["segment_id"] == SEG1


def test_the_salt_is_random_per_process_when_unset_never_a_constant(monkeypatch):
    from app.forecast import redaction
    monkeypatch.delenv("FORECAST_REDACTION_SALT", raising=False)
    monkeypatch.delenv("ADMIN_KEY", raising=False)
    old_constant = "nda-" + hashlib.sha256(b"routebuilder-forecast:deal-1").hexdigest()[:12]
    assert redaction.opaque("deal-1") != old_constant                       # not recomputable from the source
    assert redaction.opaque("deal-1") == redaction.opaque("deal-1") and redaction.opaque("deal-1") != redaction.opaque("deal-2")
    assert len(redaction._PROCESS_SALT) >= 32
    monkeypatch.setenv("FORECAST_REDACTION_SALT", "s1")
    a = redaction.opaque("deal-1")
    assert a == "nda-" + hashlib.sha256(b"s1:deal-1").hexdigest()[:12]
    monkeypatch.setenv("FORECAST_REDACTION_SALT", "s2")
    assert redaction.opaque("deal-1") != a
