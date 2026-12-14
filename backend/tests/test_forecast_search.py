"""
Demand Forecasting at scale: server-side deal search / filters / facets /
paging, Segment and Vertical from the CRM, slicing analytics, bulk writes
(spec §24).
"""
import io
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, SALES_B, client  # noqa: F401

COLS = ["Opportunity ID", "Opportunity Name", "Account Name", "Segment", "Industry", "Opportunity Owner", "Solution Architect",
        "Stage", "Probability (%)", "Forecast Category", "Close Date", "Description", "NDA"]


def _row(i, name, account, segment, vertical, owner, sa, stage="Proposal/Price Quote", prob=50, desc="", nda="No", close="2027-04-10"):
    return dict(zip(COLS, [f"006T{i:04d}", name, account, segment, vertical, owner, sa, stage, str(prob),
                           "Best Case" if prob >= 50 else "Pipeline", close, desc, nda]))


ROWS = [
    _row(1, "Meridian Bank APAC", "Meridian Global Bank", "Global Accounts", "BFSI", "priya nair", "olivia grant", 60,
         desc="Singapore to Tokyo 2 x 100G protected"),
    _row(2, "Atlas Reinsurance DR", "Atlas Reinsurance", "Enterprise", "BFSI", "tom walker", "rahul mehta", prob=30,
         desc="Sydney to Melbourne 10G"),
    _row(3, "Takumi ERP backbone", "Takumi Motors", "Enterprise", "Manufacturing", "kenji sato", "hiro tanaka", "Negotiation/Review", 80,
         desc="Tokyo to Singapore 10G x2"),
    _row(4, "Cirrus transpacific", "Cirrus Cloud", "Hyperscale & Cloud", "Hyperscaler", "mei lin chen", "hiro tanaka", "Negotiation/Review", 75,
         desc="Hong Kong to Los Angeles 12 x 400G"),
    _row(5, "Old lost deal", "Aurora Semiconductors", "Enterprise", "Manufacturing", "kenji sato", "hiro tanaka", "Closed Lost", 0,
         desc="Seoul to Singapore 100G"),
    _row(6, "Stealth build", "Secret Hyperscaler", "Hyperscale & Cloud", "Hyperscaler", "mei lin chen", "hiro tanaka", prob=40,
         desc="Singapore to Perth 4 x 400G", nda="Yes"),
]


def _import(client, rows=ROWS):
    out = io.StringIO()
    out.write(",".join(COLS) + "\n")
    for r in rows:
        out.write(",".join('"%s"' % r[c] for c in COLS) + "\n")
    r = client.post("/api/forecast/import/apply", headers=INFRADEV, files={"file": ("s.csv", out.getvalue().encode(), "text/csv")})
    assert r.status_code == 200, r.text
    return r.json()


def _deals(client, headers=INFRADEV, **params):
    r = client.get("/api/forecast/deals", headers=headers, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _names(res):
    return sorted(i["name"] for i in res["items"])


# ── Segment and Vertical from the CRM ───────────────────────────────────────

def test_segment_and_vertical_come_from_the_crm_columns(client):
    _import(client)
    res = _deals(client)
    row = next(i for i in res["items"] if i["name"] == "Meridian Bank APAC")
    assert row["segment"] == "Global Accounts" and row["vertical"] == "BFSI"
    assert row["owner"] == "priya nair" and row["architect"] == "olivia grant"
    # an import carries them as CRM-owned fields: a later change updates them
    changed = [dict(r) for r in ROWS]
    changed[0]["Segment"] = "Enterprise"
    _import(client, changed)
    assert next(i for i in _deals(client)["items"] if i["name"] == "Meridian Bank APAC")["segment"] == "Enterprise"


# ── Query language ──────────────────────────────────────────────────────────

def test_words_are_anded_and_phrases_and_fields_work(client):
    _import(client)
    assert _names(_deals(client, q="bank")) == ["Meridian Bank APAC"]
    assert _names(_deals(client, q="tokyo singapore")) == ["Meridian Bank APAC", "Takumi ERP backbone"]  # words found in solution names
    assert _names(_deals(client, q='"transpacific"')) == ["Cirrus transpacific"]
    assert _names(_deals(client, q="owner:kenji")) == ["Old lost deal", "Takumi ERP backbone"]
    assert _names(_deals(client, q="vertical:bfsi -owner:tom")) == ["Meridian Bank APAC"]
    assert _names(_deals(client, q="segment:enterprise stage:negotiation")) == ["Takumi ERP backbone"]
    assert _deals(client, q="nosuchthing")["total"] == 0


def test_numeric_comparisons_in_the_query(client):
    _import(client)
    assert _names(_deals(client, q="prob>=75")) == ["Cirrus transpacific", "Takumi ERP backbone"]
    assert _names(_deals(client, q="prob<35 -stage:closed")) == ["Atlas Reinsurance DR"]
    assert "Cirrus transpacific" in _names(_deals(client, q="gbps>=1000"))


# ── Filters, facets, sorting, paging ────────────────────────────────────────

def test_filters_and_facet_counts_exclude_their_own_dimension(client):
    _import(client)
    res = _deals(client, vertical="BFSI")
    assert _names(res) == ["Atlas Reinsurance DR", "Meridian Bank APAC"]
    seg = {f["value"]: f["count"] for f in res["facets"]["segment"]}
    assert seg == {"Enterprise": 1, "Global Accounts": 1}                    # counted with the vertical filter applied
    vert = {f["value"]: f["count"] for f in res["facets"]["vertical"]}
    assert vert["BFSI"] == 2 and vert["Manufacturing"] == 2                  # but a dimension ignores its OWN filter
    both = _deals(client, vertical="BFSI", segment="Enterprise")
    assert _names(both) == ["Atlas Reinsurance DR"]
    assert _deals(client, owner="kenji sato", status="lost")["total"] == 1


def test_sorting_paging_and_totals(client):
    _import(client)
    res = _deals(client, sort="probability", dir="desc", limit=2)
    assert [i["name"] for i in res["items"]] == ["Takumi ERP backbone", "Cirrus transpacific"] and res["total"] == 6
    page2 = _deals(client, sort="probability", dir="desc", limit=2, offset=2)
    assert len(page2["items"]) == 2 and page2["offset"] == 2
    assert _deals(client, sort="name", dir="asc", limit=1)["items"][0]["name"] == "Atlas Reinsurance DR"
    totals = _deals(client)["totals"]
    assert totals["deals"] == 6 and sum(totals["by_level"].values()) == 6


# ── Personas and NDA ────────────────────────────────────────────────────────

def test_sellers_see_only_their_deals_and_cannot_search_nda(client):
    _import(client)
    mine = _deals(client, headers={"x-forecast-user": "kenji sato"})
    assert _names(mine) == ["Old lost deal", "Takumi ERP backbone"]
    assert _deals(client, headers=SALES_A)["total"] == 0
    # a seller cannot widen scope or reach other people's deals through search
    assert _deals(client, headers=SALES_A, q="meridian")["total"] == 0


def test_nda_deals_are_quantities_only_and_unsearchable_without_infradev(client):
    _import(client)
    full = _deals(client, q="secret")
    assert [i["name"] for i in full["items"]] == ["Stealth build"] and full["items"][0]["customer"] == "Secret Hyperscaler"
    red = _deals(client, headers=FORECASTING, q="secret")
    assert red["total"] == 0                                                 # hidden words never match
    assert _deals(client, headers=FORECASTING, q="stealth")["total"] == 0
    all_rows = _deals(client, headers=FORECASTING, limit=200)
    nda = [i for i in all_rows["items"] if i["redacted"]]
    assert len(nda) == 1 and nda[0]["name"] == "NDA deal"
    assert not any(k in nda[0] for k in ("customer", "owner", "architect", "segment", "vertical", "stage", "code"))
    # restricted filters never match them; open ones (level, status) do, so totals stay honest
    assert _deals(client, headers=FORECASTING, vertical="Hyperscaler")["total"] == 1       # only Cirrus
    assert _deals(client, headers=FORECASTING, status="open")["total"] == 5
    assert "Secret Hyperscaler" not in json.dumps(all_rows)
    assert _deals(client, headers=FORECASTING, q="-stage:closed")["total"] >= 5


# ── Analytics: segment / vertical / people groupings and slicing ────────────

def _demand(client, headers=INFRADEV, **params):
    r = client.get("/api/forecast/demand", headers=headers, params={"from": "2027-Q1", "to": "2027-Q4", **params})
    assert r.status_code == 200, r.text
    return r.json()


def test_group_by_customer_segment_and_vertical_and_slicing(client):
    _import(client)
    seg = {g["label"]: g["total"]["gbps"] for g in _demand(client, group_by="customer_segment")["groups"]}
    assert set(seg) == {"Global Accounts", "Enterprise", "Hyperscale & Cloud"}
    vert = {g["label"] for g in _demand(client, group_by="vertical")["groups"]}
    assert vert == {"BFSI", "Manufacturing", "Hyperscaler"}
    sliced = _demand(client, group_by="city_pair", vertical="BFSI")
    assert sliced["deals"] == 2
    # the same slice as the Deals list
    assert _deals(client, vertical="BFSI")["total"] == 2
    owners = {g["label"] for g in _demand(client, group_by="owner")["groups"]}
    assert "Priya Nair" in owners


def test_nda_falls_in_its_own_bucket_unless_infradev(client):
    _import(client)
    infra = {g["label"] for g in _demand(client, group_by="vertical")["groups"]}
    forecasting = {g["label"] for g in _demand(client, headers=FORECASTING, group_by="vertical")["groups"]}
    assert "NDA deals" in forecasting and "NDA deals" not in infra
    assert _demand(client, headers=FORECASTING)["overall"]["gbps"] == pytest.approx(_demand(client)["overall"]["gbps"])  # totals unchanged


def test_a_sellers_slice_counts_only_their_own_deals_and_people_groupings_stay_closed(client):
    _import(client)
    # grouping the demand BY seller is still closed to them: the labels would be other people's names
    assert client.get("/api/forecast/demand", headers=SALES_A, params={"group_by": "owner"}).status_code == 403
    assert client.get("/api/forecast/demand", headers=SALES_A, params={"group_by": "vertical"}).status_code == 200
    # but a search or a seller filter works: it is applied to the seller's OWN deals, so nothing of anyone else's can be measured with it
    for params in ({"q": "meridian"}, {"owner": "priya nair"}, {"stage": "Proposal"}):
        r = client.get("/api/forecast/demand", headers=SALES_A, params=params)
        assert r.status_code == 200, (params, r.text)
        assert r.json()["overall"]["gbps"] == 0 and r.json()["deals"] == 0                     # Sam Sales owns none of the imported deals
    assert _demand(client, q="meridian")["overall"]["gbps"] > 0                                 # a forecasting viewer slices across every deal


# ── Bulk writes and scale ───────────────────────────────────────────────────

def test_bulk_upsert_and_delete(client):
    from app import data_loader
    from app.models import Project
    projects = [Project(id=f"bulk-{i}", name=f"Deal {i}") for i in range(300)]
    data_loader.upsert_projects(projects)
    assert len([p for p in data_loader.load_projects() if p.id.startswith("bulk-")]) == 300
    data_loader.upsert_projects([Project(id="bulk-7", name="Renamed")])           # update, not duplicate
    got = [p for p in data_loader.load_projects() if p.id == "bulk-7"]
    assert len(got) == 1 and got[0].name == "Renamed"
    assert data_loader.delete_projects([f"bulk-{i}" for i in range(0, 300, 2)]) == 150
    assert len([p for p in data_loader.load_projects() if p.id.startswith("bulk-")]) == 150


def test_search_stays_fast_with_thousands_of_deals(client):
    from app import data_loader
    from app.models import ForecastSolution, Project
    import random
    rng = random.Random(1)
    owners = [f"seller {i}" for i in range(100)]
    projects = []
    for i in range(3000):
        projects.append(Project(
            id=f"scale-{i}", name=f"Opportunity {i} Tokyo" if i % 7 == 0 else f"Opportunity {i}", customer=f"Customer {i % 600}",
            owner=rng.choice(owners), solution_architect=f"architect {i % 50}", segment=rng.choice(["Enterprise", "Mid-Market", "Global Accounts"]),
            vertical=rng.choice(["BFSI", "Technology", "Manufacturing", "Carrier"]), crm_stage="Proposal", crm_probability=rng.choice([0.2, 0.5, 0.8]),
            close_quarter="2027-Q2", in_forecast=True, source="crm", opportunity_id=f"006S{i:05d}",
            solutions=[ForecastSolution(solution_id=f"s{i}", name=f"Singapore-Tokyo 100G {i}", bandwidth_gbps=100, enrichment="verified")]))
    data_loader.upsert_projects(projects)
    t = time.time()
    res = _deals(client, q="tokyo -xyz", vertical="BFSI", sort="demand", limit=50)
    first = time.time() - t
    t = time.time()
    again = _deals(client, q="owner:seller customer:12", sort="name", limit=50, offset=50)
    second = time.time() - t
    assert res["total"] > 0 and len(res["items"]) <= 50 and again["total"] > 0
    assert first < 5.0 and second < 3.0, (first, second)                      # generous: CI machines vary
    assert _deals(client, segment="Enterprise", facets=False, limit=1)["total"] > 800


# ── CRM-owned fields are read-only; enrichment is kept (spec §24) ───────────

def test_crm_fields_are_read_only_but_enrichment_persists_across_imports(client):
    _import(client)
    deal = next(i for i in _deals(client)["items"] if i["name"] == "Takumi ERP backbone")
    url = f"/api/forecast/opportunities/{deal['id']}"
    for field, value in (("name", "Renamed"), ("customer", "Someone Else"), ("segment", "Mid-Market"), ("vertical", "Retail"),
                         ("close_quarter", "2028-Q1"), ("crm_probability", 0.1), ("status", "lost"), ("owner", "somebody")):
        r = client.put(url, headers=INFRADEV, json={field: value})
        assert r.status_code == 422 and "CRM" in r.json()["detail"], (field, r.text)
    # re-sending the CRM's own value is not an edit; enrichment fields save
    r = client.put(url, headers=INFRADEV, json={"name": "Takumi ERP backbone", "notes": "Architect intel",
                                                "probability_override": 0.4, "probability_override_reason": "Budget not approved"})
    assert r.status_code == 200, r.text
    # the next weekly import replaces CRM fields and keeps everything the architect added
    changed = [dict(r) for r in ROWS]
    changed[2]["Probability (%)"] = "90"
    changed[2]["Segment"] = "Global Accounts"
    _import(client, changed)
    after = client.get(url, headers=INFRADEV).json()
    assert after["crm_probability"] == pytest.approx(0.9) and after["segment"] == "Global Accounts"
    assert after["notes"] == "Architect intel" and after["probability_override"] == pytest.approx(0.4)
    assert after["probability_override_reason"] == "Budget not approved"
    # pre-opportunities are entered in RouteBuilder, so every field is editable
    pre = client.post("/api/forecast/opportunities", headers=INFRADEV, json={"name": "Mine", "segment": "Enterprise", "vertical": "BFSI"}).json()
    r = client.put(f"/api/forecast/opportunities/{pre['id']}", headers=INFRADEV, json={"segment": "Mid-Market", "name": "Mine v2"})
    assert r.status_code == 200 and r.json()["segment"] == "Mid-Market"


# ── Search reaches into the solutions and circuits ─────────────────────────

def _routed_deal(client):
    """A deal whose only mention of its route is in the solution's end points and its circuit's route."""
    from tests.test_forecast_phase1 import _a_route, _deal, _option, _solution
    seg, route = _a_route(client)                       # TGA Sydney–Auckland
    deal = _deal(client, INFRADEV, name="Plain name", customer="Plain customer", crm_probability=0.5)
    sid, _ = _solution(client, INFRADEV, deal["id"], name="Link A",
                       a_end={"level": "pop", "node_id": seg["start_node_id"]}, z_end={"level": "city", "city": "Wellington", "country": "NZ"},
                       bandwidth_gbps=400)
    assert _option(client, INFRADEV, deal["id"], sid, route, label="Primary path").status_code == 201
    return deal


def test_search_finds_deals_by_places_cables_routes_and_service(client):
    from tests.test_forecast_phase1 import _a_route
    deal = _routed_deal(client)
    _, route = _a_route(client)                          # the same route the deal was given
    seg = route["segments"][0]
    systems = {x["id"]: x["name"] for x in json.loads((client.data_dir / "systems.json").read_text())}
    system_name = systems[seg["system_id"]].split()[0].lower()
    found = lambda q: [i["id"] for i in _deals(client, q=q)["items"]]  # noqa: E731
    for q in ("sydney", "auckland",                   # nodes on the route
              "australia", "new zealand", "nz",       # country names and codes of the ends and the route
              "wellington",                           # a city end point
              seg["system_id"].lower(), system_name,  # the cable system, by id and by name
              seg["segment_id"].lower(),              # the segment
              "400g", "lit",                          # the service
              "country:australia", "city:wellington", f"cable:{system_name}", f"system:{seg['system_id'].lower()}", "place:auckland",
              "route:primary"):                       # the circuit label
        assert deal["id"] in found(q), q
    assert deal["id"] not in found("cable:eac")        # a different cable
    assert deal["id"] not in found("country:japan")
    assert deal["id"] not in found("-australia")       # exclusion works on these too
    # all words must still match, across deal details and route elements together
    assert deal["id"] in found(f"plain {system_name} wellington")
    assert deal["id"] not in found("plain eac")


def test_route_elements_of_an_nda_deal_are_not_searchable_without_infradev(client):
    from tests.test_forecast_phase1 import _a_route, _deal, _option, _solution
    seg, route = _a_route(client)
    deal = _deal(client, INFRADEV, name="Secret", customer="Hidden Co", nda=True, crm_probability=0.5)
    sid, _ = _solution(client, INFRADEV, deal["id"], name="S", a_end={"level": "pop", "node_id": seg["start_node_id"]},
                       z_end={"level": "pop", "node_id": seg["end_node_id"]})
    _option(client, INFRADEV, deal["id"], sid, route)
    cable = route["segments"][0]["system_id"].lower()
    assert _deals(client, headers=INFRADEV, q=cable)["total"] == 1
    assert _deals(client, headers=FORECASTING, q=cable)["total"] == 0             # not even their existence leaks
    assert _deals(client, headers=FORECASTING, q="australia")["total"] == 0


def test_list_rows_carry_what_in_situ_editing_needs(client):
    """The deal list edits probability, close quarter, architect and include-in-forecast in place:
    each row says what the CRM figure is and whether an override is set (never for a hidden NDA deal)."""
    _import(client)
    by = {i["name"]: i for i in _deals(client)["items"]}
    row = by["Meridian Bank APAC"]
    assert row["crm_probability"] == pytest.approx(0.5) and row["probability_override"] is None and row["can_edit"]
    client.put(f"/api/forecast/opportunities/{row['id']}", headers=INFRADEV,
               json={"probability_override": 0.35, "probability_override_reason": "customer asked to slow down"})
    row = next(i for i in _deals(client)["items"] if i["id"] == row["id"])
    assert row["probability_override"] == pytest.approx(0.35) and row["probability"] == pytest.approx(0.35)
    hidden = next(i for i in _deals(client, headers=FORECASTING)["items"] if i["redacted"])
    assert hidden["crm_probability"] is None and hidden["probability_override"] is None


def test_filter_to_deals_on_a_cable_segment_or_system(client):
    """Picking a cable on the map slices the deal list, dashboard and analytics to the deals that
    run over it: `on_segment` / `on_system` (spec §28.3)."""
    from tests.test_forecast_phase1 import _a_route
    deal = _routed_deal(client)
    _, route = _a_route(client)
    seg = route["segments"][0]
    other = _deals(client)["total"]                    # (just the one deal exists, so make a second without a route)
    assert other == 1
    from tests.test_forecast_phase1 import _deal
    plain = _deal(client, INFRADEV, name="No route", crm_probability=0.5)
    ids = lambda **p: [i["id"] for i in _deals(client, **p)["items"]]  # noqa: E731
    assert ids() and set(ids()) == {deal["id"], plain["id"]}
    assert ids(on_segment=seg["segment_id"]) == [deal["id"]]
    assert ids(on_system=seg["system_id"]) == [deal["id"]]
    assert ids(on_segment="NOT-A-SEGMENT") == [] and ids(on_system="NOPE") == []
    assert ids(on_segment=[seg["segment_id"], "NOT-A-SEGMENT"]) == [deal["id"]]       # any of them
    # the analytics take the same slice (the dashboard's numbers follow the map)
    r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", "on_segment": "NOT-A-SEGMENT"})
    assert r.status_code == 200 and r.json()["deals"] == 0
    r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", "on_segment": seg["segment_id"]})
    assert r.status_code == 200 and r.json()["deals"] == 1


def test_customer_and_place_are_real_filters_with_a_customer_facet(client):
    """The smart search resolves what you type into a customer or a place filter (not just free text)."""
    from tests.test_forecast_phase1 import _deal
    deal = _routed_deal(client)                                    # customer "Plain customer", runs Sydney–Auckland
    other = _deal(client, INFRADEV, name="Elsewhere", customer="Other Co", crm_probability=0.5)
    ids = lambda **p: sorted(i["id"] for i in _deals(client, **p)["items"])  # noqa: E731
    assert ids(customer="Plain customer") == [deal["id"]] and ids(customer="plain CUSTOMER") == [deal["id"]]
    assert ids(customer=["Plain customer", "Other Co"]) == sorted([deal["id"], other["id"]])
    assert ids(place="Sydney") == [deal["id"]] and ids(place="new zealand") == [deal["id"]] and ids(place="Wellington") == [deal["id"]]
    assert ids(place="Nowhere") == []
    assert ids(place=["Nowhere", "Auckland"]) == [deal["id"]]                      # any of them
    facet = {f["value"]: f["count"] for f in _deals(client)["facets"]["customer"]}
    assert facet == {"Plain customer": 1, "Other Co": 1}
    # a seller can slice the aggregates by customer, but it counts only their own deals (it must not expose other people's pipeline per customer)
    r = client.get("/api/forecast/demand", headers=SALES_A, params={"group_by": "reason", "customer": "Plain customer"})
    assert r.status_code == 200 and r.json()["deals"] == 0


# ── City pair and country pair filters ───────────────────────────────────────

def _between(client, headers, a, b, **deal):
    """A deal with one solution from city a to city b (each (city, country code))."""
    from tests.test_forecast_phase1 import _deal, _solution
    d = _deal(client, headers, **deal)
    ends = {"a_end": {"level": "city", "city": a[0], "country": a[1]}, "z_end": {"level": "city", "city": b[0], "country": b[1]}}
    _solution(client, headers, d["id"], rfs_quarter="2027-Q1", **ends)
    return d


def test_city_pair_and_country_pair_filters_and_facets(client):
    perth, sg, tokyo = ("Perth", "AU"), ("Singapore", "SG"), ("Tokyo", "JP")
    a = _between(client, INFRADEV, perth, sg, name="Perth to SG", crm_probability=0.5)
    b = _between(client, INFRADEV, sg, perth, name="SG to Perth", crm_probability=0.5)        # the same pair, the other way round
    _between(client, INFRADEV, tokyo, sg, name="Tokyo to SG", crm_probability=0.5)
    nda = _between(client, INFRADEV, perth, sg, name="Secret Perth", nda=True, customer="Hidden Co", crm_probability=0.5)

    res = _deals(client, INFRADEV, city_pair="Perth ↔ Singapore")
    assert _names(res) == sorted(["Perth to SG", "Secret Perth", "SG to Perth"])
    assert _names(_deals(client, INFRADEV, country_pair="Australia ↔ Singapore")) == sorted(["Perth to SG", "Secret Perth", "SG to Perth"])
    assert _names(_deals(client, INFRADEV, country_pair="Japan ↔ Singapore")) == ["Tokyo to SG"]
    assert len(_deals(client, INFRADEV, city_pair=["Perth ↔ Singapore", "Greater Tokyo ↔ Singapore"])["items"]) == 4      # several pairs: any of them

    facets = _deals(client, INFRADEV, facets="true")["facets"]
    assert {"value": "Perth ↔ Singapore", "count": 3} in facets["city_pair"]
    assert {"value": "Greater Tokyo ↔ Singapore", "count": 1} in facets["city_pair"]      # a city pair is a MARKET pair (BR-91)
    assert {"value": "Australia ↔ Singapore", "count": 3} in facets["country_pair"]

    # Decision D1: a redacted NDA deal shows city-level end points, so it matches a city / country pair and is counted in the picker
    # (still without a name); the filters on PoPs stay closed to it.
    assert _names(_deals(client, FORECASTING, city_pair="Perth ↔ Singapore")) == sorted(["NDA deal", "Perth to SG", "SG to Perth"])
    assert {"value": "Perth ↔ Singapore", "count": 3} in _deals(client, FORECASTING, facets="true")["facets"]["city_pair"]
    assert {"value": "Australia ↔ Singapore", "count": 3} in _deals(client, FORECASTING, facets="true")["facets"]["country_pair"]

    # The demand views slice by the same pairs (a seller may: a pair names no person).
    view = client.get("/api/forecast/demand", headers=SALES_A, params={"group_by": "city_pair", "city_pair": "Greater Tokyo ↔ Singapore"})
    assert view.status_code == 200 and [g["label"] for g in view.json()["groups"]] == ["Greater Tokyo ↔ Singapore"]


def test_subregion_pair_filter_and_facets(client):
    """The sub-region pair (TeleGeography's 13) filters and facets like the city and country pair; East Asia includes South-East Asia."""
    perth, sg, tokyo = ("Perth", "AU"), ("Singapore", "SG"), ("Tokyo", "JP")
    _between(client, INFRADEV, perth, sg, name="Perth to SG", crm_probability=0.5)
    _between(client, INFRADEV, sg, perth, name="SG to Perth", crm_probability=0.5)
    _between(client, INFRADEV, tokyo, sg, name="Tokyo to SG", crm_probability=0.5)
    assert _names(_deals(client, INFRADEV, subregion_pair="East Asia ↔ Oceania")) == sorted(["Perth to SG", "SG to Perth"])
    assert _names(_deals(client, INFRADEV, subregion_pair="East Asia ↔ East Asia")) == ["Tokyo to SG"]
    assert len(_deals(client, INFRADEV, subregion_pair=["East Asia ↔ Oceania", "East Asia ↔ East Asia"])["items"]) == 3
    facets = _deals(client, INFRADEV, facets="true")["facets"]
    assert {"value": "East Asia ↔ Oceania", "count": 2} in facets["subregion_pair"]
    view = client.get("/api/forecast/demand", headers=SALES_A, params={"group_by": "subregion_pair", "subregion_pair": "East Asia ↔ East Asia"})
    assert view.status_code == 200 and [g["label"] for g in view.json()["groups"]] == ["East Asia ↔ East Asia"]


# ── PoP filter and facet (where circuits terminate) ──────────────────────────

def test_pop_filter_and_facet_cover_where_circuits_terminate(client):
    """Single-ended: the first and last node of each circuit option's route, and a solution end that is a PoP; never a city end."""
    from tests.test_forecast_phase1 import _a_route, _deal
    seg, route = _a_route(client)
    first, last = route["nodes"][0], route["nodes"][-1]
    middle = route["nodes"][1:-1]
    deal = _routed_deal(client)                                       # A end is the PoP `first`, Z end is the city Wellington
    plain = _between(client, INFRADEV, ("Perth", "AU"), ("Singapore", "SG"), name="Cities only", crm_probability=0.5)
    nda = _deal(client, INFRADEV, name="Secret route", nda=True, customer="Hidden Co", crm_probability=0.5)
    from tests.test_forecast_phase1 import _option, _solution
    sid, _ = _solution(client, INFRADEV, nda["id"], a_end={"level": "city", "city": "Sydney", "country": "AU"},
                       z_end={"level": "city", "city": "Auckland", "country": "NZ"})
    assert _option(client, INFRADEV, nda["id"], sid, route).status_code == 201

    ids = lambda headers=INFRADEV, **p: sorted(i["id"] for i in _deals(client, headers, **p)["items"])  # noqa: E731
    assert ids(pop=first) == sorted([deal["id"], nda["id"]]) and ids(pop=last) == sorted([deal["id"], nda["id"]])
    assert ids(pop=first.lower()) == sorted([deal["id"], nda["id"]])              # ids match whatever the case
    assert ids(pop=[first, "NOWHERE"]) == sorted([deal["id"], nda["id"]])         # any of them
    assert ids(pop="NOWHERE") == []
    for node in middle:                                                           # passing through is not terminating
        assert ids(pop=node) == []
    assert plain["id"] not in ids(pop=[first, last])                              # a city-level end resolves to nothing

    facet = {f["value"]: f for f in _deals(client, INFRADEV, facets="true")["facets"]["pop"]}
    assert facet[first]["count"] == 2 and facet[last]["count"] == 2
    assert facet[first]["label"].startswith(f"{first} - ")                        # "ID - name"
    assert set(facet) == {first, last}

    # An NDA deal the viewer may not see in full never matches a PoP and is not counted in the picker.
    assert ids(FORECASTING, pop=first) == [deal["id"]]
    assert {f["value"]: f["count"] for f in _deals(client, FORECASTING, facets="true")["facets"]["pop"]}[first] == 1

    # The analytics views take the same slice.
    def sliced(**p):
        r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", **p})
        assert r.status_code == 200, r.text
        return r.json()["deals"]
    assert sliced(pop=first) == 2 and sliced(pop="NOWHERE") == 0
    assert sliced() >= 2


def test_pop_grouping_counts_each_service_once_at_each_node_it_terminates_at(client):
    """group_by=pop: single-ended, one row per terminating node (the first and last node of the primary route), never a middle node."""
    from tests.test_forecast_phase1 import _a_route
    seg, route = _a_route(client)
    first, last = route["nodes"][0], route["nodes"][-1]
    _routed_deal(client)
    r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "pop", "from": "2027-Q1", "to": "2027-Q4"})
    assert r.status_code == 200, r.text
    groups = {g["key"]: g for g in r.json()["groups"]}
    assert {f"pop:{first}", f"pop:{last}"} <= set(groups)
    for node in route["nodes"][1:-1]:
        assert f"pop:{node}" not in groups                                   # passing through is not terminating
    both = groups[f"pop:{first}"]["total"]["gbps"], groups[f"pop:{last}"]["total"]["gbps"]
    assert both[0] == both[1] > 0                                            # the same circuit counted once at each end
    assert "lat" in groups[f"pop:{first}"]                                    # placed on the map


# ── PoP on the route (end or transit): the second PoP view ───────────────────

def _route_nodes_of(client, route):
    """(first, middle PoP, second middle PoP, branching unit, last): a synthetic node list over a real route snapshot, so
    the route has transit nodes of its own (the real first segment is a single hop)."""
    nodes = json.loads((client.data_dir / "nodes.json").read_text())
    first, last = route["nodes"][0], route["nodes"][-1]
    pops = [n["id"] for n in nodes if n["type"] == "primary_pop" and n["id"] not in (first, last)]
    bu = next(n["id"] for n in nodes if n["type"] == "branching_unit")
    return first, pops[0], pops[1], bu, last


def _deal_over(client, primary_nodes, protect_nodes=None, **deal_kw):
    """A deal with one solution and one option whose primary (and, when given, protect) route runs over exactly these nodes."""
    from tests.test_forecast_phase1 import _a_route, _deal, _option, _solution
    _, route = _a_route(client)
    deal = _deal(client, INFRADEV, name=deal_kw.pop("name", "Over nodes"), crm_probability=0.5, **deal_kw)
    sid, _ = _solution(client, INFRADEV, deal["id"], a_end={"level": "city", "city": "Sydney", "country": "AU"},
                       z_end={"level": "city", "city": "Auckland", "country": "NZ"}, protected=protect_nodes is not None)
    extra = {"protect_route_snapshot": {**route, "nodes": protect_nodes}} if protect_nodes is not None else {}
    assert _option(client, INFRADEV, deal["id"], sid, {**route, "nodes": primary_nodes}, **extra).status_code == 201
    return deal


def _demand_groups(client, group_by, headers=INFRADEV, **params):
    r = client.get("/api/forecast/demand", headers=headers, params={"group_by": group_by, "from": "2027-Q1", "to": "2027-Q4", **params})
    assert r.status_code == 200, r.text
    return {g["key"]: g for g in r.json()["groups"]}


def test_pop_route_grouping_covers_every_node_on_the_route_but_no_branching_unit(client):
    """group_by=pop_route: both ends AND the middle nodes, protect path included, each service once per node; never a branching unit."""
    from tests.test_forecast_phase1 import _a_route
    _, route = _a_route(client)
    first, mid, mid2, bu, last = _route_nodes_of(client, route)
    _deal_over(client, [first, mid, bu, last], [first, mid, mid2, last])      # `mid` is on both paths, `mid2` only on the protect path
    groups = _demand_groups(client, "pop_route")
    assert {f"pop:{n}" for n in (first, mid, mid2, last)} <= set(groups)       # ends, a shared middle node, a protect-only node
    assert f"pop:{bu}" not in groups                                           # a branching unit is not a PoP
    g = {n: groups[f"pop:{n}"]["total"] for n in (first, mid, mid2, last)}
    assert len({v["gbps"] for v in g.values()}) == 1 and g[mid]["gbps"] > 0    # counted ONCE at each node, however many paths touch it
    assert groups[f"pop:{mid}"]["label"] and "lat" in groups[f"pop:{mid}"]     # named and placed on the map
    # SegmentWise counts every segment the service uses (protect included) at each node: its whole footprint, as every group does
    assert g[mid]["sw_gbps"] == g[first]["sw_gbps"] > g[mid]["gbps"]


def test_pop_route_rows_are_a_superset_of_the_terminating_view(client):
    """The two views never disagree about the ends: every `pop` row is also a `pop_route` row with the same demand there."""
    from tests.test_forecast_phase1 import _a_route
    _, route = _a_route(client)
    first, mid, mid2, bu, last = _route_nodes_of(client, route)
    _deal_over(client, [first, mid, bu, last], [first, mid, mid2, last])
    _routed_deal(client)                                                       # a deal ending at `first`, routed over the real route
    ends, on_route = _demand_groups(client, "pop"), _demand_groups(client, "pop_route")
    assert ends and set(ends) < set(on_route)                                  # strictly more: the transit nodes
    for key, g in ends.items():
        assert on_route[key]["total"]["gbps"] == pytest.approx(g["total"]["gbps"])
    assert f"pop:{mid}" not in ends and f"pop:{mid}" in on_route


def test_pop_route_for_an_unrouted_service_is_its_pop_end_points(client):
    from tests.test_forecast_phase1 import _a_route, _deal, _solution
    seg, _ = _a_route(client)
    deal = _deal(client, INFRADEV, name="No route yet", crm_probability=0.5)
    _solution(client, INFRADEV, deal["id"], a_end={"level": "pop", "node_id": seg["start_node_id"]}, z_end={"level": "city", "city": "Wellington", "country": "NZ"})
    groups = _demand_groups(client, "pop_route")
    assert set(groups) == {f"pop:{seg['start_node_id']}"}                      # the PoP end only; the city end has no PoP


def test_pop_route_filter_and_facet_cover_every_node_on_the_route(client):
    """The pop_route filter matches a deal passing through a node; `pop` still matches only where it ends."""
    from tests.test_forecast_phase1 import _a_route
    _, route = _a_route(client)
    first, mid, mid2, bu, last = _route_nodes_of(client, route)
    deal = _deal_over(client, [first, mid, bu, last], [first, mid, mid2, last], name="Open")
    nda = _deal_over(client, [first, mid, last], name="Secret", nda=True, customer="Hidden Co")
    plain = _between(client, INFRADEV, ("Perth", "AU"), ("Singapore", "SG"), name="Cities only", crm_probability=0.5)

    ids = lambda headers=INFRADEV, **p: sorted(i["id"] for i in _deals(client, headers, **p)["items"])  # noqa: E731
    both = sorted([deal["id"], nda["id"]])
    assert ids(pop_route=mid) == both and ids(pop_route=first) == both and ids(pop_route=last) == both
    assert ids(pop_route=mid.lower()) == both                                   # ids match whatever the case
    assert ids(pop_route=mid2) == [deal["id"]]                                  # only the protect path of the first deal
    assert ids(pop_route=[mid2, "NOWHERE"]) == [deal["id"]] and ids(pop_route="NOWHERE") == []
    assert ids(pop_route=bu) == []                                              # branching units are not PoPs
    assert ids(pop=mid) == []                                                   # the terminating filter is unchanged
    assert plain["id"] not in ids(pop_route=[first, mid, last])

    facet = {f["value"]: f for f in _deals(client, INFRADEV, facets="true")["facets"]["pop_route"]}
    assert facet[mid]["count"] == 2 and facet[mid2]["count"] == 1 and bu not in facet
    assert facet[mid]["label"].startswith(f"{mid} - ")                          # "ID - name"
    assert {f["value"] for f in _deals(client, INFRADEV, facets="true")["facets"]["pop"]} == {first, last}   # unchanged

    # An NDA deal the viewer may not see in full never matches a route PoP and is not counted in the picker.
    assert ids(FORECASTING, pop_route=mid) == [deal["id"]]
    assert {f["value"]: f["count"] for f in _deals(client, FORECASTING, facets="true")["facets"]["pop_route"]}[mid] == 1

    # The analytics views take the same slice.
    def sliced(**p):
        r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", **p})
        assert r.status_code == 200, r.text
        return r.json()["deals"]
    assert sliced(pop_route=mid) == 2 and sliced(pop_route=mid2) == 1 and sliced(pop_route="NOWHERE") == 0
