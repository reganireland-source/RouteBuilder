"""
Demand Forecasting — the Solution Parser and the technical reading it shares with the CRM wizard
(app/forecast/wizard.py, spec §28.21): places at every level, systems / segments / countries with include and
avoid cues, diversity, hop caps, objective, service date, Target Cables; stored on the solution as routing
constraints and applied when circuit options are generated. Rule-based — no AI.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from tests.test_forecast_phase1 import INFRADEV, SALES_A, _deal, client  # noqa: F401


def _parse(client, text, headers=SALES_A, **extra):
    r = client.post("/api/forecast/solution-parse", headers=headers, json={"text": text, **extra})
    assert r.status_code == 200, r.text
    return r.json()


def _one(client, text, **extra):
    out = _parse(client, text, **extra)
    assert len(out["proposals"]) == 1, out
    return out["proposals"][0]


def test_reads_the_commercial_and_unit_detail_like_the_crm_import(client):
    p = _one(client, "Singapore to Tokyo 2 x 100G protected IRU Q3 2027 target $14,000")
    assert (p["a_end"]["label"], p["z_end"]["label"]) == ("Singapore (city)", "Tokyo (city)")
    assert (p["bandwidth_gbps"], p["quantity"], p["protected"], p["commercial"]) == (100.0, 2, True, "iru")
    assert p["rfs_quarter"] == "2027-Q3" and p["target_price"] == 14000.0 and p["level"] == "auto_high"
    assert p["confidence"]["rfs_quarter"] == "exact"
    # no RFS typed: the deal's own quarter fills in, and says so
    q = _one(client, "Singapore to Tokyo 100G", default_quarter="2027-Q4")
    assert q["rfs_quarter"] == "2027-Q4" and q["confidence"]["rfs_quarter"] == "guessed"


def test_places_at_every_level_with_include_and_avoid_cues(client):
    p = _one(client, "Singapore to Tokyo 2 x 100G protected via Guam avoiding Hong Kong")
    r = p["routing"]
    assert (p["a_end"]["label"], p["z_end"]["label"]) == ("Singapore (city)", "Tokyo (city)")   # cued places are not end points
    assert r["must_include_nodes"] == ["GUM1"]                                                    # a PoP / city → a node
    assert len(r["must_avoid_nodes"]) > 3 and "HKCC" in r["must_avoid_nodes"]                      # an avoided city → every node in it
    chips = {(c["polarity"], c["what"], c["label"]) for c in p["routing_read"]}
    assert ("avoid", "city", "Hong Kong") in chips and len([c for c in p["routing_read"] if c["polarity"] == "avoid"]) == 1

    c = _one(client, "Perth to Los Angeles 400G avoid China and Russia, via Hawaii")["routing"]
    assert c["must_avoid_countries"] == ["CN", "RU"] and c["must_include_nodes"] == ["HAW1"]       # one cue covers a list

    assert _one(client, "Singapore to Tokyo 100G not via Hong Kong")["routing"]["must_avoid_nodes"]   # "not via" avoids
    assert _one(client, "Singapore to Tokyo 100G via Hong Kong")["routing"]["must_include_nodes"]    # one landing station for a city


def test_systems_and_segments_are_hard_with_a_cue_and_soft_without(client):
    r = _one(client, "Singapore to Tokyo 100G using APG avoid SMW3")["routing"]
    assert r["must_include_systems"] == ["APG"] and r["must_avoid_systems"] == ["SMW3"]
    soft = _one(client, "Singapore to Tokyo 100G over APG")                     # "over" is a cue too
    assert soft["routing"]["must_include_systems"] == ["APG"]
    plain = _one(client, "Singapore to Tokyo 100G APG")                          # named plainly: a preference only
    assert plain["routing"]["must_include_systems"] == [] and plain["systems_hint"] == ["APG"]
    seg = _one(client, "Singapore to Tokyo 100G avoid TGA-SYD-AKL")["routing"]
    assert seg["must_avoid_segments"] == ["TGA-SYD-AKL"]


def test_technical_phrases(client):
    p = _one(client, "Sydney to Singapore 100G wet diverse max 2 wet hops lowest latency")
    r = p["routing"]
    assert r["diversity"] == "wet" and r["max_wet_hops"] == 2 and r["optimise_for"] == "latency" and p["protected"] is True
    assert _one(client, "Mumbai to London 100G node diverse")["routing"]["diversity"] == "full_nodes"
    assert _one(client, "Hong Kong to Los Angeles 10G terrestrial diverse at destination")["routing"]["diversity"] == "terrestrial_destination"
    assert _one(client, "Hong Kong to Los Angeles 10G terrestrial diverse")["routing"]["diversity"] == "terrestrial_both"
    t = _one(client, "Hong Kong to Los Angeles 10G include target cables Q1 2028")["routing"]
    assert t["include_target_cables"] is True and t["service_date"] == "2028-03-31"
    assert _one(client, "Hong Kong to Los Angeles 10G max 3 terrestrial hops fewest hops")["routing"]["max_terrestrial_hops"] == 3
    # the technical words are not mistaken for cable systems or via cues
    assert _one(client, "Hong Kong to Los Angeles 10G terrestrial diverse")["systems_hint"] == []
    # plain "protected" stays a plain protect path
    assert _one(client, "Singapore to Tokyo 100G protected")["routing"]["diversity"] is None


def test_what_cannot_be_used_is_reported_not_guessed(client):
    j = _one(client, "Singapore to Japan 100G")
    assert j["z_end"]["endpoint"] is None and any("Japan is a country" in u for u in j["unresolved"])
    both = _one(client, "Singapore to Tokyo 100G avoid Japan via Japan")
    assert any("both included and avoided" in u for u in both["unresolved"])
    assert _parse(client, "nothing useful here")["unread"] == ["nothing useful here"]
    assert len(_parse(client, "HK to SG 10G\nPerth to Darwin 100G x4 protected")["proposals"]) == 2     # each line on its own


def test_routing_is_stored_on_the_solution_and_survives_edits(client):
    deal = _deal(client, INFRADEV, crm_probability=0.5)
    routing = {"must_avoid_systems": ["SMW3"], "must_include_nodes": ["GUM1"], "diversity": "wet", "max_wet_hops": 2}
    body = {"name": "SG–Tokyo", "bandwidth_gbps": 100, "protected": True, "routing": routing,
            "a_end": {"level": "city", "city": "Singapore", "country": "SG"}, "z_end": {"level": "city", "city": "Tokyo", "country": "JP"}}
    r = client.post(f"/api/forecast/opportunities/{deal['id']}/solutions", headers=INFRADEV, json=body)
    assert r.status_code == 201, r.text
    sol = r.json()["solutions"][0]
    assert sol["routing"]["must_avoid_systems"] == ["SMW3"] and sol["routing"]["diversity"] == "wet"
    url = f"/api/forecast/opportunities/{deal['id']}/solutions/{sol['solution_id']}"
    # an edit from a form that does not carry routing leaves it alone …
    no_routing = {k: v for k, v in body.items() if k != "routing"} | {"quantity": 3}
    kept = client.put(url, headers=INFRADEV, json=no_routing).json()["solutions"][0]
    assert kept["quantity"] == 3 and kept["routing"]["must_avoid_systems"] == ["SMW3"]
    # … and one that does replaces it
    changed = client.put(url, headers=INFRADEV, json={**body, "routing": {}}).json()["solutions"][0]
    assert changed["routing"]["must_avoid_systems"] == [] and changed["routing"]["diversity"] is None
    bad = client.put(url, headers=INFRADEV, json={**body, "routing": {"optimise_for": "cheapest"}})
    assert bad.status_code == 422


def test_the_crm_wizard_reads_the_same_technical_detail(client):
    from app.api.forecast_crm import _gazetteer
    from app.forecast import crm_import, wizard
    from app.models import Project
    p = Project(id="x", name="Acme", crm_lines=[{"product": "Wavelength 100G protected", "a_end": "Singapore", "z_end": "Tokyo",
                                                  "path": "via Guam, avoid Hong Kong and China"}])
    prop = wizard.propose(p, _gazetteer(), crm_import.parse_quarter)[0]
    assert prop["a_end"]["label"] == "Singapore (city)" and prop["z_end"]["label"] == "Tokyo (city)"
    assert prop["routing"]["must_include_nodes"] == ["GUM1"] and "HKCC" in prop["routing"]["must_avoid_nodes"]
    assert prop["routing"]["must_avoid_countries"] == ["CN"]
    free = Project(id="y", name="Acme: Sydney to Singapore 100G, avoid Indigo West", description="")
    assert wizard.propose(free, _gazetteer(), crm_import.parse_quarter)[0]["routing"]["must_avoid_systems"] == ["INDIGO_W"]


def test_circuit_generation_honours_the_constraints(client):
    from app.api.forecast_crm import _finder, _gazetteer
    from app.forecast import crm_import, wizard
    from app.models import Project
    finder = _finder()
    prop = wizard.propose_text("Singapore to Hong Kong 100G", _gazetteer(), None, rfs_from=crm_import.parse_quarter)[0]
    base = finder.options(prop)
    assert base, "no route between Singapore and Hong Kong in the reference data"
    used = {s["system_id"] for s in base[0]["route_snapshot"]["segments"] if s["system_id"] != "TERRESTRIAL"}
    assert used
    avoided = next(iter(used))
    constrained = finder.options({**prop, "routing": {**prop["routing"], "must_avoid_systems": [avoided]}})
    for opt in constrained:
        assert avoided not in {s["system_id"] for s in opt["route_snapshot"]["segments"]}


def test_the_export_carries_the_routing_constraints(client):
    import io
    from openpyxl import load_workbook
    deal = _deal(client, INFRADEV, crm_probability=0.5)
    body = {"name": "SG–Tokyo", "bandwidth_gbps": 100, "protected": True,
            "routing": {"must_include_nodes": ["GUM1"], "must_avoid_systems": ["SMW3"], "must_avoid_countries": ["RU"], "diversity": "wet"},
            "a_end": {"level": "city", "city": "Singapore", "country": "SG"}, "z_end": {"level": "city", "city": "Tokyo", "country": "JP"}}
    assert client.post(f"/api/forecast/opportunities/{deal['id']}/solutions", headers=INFRADEV, json=body).status_code == 201
    r = client.get("/api/forecast/export/master", headers=INFRADEV, params={"format": "xlsx"})
    ws = load_workbook(io.BytesIO(r.content))["Solutions"]
    rows = list(ws.iter_rows(min_row=2, values_only=True))
    head = rows[0]
    cell = next(dict(zip(head, row))["Routing constraints"] for row in rows[1:] if row[head.index("Solution")] == "SG–Tokyo")
    assert "via GUM1" in cell and "avoid SEA-ME-WE 3" in cell and "avoid Russia" in cell and "wet diversity" in cell
