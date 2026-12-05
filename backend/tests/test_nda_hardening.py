"""
InfraDev NDA hardening (spec §32): the bulk CSV export / validate / import endpoints and the segment write endpoints must treat an
InfraDev NDA cable, its segments, its landings and their capacity as non-existent for a viewer without InfraDev NDA — and the
bulk systems / nodes / segments CSVs round-trip the columns added since (lifecycle, fibre pairs, consortium, design capacity,
confidential, code name).

  INFRADEV    = admin key, all personas (sees NDA)
  FORECASTING = admin key + "view as forecasting" (edits reference data, does not see NDA)

Run with:  pytest backend/tests/test_nda_hardening.py -v
"""
import csv
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app import data_loader
from app.models import SegmentCapacity
from tests.test_forecast_cables import NDA_SEGMENT, NDA_SYSTEM, _make_nda_cable
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, client  # noqa: F401

NDA_NODE = "NDAL1"


@pytest.fixture
def nda_net(client):  # noqa: F811
    """The NDA cable KTLS-HKCC (system, segment), a confidential landing with coverage, and a capacity row for the NDA segment."""
    _make_nda_cable(client)
    node = {"id": NDA_NODE, "name": "Secret Landing", "lat": 1.0, "lng": 103.0, "type": "landing_station", "country": "SG", "confidential": True}
    assert client.post("/api/nodes", headers=INFRADEV, json=node).status_code == 201
    data_loader.upsert_capacity(SegmentCapacity(segment_id=NDA_SEGMENT, total_capacity_t=10, available_capacity_t=4))
    return client


def _rows(client, table, headers):
    r = client.get(f"/api/bulk/export/{table}", headers=headers)
    assert r.status_code == 200, r.text
    return list(csv.DictReader(io.StringIO(r.text)))


def _upload(client, action, table, rows, headers, mode="upsert", cols=None):
    cols = cols or list(rows[0])
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
    w.writeheader()
    w.writerows(rows)
    return client.post(f"/api/bulk/{action}/{table}?mode={mode}", headers=headers, files={"file": (f"{table}.csv", buf.getvalue(), "text/csv")})


def _ids(rows, col="id"):
    return {r[col] for r in rows}


# ── exports leave NDA out ─────────────────────────────────────────────────────

def test_exports_leave_out_nda_cables_segments_landings_and_capacity(nda_net):
    c = nda_net
    full = {"systems": ("id", NDA_SYSTEM), "segments": ("id", NDA_SEGMENT), "nodes": ("id", NDA_NODE), "capacity": ("segment_id", NDA_SEGMENT),
            "coverage": ("node_id", NDA_NODE)}
    for table, (col, rid) in full.items():
        assert rid in _ids(_rows(c, table, INFRADEV), col), table
        for who in (FORECASTING, {}):
            assert rid not in _ids(_rows(c, table, who), col), (table, who)
        assert _rows(c, table, FORECASTING), table                      # and the public rest is still there
    # nothing of the cable leaks through the other columns either
    for table in ("systems", "segments", "nodes"):
        text = c.get(f"/api/bulk/export/{table}", headers=FORECASTING).text
        assert "Kestrel" not in text and "Real Secret" not in text and "Secret Landing" not in text


# ── imports refuse NDA rows ───────────────────────────────────────────────────

def _snapshot():
    return {t: [x.model_dump() for x in getattr(data_loader, f"load_{t}")()] for t in ("nodes", "systems", "segments", "capacity")}


def test_a_viewer_without_nda_cannot_make_or_change_a_confidential_row_in_bulk(nda_net):
    c = nda_net
    before = _snapshot()
    nodes, systems, segments, capacity = (_rows(c, t, FORECASTING) for t in ("nodes", "systems", "segments", "capacity"))
    attempts = {
        # a new confidential landing / cable
        "nodes": [{**nodes[0], "id": "SNEAK1", "confidential": "true"}],
        "systems": [{**systems[0], "id": "SNEAK2", "confidential": "true"}],
        # an existing hidden record
        "nodes ": [{**nodes[0], "id": NDA_NODE}],
        "systems ": [{**systems[0], "id": NDA_SYSTEM, "name": "Overwritten"}],
        "segments": [{**segments[0], "id": NDA_SEGMENT, "length_km": "1"}],
        "capacity": [{**capacity[0], "segment_id": NDA_SEGMENT, "total_capacity_t": "99"}],
        # a segment pointed at the confidential cable
        "segments ": [{**segments[0], "id": "SNEAK-SEG", "system_id": NDA_SYSTEM}],
        # a code name on an ordinary cable
        "systems  ": [{**systems[0], "code_name": "Project Z"}],
    }
    for label, rows in attempts.items():
        table = label.strip()
        for action in ("validate", "import"):
            r = _upload(c, action, table, rows, FORECASTING)
            assert r.status_code == 403, (label, action, r.status_code, r.text[:200])
    cov = [{"node_id": NDA_NODE, "ipt_speeds": "10G", "epl_speeds": "", "evpl_speeds": "", "gid_speeds": "", "ipvpn_speeds": "", "colocation_category": ""}]
    for action in ("validate", "import"):
        assert _upload(c, action, "coverage", cov, FORECASTING).status_code == 403
    assert _snapshot() == before


def test_infradev_nda_can_still_bulk_import_nda_rows(nda_net):
    c = nda_net
    segments = _rows(c, "segments", INFRADEV)
    row = next(r for r in segments if r["id"] == NDA_SEGMENT)
    assert _upload(c, "validate", "segments", [{**row, "length_km": "2700"}], INFRADEV).status_code == 200
    r = _upload(c, "import", "segments", [{**row, "length_km": "2700"}], INFRADEV)
    assert r.status_code == 200 and r.json()["applied"]["modified"] == 1
    assert next(s for s in data_loader.load_segments() if s.id == NDA_SEGMENT).length_km == 2700
    systems = _rows(c, "systems", INFRADEV)
    kestrel = next(r for r in systems if r["id"] == NDA_SYSTEM)
    assert kestrel["confidential"] == "true" and kestrel["code_name"] == "Project Kestrel"
    assert _upload(c, "import", "systems", [{**kestrel, "description": "still secret"}], INFRADEV).status_code == 200
    got = next(s for s in data_loader.load_systems() if s.id == NDA_SYSTEM)
    assert got.description == "still secret" and got.confidential and got.code_name == "Project Kestrel"


def test_an_ordinary_round_trip_by_a_viewer_without_nda_works_and_full_replace_spares_what_they_cannot_see(nda_net):
    c = nda_net
    for table, store, col in (("capacity", data_loader.load_capacity, "segment_id"), ("nodes", data_loader.load_nodes, "id"),
                              ("systems", data_loader.load_systems, "id"), ("segments", data_loader.load_segments, "id")):
        rows = _rows(c, table, FORECASTING)
        v = _upload(c, "validate", table, rows, FORECASTING, mode="full_replace")
        assert v.status_code == 200, (table, v.text[:300])          # (the seed data has rows that fail validation, e.g. no country)
        # (the seed has a few mixed-case ids that bulk import upper-cases, so they look like add + delete; nothing else may move)
        mixed = sum(1 for r in rows if r[col] != r[col].upper())
        assert v.json()["summary"]["deleted"] == mixed and v.json()["summary"]["modified"] == 0, (table, v.json()["summary"])
        r = _upload(c, "import", table, rows, FORECASTING, mode="full_replace")
        assert r.status_code == 200 and r.json()["applied"]["deleted"] == mixed, (table, r.text[:300])
        assert {NDA_NODE if table == "nodes" else NDA_SYSTEM if table == "systems" else NDA_SEGMENT} <= {getattr(x, col) for x in store()}, table
    # and a deletion that IS visible still happens
    nodes = _rows(c, "nodes", FORECASTING)
    dropped = nodes[-1]["id"]
    r = _upload(c, "import", "nodes", nodes[:-1], FORECASTING, mode="full_replace")
    assert r.json()["applied"]["deleted"] == 1
    ids = {n.id for n in data_loader.load_nodes()}
    assert dropped not in ids and NDA_NODE in ids


def test_coverage_for_a_public_landing_is_still_importable_without_nda(nda_net):
    c = nda_net
    rows = _rows(c, "coverage", FORECASTING)
    assert _upload(c, "import", "coverage", rows, FORECASTING).status_code == 200


# ── the added columns round-trip ──────────────────────────────────────────────

def test_systems_csv_round_trips_the_lifecycle_and_design_columns(client):
    rows = _rows(client, "systems", INFRADEV)
    assert {"rfs_status", "rfs_quarter", "eol_status", "eol_quarter", "fiber_pair_count", "consortium_owners", "design_capacity_per_fp_t",
            "confidential", "code_name"} <= set(rows[0])
    row = {**rows[0], "rfs_status": "planned", "rfs_quarter": "2028-Q2", "eol_status": "eol", "eol_quarter": "2040-Q4", "fiber_pair_count": "8",
           "consortium_owners": "Telstra; NTT ;Meta", "design_capacity_per_fp_t": "25.5"}
    v = _upload(client, "validate", "systems", [row], INFRADEV).json()
    assert v["can_import"] and v["summary"]["modified"] == 1
    assert {"rfs_status", "rfs_quarter", "eol_status", "eol_quarter", "fiber_pair_count", "consortium_owners", "design_capacity_per_fp_t"} <= set(
        v["changes"][0]["changed_fields"])
    assert _upload(client, "import", "systems", [row], INFRADEV).json()["failed"] == 0
    s = next(x for x in data_loader.load_systems() if x.id == row["id"])
    assert (s.rfs_status.value, s.rfs_quarter, s.eol_status.value, s.eol_quarter, s.fiber_pair_count, s.consortium_owners, s.design_capacity_per_fp_t) == (
        "planned", "2028-Q2", "eol", "2040-Q4", 8, ["Telstra", "NTT", "Meta"], 25.5)
    again = next(r for r in _rows(client, "systems", INFRADEV) if r["id"] == row["id"])
    assert again["consortium_owners"] == "Telstra;NTT;Meta" and again["rfs_quarter"] == "2028-Q2"
    assert _upload(client, "validate", "systems", [again], INFRADEV).json()["summary"]["unchanged"] == 1         # a clean round trip
    # clearing: blank cells in present columns clear nullable fields
    cleared = {**again, "rfs_status": "in_service", "rfs_quarter": "", "fiber_pair_count": "", "consortium_owners": ""}
    assert _upload(client, "import", "systems", [cleared], INFRADEV).json()["failed"] == 0
    s = next(x for x in data_loader.load_systems() if x.id == row["id"])
    assert s.rfs_quarter is None and s.fiber_pair_count is None and s.consortium_owners is None and s.eol_quarter == "2040-Q4"


def test_an_old_csv_without_the_new_columns_leaves_the_stored_values_alone(client):
    row = {**_rows(client, "systems", INFRADEV)[0], "rfs_status": "planned", "rfs_quarter": "2028-Q2", "fiber_pair_count": "6"}
    assert _upload(client, "import", "systems", [row], INFRADEV).json()["failed"] == 0
    old_cols = ["id", "name", "description", "margin"]
    r = _upload(client, "import", "systems", [{**row, "name": "Renamed"}], INFRADEV, cols=old_cols)
    assert r.json()["failed"] == 0
    s = next(x for x in data_loader.load_systems() if x.id == row["id"])
    assert s.name == "Renamed" and s.rfs_quarter == "2028-Q2" and s.fiber_pair_count == 6
    v = _upload(client, "validate", "systems", [{**row, "name": "Renamed"}], INFRADEV, cols=old_cols).json()
    assert v["summary"]["unchanged"] == 1
    seg = {**_rows(client, "segments", INFRADEV)[0]}
    old_seg_cols = [c for c in seg if c not in ("rfs_status", "rfs_quarter", "eol_status", "eol_quarter", "design_capacity_per_fp_t")]
    assert _upload(client, "validate", "segments", [seg], INFRADEV, cols=old_seg_cols).json()["summary"]["unchanged"] == 1


def test_bad_lifecycle_cells_are_validation_errors_and_failed_rows(client):
    row = _rows(client, "systems", INFRADEV)[0]
    for bad, field in (({"rfs_status": "planned", "rfs_quarter": ""}, "rfs_quarter"), ({"rfs_quarter": "2027-Q9"}, "rfs_quarter"),
                       ({"eol_status": "retired"}, "eol_status"), ({"fiber_pair_count": "-2"}, "fiber_pair_count"),
                       ({"design_capacity_per_fp_t": "0"}, "design_capacity_per_fp_t"), ({"confidential": "maybe"}, "confidential")):
        v = _upload(client, "validate", "systems", [{**row, **bad}], INFRADEV).json()
        assert not v["can_import"] and any(e["field"] == field for e in v["validation_errors"]), (bad, v["validation_errors"])
        assert _upload(client, "import", "systems", [{**row, **bad}], INFRADEV).json()["failed"] == 1, bad
    seg = _rows(client, "segments", INFRADEV)[0]
    v = _upload(client, "validate", "segments", [{**seg, "rfs_status": "planned", "rfs_quarter": ""}], INFRADEV).json()
    assert not v["can_import"]


def test_segments_csv_round_trips_lifecycle_and_design_capacity(client):
    rows = _rows(client, "segments", INFRADEV)
    assert {"rfs_status", "rfs_quarter", "eol_status", "eol_quarter", "design_capacity_per_fp_t"} <= set(rows[0])
    row = {**rows[0], "rfs_status": "planned", "rfs_quarter": "2029-Q1", "design_capacity_per_fp_t": "12"}
    assert _upload(client, "import", "segments", [row], INFRADEV).json()["failed"] == 0
    s = next(x for x in data_loader.load_segments() if x.id == row["id"])
    assert (s.rfs_status.value, s.rfs_quarter, s.design_capacity_per_fp_t) == ("planned", "2029-Q1", 12.0)


def test_nodes_csv_round_trips_confidential_for_infradev_nda(nda_net):
    c = nda_net
    rows = _rows(c, "nodes", INFRADEV)
    secret = next(r for r in rows if r["id"] == NDA_NODE)
    assert secret["confidential"] == "true" and next(r for r in rows if r["id"] == "KTLS")["confidential"] == "false"
    assert _upload(c, "import", "nodes", [{**secret, "confidential": "false"}], INFRADEV).json()["failed"] == 0
    assert not next(n for n in data_loader.load_nodes() if n.id == NDA_NODE).confidential
    # a node CSV exported before the column existed does not change the flag
    assert _upload(c, "import", "nodes", [{**secret, "confidential": "true"}], INFRADEV).json()["failed"] == 0
    old_cols = [k for k in secret if k != "confidential"]
    assert _upload(c, "import", "nodes", [{**secret, "name": "Still Secret"}], INFRADEV, cols=old_cols).json()["failed"] == 0
    n = next(n for n in data_loader.load_nodes() if n.id == NDA_NODE)
    assert n.confidential and n.name == "Still Secret"


# ── segment writes ────────────────────────────────────────────────────────────

def _segment_body(sid, system):
    return {"id": sid, "name": sid, "system_id": system, "start_node_id": "KTLS", "end_node_id": "HKCC", "type": "wet", "length_km": 100,
            "reliability": 0.99, "cost_weight": 1, "ownership": "owned"}


def test_only_infradev_nda_can_create_change_or_delete_a_segment_of_a_confidential_cable(nda_net):
    c = nda_net
    assert c.post("/api/segments", headers=FORECASTING, json=_segment_body("SNEAK-1", NDA_SYSTEM)).status_code == 403
    assert c.put(f"/api/segments/{NDA_SEGMENT}", headers=FORECASTING, json={"length_km": 5}).status_code == 403
    assert c.put(f"/api/segments/{NDA_SEGMENT.lower()}", headers=FORECASTING, json={"name": "x"}).status_code == 403
    assert c.delete(f"/api/segments/{NDA_SEGMENT}", headers=FORECASTING).status_code == 403
    assert next(s for s in data_loader.load_segments() if s.id == NDA_SEGMENT).length_km == 2600
    assert not any(s.id == "SNEAK-1" for s in data_loader.load_segments())
    # moving an ordinary segment onto the confidential cable is the same thing
    public = next(s for s in data_loader.load_segments() if s.system_id not in (NDA_SYSTEM,))
    assert c.put(f"/api/segments/{public.id}", headers=FORECASTING, json={"system_id": NDA_SYSTEM}).status_code == 403
    assert next(s for s in data_loader.load_segments() if s.id == public.id).system_id == public.system_id
    # InfraDev NDA can do all of it
    # (a segment of a confidential cable carries ownership `target`: any other value is a 422, see test_nda_write_guards.py)
    assert c.post("/api/segments", headers=INFRADEV, json={**_segment_body("KESTREL-2", NDA_SYSTEM), "ownership": "target"}).status_code == 201
    assert c.put("/api/segments/KESTREL-2", headers=INFRADEV, json={"length_km": 7}).status_code == 200
    assert c.delete("/api/segments/KESTREL-2", headers=INFRADEV).status_code == 204
    # and ordinary segments are untouched by the rule
    assert c.post("/api/segments", headers=FORECASTING, json=_segment_body("PUB-1", public.system_id)).status_code == 201
    assert c.put("/api/segments/PUB-1", headers=FORECASTING, json={"length_km": 101}).status_code == 200
    assert c.delete("/api/segments/PUB-1", headers=FORECASTING).status_code == 204
    assert c.delete("/api/segments/NOSUCH", headers=FORECASTING).status_code == 404
