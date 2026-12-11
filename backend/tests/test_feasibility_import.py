"""
Feasibility import — the EPL Opportunities flat file (docs/routeforecaster/feasibility-import.md).

Unit tests on the pure reader (cable path grammar, bandwidth, order type, contract term, info cells, route chaining) use the
golden cases in fixtures/feasibility_cases.json. API tests run the real app on a throwaway copy of the JSON data, admin-key mode,
with small SYNTHETIC rows written here (never real rows).

Run with:  pytest backend/tests/test_feasibility_import.py -v
"""
import csv
import io
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app import data_loader
from app.data_loader import load_nodes, load_segments, load_systems
from app.forecast import enrichment, feasibility as F, logic, queue
from app.models import AliasRule, EnrichRun, Feasibility, ForecastEndpoint, Project
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401 — fixture re-export

@pytest.fixture(autouse=True)
def _no_run_outlives_its_test():
    """An enrichment run is a thread: none may keep writing after its test's data folder is gone."""
    yield
    from app.api import forecast_feasibility as ff
    for rid, t in list(ff._threads.items()):
        ff._ctl[rid] = "cancel"
        t.join(30)


CASES = json.loads((Path(__file__).parent / "fixtures" / "feasibility_cases.json").read_text())


def _catalog(rules=()):
    return F.Catalog(load_nodes(), load_segments(), load_systems(), list(rules), [], [])


# ── The cable path grammar (golden cases) ────────────────────────────────────

def _leg(l):
    return None if l is None else {"segments": l.segment_ids, "systems": l.system_ids, **({"nodes": l.nodes} if l.nodes else {})}


@pytest.mark.parametrize("case", CASES["paths"], ids=[c["text"][:40] or "(empty)" for c in CASES["paths"]])
def test_path_grammar_golden_cases(case):
    pp = F.PathParser(_catalog()).parse(case["text"])
    assert pp.shape == case["shape"]
    assert sorted(pp.flags) == case["flags"]
    assert pp.resolved == case["resolved"]
    assert pp.unresolved == case["unresolved"]
    assert [{"worker": _leg(o.worker), "protect": _leg(o.protect), "contingency": o.contingency} for o in pp.options] == case["options"]
    for n in case["notes"]:
        assert n in pp.notes


def test_names_are_matched_loosely_through_alias_rules_too():
    rule = AliasRule(id="r1", pattern="Southern Cross Next", kind="system", system_id="SXNEXT")
    p = F.PathParser(_catalog([rule]))
    assert p.parse("southern cross next").options[0].worker.system_ids == ["SXNEXT"]
    # case, spaces, hyphens and brackets do not matter; ids and names both work
    for text in ("c2c s7", "C2C-S7", "C2C (S7)", "c2c  seg 7", "C2C Segment S7"):
        assert p.parse(text).options[0].worker.segment_ids == ["C2C-S7"], text


def test_a_slash_in_node_level_notation_is_a_separator_not_protection():
    pp = F.PathParser(_catalog()).parse("SYDO/AU06-02/SXAL<TGA>MRBC/US41-05/1WMR")
    assert pp.shape == "node_level" and not pp.protected and len(pp.options) == 1
    assert pp.options[0].worker.nodes == ["SYDO", "SXAL", "MRBC", "1WMR"]
    # the same slash between two cable names is an alternate (protect) path
    plain = F.PathParser(_catalog()).parse("EAC 2A1 / C2C S7")
    assert plain.protected and plain.options[0].protect.segment_ids == ["C2C-S7"]


def test_unknown_cable_names_are_kept_unresolved_never_guessed():
    p = F.PathParser(_catalog())
    for text in ("Indigo", "C2C 9", "nonsense cable XYZ"):          # ambiguous system, no such segment, no such cable
        pp = p.parse(text)
        assert not pp.resolved and pp.unresolved == [text]


# ── Values: bandwidth, order types, contract term, info cells, dates ─────────

@pytest.mark.parametrize("case", CASES["bandwidth"], ids=[f"{c['type']}|{c['text']}"[:30] for c in CASES["bandwidth"]])
def test_bandwidth_classes_and_text_reader(case):
    bw = F.opportunity_bandwidth([case["type"]], case["text"])
    if case["service"] is None:
        assert bw is None
        return
    assert bw.service_type == case["service"]
    assert bw.gbps == case.get("gbps")
    assert bw.quantity == case.get("quantity", 1)


@pytest.mark.parametrize("case", CASES["orders"], ids=[f"{c['order_type']}|{c.get('text', '')}"[:30] for c in CASES["orders"]])
def test_order_types_that_count_as_new_demand(case):
    counts, reason, inc = F.order_verdict(case["order_type"], case.get("text", ""))
    assert counts == case["counts"]
    assert reason == case.get("reason")
    assert inc == case.get("increase_gbps")


@pytest.mark.parametrize("case", CASES["terms"], ids=[c["cell"] or "(blank)" for c in CASES["terms"]])
def test_contract_term_is_read_only_when_clearly_stated(case):
    months, warn = F.parse_term(case["cell"])
    assert months == case["months"]
    assert bool(warn) == case.get("warn", False)


@pytest.mark.parametrize("case", CASES["info"], ids=[c["text"] or "(blank)" for c in CASES["info"]])
def test_info_cells_name_the_landing_station_and_flags(case):
    r = F.read_info(case["text"], "SGGS", _catalog())
    assert r.cls == case.get("cls")
    assert r.backhaul == case.get("backhaul", [])
    assert r.protected_backhaul == case.get("protected_backhaul", False)
    assert r.diverse_from == case.get("diverse_from")


def test_dates_are_day_first_and_real_dates():
    from datetime import datetime
    assert F.parse_date("19/11/2026") == "2026-11-19" and F.parse_date("1/09/2026") == "2026-09-01"
    assert F.parse_date(datetime(2026, 3, 4)) == "2026-03-04" and F.parse_date("") is None
    assert F.parse_percent("70") == pytest.approx(0.7) and F.parse_percent("0") == 0.0


def test_stage_classification_is_derived_from_the_raw_feasibilities():
    crm = Project(id="a", name="a", source="crm")
    assert logic.pipe_stage(crm) == "opp_no_feasibility"
    assert logic.pipe_stage(crm.model_copy(update={"feasibilities": [Feasibility(number="F1")]})) == "opp_with_feasibility"
    assert logic.pipe_stage(Project(id="b", name="b", source="pre_opportunity")) == "pre_opportunity"


# ── Routes are chained from the named segments; the finder only fills gaps ───

def _importer(calls, found=None):
    from app.forecast import wizard
    cat = _catalog()
    gaz = wizard.Gazetteer(load_nodes(), [], load_systems(), [], load_segments())

    def search(req):
        calls.append(req)
        return found
    return F.Importer(cat, gaz, None, "2026-12-07", route_search=search)


def _project(feas, **kw):
    return Project(**{"id": "p1", "name": "Sydney Auckland", "source": "crm", "opportunity_id": "006X", "status": "open",
                      "in_forecast": True, "close_quarter": "2027-Q1", "feasibilities": feas, **kw})


def test_route_snapshot_is_chained_with_no_search(monkeypatch):
    calls: list = []
    imp = _importer(calls)
    p = _project([Feasibility(number="F1", a_code="SYD1", z_code="AKL1", path_text="TGA", bandwidth_type="100 GIGE BASE-LAN"),
                  Feasibility(number="F2", a_code="SYD1", z_code="GUM1", path_text="AJC (SYD-GUM)", bandwidth_type="100 GIGE BASE-LAN"),
                  Feasibility(number="F3", a_code="SYD1", z_code="GUM1", path_text="PPC1 (SYD-GUM)", bandwidth_type="100 GIGE BASE-LAN")])
    out = imp.enrich(p)
    assert calls == [] and imp.stats["chained"] == 3
    assert len(out.solutions) == 2 and all(s.enrichment == "auto_high" for s in out.solutions)
    sg = next(s for s in out.solutions if s.z_end.node_id == "GUM1")
    opts = logic.options_of(out, sg.solution_id)
    assert len(opts) == 2                                              # two different paths for the pair = two options
    assert {tuple(o.route_snapshot["nodes"]) for o in opts} == {("SYD1", "GUM1")}
    assert {o.route_snapshot["segments"][0]["system_id"] for o in opts} == {"AJC", "PPC1"}
    assert sg.bandwidth_gbps == 100 and sg.a_end.level == "pop" and all(f.resolved for f in out.feasibilities)


def test_the_finder_is_used_only_for_gaps_and_is_capped():
    calls: list = []
    imp = _importer(calls)
    imp.max_fallbacks = 1
    feas = [Feasibility(number=f"F{i}", a_code="SYD1", z_code="AKL1", path_text=t, bandwidth_type="10GIGE BASE-LAN")
            for i, t in enumerate(("C2C S7", "EAC 2A1"))]
    # C2C-S7 / EAC-2A1 do not connect SYD1 and AKL1 → gaps
    out = imp.enrich(_project(feas))
    assert len(calls) <= 1 and imp.stats["chained"] == 0
    assert imp.stats["fallbacks"] + imp.stats["fallback_skipped"] + imp.stats.get("fallback_unreachable", 0) == 2
    assert len(out.solutions) == 1 and out.circuits == []             # the solution still counts at its PoP ends


def test_protected_paths_make_a_protected_solution_with_two_snapshots():
    imp = _importer([])
    p = _project([Feasibility(number="F1", a_code="SYD1", z_code="GUM1", path_text="AJC (SYD-GUM) / PPC1 (SYD-GUM)",
                              bandwidth_type="100 GIGE BASE-LAN")])
    out = imp.enrich(p)
    sol = out.solutions[0]
    assert sol.protected and "Protected" in sol.name
    c = out.circuits[0]
    assert c.route_snapshot["segments"][0]["system_id"] == "AJC" and c.protect_route_snapshot["segments"][0]["system_id"] == "PPC1"


def test_contingency_text_is_an_extra_option():
    imp = _importer([])
    p = _project([Feasibility(number="F1", a_code="SYD1", z_code="GUM1", bandwidth_type="10GIGE BASE-LAN",
                              path_text="AJC (SYD-GUM) if AJC (SYD-GUM) is not available, please reserve PPC1 (SYD-GUM) or any equivalent")])
    out = imp.enrich(p)
    assert len(out.solutions) == 1 and len(out.circuits) == 2 and not out.solutions[0].protected


def test_an_upgrade_and_renewal_counts_only_the_readable_increase():
    imp = _importer([])
    p = _project([Feasibility(number="F1", a_code="SYD1", z_code="AKL1", path_text="TGA", bandwidth_type="100 GIGE BASE-LAN")],
                 description="Upgrade 10G to 100G and renew", crm_fields={"Order Type": "Upgrade and Renewal"})
    out = imp.enrich(p)
    assert out.solutions[0].bandwidth_gbps == 90 and out.solutions[0].quantity == 1


def test_no_readable_bandwidth_means_no_solution_but_the_feasibilities_are_kept():
    imp = _importer([])
    p = _project([Feasibility(number="F1", a_code="SYD1", z_code="AKL1", path_text="TGA", bandwidth_type="Other")], name="A link")
    out = imp.enrich(p)
    assert out.solutions == [] and out.feasibilities[0].resolved
    assert logic.enrichment_status(out) == "unenriched"


def test_an_unresolved_cable_is_kept_on_the_feasibility_and_never_guessed():
    imp = _importer([])
    p = _project([Feasibility(number="F1", a_code="SYD1", z_code="AKL1", path_text="PEACE", bandwidth_type="10GIGE BASE-LAN")])
    out = imp.enrich(p)
    f = out.feasibilities[0]
    assert not f.resolved and "PEACE" in f.notes
    assert len(out.solutions) == 1 and out.circuits == []


def test_an_unmapped_code_falls_back_to_the_text_for_the_ends():
    from app.forecast import wizard
    cat = _catalog()
    gaz = wizard.Gazetteer(load_nodes(), [], load_systems(), [], load_segments())
    imp = F.Importer(cat, gaz, None, "2026-12-07", route_search=lambda r: None)
    p = _project([Feasibility(number="F1", a_code="ZZZ1", z_code="AKL1", bandwidth_type="10GIGE BASE-LAN")],
                 description="Sydney to Auckland link")
    out = imp.enrich(p)
    assert not out.feasibilities[0].resolved and "ZZZ1" in out.feasibilities[0].notes
    assert len(out.solutions) == 1 and out.solutions[0].bandwidth_gbps == 10      # the class sizes it, the text gives the cities


# ── A deal with no feasibility: the cable path may be typed into the description ──

@pytest.mark.parametrize("text,expected", [
    ("Can we price 10G?\nPath: SYD1<AJC (SYD-GUM)>GUM1\n", ["SYD1<AJC (SYD-GUM)>GUM1"]),
    ("Route Path: SIKO<JP-BH>MJLS<< NCP >>USFB<US-BH>UNSE protected backhaul JP17_x000D_", ["SIKO<JP-BH>MJLS<< NCP >>USFB<US-BH>UNSE protected backhaul JP17"]),
    ("Line 1: TX platform via SYDO/AU06-02/SXAL<SX(A+B)>MRBC protected.", ["SYDO/AU06-02/SXAL<SX(A+B)>MRBC protected."]),
    ("10G Protected EPL between ISTT<>JTAT", ["ISTT<>JTAT"]),
    ("From: Pat Smith <[email removed]>\nPlease advise", []),
    ("Worker: AAAA<X>BBBB\nProtect: AAAA<Y>BBBB", ["Worker: AAAA<X>BBBB / Protect: AAAA<Y>BBBB"]),
    ("No path in this text", []),
])
def test_description_paths_are_cut_out_of_free_text(text, expected):
    assert F.description_paths(text) == expected


def test_a_deal_with_no_feasibility_is_read_from_the_path_in_its_description():
    imp = _importer([])
    p = _project([], name="Link", description="10G EPL. Path: SYD1<AJC (SYD-GUM)>GUM1")
    out = imp.enrich(p)
    assert out.feasibilities == []                                    # the pipe stage stays 'CRM opportunity' — nothing is invented
    sol = out.solutions[0]
    assert (sol.a_end.node_id, sol.z_end.node_id, sol.bandwidth_gbps) == ("SYD1", "GUM1", 10)
    assert "CRM description" in sol.auto_source and imp.stats["described"] == 1 and imp.stats["chained"] == 1
    assert out.circuits[0].route_snapshot["segments"][0]["system_id"] == "AJC"


def test_a_description_path_with_an_unknown_end_falls_back_to_the_text_and_registers_the_code():
    imp = _importer([])
    p = _project([], name="Sydney Guam", description="10G Sydney to Guam. Path: SYD1<AJC (SYD-GUM)>KIX56 (via GUM1)")
    out = imp.enrich(p)
    assert imp.stats["described"] == 0 and out.solutions                     # the text path read the cities
    assert imp.codes_of(p) == ["SYD1", "KIX56", "GUM1"] or "KIX56" in imp.codes_of(p)
    docs = imp.registry([p], [])
    assert [d.code for d in docs] == ["KIX56"] and docs[0].opportunity_count == 1


def test_a_via_station_is_the_landing_station_of_that_end():
    pp = F.PathParser(_catalog()).parse("SYD1<AJC (SYD-GUM)>GUM1 (via GUM1)")
    assert pp.options[0].worker.end_via == {"z": "GUM1"}
    pp = F.PathParser(_catalog()).parse("PUCC<C2C 3C>KIX56 (via JOS1)")
    w = pp.options[0].worker
    assert w.nodes == ["PUCC", "KIX56"] and w.end_via == {"z": "JOS1"} and w.segment_ids == ["C2C-S3C"]


def test_won_deals_are_read_like_open_ones_and_lost_ones_are_not():
    assert enrichment.skip_reason(_project([], status="won")) is None
    assert enrichment.skip_reason(_project([], status="lost")) == "closed lost"


# ── The file → opportunities ─────────────────────────────────────────────────

HEADER = ["Opportunity ID", "New ASV (converted) Currency", "New ASV (converted)", "Account Name: Account Name", "Opportunity Name",
          "Products", "A End POP", "Feasibility Number", "Created Date", "A End Country", "A End CLS / Backhaul / Diversity info",
          "Cable Path (TX platform only)", "Z End POP (P2P only)", "Z End CLS / Backhaul / Diversity info", "Z End Country",
          "Bandwidth Type", "Created Date", "Close Date", "Description", "Order Type", "Product",
          "Telstra Global Technical Sales Contact: Full Name", "Opportunity Owner: Full Name", "Stage", "Confidence Level",
          "Probability (%)", "Key Deal"]
IDX = {"opp": 0, "cur": 1, "asv": 2, "acct": 3, "name": 4, "products": 5, "a": 6, "feas": 7, "fcreated": 8, "a_info": 10, "path": 11,
       "z": 12, "z_info": 13, "bw": 15, "created": 16, "close": 17, "desc": 18, "order": 19, "product": 20, "sa": 21, "owner": 22,
       "stage": 23, "conf": 24, "prob": 25, "key": 26}


def row(**kw) -> list:
    base = {"cur": "USD", "acct": "Acme", "products": "EPL", "stage": "Price", "conf": "Commit", "prob": "70", "close": "15/01/2027",
            "created": "1/02/2026", "fcreated": "3/03/2026", "order": "New", "owner": "Sam Sales", "sa": "Ann Arch", "key": "0"}
    base.update(kw)
    out = [""] * len(HEADER)
    for k, v in base.items():
        out[IDX[k]] = v
    return out


def to_csv(rows: list[list], header=None) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header or HEADER)
    w.writerows(rows)
    return buf.getvalue().encode()


def post(client, rows, apply=True, header=None, headers=INFRADEV, name="flat.csv"):
    url = "/api/forecast/import/apply" if apply else "/api/forecast/import/validate"
    r = client.post(url, headers=headers, files={"file": (name, to_csv(rows, header), "text/csv")})
    return r


def ok(r):
    assert r.status_code == 200, r.text
    return r.json()


def deal(client, crm_id):
    return next(d for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json()
                if d["opportunity_id"] == crm_id and d["source"] == "crm")


def wait(client, run_id, until=("done", "cancelled", "failed", "paused", "interrupted"), timeout=90):
    end = time.time() + timeout
    while time.time() < end:
        run = ok(client.get(f"/api/forecast/enrichment/runs/{run_id}", headers=INFRADEV))
        if run["state"] in until:
            return run
        time.sleep(0.1)
    raise AssertionError(f"run still {run['state']} after {timeout}s: {run}")


def start(client, **body):
    return ok(client.post("/api/forecast/enrichment/start", headers=INFRADEV, json={"batch_size": 2, **body}))


ROWS = [
    # structured: two feasibilities, same pair, the same path twice = one option; ASV 600k
    row(opp="006A", name="Sydney Auckland EPL", feas="FEAS-1", a="SYD1", z="AKL1", path="TGA", bw="100 GIGE BASE-LAN", asv="600000"),
    row(opp="006A", name="Sydney Auckland EPL", feas="FEAS-2", a="SYD1", z="AKL1", path="TGA", bw="100 GIGE BASE-LAN", asv="600000"),
    # text path: no feasibility; an IRU
    row(opp="006B", name="Sydney to Auckland 100G", stage="Propose", prob="50", products="IRU", asv="50000", order="Upgrade"),
    # closed lost, with a feasibility: imported, never read
    row(opp="006C", name="Lost deal", stage="Closed Lost", prob="0", feas="FEAS-3", a="SYD1", z="AKL1", path="TGA", bw="10GIGE BASE-LAN"),
    # a renewal: imported, not counted as new demand, never read
    row(opp="006D", name="Renewal SYD AKL", order="Renewal", feas="FEAS-4", a="SYD1", z="AKL1", path="TGA", bw="10GIGE BASE-LAN"),
    # an unmapped code
    row(opp="006E", name="Sydney to Auckland 10G", feas="FEAS-5", a="ZZZ1", z="AKL1", path="TGA", bw="10GIGE BASE-LAN", asv="200000"),
    # feasibilities but no readable bandwidth
    row(opp="006F", name="Plain link", feas="FEAS-6", a="SYD1", z="AKL1", path="TGA", bw="Other"),
]


def test_preview_reads_the_profile_and_writes_nothing(client):
    v = ok(post(client, ROWS, apply=False))
    assert v["profile"] == "feasibility" and v["rows"] == 7 and v["opportunities"] == 6
    assert v["stages"] == {"pre_opportunity": 0, "opp_no_feasibility": 1, "opp_with_feasibility": 5}
    assert v["feasibilities"] == {"rows": 6, "with_path": 6, "with_both_pops": 6, "empty": 0}
    assert v["codes"]["distinct"] == 3 and v["codes"]["mapped"] == 2 and v["codes"]["unmapped"] == [{"code": "ZZZ1", "uses": 1}]
    assert v["paths"]["plain"] == 6 and v["paths"]["resolved"] == 6 and v["paths"]["unresolved"] == 0
    assert v["bandwidth"]["unknown"] >= 1 and v["status"] == {"open": 5, "won": 0, "lost": 1}
    assert v["order_types"]["not_counted"] == {"Renewal": 1} and v["order_types"]["counted"]["Upgrade"] == 1
    assert v["counts"]["new"] == 6 and v["columns"]["feasibility"] == "Feasibility Number"
    assert client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json() == []
    assert client.get("/api/forecast/unmapped-codes?status=all", headers=INFRADEV).json()["items"] == []


def test_the_import_is_flat_no_solutions_everything_pending(client):
    out = ok(post(client, ROWS))
    assert out["profile"] == "feasibility" and out["added"] and len(out["added"]) == 6
    assert out["queued_for_enrichment"] == 4                          # 006A, 006B, 006E, 006F
    assert out["skipped"] == {"closed lost": 1, "not counted: renewal": 1}
    for crm_id in ("006A", "006B", "006E", "006F"):
        d = deal(client, crm_id)
        assert d["solutions"] == [] and d["circuits"] == [] and d["enrich_status"] == "pending"
    a = deal(client, "006A")
    assert a["status"] == "open" and a["crm_stage"] == "Price" and a["crm_probability"] == pytest.approx(0.7)
    assert a["crm_commit_status"] == "Commit" and a["close_quarter"] == "2027-Q1"
    assert a["owner"] == "sam sales" and a["solution_architect"] == "ann arch" and a["customer"] == "Acme" and a["nda"] is False
    assert a["asv"] == 600000 and a["asv_currency"] == "USD" and a["pipe_stage"] == "opp_with_feasibility"
    assert [f["number"] for f in a["feasibilities"]] == ["FEAS-1", "FEAS-2"]
    assert a["feasibilities"][0]["a_code"] == "SYD1" and a["feasibilities"][0]["created"] == "2026-03-03"
    assert a["crm_fields"]["Order Type"] == "New" and a["crm_fields"]["Created Date"] == "2026-02-01"
    assert deal(client, "006B")["pipe_stage"] == "opp_no_feasibility"
    lost, renewal = deal(client, "006C"), deal(client, "006D")
    assert lost["status"] == "lost" and lost["enrich_status"] == "skipped" and lost["enrich_note"] == "closed lost"
    assert renewal["not_counted_reason"] == "Not counted: renewal" and renewal["in_forecast"] is False


def test_reimporting_the_same_file_changes_nothing(client):
    ok(post(client, ROWS))
    run = start(client)
    wait(client, run["id"])
    before = {d["opportunity_id"]: d for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json()}
    out = ok(post(client, ROWS))
    assert out["added"] == [] and out["changed"] == [] and out["queued_for_enrichment"] == 0 and out["skipped"] == {}
    after = {d["opportunity_id"]: d for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json()}
    assert len(after) == len(before) == 6
    for k, d in before.items():
        assert [s["solution_id"] for s in after[k]["solutions"]] == [s["solution_id"] for s in d["solutions"]]
        assert after[k]["enrich_status"] == d["enrich_status"]
    assert ok(client.get("/api/forecast/unmapped-codes", headers=INFRADEV))["counts"]["open"] == 1
    # a changed feasibility re-queues just that deal
    changed = [list(r) for r in ROWS]
    changed[0][IDX["path"]] = "TGA "      # whitespace only: trimmed by the reader, so unchanged
    changed[4][IDX["z"]] = "GUM1"
    changed[5][IDX["asv"]] = "300000"                  # a new ASV alone is a change but needs no re-reading …
    out = ok(post(client, changed))
    assert sorted(out["changed"]) == ["006D", "006E"] and out["queued_for_enrichment"] == 0
    changed[5][IDX["bw"]] = "100 GIGE BASE-LAN"        # … a changed feasibility does
    out = ok(post(client, changed))
    assert out["changed"] == ["006E"] and out["queued_for_enrichment"] == 1                 # 006E; the renewal stays skipped
    assert deal(client, "006E")["enrich_status"] == "pending" and deal(client, "006E")["asv"] == 300000


def test_unmapped_codes_are_stored_and_listed(client):
    ok(post(client, ROWS))
    r = ok(client.get("/api/forecast/unmapped-codes", headers=INFRADEV))
    assert r["counts"] == {"open": 1, "target_site": 0, "mapped": 0, "error": 0}
    item = r["items"][0]
    assert item["code"] == "ZZZ1" and item["uses"] == 1 and item["opportunity_count"] == 1 and item["status"] == "open"
    assert item["opportunities"][0]["name"] == "Sydney to Auckland 10G" and item["resolution"] is None
    assert ok(client.get("/api/forecast/unmapped-codes?q=zz", headers=INFRADEV))["items"][0]["code"] == "ZZZ1"
    assert ok(client.get("/api/forecast/unmapped-codes?q=nothing", headers=INFRADEV))["items"] == []


def test_reload_closes_codes_that_now_resolve_and_re_reads_only_their_deals(client):
    from app import data_loader
    ok(post(client, ROWS))
    wait(client, start(client)["id"])                                   # everything read once: 006E (code ZZZ1) is done
    assert deal(client, "006E")["enrich_status"] == "done"
    # nothing has changed yet: a reload finds nothing to close and touches nothing
    r = ok(client.post("/api/forecast/unmapped-codes/reload", headers=INFRADEV, json={}))
    assert r["checked"] == 1 and r["closed"] == [] and r["requeued"] == 0 and r["run"] is None
    # now ZZZ1 becomes one of our nodes (a new node, as after adding or renaming one in the reference data)
    node = data_loader.load_nodes()[0].model_copy(update={"id": "ZZZ1", "confidential": False})
    data_loader.upsert_node(node)
    assert ok(client.get("/api/forecast/unmapped-codes", headers=INFRADEV))["counts"]["open"] == 1     # the list is stale until a reload
    r = ok(client.post("/api/forecast/unmapped-codes/reload", headers=INFRADEV, json={}))
    assert r["closed"] == ["ZZZ1"] and r["requeued"] == 1 and r["run"]["scope"] == "ids" and r["run"]["total"] == 1 and not r["blocked"]
    counts = ok(client.get("/api/forecast/unmapped-codes?status=all", headers=INFRADEV))
    assert counts["counts"]["open"] == 0 and counts["counts"]["mapped"] == 1 and counts["items"][0]["resolution"]["action"] == "auto"
    done = wait(client, r["run"]["id"])
    assert done["total"] == 1 and done["done"] == 1                                                    # just that one deal was read


def test_reload_can_skip_the_run_and_is_for_forecasting_and_infradev_only(client):
    from app import data_loader
    ok(post(client, ROWS))
    wait(client, start(client)["id"])
    data_loader.upsert_node(data_loader.load_nodes()[0].model_copy(update={"id": "ZZZ1", "confidential": False}))
    assert client.post("/api/forecast/unmapped-codes/reload", headers={"x-forecast-user": "Sam Sales"}, json={}).status_code == 403
    r = ok(client.post("/api/forecast/unmapped-codes/reload", headers=INFRADEV, json={"run": False}))
    assert r["closed"] == ["ZZZ1"] and r["requeued"] == 1 and r["run"] is None
    assert deal(client, "006E")["enrich_status"] == "pending"                                          # queued, waiting for the next run


# ── The enrichment run ───────────────────────────────────────────────────────

def test_a_run_reads_the_pending_deals_in_asv_order_and_commits(client, monkeypatch):
    ok(post(client, ROWS))
    seen: list = []
    real = enrichment.process

    def spy(p, importer, today, now):
        seen.append(p.opportunity_id)
        return real(p, importer, today, now)
    monkeypatch.setattr(enrichment, "process", spy)
    run = start(client)
    assert run["total"] == 4 and run["state"] == "running" and run["scope"] == "pending"
    done = wait(client, run["id"])
    assert done["state"] == "done" and done["done"] == 4 and done["current"] is None and done["finished_at"]
    assert seen == ["006A", "006E", "006B", "006F"]               # ASV 600k, 200k, 50k, then the deal with none (floor 20)
    assert done["outcomes"]["auto_high"] == 3 and done["outcomes"]["unenriched"] == 1 and done["outcomes"]["failed"] == 0
    a = deal(client, "006A")
    assert a["enrich_status"] == "done" and a["enriched_at"] and a["enrich_note"].startswith("auto_high")
    assert len(a["solutions"]) == 1 and a["solutions"][0]["enrichment"] == "auto_high"
    s = a["solutions"][0]
    assert s["a_end"]["node_id"] == "SYD1" and s["z_end"]["node_id"] == "AKL1" and s["bandwidth_gbps"] == 100 and s["commercial"] == "lease"
    assert len(a["circuits"]) == 1 and a["circuits"][0]["route_snapshot"]["nodes"] == ["SYD1", "AKL1"]
    assert a["circuits"][0]["route_snapshot"]["segments"][0]["segment_id"] == "TGA-SYD-AKL"
    assert a["feasibilities"][0]["resolved"] is True
    b = deal(client, "006B")
    assert b["solutions"][0]["commercial"] == "iru" and b["solutions"][0]["enrichment"] == "auto_high"
    e = deal(client, "006E")                                      # unmapped code: ends from the text, size from the class
    assert e["solutions"][0]["bandwidth_gbps"] == 10 and e["feasibilities"][0]["resolved"] is False
    f = deal(client, "006F")
    assert f["solutions"] == [] and f["enrich_status"] == "done" and "no bandwidth" in f["enrich_note"] and f["feasibilities"]
    assert deal(client, "006C")["solutions"] == [] and deal(client, "006D")["solutions"] == []   # skipped deals were never read
    st = ok(client.get("/api/forecast/enrichment/status", headers=INFRADEV))
    assert st["counts"]["pending"] == 0 and st["counts"]["done"] == 4 and st["counts"]["skipped"] == 2
    assert st["run"]["id"] == run["id"] and st["history"][0]["id"] == run["id"]
    assert st["by_stage"]["opp_with_feasibility"]["done"] == 3 and st["by_stage"]["opp_no_feasibility"]["done"] == 1
    assert ok(client.get("/api/forecast/enrichment/runs", headers=INFRADEV))[0]["id"] == run["id"]
    assert "ids" not in done
    # nothing is pending now: a new run has nothing to do
    assert start(client)["total"] == 0


def test_enriching_one_deal_now_uses_the_structured_path(client):
    ok(post(client, ROWS))
    a = deal(client, "006A")
    r = ok(client.post(f"/api/forecast/opportunities/{a['id']}/auto-enrich", headers=INFRADEV))
    assert r["solutions"][0]["a_end"]["node_id"] == "SYD1" and r["circuits"][0]["route_snapshot"]["nodes"] == ["SYD1", "AKL1"]


def test_scopes_limit_and_min_asv(client):
    ok(post(client, ROWS))
    run = start(client, scope="pending", min_asv=100000, limit=1)
    assert run["total"] == 1
    d = wait(client, run["id"])
    assert deal(client, "006A")["enrich_status"] == "done" and deal(client, "006E")["enrich_status"] == "pending"
    r = start(client, scope="ids", ids=[deal(client, "006E")["id"]])
    wait(client, r["id"], until=("done",))
    assert deal(client, "006E")["enrich_status"] == "done" and d["state"] == "done"


def test_a_run_can_be_paused_resumed_and_only_one_runs_at_a_time(client, monkeypatch):
    ok(post(client, ROWS))
    real = enrichment.process

    def slow(p, importer, today, now):
        time.sleep(0.3)
        return real(p, importer, today, now)
    monkeypatch.setattr(enrichment, "process", slow)
    run = start(client)
    again = client.post("/api/forecast/enrichment/start", headers=INFRADEV, json={})
    assert again.status_code == 409
    time.sleep(0.5)
    paused = ok(client.post(f"/api/forecast/enrichment/runs/{run['id']}/pause", headers=INFRADEV))
    assert paused["state"] == "paused" and 0 < paused["done"] < 4
    # what was done before the pause is already committed
    assert sum(1 for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json() if d["enrich_status"] == "done") == paused["done"]
    assert client.post(f"/api/forecast/enrichment/runs/{run['id']}/resume", headers=INFRADEV).status_code == 200
    done = wait(client, run["id"], until=("done",))
    assert done["done"] == 4 and sum(done["outcomes"].values()) == 4
    assert client.post(f"/api/forecast/enrichment/runs/{run['id']}/resume", headers=INFRADEV).status_code == 409   # finished


def test_a_run_can_be_cancelled_and_leaves_the_rest_pending(client, monkeypatch):
    ok(post(client, ROWS))
    real = enrichment.process

    def slow(p, importer, today, now):
        time.sleep(0.3)
        return real(p, importer, today, now)
    monkeypatch.setattr(enrichment, "process", slow)
    run = start(client)
    time.sleep(0.5)
    c = ok(client.post(f"/api/forecast/enrichment/runs/{run['id']}/cancel", headers=INFRADEV))
    assert c["state"] == "cancelled" and c["finished_at"] and c["done"] < 4
    st = ok(client.get("/api/forecast/enrichment/status", headers=INFRADEV))
    assert st["counts"]["pending"] == 4 - c["done"]
    nxt = start(client)
    assert nxt["total"] == 4 - c["done"]                              # the next run picks up where the cancelled one stopped
    wait(client, nxt["id"], until=("done",))


def test_a_run_interrupted_by_a_restart_is_resumable(client):
    ok(post(client, ROWS))
    pend = [d for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json() if d["enrich_status"] == "pending"]
    ids = [d["id"] for d in pend]
    # a run left `running` in storage with no thread = the process was restarted
    data_loader.upsert_forecast_doc("forecast_enrich_runs", EnrichRun(
        id="old1", started_by="ivy", started_at="2026-12-07T01:00:00Z", state="running", total=len(ids), done=1, ids=ids,
        outcomes={"auto_high": 1, "auto_low": 0, "unenriched": 0, "kept_verified": 0, "skipped": 0, "failed": 0}))
    runs = ok(client.get("/api/forecast/enrichment/runs", headers=INFRADEV))
    assert runs[0]["id"] == "old1" and runs[0]["state"] == "interrupted"
    assert client.post("/api/forecast/enrichment/runs/old1/resume", headers=INFRADEV).status_code == 200
    done = wait(client, "old1", until=("done",))
    assert done["done"] == len(ids)
    assert sum(1 for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json() if d["enrich_status"] == "done") == len(ids) - 1


def test_a_failing_deal_is_recorded_and_the_run_goes_on(client, monkeypatch):
    ok(post(client, ROWS))
    real = enrichment.process

    def boom(p, importer, today, now):
        if p.opportunity_id == "006A":
            raise RuntimeError("bad deal")
        return real(p, importer, today, now)
    monkeypatch.setattr(enrichment, "process", boom)
    done = wait(client, start(client)["id"])
    assert done["state"] == "done" and done["outcomes"]["failed"] == 1 and done["errors"][0]["opportunity_id"] == "006A"
    assert "bad deal" in done["errors"][0]["message"] and deal(client, "006A")["enrich_status"] == "failed"
    monkeypatch.setattr(enrichment, "process", real)
    retry = start(client, scope="failed")
    assert retry["total"] == 1
    wait(client, retry["id"], until=("done",))
    assert deal(client, "006A")["enrich_status"] == "done"


def test_a_verified_deal_is_never_touched(client):
    ok(post(client, ROWS))
    a = deal(client, "006A")
    r = client.post(f"/api/forecast/opportunities/{a['id']}/solutions", headers=INFRADEV, json={"name": "Mine", "bandwidth_gbps": 40})
    assert r.status_code == 201, r.text
    out = ok(post(client, [list(x) for x in ROWS[:1]] + [list(x) for x in ROWS[2:]]))        # the FEAS-2 row is gone: changed
    assert "006A" in out["changed"]
    assert deal(client, "006A")["enrich_status"] == "skipped" and "verified" in deal(client, "006A")["enrich_note"]
    done = wait(client, start(client, scope="ids", ids=[a["id"]])["id"])
    assert done["outcomes"]["kept_verified"] == 1
    assert [s["name"] for s in deal(client, "006A")["solutions"]] == ["Mine"]


# ── Resolving an unmapped code ───────────────────────────────────────────────

def test_mapping_a_code_creates_an_alias_requeues_and_the_next_run_reads_it(client):
    ok(post(client, ROWS))
    wait(client, start(client)["id"])
    assert deal(client, "006E")["feasibilities"][0]["resolved"] is False
    bad = client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "map", "node_id": "NOPE"})
    assert bad.status_code == 422
    r = ok(client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "map", "node_id": "SYD1"}))
    assert r == {"code": "ZZZ1", "status": "mapped", "requeued": 1}
    assert deal(client, "006E")["enrich_status"] == "pending"
    rules = ok(client.get("/api/forecast/alias-rules", headers=INFRADEV))
    assert any(x["pattern"] == "ZZZ1" and x["kind"] == "endpoint" and x["endpoint"]["node_id"] == "SYD1" for x in rules)
    item = ok(client.get("/api/forecast/unmapped-codes?status=resolved", headers=INFRADEV))["items"][0]
    assert item["status"] == "mapped" and item["resolution"]["node_id"] == "SYD1" and item["resolution"]["by"] == "ivy infradev"
    wait(client, start(client)["id"])
    e = deal(client, "006E")
    assert e["feasibilities"][0]["resolved"] is True and e["solutions"][0]["a_end"]["node_id"] == "SYD1"
    assert e["circuits"] and e["circuits"][0]["route_snapshot"]["nodes"] == ["SYD1", "AKL1"]
    # the next import resolves the code on its own
    assert ok(client.get("/api/forecast/unmapped-codes", headers=INFRADEV))["counts"]["open"] == 0
    ok(post(client, ROWS))
    assert ok(client.get("/api/forecast/unmapped-codes", headers=INFRADEV))["counts"]["mapped"] == 1
    # reopen undoes it: the alias goes, the deals are re-queued
    r = ok(client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "reopen"}))
    assert r["status"] == "open" and r["requeued"] == 1
    assert not any(x["pattern"] == "ZZZ1" for x in ok(client.get("/api/forecast/alias-rules", headers=INFRADEV)))
    assert ok(client.get("/api/forecast/unmapped-codes", headers=INFRADEV))["items"][0]["status"] == "open"


def test_a_code_can_be_a_target_site_or_an_error(client):
    ok(post(client, ROWS))
    assert client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "target_site"}).status_code == 422
    r = ok(client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={
        "action": "target_site", "new_target_site": {"name": "Zed DC", "city": "Wellington", "country": "NZ", "lat": -41.29, "lng": 174.78}}))
    assert r["status"] == "target_site" and r["requeued"] == 1
    site = ok(client.get("/api/forecast/unmapped-codes?status=resolved", headers=INFRADEV))["items"][0]["resolution"]["target_site_id"]
    assert site.startswith("TGT-NZ-WEL-") and any(s["id"] == site for s in ok(client.get("/api/forecast/target-sites", headers=INFRADEV)))
    wait(client, start(client)["id"])
    e = deal(client, "006E")
    assert e["solutions"][0]["a_end"] == {"level": "target_site", "node_id": None, "target_site_id": site, "city": None, "country": None}
    assert e["circuits"] == []                                      # a Target Site is never routed over
    r = ok(client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "error", "note": "typo"}))
    assert r["status"] == "error"
    wait(client, start(client)["id"])
    assert deal(client, "006E")["feasibilities"][0]["resolved"] is False
    assert client.post("/api/forecast/unmapped-codes/NOPE/resolve", headers=INFRADEV, json={"action": "error"}).status_code == 404
    ok(client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "reopen"}))
    assert not any(s["id"] == site for s in ok(client.get("/api/forecast/target-sites", headers=INFRADEV)))   # the site it created goes


def test_resolving_does_not_requeue_a_verified_deal(client):
    ok(post(client, ROWS))
    e = deal(client, "006E")
    assert client.post(f"/api/forecast/opportunities/{e['id']}/solutions", headers=INFRADEV, json={"name": "Mine", "bandwidth_gbps": 10}).status_code == 201
    r = ok(client.post("/api/forecast/unmapped-codes/ZZZ1/resolve", headers=INFRADEV, json={"action": "map", "node_id": "SYD1"}))
    assert r["requeued"] == 0


# ── Permissions ──────────────────────────────────────────────────────────────

def test_only_forecasting_and_infradev_can_use_the_importer_pages(client):
    ok(post(client, ROWS))
    for method, url, kw in (("get", "/api/forecast/unmapped-codes", {}), ("get", "/api/forecast/enrichment/status", {}),
                            ("get", "/api/forecast/enrichment/runs", {}),
                            ("post", "/api/forecast/enrichment/start", {"json": {}}),
                            ("post", "/api/forecast/unmapped-codes/ZZZ1/resolve", {"json": {"action": "error"}})):
        assert getattr(client, method)(url, headers=SALES_A, **kw).status_code == 403, url
    assert post(client, ROWS, apply=False, headers=SALES_A).status_code == 403
    assert post(client, ROWS, headers=SALES_A).status_code == 403
    # Forecasting (view-as) may; imported opportunities are not NDA
    assert client.get("/api/forecast/unmapped-codes", headers=FORECASTING).status_code == 200
    assert post(client, ROWS, apply=False, headers=FORECASTING).status_code == 200
    assert all(d["nda"] is False for d in client.get("/api/forecast/opportunities?scope=all", headers=INFRADEV).json())


# ── Other columns: status and dates, Segment / Vertical, term, ASV ───────────

def test_status_dates_and_optional_columns(client):
    header = [*HEADER, "Segment", "Vertical", "Contract Term"]
    rows = [row(opp="007A", name="Won", stage="Closed Won", prob="100", close="31/03/2027") + ["Enterprise", "Banking", "36 months"],
            row(opp="007B", name="Open", stage="Define", prob="10", close="2/11/2026") + ["", "", "a while"]]
    v = ok(post(client, rows, apply=False, header=header))
    assert v["status"] == {"open": 1, "won": 1, "lost": 0} and len(v["warnings"]) == 1 and "Contract term" in v["warnings"][0]
    assert v["columns"]["term"] == "Contract Term" and v["columns"]["segment"] == "Segment"
    ok(post(client, rows, header=header))
    w, o = deal(client, "007A"), deal(client, "007B")
    assert w["status"] == "won" and w["close_quarter"] == "2027-Q1" and w["segment"] == "Enterprise" and w["vertical"] == "Banking"
    assert w["contract_term_months"] == 36 and w["crm_fields"]["Contract Term"] == "36 months"
    assert o["close_quarter"] == "2026-Q4" and o["segment"] is None and o["vertical"] is None and o["contract_term_months"] is None
    # a change of term is a change, and it feeds no calculation
    rows[0][-1] = "24"
    assert ok(post(client, rows, header=header))["changed"] == ["007A"]
    assert deal(client, "007A")["contract_term_months"] == 24
    rows_row = client.get("/api/forecast/deals?q=Won", headers=INFRADEV).json()["items"][0]
    assert rows_row["contract_term_months"] == 24 and rows_row["pipe_stage"] == "opp_no_feasibility"


def test_a_file_without_the_optional_columns_behaves_as_before(client):
    ok(post(client, [row(opp="008A", name="Plain")]))
    d = deal(client, "008A")
    assert d["segment"] is None and d["vertical"] is None and d["contract_term_months"] is None and d["asv"] is None


def test_xlsx_with_real_dates_and_the_duplicated_created_date_header(client, tmp_path):
    from datetime import datetime
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "Opportunities"
    ws.append(HEADER)
    r = row(opp="009A", name="Xlsx deal", feas="FEAS-9", a="SYD1", z="AKL1", path="TGA", bw="OTU4", asv="1200")
    r[IDX["fcreated"]], r[IDX["created"]], r[IDX["close"]] = datetime(2026, 3, 4), datetime(2026, 1, 2), datetime(2026, 9, 30)
    ws.append(r)
    f = tmp_path / "flat.xlsx"
    wb.save(f)
    res = client.post("/api/forecast/import/apply", headers=INFRADEV, files={"file": ("flat.xlsx", f.read_bytes())})
    ok(res)
    d = deal(client, "009A")
    assert d["feasibilities"][0]["created"] == "2026-03-04" and d["crm_fields"]["Created Date"] == "2026-01-02"
    assert d["close_quarter"] == "2026-Q3" and d["asv"] == 1200


def test_the_old_crm_format_still_reads_deals_as_it_imports(client):
    rows = [{"Opportunity ID": "006A", "Opportunity Name": "Bank X APAC", "Account Name": "Bank X", "Opportunity Owner": "sam sales",
             "Stage": "Proposal", "Probability (%)": "60", "Close Date": "2027-03-15",
             "Description": "Singapore to Hong Kong 2 x 100G protected IRU", "Annual Sales Value": "600000"}]
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(rows[0]))
    w.writeheader()
    w.writerows(rows)
    out = ok(client.post("/api/forecast/import/apply", headers=INFRADEV, files={"file": ("old.csv", buf.getvalue().encode(), "text/csv")}))
    assert out["profile"] == "crm" and out["queued_for_enrichment"] == 0
    d = deal(client, "006A")
    assert d["enrichment_status"] == "auto_high" and d["asv"] == 600000 and d["asv_currency"] == "USD"
    assert d["pipe_stage"] == "opp_no_feasibility" and d["enrich_status"] is None


# ── Filters, facets, search, queue, pipeline ─────────────────────────────────

def test_pipe_and_enrich_filters_and_facets(client):
    ok(post(client, ROWS))
    wait(client, start(client, limit=1)["id"])                      # 006A is read; the rest stay pending
    r = ok(client.get("/api/forecast/deals", headers=INFRADEV))
    pipe = {f["value"]: f["count"] for f in r["facets"]["pipe"]}
    assert pipe == {"opp_with_feasibility": 5, "opp_no_feasibility": 1}
    enrich = {f["value"]: f["count"] for f in r["facets"]["enrich"]}
    assert enrich == {"pending": 3, "done": 1, "skipped": 2} and r["facet_blank"]["enrich"] == 0
    assert all("pipe_stage" in it and "counts_demand" in it for it in r["items"])
    one = ok(client.get("/api/forecast/deals?pipe=opp_no_feasibility", headers=INFRADEV))
    assert [i["opportunity_id"] for i in one["items"]] == ["006B"]
    both = ok(client.get("/api/forecast/deals?pipe=opp_no_feasibility&pipe=opp_with_feasibility", headers=INFRADEV))
    assert both["total"] == 6
    done = ok(client.get("/api/forecast/deals?enrich=done", headers=INFRADEV))
    assert [i["opportunity_id"] for i in done["items"]] == ["006A"]
    assert ok(client.get("/api/forecast/deals?enrich=pending&enrich=skipped", headers=INFRADEV))["total"] == 5
    # the filter reaches every analytics view and the export text
    assert client.get("/api/forecast/demand?group_by=system&pipe=opp_with_feasibility&enrich=done", headers=INFRADEV).status_code == 200
    assert client.get("/api/forecast/pipeline?group_by=source&enrich=pending", headers=INFRADEV).json()["totals"]["deals"] == 3


def test_asv_sort_filter_and_pipeline_totals(client):
    ok(post(client, ROWS))
    r = ok(client.get("/api/forecast/deals?sort=asv&dir=desc", headers=INFRADEV))
    assert [i["opportunity_id"] for i in r["items"]][:3] == ["006A", "006E", "006B"]
    assert r["items"][0]["asv"] == 600000 and r["items"][0]["asv_currency"] == "USD"
    big = ok(client.get("/api/forecast/deals?q=asv>=100000", headers=INFRADEV))
    assert sorted(i["opportunity_id"] for i in big["items"]) == ["006A", "006E"]
    pl = ok(client.get("/api/forecast/pipeline?group_by=source", headers=INFRADEV))
    assert pl["totals"]["asv"] == 850000 and pl["groups"][0]["asv"] == 850000      # open deals in the forecast: 600k + 200k + 50k


def test_queue_priority_uses_asv_when_there_is_one(client):
    now_q = "2026-Q4"
    base = dict(id="x", name="x", source="crm", status="open", in_forecast=True, close_quarter="2027-Q4", crm_probability=0.5)
    d = {"gbps": 100.0, "fp": 0.0, "prob": 0.5}
    plain = Project(**base)
    rich = Project(**base, asv=600000, asv_currency="USD")
    small = Project(**base, asv=5000)
    assert queue.priority(plain, d, now_q) == pytest.approx(100 * 1.0 * 1.0)        # demand term, as before
    assert queue.priority(rich, d, now_q) == pytest.approx(600 * 1.0 * 1.0)         # ASV in thousands replaces demand
    assert queue.priority(small, d, now_q) == pytest.approx(20 * 1.0 * 1.0)         # the floor of 20
    assert queue.asv_label(rich) == "ASV 600k" and queue.asv_label(Project(**base, asv=1_200_000)) == "ASV 1.2M"


def test_queue_orders_by_asv_and_shows_it(client):
    ok(post(client, ROWS))
    wait(client, start(client)["id"])
    q = ok(client.get("/api/forecast/queue?architect=ann arch", headers=INFRADEV))
    ids = [i["opportunity_id"] for i in q["items"]]
    assert ids[:3] == ["006A", "006E", "006B"] or ids[:2] == ["006A", "006E"]
    top = q["items"][0]
    assert top["asv"] == 600000 and top["asv_currency"] == "USD" and top["reasons"][0] == "ASV 600k"
    by_asv = ok(client.get("/api/forecast/queue?architect=ann arch&sort=asv", headers=INFRADEV))
    assert [i["asv"] for i in by_asv["items"] if i["asv"]] == sorted([i["asv"] for i in by_asv["items"] if i["asv"]], reverse=True)
    pending_reason = ok(post(client, [row(opp="010A", name="Waiting", feas="FEAS-10", a="SYD1", z="AKL1", bw="Other")]))
    assert pending_reason["queued_for_enrichment"] == 1
    q = ok(client.get("/api/forecast/queue?architect=ann arch", headers=INFRADEV))
    assert next(i for i in q["items"] if i["opportunity_id"] == "010A")["reasons"] == ["Waiting for auto-enrichment"]


def test_order_types_that_are_not_new_demand_stay_out_of_the_demand_views(client):
    ok(post(client, ROWS))
    wait(client, start(client, scope="ids", ids=[deal(client, "006D")["id"]])["id"])
    d = deal(client, "006D")
    assert d["not_counted_reason"] == "Not counted: renewal" and d["in_forecast"] is False
    assert d["enrich_status"] == "skipped"                       # still visible and searchable
    r = ok(client.get("/api/forecast/deals?q=Renewal", headers=INFRADEV))
    assert r["items"][0]["not_counted_reason"] == "Not counted: renewal" and r["items"][0]["counts_demand"] is False
    assert ok(client.get("/api/forecast/queue?architect=ann arch", headers=INFRADEV))["total"] >= 0
    assert "006D" not in [i["opportunity_id"] for i in ok(client.get("/api/forecast/queue?architect=ann arch", headers=INFRADEV))["items"]]
