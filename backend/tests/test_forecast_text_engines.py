"""
The text reader runs twice — in Python (CRM import, Enrichment Wizard, /forecast/solution-parse: forecast/wizard.py) and in
the browser (TSABuddy and the Solution Parser read on every keystroke: frontend/src/utils/solutionText.ts). Both must read
the same words the same way. They are held to ONE list of phrases and expected readings
(tests/fixtures/solution_text_cases.json): this file checks the Python engine against it, `npm run test:parser` in the
frontend checks the TypeScript engine against the same file, and the browser's vocabulary is generated from the Python one
(forecast/lexicon.py) — checked here for staleness.

Regenerate the expected readings after a deliberate change to the engine:  python tests/test_forecast_text_engines.py
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.forecast import crm_import, lexicon, wizard
from app.models import CableSegment, CableSystem, Node

ROOT = Path(__file__).resolve().parents[1]
CASES = Path(__file__).parent / "fixtures" / "solution_text_cases.json"
TEXTS = [
    "Singapore to Tokyo 2 x 100G protected IRU Q3 2027 target $14,000",
    "Singapore to Tokyo 100G", "sngapore to tokyo 400G", "Sydney - LAX 400G lease 2028-Q2", "dark fibre 2 FP Sydney to Melbourne",
    "quarter spectrum Hong Kong to Los Angeles", "half spectrum Perth to Darwin", "1200 GHz spectrum Singapore to Sydney",
    "HK to SG 10G\nPerth to Darwin 100G x4 protected", "blah blah nothing here", "Singapore Tokyo", "Singapore to Japan 100G",
    "Singapore to Tokyo 2 x 100G protected via Guam avoiding Hong Kong", "Perth to Los Angeles 400G avoid China and Russia, via Hawaii",
    "Sydney to Singapore 100G not via Indigo West wet diverse max 2 wet hops", "Singapore to Tokyo 100G using APG avoid SMW3 lowest latency",
    "Singapore to Tokyo 100G over APG", "Singapore to Tokyo 100G APG", "Singapore to Tokyo 100G avoid TGA-SYD-AKL",
    "HK to LA 10G terrestrial diverse at origin include target cables Q1 2028", "Hong Kong to Los Angeles 10G terrestrial diverse at destination",
    "Hong Kong to Los Angeles 10G terrestrial diverse", "Singapore to Tokyo 100G avoid Japan via Japan", "Mumbai to London 100G via Marseille node diverse",
    "Hong Kong to Los Angeles 10G max 3 terrestrial hops fewest hops", "Singapore to Tokyo 100G protected", "Sydney to Auckland 1.6T Q3 FY27 price 12k",
    "London to Marseille 100G 5 year IRU", "Tokyo to Singapore 10 Gbps x 2 rumour of a budget USD 9,500", "Perth to Singapore 100G excluding Indonesia",
    "Perth to Los Angeles 400G no Russia no protection", "Perth to Darwin 100G unprotected", "Perth to Darwin 100G not protected but diverse", "Singapore to Hong Kong 100G shortest", "Singapore to Hong Kong 100G most capacity not through Hong Kong",
    "Singapore to USA using BiFrost", "Singapore to Los Angeles using BiFrost", "Singapore to USA", "Jakarta to Guam via BiFrost",
    "Tokyo to Singapore with APG", "Singapore to Japan using APG",
    "IRU FP: Korea - Japan C2C (3C) - FP between Korea and Japan. IRU 8 years",
    "Singapore to Hong Kong FP: 2 FP dark fibre IRU",
    "New 3.6T SG to US via Bifrost Echo and SEA-US · New 1.2T each on Bifrost Echo and SEA-US", "Hong Kong to US 100G", "Send us 100G Singapore to Tokyo",
    "Singapore to Tokyo 100G on SEA-US", "New 1.2T each on BiFrost",
]


def _engine():
    nodes = [Node(**d) for d in json.loads((ROOT / "data" / "nodes.json").read_text())]
    segments = [CableSegment(**d) for d in json.loads((ROOT / "data" / "segments.json").read_text())]
    systems = [CableSystem(**d) for d in json.loads((ROOT / "data" / "systems.json").read_text())]
    return wizard.Gazetteer(nodes, [], systems, [], segments)


def summarise(p: dict) -> dict:
    routing = {k: v for k, v in p["routing"].items() if v not in ([], None, False)}
    return {
        "a": p["a_end"]["label"], "a_conf": p["a_end"]["confidence"], "z": p["z_end"]["label"], "z_conf": p["z_end"]["confidence"],
        "service_type": p["service_type"], "bandwidth_gbps": p["bandwidth_gbps"],
        "spectrum_fraction": None if p["spectrum_fraction"] is None else round(p["spectrum_fraction"], 4), "quantity": p["quantity"],
        "protected": p["protected"], "commercial": p["commercial"], "rfs_quarter": p["rfs_quarter"], "target_price": p["target_price"],
        "systems_hint": p["systems_hint"], "routing": routing, "unresolved": p["unresolved"], "level": p["level"], "name": p["name"],
    }


def read(text: str, gaz=None, default_quarter=None) -> dict:
    gaz = gaz or _engine()
    proposals, unread = [], []
    for raw in __import__("re").split(r"[\n;]+", text):
        line = raw.strip()
        if not line:
            continue
        found = wizard.propose_text(line, gaz, default_quarter, rfs_from=crm_import.parse_quarter, source="typed text")
        for p in found:
            p["level"] = __import__("app.forecast.auto_enrich", fromlist=["classify"]).classify(p)
        proposals += found
        if not found:
            unread.append(line)
    return {"proposals": [summarise(p) for p in proposals[:10]], "unread": unread}


def test_the_python_engine_reads_every_shared_case():
    cases = json.loads(CASES.read_text())
    assert [c["text"] for c in cases] == TEXTS, "fixture is stale — run: python tests/test_forecast_text_engines.py"
    gaz = _engine()
    for c in cases:
        assert read(c["text"], gaz, c.get("default_quarter")) == c["expect"], c["text"]


def test_the_browsers_vocabulary_is_generated_from_this_one():
    committed = (ROOT.parent / "frontend" / "src" / "utils" / "textLexicon.ts").read_text()
    assert committed == lexicon.typescript(), "textLexicon.ts is stale — run: python -m app.forecast.lexicon > ../frontend/src/utils/textLexicon.ts"


def test_a_total_in_the_title_and_an_each_size_in_the_description_make_one_solution_per_cable():
    """"3.6T SG to US via BiFrost, Echo and SEA-US" with "1.2T each on …" is THREE 1.2T solutions, one on each cable system (the total is only the
    sum), each ending at that cable's landing station in the US — and at its Singapore one where it lands there."""
    from app.models import Project
    project = Project(id="p", name="New 3.6T SG to US via Bifrost Echo and SEA-US", source="crm",
                      description="New 1.2T each on Bifrost Echo and SEA-US", close_quarter="2027-Q1")
    props = wizard.propose(project, _engine(), crm_import.parse_quarter)
    assert [p["bandwidth_gbps"] for p in props] == [1200.0, 1200.0, 1200.0]
    assert [p["systems_hint"] for p in props] == [["BIFROST"], ["ECHO"], ["SEAUS"]]
    assert all(p["a_end"]["endpoint"] and p["z_end"]["endpoint"] and p["z_end"]["endpoint"]["level"] == "pop" for p in props)
    assert all(p["z_end"]["label"].split(" · ")[0].endswith("1") for p in props)        # a US landing station for each, not a bare country


def test_capital_US_is_the_united_states_but_us_and_sea_us_are_not():
    gaz = _engine()
    assert wizard.propose_text("Hong Kong to US 100G", gaz)[0]["unresolved"] == [wizard._country_message("US")]      # a country, so say so
    assert wizard.propose_text("Send us 100G Singapore to Tokyo", gaz)[0]["unresolved"] == []                          # the pronoun is not a place
    assert wizard.propose_text("Singapore to Tokyo 100G on SEA-US", gaz)[0]["systems_hint"] == ["SEAUS"]               # the cable name is intact


def test_each_with_one_cable_does_not_split():
    assert len(wizard.propose_text("Singapore to Tokyo 1.2T each on BiFrost", _engine())) == 1


if __name__ == "__main__":
    gaz = _engine()
    out = [{"text": t, "default_quarter": "2027-Q4" if i % 5 == 1 else None, "expect": read(t, gaz, "2027-Q4" if i % 5 == 1 else None)} for i, t in enumerate(TEXTS)]
    for c in out:
        if c["default_quarter"] is None:
            del c["default_quarter"]
    CASES.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"wrote {len(out)} cases to {CASES}")
