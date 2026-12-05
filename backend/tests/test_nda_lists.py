"""
InfraDev NDA in the user-facing data LISTS (product decision D4), the admin-only tools, and the small rules that came with them.

Who is who (admin-key auth mode, as in test_nda_write_guards.py):
  INFRADEV    = admin key, all personas: sees InfraDev NDA
  FORECASTING = admin key + "view as forecasting": an admin who does NOT see InfraDev NDA
  SALES / {}  = no key at all: not an admin, does not see InfraDev NDA

What these tests pin down:
  * /api/city-pairs/*, /api/outages, /api/solution-notes, /api/note-categories, /api/rules, /api/health, /api/kml/paths and the
    admin KML tools leave out every trace of a confidential cable, its segments and its landings for a viewer without InfraDev NDA
    (the real ids, names and code name appear nowhere in the response text), and show them to InfraDev NDA.
  * /api/health/checks and the KML tools (everything under /api/kml except the two geometry reads the map draws from) are admin only.
  * Writes that follow a filtered list keep what the caller was never shown (a replace does not delete it).
  * Capacity create: an unknown segment id answers exactly like a hidden one (404), so the status is no existence oracle.
  * Making an existing cable confidential is refused (422) while a segment of it still carries rights, on PUT, bulk validate/import and
    the Cable Wizard's review check.

Run with:  pytest backend/tests/test_nda_lists.py -v
"""
import csv
import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app import data_loader
from app.kml import store
from app.models import SegmentCapacity
from tests.test_cable_wizard import W
from tests.test_forecast_cables import NDA_SEGMENT, NDA_SYSTEM, _make_nda_cable
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401

NDA_NODE = "NDAL1"
NDA_CITY = "Secret Landing"                  # a city is named after its landing station (city_pair_finder.get_cities)
PUBLIC_NODE = "HKCC"                        # an ordinary landing the confidential rule / notes sit next to
#: Everything that would give the cable away. None of it may appear in a list answered to a viewer without InfraDev NDA.
SECRETS = ("PROJKESTREL", "NDAL1", "Kestrel", "Secret Landing", "Real Secret Name", "Kestrelport", "KES-FAULT", "KES-PLAN")

NOT_NDA = {"forecasting admin": FORECASTING, "sales": SALES_A, "anonymous": {}}

KML = ('<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><name>p</name><LineString>'
       '<coordinates>103.9,1.3 106,5 110,15 114.2,22.3</coordinates></LineString></Placemark></kml>')


@pytest.fixture
def nda_lists(client, monkeypatch):  # noqa: F811
    """A confidential cable (system + target segment), a confidential landing in its own city, and an outage, a planned event, notes,
    rules, capacity and a KML on them — next to ordinary records of the same kinds."""
    monkeypatch.setattr(store, "KML_BLOB_DIR", client.data_dir / "kml")
    monkeypatch.setattr(store, "KML_INDEX_PATH", client.data_dir / "kml_index.json")
    c = client
    _make_nda_cable(c)
    node = {"id": NDA_NODE, "name": "Secret Landing", "lat": 1.0, "lng": 103.0, "type": "landing_station", "country": "SG",
            "city": "Kestrelport", "confidential": True}
    assert c.post("/api/nodes", headers=INFRADEV, json=node).status_code == 201
    data_loader.upsert_capacity(SegmentCapacity(segment_id=NDA_SEGMENT, total_capacity_t=10, available_capacity_t=4))

    public_seg = next(s for s in data_loader.load_segments() if s.system_id != NDA_SYSTEM)
    for fid, seg, kind in (("KES-FAULT-1", NDA_SEGMENT, "outage"), ("PUB-FAULT-1", public_seg.id, "outage"), ("KES-PLAN-1", NDA_SEGMENT, "planned_event")):
        body = {"segment_id": seg, "fault_id": fid, "fault_date": "2026-11-01", "description": f"{fid} work", "event_type": kind}
        assert c.post("/api/outages", headers=INFRADEV, json=body).status_code == 201

    for cat, label, applies in (("kes-cat", "Kestrel landing issues", "node"), ("pub-cat", "General", "node")):
        assert c.post("/api/note-categories", headers=INFRADEV, json={"id": cat, "label": label, "applies_to": applies}).status_code == 201
    for nid, cat, text in (("n-kes-seg", "kes-cat", "Kestrel cut risk"), ("n-kes-node", "kes-cat", "Secret Landing is flooded"),
                           ("n-pub", "pub-cat", "Ordinary note")):
        body = {"id": nid, "category_id": cat, "title": text, "text": text}
        if nid == "n-kes-seg":
            body["segment_id"] = NDA_SEGMENT
        else:
            body["node_id"] = NDA_NODE if nid == "n-kes-node" else PUBLIC_NODE
        assert c.post("/api/solution-notes", headers=INFRADEV, json=body).status_code == 201

    other_sys = next(s.id for s in data_loader.load_systems() if not s.confidential)
    rules = [
        {"node_id": NDA_NODE, "no_handoff": True, "disallowed_pairs": [{"system_a": "PUBA", "system_b": "PUBB", "reason": "Secret Landing rule"}]},
        {"node_id": PUBLIC_NODE,
         "disallowed_pairs": [{"system_a": other_sys, "system_b": NDA_SYSTEM, "reason": "Kestrel clash"},
                              {"system_a": "PUBA", "system_b": "PUBB", "reason": "ordinary pair"}],
         "allowed_pairs": [{"system_a": NDA_SYSTEM, "system_b": other_sys}],
         "allowed_handoff_segments": [{"segment_id": NDA_SEGMENT}, {"segment_id": public_seg.id}]},
    ]
    for rule in rules:
        existing = next((r for r in data_loader.load_rules() if r.node_id == rule["node_id"]), None)
        if existing:
            assert c.delete(f"/api/rules/{rule['node_id']}", headers=INFRADEV).status_code == 204
        assert c.post("/api/rules", headers=INFRADEV, json=rule).status_code == 201

    up = c.post("/api/kml/upload", headers=INFRADEV, data={"segment_id": NDA_SEGMENT},
                files={"file": ("kestrel.kml", KML, "application/vnd.google-earth.kml+xml")})
    assert up.status_code == 200, up.text
    c.public_segment = public_seg.id
    c.other_system = other_sys
    return c


def _leaks(response) -> list[str]:
    assert response.status_code == 200, (response.status_code, response.text[:300])
    return [s for s in SECRETS if s.lower() in response.text.lower()]


# ── the lists, per viewer ─────────────────────────────────────────────────────

LISTS = ["/api/city-pairs/cities", "/api/outages", "/api/solution-notes", "/api/note-categories", "/api/rules", "/api/health",
         "/api/kml/paths"]


@pytest.mark.parametrize("who", list(NOT_NDA))
@pytest.mark.parametrize("path", LISTS)
def test_no_trace_of_a_confidential_cable_in_a_list_for_a_viewer_without_infradev_nda(nda_lists, path, who):
    r = nda_lists.get(path, headers=NOT_NDA[who])
    assert _leaks(r) == [], (path, who, r.text[:400])


def test_infradev_nda_sees_them_all(nda_lists):
    c, h = nda_lists, INFRADEV
    assert any(x["name"] == NDA_CITY and NDA_NODE in x["node_ids"] for x in c.get("/api/city-pairs/cities", headers=h).json())
    assert {o["fault_id"] for o in c.get("/api/outages", headers=h).json()} >= {"KES-FAULT-1", "KES-PLAN-1", "PUB-FAULT-1"}
    assert {n["id"] for n in c.get("/api/solution-notes", headers=h).json()} >= {"n-kes-seg", "n-kes-node", "n-pub"}
    assert {x["id"] for x in c.get("/api/note-categories", headers=h).json()} >= {"kes-cat", "pub-cat"}
    rules = {r["node_id"]: r for r in c.get("/api/rules", headers=h).json()}
    assert NDA_NODE in rules and len(rules[PUBLIC_NODE]["disallowed_pairs"]) == 2 and len(rules[PUBLIC_NODE]["allowed_handoff_segments"]) == 2
    assert NDA_SEGMENT in c.get("/api/kml/paths", headers=h).json()["paths"]
    assert c.get(f"/api/kml/paths/{NDA_SEGMENT}", headers=h).status_code == 200


def test_public_records_stay_in_the_lists_for_everyone(nda_lists):
    c = nda_lists
    for h in NOT_NDA.values():
        assert "PUB-FAULT-1" in {o["fault_id"] for o in c.get("/api/outages", headers=h).json()}
        assert {n["id"] for n in c.get("/api/solution-notes", headers=h).json()} == {n["id"] for n in c.get("/api/solution-notes", headers=INFRADEV).json()} - {"n-kes-seg", "n-kes-node"}
        assert {x["id"] for x in c.get("/api/note-categories", headers=h).json()} >= {"pub-cat"}
        assert c.get("/api/city-pairs/cities", headers=h).json()                       # the ordinary cities are still there
    assert {x["id"] for x in c.get("/api/note-categories", headers={}).json()} .isdisjoint({"kes-cat"})


def test_the_rules_list_drops_a_confidential_landings_rule_and_the_pairs_and_segments_that_name_a_confidential_cable(nda_lists):
    c = nda_lists
    for h in NOT_NDA.values():
        rules = {r["node_id"]: r for r in c.get("/api/rules", headers=h).json()}
        assert NDA_NODE not in rules
        rule = rules[PUBLIC_NODE]
        assert [(p["system_a"], p["system_b"]) for p in rule["disallowed_pairs"]] == [("PUBA", "PUBB")]
        assert rule["allowed_pairs"] == []
        assert [s["segment_id"] for s in rule["allowed_handoff_segments"]] == [c.public_segment]


def test_the_confidential_city_is_unknown_to_a_viewer_without_infradev_nda_in_a_city_pair_search(nda_lists):
    c = nda_lists
    cities = [x["name"] for x in c.get("/api/city-pairs/cities").json()]
    dest, other = cities[0], cities[1]
    unknown = c.post("/api/city-pairs/search", json={"origin_city": "No Such City", "destination_city": dest})
    assert unknown.status_code == 400
    for h in NOT_NDA.values():
        r = c.post("/api/city-pairs/search", headers=h, json={"origin_city": NDA_CITY, "destination_city": dest})
        assert r.status_code == 400 and r.json()["detail"].replace(NDA_CITY, "X") == unknown.json()["detail"].replace("No Such City", "X"), r.text
        assert not any(s.lower() in r.text.lower() for s in ("PROJKESTREL", "NDAL1"))
    seen = c.post("/api/city-pairs/search", headers=INFRADEV, json={"origin_city": NDA_CITY, "destination_city": dest})
    assert seen.status_code == 200 and seen.json()["origin_city"] == NDA_CITY, seen.text    # InfraDev NDA knows the city (no route: the cable is `target`)
    assert seen.json()["routes"] == []
    ordinary = c.post("/api/city-pairs/search", json={"origin_city": dest, "destination_city": other})
    assert ordinary.status_code == 200 and _leaks(ordinary) == []


def test_health_counts_only_what_the_viewer_may_see(nda_lists):
    c = nda_lists
    full, plain = c.get("/api/health", headers=INFRADEV).json(), c.get("/api/health").json()
    assert (full["systems"], full["segments"], full["nodes"]) == (plain["systems"] + 1, plain["segments"] + 1, plain["nodes"] + 1)


# ── admin only: health checks and the KML tools ───────────────────────────────

ADMIN_ONLY_GETS = ["/api/health/checks", "/api/kml/library", f"/api/kml/versions/{NDA_SEGMENT}", "/api/kml/unused-files",
                   "/api/kml/scm/cables", "/api/kml/download/anything"]


@pytest.mark.parametrize("who", ["sales", "anonymous"])
@pytest.mark.parametrize("path", ADMIN_ONLY_GETS)
def test_health_checks_and_the_kml_tools_answer_403_without_admin(nda_lists, path, who):
    r = nda_lists.get(path, headers=NOT_NDA[who])
    assert r.status_code in (401, 403), (path, r.status_code)
    assert not any(s.lower() in r.text.lower() for s in SECRETS)


def test_kml_writes_still_need_admin(nda_lists):
    c = nda_lists
    assert c.post("/api/kml/flatten", headers=SALES_A).status_code in (401, 403)
    assert c.post("/api/kml/commit-chop", headers=SALES_A, json={}).status_code in (401, 403)
    assert c.request("DELETE", "/api/kml/segments", headers=SALES_A, json={"segment_ids": ["x"]}).status_code in (401, 403)
    assert c.delete("/api/kml/unused-files", headers=SALES_A).status_code in (401, 403)


def test_an_admin_without_infradev_nda_reaches_the_tools_but_not_the_confidential_cable(nda_lists):
    c = nda_lists
    checks = c.get("/api/health/checks", headers=FORECASTING)
    assert checks.status_code == 200 and "checks" in checks.json()
    for path in ("/api/kml/library", "/api/kml/unused-files", "/api/kml/scm/cables?q=zzzz-none"):
        r = c.get(path, headers=FORECASTING)
        assert r.status_code in (200, 502, 503), (path, r.status_code, r.text[:200])         # (the two SCM answers: no network in tests)
        assert not any(s.lower() in r.text.lower() for s in SECRETS), path
    lib = c.get("/api/kml/library", headers=FORECASTING).json()
    assert NDA_SEGMENT not in {x["segment_id"] for x in lib["linked"] + lib["gaps"] + lib["orphans"]}
    assert c.get(f"/api/kml/versions/{NDA_SEGMENT}", headers=FORECASTING).json()["versions"] == []
    # a version of a hidden segment: not downloadable, not removable, not attachable
    link = next(x for x in c.get("/api/kml/library", headers=INFRADEV).json()["linked"] if x["segment_id"] == NDA_SEGMENT)["link_id"]
    assert c.get(f"/api/kml/download/{link}", headers=FORECASTING).status_code == 404
    assert c.post(f"/api/kml/activate/{link}", headers=FORECASTING).status_code == 404
    assert c.delete(f"/api/kml/link/{link}", headers=FORECASTING).status_code == 404
    gone = c.request("DELETE", "/api/kml/segments", headers=FORECASTING, json={"segment_ids": [NDA_SEGMENT]}).json()
    assert gone["versions_deleted"] == 0
    up = c.post("/api/kml/upload", headers=FORECASTING, data={"segment_id": NDA_SEGMENT}, files={"file": ("x.kml", KML, "text/xml")})
    assert up.status_code == 404
    # InfraDev NDA gets all of it
    assert c.get(f"/api/kml/download/{link}", headers=INFRADEV).status_code == 200
    assert NDA_SEGMENT in {x["segment_id"] for x in c.get("/api/kml/library", headers=INFRADEV).json()["linked"]}
    assert len(c.get(f"/api/kml/versions/{NDA_SEGMENT}", headers=INFRADEV).json()["versions"]) == 1


def test_the_kml_geometry_the_map_draws_from_stays_open_but_leaves_out_a_confidential_segment(nda_lists):
    c = nda_lists
    for h in NOT_NDA.values():
        r = c.get("/api/kml/paths", headers=h)
        assert r.status_code == 200 and NDA_SEGMENT not in r.json()["paths"] and r.json()["count"] == len(r.json()["paths"])
        hidden = c.get(f"/api/kml/paths/{NDA_SEGMENT}", headers=h)
        ghost = c.get("/api/kml/paths/NO-SUCH-SEGMENT", headers=h)
        assert hidden.status_code == ghost.status_code == 404
        assert hidden.json()["detail"].replace(NDA_SEGMENT, "X") == ghost.json()["detail"].replace("NO-SUCH-SEGMENT", "X").replace("'", "'")


# ── writes that follow a filtered list ────────────────────────────────────────

def test_replacing_the_outages_as_a_viewer_who_never_saw_the_hidden_ones_keeps_them(nda_lists):
    c = nda_lists
    mine = [o for o in c.get("/api/outages", headers=FORECASTING).json() if o["event_type"] == "outage"]
    assert "PUB-FAULT-1" in {o["fault_id"] for o in mine} and "KES-FAULT-1" not in {o["fault_id"] for o in mine}
    assert c.put("/api/outages?event_type=outage", headers=FORECASTING, json=mine).status_code == 200
    stored = {o.fault_id for o in data_loader.load_outages()}
    assert stored >= {"KES-FAULT-1", "KES-PLAN-1", "PUB-FAULT-1"}
    assert len([o for o in data_loader.load_outages() if o.event_type == "outage"]) == len(mine) + 1       # nothing else lost, nothing doubled
    # the id of a hidden record clashes like any other reference number
    clash = c.put("/api/outages?event_type=outage", headers=FORECASTING,
                  json=[{**mine[0], "fault_id": "KES-FAULT-1"}])
    assert clash.status_code == 409


def test_editing_a_rule_as_a_viewer_who_never_saw_the_hidden_pairs_keeps_them(nda_lists):
    c = nda_lists
    seen = [p for p in c.get(f"/api/rules", headers=FORECASTING).json() if p["node_id"] == PUBLIC_NODE][0]
    new = [*seen["disallowed_pairs"], {"system_a": "PUBC", "system_b": "PUBD", "reason": "new"}]
    r = c.put(f"/api/rules/{PUBLIC_NODE}", headers=FORECASTING, json={"disallowed_pairs": new})
    assert r.status_code == 200 and _leaks(r) == []
    stored = next(x for x in data_loader.load_rules() if x.node_id == PUBLIC_NODE)
    assert {(p.system_a, p.system_b) for p in stored.disallowed_pairs} == {("PUBA", "PUBB"), ("PUBC", "PUBD"), (c.other_system, NDA_SYSTEM)}
    assert [p.system_b for p in stored.allowed_pairs] == [c.other_system]                  # untouched list, hidden pair still there
    # a rule on a confidential landing does not exist for them
    assert c.put(f"/api/rules/{NDA_NODE}", headers=FORECASTING, json={"no_handoff": False}).status_code == 404
    assert c.delete(f"/api/rules/{NDA_NODE}", headers=FORECASTING).status_code == 404
    assert any(x.node_id == NDA_NODE for x in data_loader.load_rules())
    assert c.put(f"/api/rules/{NDA_NODE}", headers=INFRADEV, json={"no_handoff": False}).status_code == 200


# ── the capacity existence oracle ─────────────────────────────────────────────

def test_capacity_create_for_an_unknown_segment_answers_like_a_hidden_one(nda_lists):
    c = nda_lists
    before = [x.model_dump() for x in data_loader.load_capacity()]
    body = {"total_capacity_t": 9, "available_capacity_t": 3}
    hidden = c.post("/api/capacity", headers=FORECASTING, json={"segment_id": NDA_SEGMENT, **body})
    ghost = c.post("/api/capacity", headers=FORECASTING, json={"segment_id": "NO-SUCH-SEG", **body})
    assert hidden.status_code == ghost.status_code == 404
    assert hidden.json()["detail"].replace(NDA_SEGMENT, "X") == ghost.json()["detail"].replace("NO-SUCH-SEG", "X")
    # InfraDev NDA, who can see the segment, is not told "created" for an id that is not a segment either
    assert c.post("/api/capacity", headers=INFRADEV, json={"segment_id": "NO-SUCH-SEG", **body}).status_code == 404
    assert [x.model_dump() for x in data_loader.load_capacity()] == before
    # a real segment without a row still creates
    free = next(x.segment_id for x in data_loader.load_capacity() if x.segment_id != NDA_SEGMENT)
    assert c.delete(f"/api/capacity/{free}", headers=FORECASTING).status_code == 204
    assert c.post("/api/capacity", headers=FORECASTING, json={"segment_id": free, **body}).status_code == 201


# ── making an existing cable confidential needs `target` segments first ───────

@pytest.fixture
def rights_cable(client):  # noqa: F811
    """An ordinary cable with one owned and one target segment."""
    c = client
    assert c.post("/api/systems", headers=INFRADEV, json={"id": "RIGHTSCO", "name": "Rights Co", "description": "d"}).status_code == 201
    for sid, own in (("RIGHTSCO-1", "owned"), ("RIGHTSCO-2", "iru"), ("RIGHTSCO-3", "target")):
        r = c.post("/api/segments", headers=INFRADEV, json={
            "id": sid, "name": sid, "system_id": "RIGHTSCO", "start_node_id": "KTLS", "end_node_id": "HKCC", "type": "wet", "length_km": 100,
            "reliability": 0.99, "cost_weight": 1, "ownership": own})
        assert r.status_code == 201, r.text
    return c


def _system_row(c, sid):
    return next(s for s in data_loader.load_systems() if s.id == sid)


def test_put_refuses_to_make_a_cable_confidential_while_segments_carry_rights(rights_cable):
    c = rights_cable
    r = c.put("/api/systems/RIGHTSCO", headers=INFRADEV, json={"confidential": True, "code_name": "Project X"})
    assert r.status_code == 422, r.text
    msg = r.json()["detail"]
    assert msg.startswith("2 segment(s) of RIGHTSCO still carry rights (RIGHTSCO-1, RIGHTSCO-2): set them to no rights held (target) first")
    assert not _system_row(c, "RIGHTSCO").confidential                                      # refused, nothing changed
    for sid in ("RIGHTSCO-1", "RIGHTSCO-2"):
        assert c.put(f"/api/segments/{sid}", headers=INFRADEV, json={"ownership": "target"}).status_code == 200
    ok = c.put("/api/systems/RIGHTSCO", headers=INFRADEV, json={"confidential": True, "code_name": "Project X"})
    assert ok.status_code == 200 and ok.json()["confidential"] is True
    # an edit that does not flip it is not blocked, and neither is making a cable with no segments confidential
    assert c.put("/api/systems/RIGHTSCO", headers=INFRADEV, json={"description": "later"}).status_code == 200
    assert c.post("/api/systems", headers=INFRADEV, json={"id": "EMPTYCO", "name": "E", "description": "d"}).status_code == 201
    assert c.put("/api/systems/EMPTYCO", headers=INFRADEV, json={"confidential": True, "code_name": "Project Y"}).status_code == 200


def _upload_systems(client, action, rows):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=list(rows[0]), extrasaction="ignore")
    w.writeheader()
    w.writerows(rows)
    return client.post(f"/api/bulk/{action}/systems", headers=INFRADEV, files={"file": ("systems.csv", buf.getvalue(), "text/csv")})


def test_bulk_systems_validate_and_import_refuse_to_make_a_cable_confidential_while_segments_carry_rights(rights_cable):
    c = rights_cable
    rows = list(csv.DictReader(io.StringIO(c.get("/api/bulk/export/systems", headers=INFRADEV).text)))
    row = next(r for r in rows if r["id"] == "RIGHTSCO")
    bad = [{**row, "confidential": "true", "code_name": "Project X"}]
    v = _upload_systems(c, "validate", bad)
    assert v.status_code == 200, v.text
    errs = [e for e in v.json()["validation_errors"] if e["field"] == "confidential"]
    assert len(errs) == 1 and errs[0]["id"] == "RIGHTSCO" and "2 segment(s) of RIGHTSCO still carry rights" in errs[0]["message"], v.text
    imp = _upload_systems(c, "import", bad)
    assert imp.status_code == 200 and imp.json()["status"] == "partial"
    assert imp.json()["applied"]["failed"] == 1 and imp.json()["applied"]["modified"] == 0 and "still carry rights" in imp.json()["row_errors"][0]["error"]
    assert not _system_row(c, "RIGHTSCO").confidential
    for sid in ("RIGHTSCO-1", "RIGHTSCO-2"):
        assert c.put(f"/api/segments/{sid}", headers=INFRADEV, json={"ownership": "target"}).status_code == 200
    assert [e for e in _upload_systems(c, "validate", bad).json()["validation_errors"] if e["field"] == "confidential"] == []
    assert _upload_systems(c, "import", bad).json()["applied"]["modified"] == 1
    assert _system_row(c, "RIGHTSCO").confidential
    # an already-confidential cable round-trips (an unrelated edit is not blocked)
    assert c.put("/api/segments/RIGHTSCO-3", headers=INFRADEV, json={"verification_status": "verified"}).status_code == 200


def test_the_cable_wizard_review_check_blocks_making_an_existing_cable_confidential_while_segments_carry_rights(rights_cable):
    c = rights_cable
    r = c.get(f"{W}/from-system/RIGHTSCO", headers=INFRADEV)
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["mode"] == "review"
    doc["system"]["cable_type"] = "nda"
    doc["system"]["default_ownership"] = "target"
    doc["system"]["code_name"] = "Project X"
    checked = c.post(f"{W}/check", headers=INFRADEV, json=doc).json()
    hits = [e for e in checked["errors"] if e["field"] == "cable_type" and "still carry rights" in e["message"]]
    assert len(hits) == 1 and "RIGHTSCO-1" in hits[0]["message"] and "RIGHTSCO-2" in hits[0]["message"] and "RIGHTSCO-3" not in hits[0]["message"], checked
    assert "2 segment(s) of RIGHTSCO still carry rights" in hits[0]["message"]
    for sid in ("RIGHTSCO-1", "RIGHTSCO-2"):
        assert c.put(f"/api/segments/{sid}", headers=INFRADEV, json={"ownership": "target"}).status_code == 200
    after = c.post(f"{W}/check", headers=INFRADEV, json=doc).json()
    assert not [e for e in after["errors"] if "still carry rights" in e["message"]]
    # a review that does not turn the cable into an NDA cable is untouched
    plain = c.get(f"{W}/from-system/RIGHTSCO", headers=INFRADEV).json()
    assert not [e for e in c.post(f"{W}/check", headers=INFRADEV, json=plain).json()["errors"] if "still carry rights" in e["message"]]
