"""
InfraDev NDA write guards (security-and-nda.md gaps G2, G8, and the target-ownership rule), plus the two small route-ranking and
city-pair fixes that shipped with them.

  INFRADEV    = admin key, all personas (sees NDA)
  FORECASTING = admin key + "view as forecasting" (writes reference data, does NOT see NDA)

STATUS CODE CHOICE (the rule these tests pin down):
  * A record the viewer cannot see does not exist for them, so a write that targets it answers **404** — exactly what the GET lists
    say by leaving it out — and never confirms it exists. That covers DELETE of a confidential system or landing, and every capacity
    write (create / update / delete) on a segment of a confidential cable (the capacity row is hidden by GET).
  * **403** is for a record the viewer CAN see whose change is NDA-only. Here that is saving a route over a confidential cable into a
    project they can read (gap G8): the project is theirs, the path is not. (The pre-existing segment / system / node writes on a
    hidden record keep answering 403; they are covered in test_nda_hardening.py and test_forecast_cables.py and are not changed.)
  * Nothing changes on a refused write: every test compares the stored tables before and after.

Run with:  pytest backend/tests/test_nda_write_guards.py -v
"""
import csv
import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app import data_loader
from app.models import SegmentCapacity
from tests.test_cable_wizard import W, _check, _doc, _save, _seg, _system
from tests.test_forecast_cables import NDA_SEGMENT, NDA_SYSTEM, _make_nda_cable
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, _a_route, client  # noqa: F401

NDA_NODE = "NDAL1"


def _tables():
    return {t: [x.model_dump() for x in getattr(data_loader, f"load_{t}")()] for t in ("nodes", "systems", "segments", "capacity", "projects")}


@pytest.fixture
def nda_net(client):  # noqa: F811
    """The NDA cable (system + one `target` segment), a confidential landing, and a capacity row on the NDA segment."""
    _make_nda_cable(client)
    node = {"id": NDA_NODE, "name": "Secret Landing", "lat": 1.0, "lng": 103.0, "type": "landing_station", "country": "SG", "confidential": True}
    assert client.post("/api/nodes", headers=INFRADEV, json=node).status_code == 201
    data_loader.upsert_capacity(SegmentCapacity(segment_id=NDA_SEGMENT, total_capacity_t=10, available_capacity_t=4))
    return client


# ── DELETE a confidential system or landing ──────────────────────────────────

def test_a_viewer_without_nda_cannot_delete_a_confidential_system_or_landing_and_gets_404(nda_net):
    c = nda_net
    before = _tables()
    for path, ghost in ((f"/api/systems/{NDA_SYSTEM}", "/api/systems/NOSUCHSYS"), (f"/api/nodes/{NDA_NODE}", "/api/nodes/NOSUCHNODE")):
        r = c.delete(path, headers=FORECASTING)
        # 404, the answer GET gives by leaving the record out and the one an id that does not exist gets; a 403 would confirm it exists
        assert r.status_code == 404, (path, r.status_code, r.text)
        missing = c.delete(ghost, headers=FORECASTING)
        assert missing.status_code == 404 and missing.json()["detail"].replace(ghost.rsplit("/", 1)[1], "X") == r.json()["detail"].replace(path.rsplit("/", 1)[1], "X")
        assert c.delete(path).status_code in (401, 403)                      # no key at all: not an editor
    assert _tables() == before
    assert NDA_SYSTEM in {s["id"] for s in c.get("/api/systems", headers=INFRADEV).json()}
    assert NDA_NODE in {n["id"] for n in c.get("/api/nodes", headers=INFRADEV).json()}


def test_infradev_nda_can_still_delete_them_and_everyone_can_delete_public_records(nda_net):
    c = nda_net
    assert c.post("/api/systems", headers=FORECASTING, json={"id": "PUBSYS", "name": "Pub", "description": "p"}).status_code == 201
    assert c.post("/api/nodes", headers=FORECASTING, json={"id": "PUBN1", "name": "Pub", "lat": 1, "lng": 1, "type": "landing_station", "country": "SG"}).status_code == 201
    assert c.delete("/api/systems/PUBSYS", headers=FORECASTING).status_code == 204
    assert c.delete("/api/nodes/PUBN1", headers=FORECASTING).status_code == 204
    assert c.delete(f"/api/systems/{NDA_SYSTEM}", headers=INFRADEV).status_code == 204
    assert c.delete(f"/api/nodes/{NDA_NODE}", headers=INFRADEV).status_code == 204
    assert c.delete(f"/api/systems/{NDA_SYSTEM}", headers=INFRADEV).status_code == 404       # gone
    assert NDA_SYSTEM not in {s.id for s in data_loader.load_systems()}


# ── capacity writes ──────────────────────────────────────────────────────────

def test_capacity_writes_on_a_confidential_segment_are_404_for_a_viewer_without_nda_and_change_nothing(nda_net):
    c = nda_net
    before = _tables()
    body = {"segment_id": NDA_SEGMENT, "total_capacity_t": 99, "available_capacity_t": 99}
    for who in (FORECASTING, {}):
        r = c.post("/api/capacity", headers=who, json=body)
        assert r.status_code != 201 and (who is not FORECASTING or r.status_code == 404), r.text   # (the 409 an existing row gives would also confirm it)
        r = c.put(f"/api/capacity/{NDA_SEGMENT}", headers=who, json={"available_capacity_t": 1})
        assert r.status_code != 200 and (who is not FORECASTING or r.status_code == 404), r.text
        r = c.delete(f"/api/capacity/{NDA_SEGMENT}", headers=who)
        assert r.status_code != 204 and (who is not FORECASTING or r.status_code == 404), r.text
    # lower/mixed case does not slip past
    assert c.put(f"/api/capacity/{NDA_SEGMENT.lower()}", headers=FORECASTING, json={"available_capacity_t": 1}).status_code == 404
    # a hidden segment's row answers exactly like a segment with no row at all
    ghost = c.put("/api/capacity/NO-SUCH-SEG", headers=FORECASTING, json={"available_capacity_t": 1})
    assert ghost.status_code == 404
    assert c.put(f"/api/capacity/{NDA_SEGMENT}", headers=FORECASTING, json={"available_capacity_t": 1}).json()["detail"].replace(NDA_SEGMENT, "X") \
        == ghost.json()["detail"].replace("NO-SUCH-SEG", "X")
    assert _tables() == before


def test_infradev_nda_can_still_write_capacity_of_a_confidential_segment_and_everyone_can_write_a_public_one(nda_net):
    c = nda_net
    assert c.put(f"/api/capacity/{NDA_SEGMENT}", headers=INFRADEV, json={"available_capacity_t": 3}).json()["available_capacity_t"] == 3
    assert c.delete(f"/api/capacity/{NDA_SEGMENT}", headers=INFRADEV).status_code == 204
    r = c.post("/api/capacity", headers=INFRADEV, json={"segment_id": NDA_SEGMENT, "total_capacity_t": 8, "available_capacity_t": 2})
    assert r.status_code == 201, r.text
    public = next(x.segment_id for x in data_loader.load_capacity() if x.segment_id != NDA_SEGMENT)       # a public segment with a row
    assert c.delete(f"/api/capacity/{public}", headers=FORECASTING).status_code == 204
    assert c.post("/api/capacity", headers=FORECASTING, json={"segment_id": public, "total_capacity_t": 5, "available_capacity_t": 2}).status_code == 201
    assert c.put(f"/api/capacity/{public}", headers=FORECASTING, json={"available_capacity_t": 1}).status_code == 200
    assert c.delete(f"/api/capacity/{public}", headers=FORECASTING).status_code == 204


# ── Projects: a route over a confidential cable (G8) ─────────────────────────

def _nda_snapshot(with_system_id=True):
    seg = {"segment_id": NDA_SEGMENT, "system_id": NDA_SYSTEM if with_system_id else "", "start_node_id": "KTLS", "end_node_id": "HKCC", "type": "wet",
           "length_km": 2600, "reliability": 0.99, "cost_weight": 1}
    return {"id": "route-1", "nodes": ["KTLS", "HKCC"], "segments": [seg], "total_cost": 1, "total_length_km": 2600, "end_to_end_reliability": 0.99}


def _project(client, headers, **extra):
    r = client.post("/api/projects", headers=headers, json={"id": "P-G8", "name": "Plain project", **extra})
    assert r.status_code == 201, r.text
    return r.json()


def _circuit(snapshot, cid="c1", **kw):
    return {"circuit_id": cid, "route_snapshot": snapshot, **kw}


@pytest.mark.parametrize("with_system_id", [True, False])
def test_a_viewer_without_nda_cannot_save_a_route_over_a_confidential_cable_into_a_project(nda_net, with_system_id):
    c = nda_net
    _project(c, FORECASTING)
    c.post("/api/projects/P-G8/circuits", headers=FORECASTING, json=_circuit(_a_route(c)[1], "ok"))                # a public route is fine
    before = _tables()
    snap = _nda_snapshot(with_system_id)                                                                     # (with or without the system id)
    assert c.post("/api/projects/P-G8/circuits", headers=FORECASTING, json=_circuit(snap)).status_code == 403
    assert c.put("/api/projects/P-G8/circuits/ok", headers=FORECASTING, json=_circuit(snap, "ok")).status_code == 403
    # the protect path counts too
    assert c.post("/api/projects/P-G8/circuits", headers=FORECASTING,
                  json=_circuit(_a_route(c)[1], "pp", protect_route_snapshot=snap)).status_code == 403
    # and so does a project created with the circuit already in it
    assert c.post("/api/projects", headers=FORECASTING, json={"id": "P-NEW", "name": "x", "circuits": [_circuit(snap)]}).status_code == 403
    assert _tables() == before
    p = next(x for x in c.get("/api/projects", headers=FORECASTING).json() if x["id"] == "P-G8")
    assert [x["circuit_id"] for x in p["circuits"]] == ["ok"] and p["nda"] is False


def test_infradev_nda_can_save_such_a_route_and_the_project_then_becomes_an_nda_deal(nda_net):
    c = nda_net
    _project(c, INFRADEV)
    r = c.post("/api/projects/P-G8/circuits", headers=INFRADEV, json=_circuit(_nda_snapshot()))
    assert r.status_code == 201, r.text
    assert r.json()["nda"] is True                                      # otherwise everyone who can read the project would read the path
    assert "P-G8" not in {p["id"] for p in c.get("/api/projects", headers=FORECASTING).json()}
    # created whole, the same
    r = c.post("/api/projects", headers=INFRADEV, json={"id": "P-NEW", "name": "x", "circuits": [_circuit(_nda_snapshot())]})
    assert r.status_code == 201 and r.json()["nda"] is True
    # an ordinary route changes nothing about an ordinary project
    _project_two = c.post("/api/projects", headers=INFRADEV, json={"id": "P-PLAIN", "name": "y"}).json()
    r = c.post("/api/projects/P-PLAIN/circuits", headers=INFRADEV, json=_circuit(_a_route(c)[1]))
    assert r.status_code == 201 and r.json()["nda"] is False and _project_two["nda"] is False


# ── PUT re-runs the model validators ─────────────────────────────────────────

def test_put_on_a_segment_system_or_node_rejects_a_merged_record_the_model_would_refuse(client):  # noqa: F811
    seg = data_loader.load_segments()[0]
    system = data_loader.load_systems()[0]
    node = data_loader.load_nodes()[0]
    before = _tables()
    assert client.put(f"/api/segments/{seg.id}", headers=INFRADEV, json={"rfs_status": "planned"}).status_code == 422       # planned needs a quarter
    assert client.put(f"/api/systems/{system.id}", headers=INFRADEV, json={"eol_status": "eol"}).status_code == 422
    assert client.put(f"/api/nodes/{node.id}", headers=INFRADEV, json={"name": None}).status_code == 422                   # an explicit null name
    r = client.put(f"/api/segments/{seg.id}", headers=INFRADEV, json={"rfs_status": "planned"})
    assert "rfs_quarter" in r.json()["detail"]
    assert _tables() == before
    # a consistent change still goes through, in one request
    ok = client.put(f"/api/segments/{seg.id}", headers=INFRADEV, json={"rfs_status": "planned", "rfs_quarter": "2031-Q2"})
    assert ok.status_code == 200 and ok.json()["rfs_quarter"] == "2031-Q2"
    assert client.put(f"/api/segments/{seg.id}", headers=INFRADEV, json={"verification_status": "verified"}).status_code == 200
    assert client.put(f"/api/nodes/{node.id}", headers=INFRADEV, json={"description": "edited"}).json()["description"] == "edited"


# ── segments of a confidential cable carry ownership `target` ────────────────

def test_a_segment_of_a_confidential_cable_must_be_target_on_create_and_update(nda_net):
    c = nda_net
    seg = {"id": "KESTREL-2", "name": "Kestrel 2", "system_id": NDA_SYSTEM, "start_node_id": "HKCC", "end_node_id": "KTLS", "type": "wet",
           "length_km": 100, "reliability": 0.99, "cost_weight": 1}
    before = _tables()
    for bad in ("owned", "iru", "consortium", "integrated_lit_lease", "offnet_resell", "leasable"):
        r = c.post("/api/segments", headers=INFRADEV, json={**seg, "ownership": bad})
        assert r.status_code == 422 and "target" in r.json()["detail"] and bad in r.json()["detail"], (bad, r.text)
    assert _tables() == before                                           # refused, not rewritten to `target`
    assert c.post("/api/segments", headers=INFRADEV, json={**seg, "ownership": "target"}).status_code == 201
    # an update that would break it
    r = c.put(f"/api/segments/{NDA_SEGMENT}", headers=INFRADEV, json={"ownership": "owned"})
    assert r.status_code == 422 and "target" in r.json()["detail"]
    assert next(s for s in data_loader.load_segments() if s.id == NDA_SEGMENT).ownership == "target"
    # moving a public segment onto the cable keeps its own ownership unless that is changed too
    public = next(s for s in data_loader.load_segments() if s.system_id != NDA_SYSTEM)
    assert c.put(f"/api/segments/{public.id}", headers=INFRADEV, json={"system_id": NDA_SYSTEM}).status_code == 422
    assert next(s for s in data_loader.load_segments() if s.id == public.id).system_id == public.system_id
    assert c.put(f"/api/segments/{public.id}", headers=INFRADEV, json={"system_id": NDA_SYSTEM, "ownership": "target"}).status_code == 200
    # unrelated edits on a segment that is fine stay fine; public cables are untouched by the rule
    assert c.put(f"/api/segments/{NDA_SEGMENT}", headers=INFRADEV, json={"verification_status": "verified"}).status_code == 200
    other = next(s for s in data_loader.load_segments() if s.system_id not in (NDA_SYSTEM, public.system_id))
    assert c.put(f"/api/segments/{other.id}", headers=INFRADEV, json={"ownership": "iru"}).status_code == 200


def test_the_cable_wizard_blocks_an_nda_segment_that_is_not_target(client):  # noqa: F811
    def nda_doc(**seg_kw):
        doc = _doc(system=_system(id="WZNDA", name="Real Secret Name", cable_type="nda", default_ownership="target", code_name="Project Kestrel"))
        for n in doc["nodes"][1:]:
            n["confidential"] = True
        doc["segments"] = [_seg("WZNDA-1", "KTLS", "tmp-bu", length_km=1300.0), _seg("WZNDA-2", "tmp-bu", "tmp-hk", length_km=1500.0, **seg_kw)]
        return doc

    assert _check(nda_doc()).errors == []                                                    # all inherit `target`: fine
    result = _check(nda_doc(ownership="owned"))
    hits = [i for i in result.errors if i.step == "segments" and i.field == "ownership"]
    assert len(hits) == 1 and "WZNDA-2" in hits[0].message and "target" in hits[0].message and "owned" in hits[0].message
    assert _check(nda_doc(ownership="target")).errors == []
    # publish: a blocking error (422), nothing written
    before = _tables()
    did = _save(client, nda_doc(ownership="leasable"), INFRADEV).json()["id"]
    r = client.post(f"{W}/drafts/{did}/publish", headers=INFRADEV)
    assert r.status_code == 422, r.text
    assert _tables() == before
    # and the check endpoint says so too
    assert any(e["field"] == "ownership" for e in client.post(f"{W}/check", headers=INFRADEV, json=nda_doc(ownership="iru")).json()["errors"])


# ── bulk import refuses the same mismatch ────────────────────────────────────

def _export_rows(client, table):
    r = client.get(f"/api/bulk/export/{table}", headers=INFRADEV)
    assert r.status_code == 200, r.text
    return list(csv.DictReader(io.StringIO(r.text)))


def _upload(client, action, rows, mode="upsert"):
    cols = list(rows[0])
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
    w.writeheader()
    w.writerows(rows)
    return client.post(f"/api/bulk/{action}/segments?mode={mode}", headers=INFRADEV, files={"file": ("segments.csv", buf.getvalue(), "text/csv")})


def test_bulk_segments_validate_and_import_refuse_a_non_target_segment_on_a_confidential_cable(nda_net):
    c = nda_net
    rows = _export_rows(c, "segments")
    kestrel = next(r for r in rows if r["id"] == NDA_SEGMENT)
    assert kestrel["ownership"] == "target"
    before = _tables()
    bad = [{**kestrel, "ownership": "owned"}, {**kestrel, "id": "KESTREL-NEW", "ownership": "offnet_resell"}]
    v = _upload(c, "validate", bad)
    assert v.status_code == 200
    problems = [e for e in v.json()["validation_errors"] if e["field"] == "ownership"]
    assert {e["id"] for e in problems} == {NDA_SEGMENT, "KESTREL-NEW"} and all("target" in e["message"] for e in problems), v.text
    imp = _upload(c, "import", bad)
    assert imp.status_code == 200
    assert imp.json()["status"] == "partial" and imp.json()["applied"]["failed"] == 2 and imp.json()["applied"]["added"] == 0 and imp.json()["applied"]["modified"] == 0
    assert all("target" in e["error"] for e in imp.json()["row_errors"])
    assert _tables() == before                                                  # refused, not rewritten
    good = [{**kestrel, "id": "KESTREL-OK", "ownership": "target"}]
    assert _upload(c, "validate", good).json()["validation_errors"] == []
    assert _upload(c, "import", good).json()["applied"]["added"] == 1
    # a public cable's segment is unaffected
    pub = next(r for r in rows if r["system_id"] != NDA_SYSTEM)
    assert _upload(c, "import", [{**pub, "ownership": "iru"}]).json()["status"] == "ok"


# ── pathfinder: the ownership ranking dimension works ────────────────────────

def _pf_network(first_ownership, second_ownership):
    from app.graph import build_graph
    from app.models import CableSegment, Node

    nodes = [Node(id=i, name=i, lat=1.0, lng=103.0, type="landing_station", country="SG") for i in ("A", "B", "C")]

    def seg(sid, system, a, b, km, own):
        return CableSegment(id=sid, name=sid, system_id=system, start_node_id=a, end_node_id=b, type="wet", length_km=km, reliability=0.99,
                            cost_weight=1.0, ownership=own, latency=km / 200.0)

    # A-B direct is the SHORT way; A-C-B is the long way. Ownership of each is the parameter.
    segs = [seg("direct", "SYS-DIRECT", "A", "B", 100.0, first_ownership), seg("west", "SYS-LONG", "A", "C", 60.0, second_ownership),
            seg("east", "SYS-LONG", "C", "B", 60.0, second_ownership)]
    return build_graph(nodes, segs, include_target_cables=True), segs


def _best(optimise_for, first, second):
    from app.models import DiversityType
    from app.pathfinder import find_routes

    G, segs = _pf_network(first, second)
    resp = find_routes(G, "A", "B", [], [], [], [], [], [], DiversityType.none, {s.id: s for s in segs}, [], k=1, optimise_for=optimise_for)
    assert resp.total_found == 2 and len(resp.routes) == 1
    return [s.segment_id for s in resp.routes[0].segments]


def test_ownership_score_reads_the_enum_value_and_orders_every_tier():
    from app.models import Ownership
    from app.pathfinder import _OWNERSHIP_SCORE, _ownership_score

    for member in Ownership:                                                    # enum member and plain string agree, and no tier is left out
        assert member.value in _OWNERSHIP_SCORE, member
        assert _ownership_score(member) == _ownership_score(member.value) == _OWNERSHIP_SCORE[member.value]
    assert _ownership_score(Ownership.owned) > 0                                # (it used to be 0 for everything: str(enum) = 'Ownership.owned')
    s = {m.value: _ownership_score(m) for m in Ownership}
    assert s["owned"] == s["iru"] > s["consortium"] > s["integrated_lit_lease"] > s["leasable"] > s["offnet_resell"] > s["target"]


def test_optimising_for_ownership_prefers_the_owned_route_over_the_shorter_off_net_one():
    assert _best("distance", "offnet_resell", "owned") == ["direct"]            # control: the short off-net way wins on distance
    assert _best("ownership", "offnet_resell", "owned") == ["west", "east"]     # ownership wins even though it is longer
    assert _best("ownership", "owned", "offnet_resell") == ["direct"]
    assert _best("ownership", "leasable", "target") == ["direct"]               # a Prospective path ranks last
    assert _best("ownership", "target", "leasable") == ["west", "east"]
    assert _best("ownership", "offnet_resell", "leasable") == ["west", "east"]


# ── city pairs leave out Prospective cables (BR-11) ──────────────────────────

def test_city_pair_search_leaves_out_prospective_cables_the_way_route_search_does(client):  # noqa: F811
    def node(i, name, lat, lng):
        r = client.post("/api/nodes", headers=INFRADEV, json={"id": i, "name": name, "lat": lat, "lng": lng, "type": "landing_station", "country": "SG"})
        assert r.status_code == 201, r.text

    def system(i):
        assert client.post("/api/systems", headers=INFRADEV, json={"id": i, "name": i, "description": i}).status_code == 201

    def seg(i, system_id, a, b, own, km):
        r = client.post("/api/segments", headers=INFRADEV, json={"id": i, "name": i, "system_id": system_id, "start_node_id": a, "end_node_id": b,
                                                                  "type": "wet", "length_km": km, "reliability": 0.99, "cost_weight": 1, "ownership": own})
        assert r.status_code == 201, r.text

    for i, name, lat in (("CPA", "Zed City", 1.0), ("CPB", "Yak City", 2.0), ("CPC", "Xan City", 1.5)):
        node(i, name, lat, 103.0)
    for s in ("CP-PROSPECT", "CP-LIVE"):
        system(s)
    seg("CP-DIRECT", "CP-PROSPECT", "CPA", "CPB", "target", 100)                    # the short way, no rights held
    seg("CP-W", "CP-LIVE", "CPA", "CPC", "owned", 80)
    seg("CP-E", "CP-LIVE", "CPC", "CPB", "owned", 80)

    def search():
        r = client.post("/api/city-pairs/search", json={"origin_city": "Zed City", "destination_city": "Yak City"})
        assert r.status_code == 200, r.text
        return r.json()["routes"]

    assert "CP-PROSPECT" not in str(search()) and "CP-LIVE" in str(search())            # only the held cable is offered
    # the same segment IS routable when route search is asked to include Prospective cables, so the exclusion is what differs
    by_default = client.post("/api/routes", json={"start_node_id": "CPA", "end_node_id": "CPB"}).json()["routes"]
    with_target = client.post("/api/routes", json={"start_node_id": "CPA", "end_node_id": "CPB", "include_target_cables": True}).json()["routes"]
    assert not any(s["segment_id"] == "CP-DIRECT" for r in by_default for s in r["segments"])
    assert any(s["segment_id"] == "CP-DIRECT" for r in with_target for s in r["segments"])
    # a pair reachable ONLY over a Prospective cable is not offered at all
    node("CPD", "Wiz City", 3.0, 103.0)
    seg("CP-ONLY", "CP-PROSPECT", "CPB", "CPD", "target", 50)
    r = client.post("/api/city-pairs/search", json={"origin_city": "Yak City", "destination_city": "Wiz City"})
    assert r.status_code in (200, 400) and (r.status_code == 400 or r.json()["routes"] == [])
