"""
Outage Parser — the rule-based table reader (app/outage_reader, POST /api/outages/parse). No AI: a pasted or uploaded
table is split into cells, its columns are mapped by header or by content, dates / references / service impact are read
by rule, and each cable + segment text is matched to a real segment id.
"""
import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.data_loader import load_nodes, load_segments, load_systems
from app.outage_reader import UnreadableInput, Upload, read_tables
from app.outage_reader.dates import day_first_for, read_cell
from app.outage_reader.rows import is_missing_ref, read_impact
from app.outage_reader.segments import SegmentMatcher
from tests.test_forecast_phase1 import client  # noqa: F401


@pytest.fixture(scope="module")
def matcher():
    return SegmentMatcher(load_nodes(), load_systems(), load_segments())


def _read(matcher, text, event_type="outage", **kw):
    return read_tables(text, [], event_type, matcher, **kw)


def _fields(result, src=0):
    return {c["header"] or f"#{c['index']}": c["field"] for c in result.sources[src]["columns"]}


# ── dates ──────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text,expect", [
    ("12th Oct 2025", ["2025-10-12"]), ("12-Oct-25", ["2025-10-12"]), ("Oct 12, 2025", ["2025-10-12"]),
    ("2025-10-12", ["2025-10-12"]), ("12.10.2025", ["2025-10-12"]), ("Mon 3rd November 2025", ["2025-11-03"]),
    ("12/10/2025 14:30", ["2025-10-12"]), ("12 Oct - 15 Oct 2025", ["2025-10-12", "2025-10-15"]),
    ("28 Dec - 3 Jan 2026", ["2025-12-28", "2026-01-03"]), ("45940", ["2025-10-10"]),
])
def test_dates_in_the_many_ways_a_table_writes_them(text, expect):
    assert read_cell(text, True, 2025).dates == expect


def test_tbc_is_not_a_date_and_numeric_order_is_proved_by_the_column():
    assert read_cell("TBC").tbc and read_cell("TBD").dates == [] and read_cell("to be confirmed").tbc
    assert read_cell("12/10/2025", day_first=False).dates == ["2025-12-10"]
    assert day_first_for(["13/10/2025", "01/02/2025"]) == (True, True)
    assert day_first_for(["10/13/2025"]) == (False, True)
    assert day_first_for(["01/02/2025"]) == (True, False)           # nothing proves it: day first, flagged as not certain


# ── service impact and references ──────────────────────────────────────────────

@pytest.mark.parametrize("text,col,expect", [
    ("SERVICE IMPACTING", False, "impacting"), ("Non service impacting", False, "non_impacting"),
    ("NON-SERVICE IMPACTING", False, "non_impacting"), ("no customer impact", False, "non_impacting"),
    ("degraded capacity", False, "partial_impacting"), ("Partial service impact", False, "partial_impacting"),
    ("Yes", True, "impacting"), ("No", True, "non_impacting"), ("Yes", False, None),
    ("repair ship on route", False, None), ("", False, None),
])
def test_service_impact_only_from_explicit_wording(text, col, expect):
    assert read_impact(text, col) == expect


def test_placeholder_references_are_missing():
    assert all(is_missing_ref(v) for v in ("", "TBD", "PN TBD", "tbc", "N/A", "-", "Ref: pending"))
    assert not is_missing_ref("SNI3976365")


# ── segment matching ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("cable,segment,want,confidence", [
    ("C2C", "Segment 3C (Korea - Japan)", "C2C-S3C", "high"),
    ("C2C Segment 3C (Korea - Japan)", "", "C2C-S3C", "high"),
    ("C2C", "Pusan - Shima", "C2C-S3C", "high"),                       # an old spelling of Busan
    ("APG", "Singapore - Hong Kong", "APG-SIN-HKG", "high"),
    ("SEA-ME-WE 3", "Mumbai - Djibouti", "SMW3-BOM-DJI", "high"),
    ("AAG", "Hongkong - Manila", "AAG-HKG-MNL", "high"),
    ("EAC", "2A1", "EAC-2A1", "high"),
    ("AAG-GUM-HAW", "", "AAG-GUM-HAW", "high"),
])
def test_cable_and_segment_text_resolve_to_a_segment(matcher, cable, segment, want, confidence):
    m = matcher.match(cable, segment)
    assert (m.segment_id, m.confidence) == (want, confidence), m


def test_places_alone_are_a_guess_with_candidates_and_nothing_is_invented(matcher):
    m = matcher.match("", "Singapore - Hong Kong")
    assert m.confidence == "low" and m.segment_id and len(m.candidates) >= 2      # several cables run there
    assert matcher.match("MIST", "Mumbai - Singapore").confidence == "low"         # a cable we do not know: places only
    none = matcher.match("Mystery", "Foo - Bar")
    assert (none.segment_id, none.confidence) == ("", "none")
    valid = {s.id for s in load_segments()}
    assert all(c in valid for c in m.candidates)


# ── tables in different shapes ─────────────────────────────────────────────────

TABLE = (
    "CURRENT CABLE OUTAGES\n\n"
    "Cable\tSegment\tFault Ref\tDate Raised\tRepair Start\tETR\tStatus\tVessel\n"
    "C2C\tSegment 3C (Korea - Japan)\tSNI3976365\t12th Oct 2025\tTBC\t30/10/2025\tRepair ship on route. SERVICE IMPACTING\tFu Hai\n"
    "\tSegment 1 Nasugbu - Chung Hom Kok\tPN TBD\t14 Oct 2025\t\tTBC\tNon service impacting\n"
    "APG\tSingapore - Hong Kong\t\t2025-10-14\t2025-10-20\t2025-11-02\tdegraded capacity\n"
)


def test_a_pasted_excel_table_with_a_title_blank_rows_and_a_merged_cable_cell(matcher):
    r = _read(matcher, TABLE)
    assert _fields(r) == {"Cable": "cable", "Segment": "segment", "Fault Ref": "ref", "Date Raised": "fault_date", "Repair Start": "repair_start",
                          "ETR": "etr", "Status": "description", "Vessel": "note"}
    a, b, c = r.proposals
    assert (a["segment_id"], a["fault_id"], a["fault_date"], a["repair_start"], a["estimated_repair_date"]) == ("C2C-S3C", "SNI3976365", "2025-10-12", None, "2025-10-30")
    assert a["service_impact"] == "impacting" and "Vessel: Fu Hai" in a["description"] and a["match_reason"]
    assert b["segment_id"] == "C2C-S1" and b["raw_cable"] == "C2C"                    # the blank cable cell carries the one above
    assert b["fault_id"].startswith("TMP-") and b["estimated_repair_date"] == "TBC" and b["service_impact"] == "non_impacting"
    assert c["segment_id"] == "APG-SIN-HKG" and c["service_impact"] == "partial_impacting" and c["repair_start"] == "2025-10-20"
    assert len({p["fault_id"] for p in r.proposals}) == 3                              # placeholders never collide
    assert not any("day first" in w for w in r.warnings)                              # 30/10/2025 proves the order, so nothing to warn about


def test_the_same_table_with_different_headers_and_column_order(matcher):
    text = ("Ticket No,Reported,Expected restoration,Affected cable,Section,Notes\n"
            "SNI111222,2025-10-12,2025-10-30,APG,Singapore - Hong Kong,cable cut by anchor\n")
    r = _read(matcher, text)
    assert r.sources[0]["format"] == "comma"
    assert _fields(r) == {"Ticket No": "ref", "Reported": "fault_date", "Expected restoration": "etr", "Affected cable": "cable", "Section": "segment", "Notes": "description"}
    p = r.proposals[0]
    assert (p["fault_id"], p["segment_id"], p["fault_date"], p["estimated_repair_date"], p["description"]) == (
        "SNI111222", "APG-SIN-HKG", "2025-10-12", "2025-10-30", "cable cut by anchor")


def test_a_table_with_no_header_is_mapped_by_what_is_in_the_columns(matcher):
    text = ("C2C\tSegment 3C\tSNI111222\t13/10/2025\t30/10/2025\tcable cut by anchor near Pusan; repair ship in transit to site\n"
            "APG\tSingapore - Hong Kong\tSNI111333\t14/10/2025\t02/11/2025\tfault 120km from Singapore; awaiting vessel availability\n")
    r = _read(matcher, text)
    assert r.sources[0]["header_row"] == -1
    assert [c["field"] for c in r.sources[0]["columns"]] == ["cable", "segment", "ref", "fault_date", "etr", "description"]
    assert [c["how"] for c in r.sources[0]["columns"]] == ["content"] * 6
    assert [p["segment_id"] for p in r.proposals] == ["C2C-S3C", "APG-SIN-HKG"]
    assert r.proposals[1]["fault_date"] == "2025-10-14" and r.proposals[1]["estimated_repair_date"] == "2025-11-02"


def test_a_markdown_table_and_a_planned_events_window(matcher):
    text = ("| Cable | Segment | PN Number | Notification Date | Window | Reason |\n|---|---|---|---|---|---|\n"
            "| AAG | Guam - Hawaii | PN TBD | 01/11/2025 | 12 Nov 2025 - 14 Nov 2025 | Planned repeater swap |\n"
            "| SEA-ME-WE 3 | Mumbai - Djibouti | CHG0012345 | 02/11/2025 | 20-Nov-25 to 22-Nov-25 | Maintenance |\n")
    r = _read(matcher, text, "planned_event")
    assert r.sources[0]["format"] == "pipe"
    a, b = r.proposals
    assert (a["segment_id"], a["planned_start"], a["planned_end"], a["fault_date"]) == ("AAG-GUM-HAW", "2025-11-12", "2025-11-14", "2025-11-01")
    assert (b["segment_id"], b["fault_id"], b["planned_start"], b["planned_end"]) == ("SMW3-BOM-DJI", "CHG0012345", "2025-11-20", "2025-11-22")
    assert a["service_impact"] is None and a["repair_start"] is None and a["event_type"] == "planned_event"


def test_planned_start_and_end_columns_and_a_group_heading_row(matcher):
    text = ("Ref\tStart Date\tEnd Date\tSegment\tDescription\n"
            "SEA-ME-WE 3\n"
            "CHG1\t2025-12-01\t2025-12-03\tMumbai - Djibouti\tRepeater maintenance\n"
            "\t\t\t\twrapped second line of the description\n")
    r = _read(matcher, text, "planned_event")
    p = r.proposals[0]
    assert (p["segment_id"], p["planned_start"], p["planned_end"], p["fault_id"]) == ("SMW3-BOM-DJI", "2025-12-01", "2025-12-03", "CHG1")
    assert p["raw_cable"] == "SEA-ME-WE 3" and p["description"].endswith("wrapped second line of the description")
    assert len(r.proposals) == 1


def test_a_bare_when_column_is_the_fault_date_in_outages_and_the_start_in_planned_events(matcher):
    text = "Ref,Cable,Section,When\nA1,APG,Singapore - Hong Kong,03/04/2025\nA2,AAG,Guam - Hawaii,13/04/2025\n"
    assert _fields(_read(matcher, text))["When"] == "fault_date"
    assert _read(matcher, text).proposals[0]["repair_start"] is None
    assert _fields(_read(matcher, text, "planned_event"))["When"] == "planned_start"


def test_in_outage_mode_start_and_end_mean_the_fault_and_the_repair(matcher):
    r = _read(matcher, "Cable\tSegment\tStart Date\tEnd Date\nAPG\tSingapore - Hong Kong\t2025-10-14\t2025-11-02\n")
    assert _fields(r)["Start Date"] == "fault_date" and _fields(r)["End Date"] == "etr"


def test_one_fault_per_line_is_read_line_by_line_when_there_are_no_columns(matcher):
    r = _read(matcher, "SNI3976365 C2C Segment 3C (Korea-Japan) raised 12th Oct 2025 - SERVICE IMPACTING\nSNI3976366 APG Singapore-Hong Kong 14 Oct 2025\n")
    assert r.sources[0]["format"] == "lines"
    assert [p["segment_id"] for p in r.proposals] == ["C2C-S3C", "APG-SIN-HKG"]
    assert [p["fault_id"] for p in r.proposals] == ["SNI3976365", "SNI3976366"] and r.proposals[0]["fault_date"] == "2025-10-12"
    assert r.proposals[0]["service_impact"] == "impacting"


def test_a_repeated_header_row_and_footer_are_skipped(matcher):
    text = ("Cable\tSegment\tRef\tDate\nC2C\tS1\tX1\t2025-10-01\nCable\tSegment\tRef\tDate\nAPG\tSingapore - Hong Kong\tX2\t2025-10-02\nGenerated by NOC\t\t\t\n")
    r = _read(matcher, text)
    assert [p["fault_id"] for p in r.proposals] == ["X1", "X2"]


def test_unmatched_rows_are_kept_for_the_person_to_fix(matcher):
    r = _read(matcher, "Cable\tSegment\tRef\tDate\nMystery\tFoo - Bar\tX9\t2025-10-01\n")
    p = r.proposals[0]
    assert (p["segment_id"], p["matched"], p["confidence"], p["raw_cable"]) == ("", False, "none", "Mystery")


# ── the person's corrections ───────────────────────────────────────────────────

def test_a_column_mapping_override_wins_and_a_date_order_can_be_forced(matcher):
    text = "Cable\tSegment\tRef\tStamp\tEnd\nAPG\tSingapore - Hong Kong\tX1\t03/04/2025\t05/04/2025\n"
    auto = _read(matcher, text)
    assert auto.proposals[0]["fault_date"] == "2025-04-03"                              # an unnamed date column is read by content
    assert auto.sources[0]["columns"][3]["how"] == "content" and not auto.sources[0]["day_first_certain"]
    r = _read(matcher, text, overrides={"0": {"columns": {"3": "repair_start"}, "day_first": False}})
    p = r.proposals[0]
    assert (p["fault_date"], p["repair_start"]) == ("", "2025-03-04") and r.sources[0]["columns"][3]["how"] == "you"
    r = _read(matcher, text, overrides={"0": {"columns": {"3": "fault_date", "1": ""}}})
    assert r.proposals[0]["raw_segment"] == "" and r.sources[0]["columns"][1]["field"] is None
    r = _read(matcher, text, overrides={"0": {"header_row": -1}})
    assert r.sources[0]["header_row"] == -1 and len(r.proposals) == 1                  # the header line is now data, and has nothing to anchor it


def test_nothing_readable_is_an_error_not_a_guess(matcher):
    with pytest.raises(UnreadableInput):
        read_tables("   ", [], "outage", matcher)
    with pytest.raises(UnreadableInput) as e:
        read_tables(None, [Upload("shot.png", b"\x89PNG")], "outage", matcher)
    assert "without AI" in str(e.value)


# ── files and the endpoint ─────────────────────────────────────────────────────

def _workbook():
    from datetime import datetime

    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "Faults"
    ws.append(["Cable", "Segment", "Fault ID", "Fault Date", "ETR", "Comments"])
    ws.append(["APG", "Singapore - Hong Kong", "F-100", datetime(2025, 10, 14, 9, 30), datetime(2025, 11, 2), "service impacting"])
    ws.append(["EAC", "Hong Kong - Toucheng", "F-101", datetime(2025, 10, 15), None, "no customer impact"])
    ws.merge_cells("A2:A3")
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def test_an_xlsx_workbook_reads_dates_and_merged_cells(matcher):
    r = read_tables(None, [Upload("faults.xlsx", _workbook())], "outage", matcher)
    a, b = r.proposals
    assert (a["segment_id"], a["fault_date"], a["estimated_repair_date"], a["service_impact"]) == ("APG-SIN-HKG", "2025-10-14", "2025-11-02", "impacting")
    assert (b["raw_cable"], b["segment_id"], b["service_impact"]) == ("APG", "APG-HKG-TUC", "non_impacting")   # the merged cable cell carries down


def test_endpoint_returns_json_with_the_mapping_and_accepts_overrides(client):
    h = {"x-admin-token": "k"}
    r = client.post("/api/outages/parse", headers=h, data={"text": TABLE, "event_type": "outage"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["proposals"]) == 3 and body["existing_count"] >= 0
    assert body["sources"][0]["columns"][0]["field"] == "cable" and "fault_date" in body["fields"]
    import json
    r2 = client.post("/api/outages/parse", headers=h, data={
        "text": TABLE, "event_type": "outage", "mappings": json.dumps({"0": {"columns": {"6": ""}}})})
    assert r2.json()["sources"][0]["columns"][6]["field"] is None

    r3 = client.post("/api/outages/parse", headers=h, files=[("files", ("faults.csv", b"Cable,Segment,Ref,Date\nAPG,Singapore - Hong Kong,X1,2025-10-01\n", "text/csv"))])
    assert r3.status_code == 200 and r3.json()["proposals"][0]["segment_id"] == "APG-SIN-HKG"
    assert client.post("/api/outages/parse", headers=h, data={"text": ""}).status_code == 422
    shot = client.post("/api/outages/parse", headers=h, files=[("files", ("s.png", b"\x89PNG", "image/png"))])
    assert shot.status_code == 422 and "without AI" in shot.json()["detail"]
