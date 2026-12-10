"""
Node code change (app/node_rename.py, POST /api/nodes/{id}/rename): a node gets a new id and every link to it moves with it.
Runs in JSON-file mode on a throwaway copy of the reference data. Run with:  pytest backend/tests/test_node_code_change.py -v
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import data_loader, node_rename
from app.models import Project, ProjectCircuit, TargetSite
from tests.test_forecast_phase1 import client  # noqa: F401

ADMIN = {"x-admin-token": "k"}
OLD, NEW = "EQ-SY1", "SYEQ"          # the seed data already carries SYEQ; these tests rename a node that is still called by its old code


def _renamed_back(client):
    """Put the seed node back to its old code so the tests start from the 'before' state (a plain text swap of the seed files)."""
    d = client.data_dir
    for f in ("nodes.json", "segments.json"):
        p = d / f
        p.write_text(p.read_text().replace(f'"{NEW}"', f'"{OLD}"'))
    data_loader._cache.clear()


def _seed_links(client):
    """A saved project whose route and end point name the node, a Target Site promoted to it, and text that only MENTIONS the code."""
    d = client.data_dir
    proj = Project(id="p1", name=f"Deal at {OLD}", description=f"rack at {OLD} and {OLD}0 (not the same)", circuits=[
        ProjectCircuit(circuit_id="c1", route_snapshot={"node_ids": [OLD, "SYD2"], "segments": [{"segment_id": "EQ_AU_SY01", "start_node_id": OLD, "end_node_id": "SYD2"}]})])
    (d / "projects.json").write_text(json.dumps([proj.model_dump(mode="json")]))
    site = TargetSite(id="TGT-AU-SYD-001", name="Site", city="Sydney", country="AU", lat=-33.9, lng=151.2, promoted_to_node_id=OLD)
    (d / "target_sites.json").write_text(json.dumps([site.model_dump(mode="json")]))
    data_loader._cache.clear()


def test_a_dry_run_reports_what_would_change_and_changes_nothing(client):
    _renamed_back(client)
    _seed_links(client)
    r = client.post(f"/api/nodes/{OLD}/rename", json={"new_id": NEW}, headers=ADMIN)       # dry_run defaults to true
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["applied"] is False and out["old_id"] == OLD and out["new_id"] == NEW and out["node_name"] == "Equinix SY1 Sydney"
    by = {c["label"]: c for c in out["changes"]}
    assert by["The node itself"]["documents"] == 1
    assert by["Cable segments (their two ends)"]["documents"] == 2                           # EQ_AU_SY01 and EQ_AU_SY04
    assert by["Saved projects and forecast deals (routes, end points)"]["references"] == 2   # the route's node list and the segment's start; not the prose
    assert by["Target Sites"]["references"] == 1
    assert OLD in {n["id"] for n in client.get("/api/nodes").json()}                         # nothing moved
    assert NEW not in {n["id"] for n in client.get("/api/nodes").json()}


def test_applying_moves_the_node_and_every_link_and_leaves_everything_else(client):
    _renamed_back(client)
    _seed_links(client)
    before = next(n for n in client.get("/api/nodes").json() if n["id"] == OLD)
    r = client.post(f"/api/nodes/{OLD}/rename", json={"new_id": NEW, "dry_run": False}, headers=ADMIN)
    assert r.status_code == 200 and r.json()["applied"] is True and r.json()["alias_added"] is True

    nodes = {n["id"]: n for n in client.get("/api/nodes").json()}
    assert OLD not in nodes and NEW in nodes
    assert {**before, "id": NEW} == nodes[NEW]                                               # everything else about the node is as it was
    ends = {s["id"]: (s["start_node_id"], s["end_node_id"]) for s in client.get("/api/segments").json() if NEW in (s["start_node_id"], s["end_node_id"])}
    assert ends == {"EQ_AU_SY01": (NEW, "SYD2"), "EQ_AU_SY04": ("EQ-SY4", NEW)}              # the cables are attached to the new code
    assert not [s for s in client.get("/api/segments").json() if OLD in (s["start_node_id"], s["end_node_id"])]

    proj = json.loads((client.data_dir / "projects.json").read_text())[0]
    snap = proj["circuits"][0]["route_snapshot"]
    assert snap["node_ids"] == [NEW, "SYD2"] and snap["segments"][0]["start_node_id"] == NEW
    assert proj["name"] == f"Deal at {OLD}" and proj["description"] == f"rack at {OLD} and {OLD}0 (not the same)"     # prose that mentions the code stays
    assert json.loads((client.data_dir / "target_sites.json").read_text())[0]["promoted_to_node_id"] == NEW


def test_the_old_code_is_kept_as_an_alias_and_the_change_is_audited(client):
    _renamed_back(client)
    client.post(f"/api/nodes/{OLD}/rename", json={"new_id": NEW, "dry_run": False}, headers=ADMIN)
    from app.forecast import wizard
    gaz = wizard.Gazetteer(data_loader.load_nodes(), [], data_loader.load_systems(), data_loader.load_forecast_docs("forecast_alias_rules", __import__("app.models", fromlist=["AliasRule"]).AliasRule), data_loader.load_segments())
    place, _sys = gaz.scan(f"{OLD} to Perth")
    assert place and place[0].place.endpoint.node_id == NEW                                  # text that still says the old code lands on the node
    audit = json.loads((client.data_dir / "forecast_audit.json").read_text())
    assert [(a["entity"], a["entity_id"], a["field"], a["before"], a["after"]) for a in audit] == [("node", NEW, "id", OLD, NEW)]


def test_it_can_be_done_without_the_alias(client):
    _renamed_back(client)
    r = client.post(f"/api/nodes/{OLD}/rename", json={"new_id": NEW, "dry_run": False, "keep_old_as_alias": False}, headers=ADMIN)
    assert r.json()["alias_added"] is False and not (client.data_dir / "forecast_alias_rules.json").exists()


def test_it_refuses_what_cannot_be_done(client):
    _renamed_back(client)
    assert client.post(f"/api/nodes/{OLD}/rename", json={"new_id": OLD}, headers=ADMIN).status_code == 409           # the same code
    assert client.post(f"/api/nodes/{OLD}/rename", json={"new_id": "SYD2"}, headers=ADMIN).status_code == 409         # a code in use
    assert client.post("/api/nodes/NOPE/rename", json={"new_id": "ZZZZ"}, headers=ADMIN).status_code == 404            # an unknown node
    assert client.post(f"/api/nodes/{OLD}/rename", json={"new_id": "BAD CODE/1"}, headers=ADMIN).status_code == 422    # not a valid id
    assert client.post(f"/api/nodes/{OLD}/rename", json={"new_id": NEW, "dry_run": False}).status_code in (401, 403)   # admin only
    assert OLD in {n["id"] for n in client.get("/api/nodes").json()}                                                   # and nothing happened


def test_replace_ids_is_exact_and_touches_keys_too():
    doc = {"a": "EQ-SY1", "b": ["EQ-SY1", "EQ-SY10", "x EQ-SY1"], "EQ-SY1": {"n": 1}, "c": 5}
    out, n = node_rename.replace_ids(doc, "EQ-SY1", "SYEQ")
    assert out == {"a": "SYEQ", "b": ["SYEQ", "EQ-SY10", "x EQ-SY1"], "SYEQ": {"n": 1}, "c": 5} and n == 3
