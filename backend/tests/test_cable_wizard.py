"""
Cable Wizard (spec: "Cable Wizard (new cable from scratch, and Cable Review)") — the pure logic (app/cable_wizard.py) and the API
(/api/cable-wizard/*), run against a throwaway copy of the JSON data in admin-key mode:

  INFRADEV    = admin key, all personas (sees InfraDev NDA cables)
  FORECASTING = admin key + "view as forecasting" (an editor of reference data who does NOT see NDA cables)

Run with:  pytest backend/tests/test_cable_wizard.py -v
"""
import copy
import json
import sys
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app import cable_wizard as wiz
from app import data_loader
from app.models import CableSegment, CableSystem, Node
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, client  # noqa: F401

W = "/api/cable-wizard"


# ── documents ─────────────────────────────────────────────────────────────────

def _node(ref, **kw):
    base = dict(ref=ref, existing=False, id=ref, name=f"{ref} landing", type="landing_station", country="SG", city="Singapore",
                lat=1.3, lng=103.9, owner="Telstra", on_net="on_net", confidential=False, description=None)
    return {**base, **kw}


def _seg(sid, start, end, **kw):
    base = dict(id=sid, name=sid, start=start, end=end, type="wet", ownership=None, length_km=1000.0, latency=5.0, cost_weight=1.0,
                reliability=0.9999, waypoints=None, rfs_status="in_service", rfs_quarter=None, eol_status="active", eol_quarter=None,
                design_capacity_per_fp_t=None, estimated=False)
    return {**base, **kw}


def _system(**kw):
    base = dict(id="WZTEST", name="Wizard Test Cable", code_name=None, description="a test cable", cable_type="contracted",
                default_ownership="owned", rfs_status="in_service", rfs_quarter=None, eol_status="active", eol_quarter=None,
                fiber_pair_count=8, design_capacity_per_fp_t=20.0, consortium_owners=[], margin=None)
    return {**base, **kw}


def _doc(**kw):
    """A good new cable: existing KTLS (Singapore) - new branching unit WZBU - new landing WZHK near Hong Kong."""
    doc = dict(
        mode="new", system=_system(),
        nodes=[_node("KTLS", existing=True, id="KTLS", name="SingTel Katong Exchange", owner="Singtel", on_net="off_net", lat=1.30256, lng=103.8974),
               _node("tmp-bu", id="WZBU", name="WZ branching unit", type="branching_unit", country="SG", city=None, lat=10.0, lng=108.0),
               _node("tmp-hk", id="WZHK", name="WZ Hong Kong landing", country="HK", city="Hong Kong", lat=22.25, lng=114.25)],
        segments=[_seg("WZTEST-1", "KTLS", "tmp-bu", length_km=1300.0), _seg("WZTEST-2", "tmp-bu", "tmp-hk", length_km=1500.0)],
        verify=False)
    doc.update(kw)
    return doc


INFRA = NS(user="ivy", sees_nda=True)
PLAIN = NS(user="fred", sees_nda=False)


def _check(doc, viewer=INFRA, ref=None):
    return wiz.check(wiz.WizardDoc.model_validate(doc), viewer, ref)


def _msgs(issues):
    return [i.message for i in issues]


def _has(issues, text=None, **fields):
    for i in issues:
        if text and text.lower() not in i.message.lower():
            continue
        if all(getattr(i, k) == v for k, v in fields.items()):
            return True
    return False


@pytest.fixture
def ref(client):  # noqa: F811 — the client fixture points the loaders at a temp copy of the data
    return wiz.Reference.load()


# ── estimate ──────────────────────────────────────────────────────────────────

def test_estimate_wet_and_terrestrial_use_the_specified_factors():
    from app.forecast.logic import haversine_km
    direct = haversine_km(1.3, 103.9, 22.25, 114.25)
    wet = wiz.estimate(1.3, 103.9, 22.25, 114.25, "wet")
    ter = wiz.estimate(1.3, 103.9, 22.25, 114.25, "terrestrial")
    assert wet["length_km"] == pytest.approx(direct * 1.2, abs=0.06) and ter["length_km"] == pytest.approx(direct * 1.3, abs=0.06)
    assert wet["latency"] == pytest.approx(wet["length_km"] * 0.005, abs=0.001)
    assert (wet["cost_weight"], wet["reliability"], ter["reliability"]) == (1.0, 0.9999, 0.999)
    assert wiz.estimate(0, 0, 0, 0)["length_km"] == 0


def test_estimate_endpoint(client):
    r = client.post(f"{W}/estimate", headers=INFRADEV, json={"start": {"lat": 0, "lng": 0}, "end": {"lat": 0, "lng": 1}, "type": "terrestrial"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["length_km"] == pytest.approx(111.2 * 1.3, abs=0.2) and out["reliability"] == 0.999 and out["cost_weight"] == 1.0
    assert out["latency"] == pytest.approx(out["length_km"] * 0.005, abs=0.001)
    assert client.post(f"{W}/estimate", headers=INFRADEV, json={"start": {"lat": 0, "lng": 0}, "end": {"lat": 0, "lng": 1}, "type": "air"}).status_code == 422


# ── check: errors ─────────────────────────────────────────────────────────────

def test_a_good_new_cable_has_no_errors(ref):
    r = _check(_doc(), ref=ref)
    assert r.errors == [], _msgs(r.errors)


def test_missing_cable_fields_are_errors(ref):
    r = _check(_doc(system=_system(id="", name="")), ref=ref)
    assert _has(r.errors, "needs an id", step="cable", field="id") and _has(r.errors, "needs a name", step="cable", field="name")
    r = _check(_doc(system=_system(cable_type="nda", default_ownership="target", code_name="")), ref=ref)
    assert _has(r.errors, "code name", field="code_name")


def test_ids_are_normalised_before_the_clash_test(ref):
    existing = next(iter(ref.systems))
    r = _check(_doc(system=_system(id=existing.lower())), ref=ref)                  # a lower-case spelling of an existing id
    assert _has(r.errors, "already exists", step="cable", field="id")
    first_seg = next(iter(ref.segments))
    r = _check(_doc(segments=[_seg(first_seg.lower(), "KTLS", "tmp-bu"), _seg("WZTEST-2", "tmp-bu", "tmp-hk")]), ref=ref)
    assert _has(r.errors, "already exists", step="segments", field="id")
    r = _check(_doc(system=_system(id="bad id!")), ref=ref)
    assert _has(r.errors, "invalid characters", step="cable")


def test_duplicate_ids_inside_the_document(ref):
    r = _check(_doc(segments=[_seg("A1", "KTLS", "tmp-bu"), _seg("a1", "tmp-bu", "tmp-hk")]), ref=ref)
    assert _has(r.errors, "used twice", step="segments")
    doc = _doc()
    doc["nodes"].append(_node("tmp-dup", id="wzhk", name="again", country="HK"))
    assert _has(_check(doc, ref=ref).errors, "listed twice", step="landings")


def test_new_landing_clashing_with_an_existing_node_is_an_error(ref):
    doc = _doc()
    doc["nodes"][2]["id"] = "hkcc"
    assert _has(_check(doc, ref=ref).errors, "already exists", step="landings")


def test_segment_endpoints_must_exist_and_differ(ref):
    r = _check(_doc(segments=[_seg("S1", "KTLS", "nowhere"), _seg("S2", "tmp-bu", "tmp-bu"), _seg("S3", "", "tmp-hk")]), ref=ref)
    assert _has(r.errors, "unknown end landing 'nowhere'", step="segments", field="end", ref="S1")
    assert _has(r.errors, "same landing", ref="S2")
    assert _has(r.errors, "no start landing", ref="S3")


def test_a_segment_may_reference_an_existing_node_that_is_not_listed(ref):
    r = _check(_doc(segments=[_seg("S1", "KTLS", "HKCC")], nodes=[]), ref=ref)
    assert r.errors == [], _msgs(r.errors)


def test_a_cable_with_no_segments_is_an_error(ref):
    assert _has(_check(_doc(segments=[]), ref=ref).errors, "at least one segment", step="segments")


def test_the_segments_must_form_one_connected_chain(ref):
    doc = _doc()
    doc["nodes"] += [_node("tmp-a", id="WZA", name="A"), _node("tmp-b", id="WZB", name="B", lat=2.0, lng=104.0)]
    doc["segments"].append(_seg("WZTEST-3", "tmp-a", "tmp-b", length_km=150.0))
    r = _check(doc, ref=ref)
    assert _has(r.errors, "connected", step="segments"), _msgs(r.errors)
    doc["segments"].append(_seg("WZTEST-4", "tmp-bu", "tmp-a", length_km=1300.0))
    assert not _has(_check(doc, ref=ref).errors, "connected")


def test_quarter_rules_are_reported_as_issues(ref):
    r = _check(_doc(system=_system(rfs_status="planned", rfs_quarter=None, eol_status="eol", eol_quarter="2031-Q9")), ref=ref)
    assert _has(r.errors, "rfs_quarter is required", field="rfs_quarter") and _has(r.errors, "must look like", field="eol_quarter")
    r = _check(_doc(system=_system(rfs_status="in_service", rfs_quarter="2027-Q1")), ref=ref)
    assert _has(r.errors, "must be empty", field="rfs_quarter")
    doc = _doc()
    doc["segments"][0].update(rfs_status="planned", rfs_quarter=None)
    assert _has(_check(doc, ref=ref).errors, "rfs_quarter is required", step="segments", ref="WZTEST-1")
    doc["segments"][0].update(rfs_quarter="2028-Q2")
    assert not _has(_check(doc, ref=ref).errors, "rfs_quarter")


def test_cable_type_and_default_ownership_must_agree(ref):
    assert _has(_check(_doc(system=_system(cable_type="contracted", default_ownership="leasable")), ref=ref).errors, "default ownership")
    assert _has(_check(_doc(system=_system(cable_type="contracted", default_ownership=None)), ref=ref).errors, "Pick which contracted right")
    assert _has(_check(_doc(system=_system(cable_type="leasable", default_ownership="owned")), ref=ref).errors, "default ownership")
    assert _check(_doc(system=_system(cable_type="leasable", default_ownership=None)), ref=ref).errors == []          # leasable ⇒ leasable
    assert _check(_doc(system=_system(cable_type="prospective", default_ownership="target")), ref=ref).errors == []
    assert _has(_check(_doc(system=_system(cable_type="prospective", default_ownership="iru")), ref=ref).errors, "default ownership")
    for own in ("owned", "iru", "consortium", "integrated_lit_lease", "offnet_resell"):
        assert not _has(_check(_doc(system=_system(default_ownership=own)), ref=ref).errors, "default ownership")


def test_numbers_that_the_models_would_reject_are_errors(ref):
    doc = _doc()
    doc["segments"][0].update(length_km=0, reliability=1.5, cost_weight=-1, waypoints=[[95, 0]])
    r = _check(doc, ref=ref)
    for field in ("length_km", "reliability", "cost_weight", "waypoints"):
        assert _has(r.errors, step="segments", field=field, ref="WZTEST-1"), field
    doc = _doc()
    doc["nodes"][2].update(lat=None)
    assert _has(_check(doc, ref=ref).errors, "coordinates", step="landings")


def test_an_nda_cable_needs_infradev_nda(ref):
    doc = _doc(system=_system(cable_type="nda", default_ownership="target", code_name="Project Kestrel"))
    assert _check(doc, INFRA, ref).errors == []
    r = _check(doc, PLAIN, ref)
    assert _has(r.errors, "InfraDev NDA", field="cable_type")
    doc2 = _doc()
    doc2["nodes"][2]["confidential"] = True                                                # a confidential landing is the same
    assert _has(_check(doc2, PLAIN, ref).errors, "InfraDev NDA")


# ── check: warnings ───────────────────────────────────────────────────────────

def test_estimated_lengths_warn(ref):
    doc = _doc()
    doc["segments"][0]["estimated"] = True
    assert _has(_check(doc, ref=ref).warnings, "estimated length", step="segments", ref="WZTEST-1")


def test_missing_design_capacity_and_fibre_pairs_warn(ref):
    r = _check(_doc(system=_system(fiber_pair_count=None, design_capacity_per_fp_t=None)), ref=ref)
    assert _has(r.warnings, "fibre pair count", field="fiber_pair_count") and _has(r.warnings, "design capacity", field="design_capacity_per_fp_t")
    doc = _doc(system=_system(design_capacity_per_fp_t=None))
    doc["segments"][0]["design_capacity_per_fp_t"] = 12.0                                 # one segment states it: enough
    assert not _has(_check(doc, ref=ref).warnings, "design capacity")


def test_a_landing_that_is_not_ours_on_a_contracted_cable_warns(ref):
    r = _check(_doc(), ref=ref)                                                           # KTLS is Singtel's: flagged off-net, so not ours (ours = the node's on_net flag, not an owner list)
    assert _has(r.warnings, "not ours", step="landings", ref="KTLS")
    assert not _has(r.warnings, "not ours", ref="tmp-hk")
    leasable = _check(_doc(system=_system(cable_type="leasable", default_ownership=None)), ref=ref)
    assert not _has(leasable.warnings, "not ours")                                        # only a contracted cable relies on partners' landings


def test_an_nda_cable_with_a_visible_landing_warns(ref):
    doc = _doc(system=_system(cable_type="nda", default_ownership="target", code_name="Project Kestrel"))
    r = _check(doc, INFRA, ref)
    assert _has(r.warnings, "visible to everyone", step="landings", ref="tmp-hk")
    doc["nodes"][2]["confidential"] = True
    assert not _has(_check(doc, INFRA, ref).warnings, "visible to everyone", ref="tmp-hk")


def test_no_landing_in_a_country_we_have_nothing_in_warns(ref):
    doc = _doc()
    doc["nodes"] = [_node("tmp-a", id="WZA", name="A", country="ZZ", lat=-60, lng=0), _node("tmp-b", id="WZB", name="B", country="ZZ", lat=-61, lng=1)]
    doc["segments"] = [_seg("WZTEST-1", "tmp-a", "tmp-b", length_km=150.0)]
    assert _has(_check(doc, ref=ref).warnings, "country where we have a site", step="landings")
    assert not _has(_check(_doc(), ref=ref).warnings, "country where we have a site")


def test_a_new_landing_that_looks_like_an_existing_one_warns(ref):
    doc = _doc()
    doc["nodes"][2].update(id="WZHK2", name="Chung Hom Kok Cable Station", lat=22.21, lng=114.2)
    assert _has(_check(doc, ref=ref).warnings, "HKCC", step="landings")


# ── publish: build + commit (no HTTP) ─────────────────────────────────────────

def test_build_resolves_ownership_and_marks_verification(ref):
    doc = _doc()
    doc["segments"][1]["ownership"] = "iru"
    built = wiz.build(wiz.WizardDoc.model_validate(doc), INFRA, ref, today="2026-12-05")
    assert [n.id for n in built.new_nodes] == ["WZBU", "WZHK"] and built.updated_nodes == []
    assert built.system.id == "WZTEST" and not built.system.confidential
    assert [(s.id, s.ownership.value, s.start_node_id, s.end_node_id, s.verification_status.value) for s in built.new_segments] == [
        ("WZTEST-1", "owned", "KTLS", "WZBU", "draft"), ("WZTEST-2", "iru", "WZBU", "WZHK", "draft")]
    verified = wiz.build(wiz.WizardDoc.model_validate({**doc, "verify": True}), INFRA, ref, today="2026-12-05")
    assert all(s.verification_status.value == "verified" and s.last_verified_date == "2026-12-05" for s in verified.new_segments)
    assert all(n.verification_status.value == "verified" for n in verified.new_nodes)


def test_commit_restores_the_snapshot_when_a_later_write_fails(client, ref, monkeypatch):
    before = _snapshot(client)
    built = wiz.build(wiz.WizardDoc.model_validate(_doc()), INFRA, ref)

    real, calls = data_loader.save_segments, []

    def boom(items):
        calls.append(1)
        if len(calls) == 1:                                     # the publish's write fails; the rollback's goes through
            raise RuntimeError("disk full")
        real(items)

    monkeypatch.setattr(wiz, "save_segments", boom)
    with pytest.raises(RuntimeError):
        wiz.commit(built)
    assert _snapshot(client) == before
    assert not any(n.id == "WZBU" for n in data_loader.load_nodes()) and not any(s.id == "WZTEST" for s in data_loader.load_systems())


# ── API: drafts ───────────────────────────────────────────────────────────────

def _save(client, doc, headers=INFRADEV, step="cable"):
    return client.post(f"{W}/drafts", headers=headers, json={"doc": doc, "step": step})


def test_check_endpoint_never_writes_and_returns_the_issue_shape(client):
    before = (client.data_dir / "systems.json").read_text()
    r = client.post(f"{W}/check", headers=INFRADEV, json=_doc(system=_system(id="", name="")))
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"errors", "warnings"} and set(body["errors"][0]) == {"step", "field", "ref", "message"}
    assert (client.data_dir / "systems.json").read_text() == before


def test_draft_crud(client):
    r = _save(client, _doc(), step="landings")
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["id"].startswith("cwd-") and len(d["id"]) == 12
    assert d["title"] == "Wizard Test Cable" and d["mode"] == "new" and d["cable_type"] == "contracted" and d["system_id"] == "WZTEST"
    assert d["author"] == "ivy infradev" and d["step"] == "landings" and d["errors"] == 0 and d["warnings"] >= 1 and d["updated_at"]
    assert d["doc"]["system"]["name"] == "Wizard Test Cable" and len(d["doc"]["segments"]) == 2
    listed = client.get(f"{W}/drafts", headers=INFRADEV).json()
    assert [x["id"] for x in listed] == [d["id"]] and "doc" not in listed[0]
    # update: the doc is replaced, the step moves, the author stays; counts are re-checked
    edited = _doc(system=_system(name="Renamed"))
    edited["segments"] = []
    u = client.put(f"{W}/drafts/{d['id']}", headers=FORECASTING, json={"doc": edited, "step": "segments"})
    assert u.status_code == 200, u.text
    u = u.json()
    assert u["title"] == "Renamed" and u["step"] == "segments" and u["author"] == "ivy infradev" and u["errors"] >= 1
    assert client.get(f"{W}/drafts/{d['id']}", headers=INFRADEV).json()["doc"]["segments"] == []
    assert client.delete(f"{W}/drafts/{d['id']}", headers=INFRADEV).status_code == 204
    assert client.get(f"{W}/drafts/{d['id']}", headers=INFRADEV).status_code == 404
    assert client.get(f"{W}/drafts", headers=INFRADEV).json() == []
    assert client.delete(f"{W}/drafts/cwd-nothere", headers=INFRADEV).status_code == 404


def test_the_draft_title_falls_back_to_code_name_then_id(client):
    d = _save(client, _doc(system=_system(name="", code_name="Kestrel", cable_type="nda", default_ownership="target"))).json()
    assert d["title"] == "Kestrel"
    d = _save(client, _doc(system=_system(name="", code_name=None))).json()
    assert d["title"] == "WZTEST"


def test_drafts_are_not_in_the_network(client):
    assert _save(client, _doc()).status_code == 201
    assert "WZTEST" not in {s["id"] for s in client.get("/api/systems", headers=INFRADEV).json()}
    assert "WZBU" not in {n["id"] for n in client.get("/api/nodes", headers=INFRADEV).json()}


def test_an_nda_draft_is_invisible_to_everyone_without_infradev_nda(client):
    nda_doc = _doc(system=_system(id="WZNDA", cable_type="nda", default_ownership="target", code_name="Project Kestrel"))
    assert _save(client, nda_doc, FORECASTING).status_code == 403                    # cannot even save one
    d = _save(client, nda_doc, INFRADEV)
    assert d.status_code == 201, d.text
    did = d.json()["id"]
    public = _save(client, _doc(), INFRADEV).json()["id"]
    assert {x["id"] for x in client.get(f"{W}/drafts", headers=INFRADEV).json()} == {did, public}
    assert {x["id"] for x in client.get(f"{W}/drafts", headers=FORECASTING).json()} == {public}
    for call in (lambda: client.get(f"{W}/drafts/{did}", headers=FORECASTING),
                 lambda: client.put(f"{W}/drafts/{did}", headers=FORECASTING, json={"doc": _doc()}),
                 lambda: client.delete(f"{W}/drafts/{did}", headers=FORECASTING),
                 lambda: client.post(f"{W}/drafts/{did}/publish", headers=FORECASTING)):
        assert call().status_code == 404
    # nor can a public draft be turned into an NDA one by someone without it
    assert client.put(f"{W}/drafts/{public}", headers=FORECASTING, json={"doc": nda_doc}).status_code == 403
    # a confidential landing makes the draft an NDA draft
    conf = _doc()
    conf["nodes"][2]["confidential"] = True
    assert _save(client, conf, FORECASTING).status_code == 403
    cid = _save(client, conf, INFRADEV).json()["id"]
    assert cid not in {x["id"] for x in client.get(f"{W}/drafts", headers=FORECASTING).json()}


# ── API: publish ──────────────────────────────────────────────────────────────

def _snapshot(client):
    """The three tables as the models see them (a rollback re-saves through the models, so compare meaning, not bytes)."""
    from app.models import CableSegment, CableSystem, Node
    return {t: [cls(**x).model_dump() for x in json.loads((client.data_dir / f"{t}.json").read_text())]
            for t, cls in (("nodes", Node), ("systems", CableSystem), ("segments", CableSegment))}


def test_publish_a_new_public_cable_end_to_end(client):
    did = _save(client, _doc()).json()["id"]
    r = client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["system"]["id"] == "WZTEST" and out["system"]["confidential"] is False and out["system"]["fiber_pair_count"] == 8
    assert out["created_nodes"] == ["WZBU", "WZHK"] and out["updated_nodes"] == []
    assert out["created_segments"] == ["WZTEST-1", "WZTEST-2"] and out["updated_segments"] == [] and isinstance(out["warnings"], list)
    # the network now has it, and the draft is gone
    nodes = {n["id"]: n for n in client.get("/api/nodes", headers=FORECASTING).json()}
    assert nodes["WZHK"]["country"] == "HK" and nodes["WZHK"]["verification_status"] == "draft"
    segs = {s["id"]: s for s in client.get("/api/segments", headers=FORECASTING).json()}
    assert segs["WZTEST-1"]["system_id"] == "WZTEST" and segs["WZTEST-1"]["ownership"] == "owned" and segs["WZTEST-1"]["start_node_id"] == "KTLS"
    assert "WZTEST" in {s["id"] for s in client.get("/api/systems", headers=FORECASTING).json()}
    assert client.get(f"{W}/drafts", headers=INFRADEV).json() == []
    assert client.get(f"{W}/drafts/{did}", headers=INFRADEV).status_code == 404
    # route search (no restart, no cache clear) can use it straight away
    routes = client.post("/api/routes", json={"start_node_id": "KTLS", "end_node_id": "WZHK", "must_include_systems": ["WZTEST"]})
    assert routes.status_code == 200, routes.text
    found = routes.json()["routes"]
    assert found and [s["segment_id"] for s in found[0]["segments"]] == ["WZTEST-1", "WZTEST-2"]
    # and a second publish of the same cable is a clash, not a duplicate
    again = _save(client, _doc()).json()["id"]
    assert client.post(f"{W}/drafts/{again}/publish", headers=INFRADEV).status_code == 422


def test_publish_with_errors_is_a_422_and_writes_nothing(client):
    before = _snapshot(client)
    bad = _doc(system=_system(name=""))
    did = _save(client, bad).json()["id"]
    r = client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV)
    assert r.status_code == 422
    body = r.json()
    assert set(body) == {"errors", "warnings"} and any("needs a name" in e["message"] for e in body["errors"])
    assert _snapshot(client) == before
    assert client.get(f"{W}/drafts/{did}", headers=INFRADEV).status_code == 200            # the draft survives for fixing


def test_publish_with_verify_marks_everything_verified(client):
    did = _save(client, _doc(verify=True)).json()["id"]
    assert client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV).status_code == 200
    segs = {s["id"]: s for s in client.get("/api/segments", headers=INFRADEV).json()}
    nodes = {n["id"]: n for n in client.get("/api/nodes", headers=INFRADEV).json()}
    assert segs["WZTEST-1"]["verification_status"] == "verified" and segs["WZTEST-1"]["last_verified_date"]
    assert nodes["WZHK"]["verification_status"] == "verified"
    assert nodes["KTLS"]["verification_status"] != "verified"                              # an existing landing a new cable merely uses


def test_a_failed_write_during_publish_leaves_the_network_as_it_was(client, monkeypatch):
    before = _snapshot(client)
    did = _save(client, _doc()).json()["id"]

    real, calls = data_loader.save_segments, []

    def boom(items):
        calls.append(1)
        if len(calls) == 1:                                     # the publish's write fails; the rollback's goes through
            raise RuntimeError("disk full")
        real(items)

    monkeypatch.setattr(wiz, "save_segments", boom)
    r = client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV)
    assert r.status_code == 500
    assert _snapshot(client) == before
    assert client.get(f"{W}/drafts/{did}", headers=INFRADEV).status_code == 200


def test_an_nda_cable_publishes_only_with_infradev_nda_and_stays_hidden(client):
    doc = _doc(system=_system(id="WZNDA", name="Real Secret Name", cable_type="nda", default_ownership="target", code_name="Project Kestrel"))
    for n in doc["nodes"][1:]:
        n["confidential"] = True
    doc["segments"] = [_seg("WZNDA-1", "KTLS", "tmp-bu", length_km=1300.0), _seg("WZNDA-2", "tmp-bu", "tmp-hk", length_km=1500.0)]
    assert client.post(f"{W}/check", headers=FORECASTING, json=doc).json()["errors"]                  # not theirs to build
    did = _save(client, doc, INFRADEV).json()["id"]
    r = client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV)
    assert r.status_code == 200, r.text
    assert r.json()["system"]["confidential"] is True and r.json()["system"]["code_name"] == "Project Kestrel"
    ids = lambda path, h: {x["id"] for x in client.get(path, headers=h).json()}  # noqa: E731
    assert "WZNDA" in ids("/api/systems", INFRADEV) and "WZNDA-1" in ids("/api/segments", INFRADEV) and "WZHK" in ids("/api/nodes", INFRADEV)
    for h in (FORECASTING, {}):
        assert "WZNDA" not in ids("/api/systems", h)
        assert not {"WZNDA-1", "WZNDA-2"} & ids("/api/segments", h)
        assert not {"WZBU", "WZHK"} & ids("/api/nodes", h)
    assert "KTLS" in ids("/api/nodes", FORECASTING)                                                   # the shared landing was never flagged
    # and it is never routed over for anyone without NDA
    plain = client.post("/api/routes", json={"start_node_id": "KTLS", "end_node_id": "WZHK"})
    assert plain.status_code != 200 or not plain.json()["routes"]


# ── API: review ───────────────────────────────────────────────────────────────

def _real_system(client):
    """A live system with several segments."""
    segs = json.loads((client.data_dir / "segments.json").read_text())
    by = {}
    for s in segs:
        by.setdefault(s["system_id"], []).append(s)
    sid = next(k for k, v in by.items() if len(v) >= 3 and k in {x["id"] for x in json.loads((client.data_dir / "systems.json").read_text())})
    return sid, by[sid]


def test_from_system_builds_a_review_document(client):
    sid, segs = _real_system(client)
    r = client.get(f"{W}/from-system/{sid}", headers=FORECASTING)
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["mode"] == "review" and doc["system"]["id"] == sid and doc["verify"] is False
    assert {s["id"] for s in doc["segments"]} == {s["id"] for s in segs}
    ends = {x for s in segs for x in (s["start_node_id"], s["end_node_id"])}
    assert {n["id"] for n in doc["nodes"]} == ends and all(n["existing"] and n["ref"] == n["id"] for n in doc["nodes"])
    from collections import Counter
    top = Counter(s["ownership"] for s in segs).most_common(1)[0][1]
    assert Counter(s["ownership"] for s in segs)[doc["system"]["default_ownership"]] == top
    for out, live in zip(doc["segments"], segs):
        assert out["ownership"] in (None, live["ownership"]) and (out["ownership"] is None) == (live["ownership"] == doc["system"]["default_ownership"])
    assert doc["system"]["cable_type"] in ("contracted", "leasable", "prospective", "nda")
    assert client.get(f"{W}/from-system/NOSUCH", headers=INFRADEV).status_code == 404


def test_from_system_is_a_404_for_a_confidential_cable_the_viewer_may_not_see(client):
    assert client.post("/api/systems", headers=INFRADEV, json={"id": "SECRET1", "name": "x", "description": "x", "confidential": True,
                                                                "code_name": "K"}).status_code == 201
    assert client.get(f"{W}/from-system/SECRET1", headers=FORECASTING).status_code == 404
    assert client.post(f"{W}/review/SECRET1", headers=FORECASTING, json={"step": "cable"}).status_code == 404
    doc = client.get(f"{W}/from-system/SECRET1", headers=INFRADEV)
    assert doc.status_code == 200 and doc.json()["system"]["cable_type"] == "nda" and doc.json()["system"]["default_ownership"] == "target"


def test_review_round_trip_updates_the_live_cable(client):
    sid, segs = _real_system(client)
    doc = client.get(f"{W}/from-system/{sid}", headers=INFRADEV).json()
    started = client.post(f"{W}/review/{sid}", headers=INFRADEV, json={"doc": doc, "step": "review"})
    assert started.status_code == 200, started.text
    draft = started.json()
    assert draft["mode"] == "review" and draft["system_id"] == sid and draft["step"] == "review"
    again = client.post(f"{W}/review/{sid}", headers=INFRADEV, json={"doc": doc, "step": "cable"}).json()
    assert again["id"] == draft["id"]                                                                # reopened, not duplicated
    assert len(client.get(f"{W}/drafts", headers=INFRADEV).json()) == 1
    # an unchanged review has nothing to fix that blocks it
    assert draft["errors"] == 0, client.post(f"{W}/check", headers=INFRADEV, json=draft["doc"]).json()["errors"]
    # edit: rename the cable, change one segment's length, add fibre pairs, add a new segment from an existing landing to a new one
    edited = copy.deepcopy(draft["doc"])
    edited["system"].update(name="Reviewed Cable Name", fiber_pair_count=12)
    first = edited["segments"][0]
    first["length_km"] = round(first["length_km"] + 10, 1)
    anchor = edited["nodes"][0]
    edited["nodes"].append(_node("tmp-new", id="WZREV", name="Review landing", country=anchor["country"], city=None, lat=anchor["lat"] + 0.5, lng=anchor["lng"]))
    edited["segments"].append(_seg("WZREV-1", anchor["ref"], "tmp-new", type="terrestrial", length_km=60.0, reliability=0.999))
    edited["verify"] = True
    assert client.put(f"{W}/drafts/{draft['id']}", headers=INFRADEV, json={"doc": edited, "step": "review"}).status_code == 200
    r = client.post(f"{W}/drafts/{draft['id']}/publish", headers=INFRADEV)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["system"]["name"] == "Reviewed Cable Name" and out["system"]["fiber_pair_count"] == 12
    assert out["created_nodes"] == ["WZREV"] and out["created_segments"] == ["WZREV-1"]
    assert first["id"] in out["updated_segments"] and set(out["updated_segments"]) == {s["id"] for s in segs}      # verify touches them all
    live = {s["id"]: s for s in client.get("/api/segments", headers=INFRADEV).json()}
    assert live[first["id"]]["length_km"] == first["length_km"] and live[first["id"]]["verification_status"] == "verified"
    assert live[first["id"]]["last_verified_date"]
    assert live["WZREV-1"]["system_id"] == sid and live["WZREV-1"]["type"] == "terrestrial" and live["WZREV-1"]["verification_status"] == "verified"
    assert live["WZREV-1"]["ownership"] == edited["system"]["default_ownership"]
    # nothing else moved
    stored_before = {s["id"]: s for s in segs}
    for seg_id, seg in live.items():
        if seg_id in stored_before and seg_id != first["id"]:
            for k in ("length_km", "ownership", "start_node_id", "end_node_id", "system_id"):
                assert seg[k] == stored_before[seg_id][k], (seg_id, k)
    assert client.get(f"{W}/drafts", headers=INFRADEV).json() == []


def test_review_without_verify_leaves_verification_alone(client):
    sid, segs = _real_system(client)
    doc = client.get(f"{W}/from-system/{sid}", headers=INFRADEV).json()
    doc["system"]["description"] = "A new description"
    did = client.post(f"{W}/review/{sid}", headers=INFRADEV, json={"doc": doc, "step": "review"}).json()["id"]
    out = client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV).json()
    assert out["updated_segments"] == [] and out["updated_nodes"] == [] and out["system"]["description"] == "A new description"
    live = {s["id"]: s for s in client.get("/api/segments", headers=INFRADEV).json()}
    assert all(live[s["id"]]["verification_status"] == s["verification_status"] for s in segs)


def test_review_warns_about_unverified_records_and_missing_rights(client, ref):
    sid, segs = _real_system(client)
    doc = client.get(f"{W}/from-system/{sid}", headers=INFRADEV).json()
    r = wiz.check(wiz.WizardDoc.model_validate(doc), INFRA, ref)
    drafts = [w for w in r.warnings if w.step == "review" and "still 'draft'" in w.message]
    assert len(drafts) >= len(segs)
    doc["system"].update(cable_type="contracted", default_ownership="owned")
    doc["segments"][0]["ownership"] = "target"
    assert _has(wiz.check(wiz.WizardDoc.model_validate(doc), INFRA, ref).warnings, "no rights held", step="review", ref=doc["segments"][0]["id"])


def test_review_of_a_cable_that_is_not_there_is_an_error(ref):
    doc = _doc(mode="review")
    assert _has(_check(doc, ref=ref).errors, "does not exist", step="cable")


def test_a_review_segment_may_not_steal_another_cables_segment_id(client, ref):
    sid, segs = _real_system(client)
    other = next(s for s in json.loads((client.data_dir / "segments.json").read_text()) if s["system_id"] != sid)
    doc = client.get(f"{W}/from-system/{sid}", headers=INFRADEV).json()
    doc["segments"].append(_seg(other["id"], doc["nodes"][0]["ref"], doc["nodes"][1]["ref"]))
    assert _has(_check(doc, INFRA, ref).errors, "belongs to cable")


# ── guards ────────────────────────────────────────────────────────────────────

def test_wizard_writes_are_behind_the_admin_guard_and_reads_are_open(client):
    assert client.post(f"{W}/check", json=_doc()).status_code == 403
    assert client.post(f"{W}/estimate", json={"start": {"lat": 0, "lng": 0}, "end": {"lat": 0, "lng": 1}}).status_code == 403
    assert client.post(f"{W}/drafts", json={"doc": _doc()}).status_code == 403
    assert client.get(f"{W}/drafts").status_code == 200
    sid, _ = _real_system(client)
    assert client.get(f"{W}/from-system/{sid}").status_code == 200


def test_models_still_agree_with_the_wizard_defaults():
    # The wizard writes ordinary models; make sure the ones it builds round-trip through the stored shape.
    seg = CableSegment(id="X", name="x", system_id="S", start_node_id="A", end_node_id="B", type="wet", length_km=1, reliability=0.9999,
                       cost_weight=1, ownership="owned")
    assert CableSegment(**seg.model_dump()) == seg
    assert Node(id="N", name="n", lat=0, lng=0, type="landing_station", country="SG", confidential=True).confidential
    assert CableSystem(id="S", name="s", description="", confidential=True, code_name="K").code_name == "K"
