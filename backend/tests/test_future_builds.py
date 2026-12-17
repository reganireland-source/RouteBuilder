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


# ── In RouteForecaster: supply over time ────────────────────────────────────

from tests.test_forecast_phase1 import _deal, _option, _solution          # noqa: E402
from tests.test_forecast_phase2_4 import _a_route                          # noqa: E402

WINDOW = "from=2099-Q1&to=2099-Q4"


def _busy_segment(client):
    """A real segment with a capacity record (Free 1 T), one scheduled build (+2 T, 0.5 T reserved, 2099-Q3) and a deal using it."""
    seg, route = _a_route(client)
    client.put(f"/api/capacity/{seg['id']}", headers=INFRADEV, json={"total_capacity_t": 2, "available_capacity_t": 1, "reserved_capacity_t": 0})
    assert _post(client, FORECASTING, seg["id"], build_capacity_t=2, reserved_capacity_t=0.5, timeframe="2099-Q3").status_code == 201
    deal = _deal(client, SALES_A)
    sid, _ = _solution(client, SALES_A, deal["id"], bandwidth_gbps=20000, rfs_quarter="2099-Q1", target_price=100000)
    assert _option(client, SALES_A, deal["id"], sid, route).status_code == 201
    return seg["id"]


def test_the_segment_supply_steps_up_when_a_build_lands_and_says_when_demand_runs_short(client):
    seg = _busy_segment(client)
    r = client.get(f"/api/forecast/demand/segment-supply?segment_id={seg}&{WINDOW}", headers=FORECASTING)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["quarters"] == ["2099-Q1", "2099-Q2", "2099-Q3", "2099-Q4"]
    assert [round(x["supply_gbps"]) for x in out["supply"]] == [1000, 1000, 2500, 2500]               # Free 1 T, then +1.5 T sellable from the end of Q3
    assert [round(x["reserved_build_gbps"]) for x in out["supply"]] == [0, 0, 500, 500]               # the reserved part is shown, not counted as supply
    assert out["has_capacity"] and out["runs_short_from"] == "2099-Q1" and out["demand"]["total"][0] > 1000
    assert out["builds"][0]["status"] == "scheduled" and round(out["builds"][0]["build_gbps"]) == 2000
    assert client.get("/api/forecast/demand/segment-supply?segment_id=NOPE", headers=FORECASTING).status_code == 404


def test_the_segment_grouping_carries_capacity_by_quarter_for_the_map(client):
    seg = _busy_segment(client)
    view = client.get(f"/api/forecast/demand?group_by=segment&{WINDOW}", headers=INFRADEV).json()
    g = next(x for x in view["groups"] if x["key"] == seg)
    assert [round(v) for v in g["free_gbps_by_quarter"]] == [1000, 1000, 2500, 2500] and round(g["free_gbps"]) == 1000     # today's Free is unchanged
    assert g["builds"][0]["quarter"] == "2099-Q3"


def test_the_price_chart_supply_follows_the_quarter(client):
    seg = _busy_segment(client)
    now = client.get(f"/api/forecast/price-curve?group_by=segment&key={seg}&unit=gbps", headers=INFRADEV).json()["supply"]
    later = client.get(f"/api/forecast/price-curve?group_by=segment&key={seg}&unit=gbps&quarter=2099-Q3&{WINDOW}", headers=INFRADEV).json()["supply"]
    assert round(now) == 1000 and round(later) == 2500


def test_a_due_build_stops_adding_to_supply(client):
    seg, _ = _a_route(client)
    client.put(f"/api/capacity/{seg['id']}", headers=INFRADEV, json={"total_capacity_t": 2, "available_capacity_t": 1, "reserved_capacity_t": 0})
    from app import data_loader
    data_loader.upsert_forecast_doc("future_builds", FutureBuild(id="fb-old", segment_id=seg["id"], build_capacity_t=5, timeframe="2020-Q1"))     # long past
    out = client.get(f"/api/forecast/demand/segment-supply?segment_id={seg['id']}&{WINDOW}", headers=FORECASTING).json()
    assert [round(x["supply_gbps"]) for x in out["supply"]] == [1000] * 4 and out["builds"][0]["status"] == "due"


# ── Simulated builds (forecast/sample_builds.py) ─────────────────────────────

def test_the_simulated_builds_are_a_spread_over_owned_consortium_and_iru_wet_segments_in_the_next_four_quarters():
    from app.data_loader import load_segments, load_systems
    from app.forecast import sample_builds
    today = date(2026, 12, 17)
    rows = sample_builds.simulated_builds(load_segments(), load_systems(), today)
    segs = {s.id: s for s in load_segments()}
    assert 30 <= len(rows) <= sample_builds.MAX_ROWS + sum(sample_builds.FOCUS.values()) + 2 * sample_builds.STACKED_PER_FOCUS and len({b.id for b in rows}) == len(rows)
    # EAC and C2C get extra attention: several segments each, and some segments have a second, later build so the supply steps up twice
    for cable, wanted in sample_builds.FOCUS.items():
        theirs = [b for b in rows if segs[b.segment_id].system_id == cable]
        assert len({b.segment_id for b in theirs}) >= wanted - 1 and len(theirs) >= wanted
        assert any(sum(1 for x in theirs if x.segment_id == sid) >= 2 for sid in {b.segment_id for b in theirs})
    assert all(segs[b.segment_id].type == "wet" and str(getattr(segs[b.segment_id].ownership, "value", segs[b.segment_id].ownership)) in ("owned", "consortium", "iru") for b in rows)
    assert {fb.quarter_of(b.timeframe) for b in rows} == {"2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"}                   # the next four quarters, all used
    sizes = {b.build_capacity_t for b in rows}
    assert 0.2 in sizes and 2.0 in sizes and min(sizes) >= 0.2 and max(sizes) <= 2.0                                    # 200G to 2T, both ends present
    assert len({segs[b.segment_id].system_id for b in rows}) >= 15                                                      # across many cables
    assert any(b.reserved_capacity_t > 0 for b in rows) and any(b.reserved_capacity_t == 0 for b in rows)
    assert all(b.reserved_capacity_t <= b.build_capacity_t for b in rows)
    assert any("-Q" not in b.timeframe for b in rows) and any("-Q" in b.timeframe for b in rows)                         # both months and quarters
    assert rows == sample_builds.simulated_builds(load_segments(), load_systems(), today)                               # repeatable


def test_the_simulated_builds_have_their_own_buttons_and_leave_real_builds_alone(client):
    seg = _seg(client)
    real = _post(client, FORECASTING, seg).json()
    assert client.get("/api/future-builds/sample", headers=SALES_A).json() == {"loaded": 0}
    assert client.post("/api/future-builds/sample", headers=SALES_A).status_code == 403
    r = client.post("/api/future-builds/sample", headers=FORECASTING)
    assert r.status_code == 201 and r.json()["loaded"] >= 20
    assert client.get("/api/future-builds/sample", headers=SALES_A).json() == {"loaded": r.json()["loaded"]}
    assert len(client.get("/api/future-builds").json()) == r.json()["loaded"] + 1
    again = client.post("/api/future-builds/sample", headers=FORECASTING).json()                         # loading again replaces, it does not double up
    assert again["loaded"] == r.json()["loaded"] and len(client.get("/api/future-builds").json()) == again["loaded"] + 1
    assert client.delete("/api/future-builds/sample", headers=SALES_A).status_code == 403
    gone = client.delete("/api/future-builds/sample", headers=FORECASTING).json()
    assert gone["removed"] == again["loaded"] and [b["id"] for b in client.get("/api/future-builds").json()] == [real["id"]]    # the real one stays


def test_the_simulated_demand_does_not_load_or_remove_builds_and_the_file_rows_upload_cleanly(client):
    from app import data_loader
    from app.data_loader import load_segments, load_systems
    from app.forecast import sample_builds, sample_data
    other = FutureBuild(id=fb.build_id("X", "2028-Q1"), segment_id=next(iter({s.id for s in load_segments()})), build_capacity_t=1, timeframe="2028-Q1", updated_by="sample-data")
    data_loader.upsert_forecast_doc("future_builds", other)
    assert not hasattr(sample_data, "_add_builds")
    assert "builds" not in sample_data.clear()                                                    # clearing the simulated demand leaves builds, even tagged ones
    assert [b["id"] for b in client.get("/api/future-builds").json()] == [other.id]
    rows = sample_builds.simulated_builds(load_segments(), load_systems(), date(2026, 12, 17))
    content = _csv([f"{b.segment_id},{b.build_capacity_t},{b.reserved_capacity_t},{b.timeframe}" for b in rows])
    r = _upload(client, FORECASTING, content)
    assert r.json()["added"] == len(rows) and r.json()["skipped_count"] == 0
