"""
Future Build Capacity (app/future_builds.py, api/future_builds.py): scheduled capacity upgrades on segments, kept apart from the capacity file.
Run with:  pytest backend/tests/test_future_builds.py -v
"""
import io
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from openpyxl import Workbook

from app import future_builds as fb
from app.models import FutureBuild
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401
from tests.test_nda_redaction import SEG1, _world

TODAY = date(2027, 2, 10)          # in 2027-Q1


def _b(seg="S1", cap=4.0, res=1.0, tf="2027-Q3"):
    return FutureBuild(id=fb.build_id(seg, tf), segment_id=seg, build_capacity_t=cap, reserved_capacity_t=res, timeframe=tf)


# ── The rules ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,want", [("2027-Q3", "2027-Q3"), ("Q3 2027", "2027-Q3"), ("2027 q3", "2027-Q3"), ("2027-05", "2027-05"), ("2027/5", "2027-05"),
                                       ("May 2027", "2027-05"), ("5/2027", "2027-05"), ("Sept 2027", "2027-09"), ("soon", None), ("2027-13", None), ("", None)])
def test_timeframes_are_read_in_the_ways_people_type_them(text, want):
    assert fb.parse_timeframe(text) == want


def test_a_month_counts_in_the_quarter_that_holds_it():
    assert fb.quarter_of("2027-05") == "2027-Q2" and fb.quarter_of("2027-12") == "2027-Q4" and fb.quarter_of("2027-Q3") == "2027-Q3"


def test_the_same_segment_and_timeframe_always_give_the_same_id():
    assert fb.build_id("s1 ", "2027-Q3") == fb.build_id("S1", "2027-Q3") and fb.build_id("S1", "2027-Q3") != fb.build_id("S1", "2027-Q4")


def test_a_build_is_due_once_its_quarter_has_passed_and_stops_counting():
    assert fb.status_of("2027-Q1", TODAY) == "scheduled" and fb.status_of("2026-Q4", TODAY) == "due" and fb.status_of("2026-12", TODAY) == "due"
    old, new = _b(tf="2026-Q4", cap=9, res=0), _b(tf="2027-Q2", cap=4, res=1)
    assert fb.counted([old, new], TODAY) == [new]
    assert fb.added_by([old, new], "2027-Q4", TODAY)["build_t"] == 4        # the due one adds nothing


def test_the_sellable_part_is_the_build_less_the_reserved_part_and_builds_add_on_top_over_time():
    a, b = _b(cap=4, res=1, tf="2027-Q2"), _b(cap=8, res=2, tf="2027-11")           # a month in Q4
    s = fb.supply_series(2.0, [a, b], ["2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"], TODAY)
    assert [x["supply_t"] for x in s] == [2.0, 5.0, 5.0, 11.0]                        # free 2 now, +3 from Q2, +6 more from Q4
    assert [x["reserved_build_t"] for x in s] == [0, 1, 1, 3]
    assert fb.supply_series(None, [a], ["2027-Q2"], TODAY)[0]["supply_t"] == 3.0      # a segment with no capacity record still shows its build


def test_reserved_cannot_be_more_than_the_build():
    with pytest.raises(ValueError):
        _b(cap=2, res=3)
    with pytest.raises(ValueError):
        FutureBuild(id="x", segment_id="S", build_capacity_t=1, timeframe="soon")


# ── The API ──────────────────────────────────────────────────────────────────

def _seg(client):
    return client.get("/api/segments", headers=INFRADEV).json()[0]["id"]


def _post(client, headers, seg, **kw):
    return client.post("/api/future-builds", headers=headers, json={"segment_id": seg, "build_capacity_t": 4, "reserved_capacity_t": 1, "timeframe": "2099-Q3", **kw})


def test_only_forecasting_and_infradev_can_write_but_anyone_can_read(client):
    seg = _seg(client)
    assert _post(client, SALES_A, seg).status_code == 403
    r = _post(client, FORECASTING, seg)
    assert r.status_code == 201 and r.json()["status"] == "scheduled" and r.json()["sellable_t"] == 3 and r.json()["quarter"] == "2099-Q3"
    assert [x["id"] for x in client.get("/api/future-builds", headers=SALES_A).json()] == [r.json()["id"]]
    assert client.delete(f"/api/future-builds/{r.json()['id']}", headers=SALES_A).status_code == 403


def test_adding_the_same_segment_and_timeframe_replaces_it_and_a_month_is_kept_as_typed(client):
    seg = _seg(client)
    first = _post(client, FORECASTING, seg).json()
    again = _post(client, FORECASTING, seg, build_capacity_t=6, reserved_capacity_t=0).json()
    assert again["id"] == first["id"] and len(client.get("/api/future-builds").json()) == 1 and again["sellable_t"] == 6
    month = _post(client, FORECASTING, seg, timeframe="May 2099").json()
    assert month["timeframe"] == "2099-05" and month["quarter"] == "2099-Q2"


def test_bad_rows_are_refused_with_a_reason(client):
    seg = _seg(client)
    assert _post(client, FORECASTING, "NOPE").status_code == 404
    assert _post(client, FORECASTING, seg, timeframe="soon").status_code == 422
    r = _post(client, FORECASTING, seg, reserved_capacity_t=5)
    assert r.status_code == 422 and "reserved" in r.json()["detail"].lower()


def test_editing_moves_a_build_and_deleting_removes_it(client):
    seg = _seg(client)
    b = _post(client, FORECASTING, seg).json()
    moved = client.put(f"/api/future-builds/{b['id']}", headers=FORECASTING, json={"segment_id": seg, "build_capacity_t": 5, "reserved_capacity_t": 0, "timeframe": "2099-Q4"})
    assert moved.status_code == 200 and moved.json()["id"] != b["id"]
    assert [x["timeframe"] for x in client.get("/api/future-builds").json()] == ["2099-Q4"]
    assert client.delete(f"/api/future-builds/{moved.json()['id']}", headers=FORECASTING).status_code == 200
    assert client.get("/api/future-builds").json() == []
    assert client.delete("/api/future-builds/fb-nope", headers=FORECASTING).status_code == 404


def test_it_does_not_touch_the_capacity_file(client):
    seg = _seg(client)
    before = client.get("/api/capacity").json()
    _post(client, FORECASTING, seg)
    assert client.get("/api/capacity").json() == before


# ── The file ─────────────────────────────────────────────────────────────────

def _csv(rows, head="Segment,Build Capacity,Amount Reserved,Timeframe"):
    return ("\n".join([head] + rows) + "\n").encode()


def _upload(client, headers, content, name="builds.csv"):
    return client.post("/api/future-builds/import", headers=headers, files={"file": (name, io.BytesIO(content))})


def test_a_csv_adds_rows_and_a_second_upload_merges_by_segment_and_timeframe(client):
    seg = _seg(client)
    r = _upload(client, FORECASTING, _csv([f"{seg},4,1,2099-Q3", f"{seg},8,2,Nov 2099", f"{seg},2,0,2099-Q3"]))
    assert r.status_code == 200 and r.json()["added"] == 2 and r.json()["skipped_count"] == 0          # the last line for the same pair wins
    got = {x["timeframe"]: x["build_capacity_t"] for x in client.get("/api/future-builds").json()}
    assert got == {"2099-Q3": 2.0, "2099-11": 8.0}
    other = _upload(client, FORECASTING, _csv([f"{seg},9,0,2099-Q4", f"{seg},3,1,2099-Q3"])).json()
    assert other["added"] == 1 and other["updated"] == 1
    assert {x["timeframe"]: x["build_capacity_t"] for x in client.get("/api/future-builds").json()} == {"2099-Q3": 3.0, "2099-11": 8.0, "2099-Q4": 9.0}   # rows not in the file stay


def test_rows_that_cannot_be_read_are_skipped_with_their_line_and_reason(client):
    seg = _seg(client)
    r = _upload(client, FORECASTING, _csv([f"{seg},4,1,2099-Q3", "NOPE,4,0,2099-Q3", f"{seg},x,0,2099-Q3", f"{seg},4,0,someday", f"{seg},4,9,2099-Q2"])).json()
    assert r["added"] == 1 and r["skipped_count"] == 4 and [s["line"] for s in r["skipped"]] == [3, 4, 5, 6]


def test_headers_can_be_named_loosely_and_amount_reserved_is_optional(client):
    seg = _seg(client)
    r = _upload(client, FORECASTING, _csv([f"{seg},4,Q3 2099"], head="segment_id,Build Capacity (Tbps),When"))
    assert r.status_code == 200 and r.json()["added"] == 1 and client.get("/api/future-builds").json()[0]["reserved_capacity_t"] == 0
    assert _upload(client, FORECASTING, _csv(["x"], head="Foo,Bar")).status_code == 422


def test_an_excel_file_works_too_and_sales_cannot_upload(client):
    seg = _seg(client)
    wb = Workbook(); ws = wb.active
    ws.append(["Segment", "Build Capacity", "Amount Reserved", "Timeframe"]); ws.append([seg, 6, 2, "2099-Q2"])
    buf = io.BytesIO(); wb.save(buf)
    assert _upload(client, SALES_A, buf.getvalue(), "b.xlsx").status_code == 403
    r = _upload(client, FORECASTING, buf.getvalue(), "b.xlsx")
    assert r.status_code == 200 and r.json()["added"] == 1
    assert _upload(client, FORECASTING, b"not a workbook", "b.xlsx").status_code == 422


def test_builds_on_an_nda_cable_need_infradev_nda(client):
    _world(client)                                                                  # a confidential cable with segments
    # Forecasting cannot even name the NDA segment: it reads as unknown, and the row is skipped in a file
    assert _post(client, FORECASTING, SEG1).status_code == 404
    assert _upload(client, FORECASTING, _csv([f"{SEG1},4,0,2099-Q3"])).json()["skipped_count"] == 1
    assert _post(client, INFRADEV, SEG1).status_code == 201
    assert client.get("/api/future-builds", headers=INFRADEV).json()[0]["segment_id"] == SEG1
    assert client.get("/api/future-builds", headers=FORECASTING).json() == []        # and it is left out of the list for everyone else
    assert client.get("/api/future-builds", headers=SALES_A).json() == []
