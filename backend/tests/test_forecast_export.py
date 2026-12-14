"""
Demand Forecasting — the Master Export (app/forecast/export.py, spec §28.19):
the workbook's tabs, that its summaries reconcile with the demand views, the
NDA and seller rules, the PoP terminating / transited split, and formula safety.
"""
import csv
import io
import json
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from openpyxl import load_workbook

from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, SALES_B, _a_route, _deal, _option, _route, _solution, client  # noqa: F401
from tests.test_forecast_phase2_4 import _routed_deal

SUMMARY_TABS = ["Overview", "Country Demand", "Country Pair Demand", "Sub-region Pair Demand", "City Pair Demand", "Terrestrial Demand", "Cable System Demand", "Segment Demand", "PoP Demand"]
RAW_TABS = ["Deals", "Solutions", "Circuit Options", "Demand Lines"]
WINDOW = {"from": "2027-Q1", "to": "2027-Q4"}


def _export(client, headers=INFRADEV, fmt="xlsx", **params):
    r = client.get("/api/forecast/export/master", headers=headers, params={"format": fmt, **WINDOW, **params})
    assert r.status_code == 200, r.text
    return r


def _book(client, headers=INFRADEV, **params):
    return load_workbook(io.BytesIO(_export(client, headers, **params).content))


def _table(ws):
    """A single-table tab as a list of dicts (note on row 1, header on row 2)."""
    rows = list(ws.iter_rows(values_only=True))
    head = rows[1]
    return [dict(zip(head, r)) for r in rows[2:] if any(v not in (None, "") for v in r)]


def _all_text(wb) -> str:
    return "\n".join(str(c) for ws in wb for row in ws.iter_rows(values_only=True) for c in row if c is not None)


def _ends(route):
    """PoP end points at both ends of a route, so the deal has real geography."""
    return {"a_end": {"level": "pop", "node_id": route["nodes"][0]}, "z_end": {"level": "pop", "node_id": route["nodes"][-1]}}


def _stack(client):
    """A routed 50% deal, plus an NDA deal and another seller's deal carrying recognisable words."""
    seg, route = _a_route(client)
    deal = _deal(client, SALES_A, crm_probability=0.5)
    sid, _ = _solution(client, SALES_A, deal["id"], bandwidth_gbps=100, rfs_quarter="2027-Q1", **_ends(route))
    assert _option(client, SALES_A, deal["id"], sid, route).status_code == 201
    nda = _deal(client, INFRADEV, nda=True, customer="Bank Secretive", notes="board-level intel", crm_probability=0.5)
    sid, _ = _solution(client, INFRADEV, nda["id"], name="Secretive SG link", rfs_quarter="2027-Q1", **_ends(route))
    assert _option(client, INFRADEV, nda["id"], sid, route, label="Secretive primary").status_code == 201
    other = _deal(client, SALES_B, name="Bea private deal", customer="Bea Customer", crm_probability=0.5)
    sid, _ = _solution(client, SALES_B, other["id"], rfs_quarter="2027-Q1", **_ends(route))
    assert _option(client, SALES_B, other["id"], sid, route).status_code == 201
    return deal, nda, other, seg, route


def test_master_workbook_has_summary_raw_and_reference_tabs(client):
    _stack(client)
    wb = _book(client)
    assert wb.sheetnames == ["Read me", *SUMMARY_TABS, "Customer Demand", *RAW_TABS, "Ref Segments", "Ref PoPs"]
    assert wb["Read me"]["A1"].value == "About this export"
    guide = _all_text(wb)
    assert "InfraDev NDA" in guide and "Demand Lines" in guide
    for name in RAW_TABS:                      # raw tabs carry real rows and a filter
        assert len(_table(wb[name])) >= 3, name
        assert wb[name].auto_filter.ref and wb[name].freeze_panes


def test_summary_tabs_reconcile_with_the_demand_views(client):
    _stack(client)
    wb = _book(client)
    for group_by, tab, key_col in (("segment", "Segment Demand", "Segment ID"), ("system", "Cable System Demand", "System ID"),
                                   ("city_pair", "City Pair Demand", "Pair"), ("country_pair", "Country Pair Demand", "Pair"),
                                   ("subregion_pair", "Sub-region Pair Demand", "Pair")):
        view = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": group_by, "limit": 2000, **WINDOW}).json()
        rows = {r[key_col]: r for r in _table(wb[tab])}
        assert len(rows) == view["group_count"], tab
        for g in view["groups"]:
            label = g["key"] if group_by in ("segment", "system") else g["label"]
            row = rows[label]
            assert row["RouteWise total (Gbps eq)"] == pytest.approx(g["total"]["eq_gbps"], abs=1e-3), (tab, label)
            assert row["Deals"] == g["deals"], (tab, label)
            assert row[f"RouteWise cum. {view['quarters'][-1]}"] == pytest.approx(g["total"]["eq_gbps"], abs=1e-3)


def test_demand_lines_add_up_to_the_forecast(client):
    _stack(client)
    wb = _book(client)
    lines = _table(wb["Demand Lines"])
    view = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", **WINDOW}).json()
    assert sum(r["RouteWise weighted (Gbps)"] for r in lines) == pytest.approx(view["overall"]["gbps"], abs=1e-3)
    assert all(r["Quarter"] and r["Band"] and r["Serviceability"] for r in lines)
    routed = [r for r in lines if r["Segments"]]
    assert routed and all(" | " in r["Segments"] or r["Route km"] is not None for r in routed)


def test_country_tab_counts_a_service_once_per_end_country(client):
    _stack(client)
    wb = _book(client)
    lines = _table(wb["Demand Lines"])
    countries = {r["Country"]: r for r in _table(wb["Country Demand"])}
    ends = {c for r in lines for c in (r["A country"], r["Z country"]) if c}
    assert ends and ends <= set(countries)
    for name in ends:                          # the sum over its lines, each line once
        want = sum(r["RouteWise Gbps eq"] for r in lines if name in (r["A country"], r["Z country"]))
        assert countries[name]["RouteWise total (Gbps eq)"] == pytest.approx(want, abs=1e-2)


def test_pop_tab_splits_terminating_and_transited(client):
    segs = json.loads((client.data_dir / "segments.json").read_text())
    by_start = {}
    for s in segs:
        by_start.setdefault(s["start_node_id"], []).append(s)
    first = next((s for s in segs if any(t["end_node_id"] != s["start_node_id"] for t in by_start.get(s["end_node_id"], []))), None)
    assert first, "reference data has no two connected segments"
    second = next(t for t in by_start[first["end_node_id"]] if t["end_node_id"] != first["start_node_id"])
    route = _route(client, first["start_node_id"], second["end_node_id"])["routes"][0]
    assert len(route["nodes"]) >= 3
    deal = _deal(client, SALES_A, crm_probability=0.5)
    sid, _ = _solution(client, SALES_A, deal["id"], bandwidth_gbps=100, rfs_quarter="2027-Q1")
    assert _option(client, SALES_A, deal["id"], sid, route).status_code == 201
    pops = {r["PoP ID"]: r for r in _table(_book(client)["PoP Demand"])}
    ends, middle = [route["nodes"][0], route["nodes"][-1]], route["nodes"][1:-1]
    for n in ends:
        assert pops[n]["Terminating (Gbps eq)"] == pytest.approx(50) and pops[n]["Transited (Gbps eq)"] == pytest.approx(0)
    for n in middle:
        assert pops[n]["Terminating (Gbps eq)"] == pytest.approx(0) and pops[n]["Transited (Gbps eq)"] == pytest.approx(50)


def test_nda_and_seller_rules_in_the_raw_tabs(client):
    deal, nda, other, seg, route = _stack(client)
    words = ("Secretive", "board-level", "Bea private", "Bea Customer")

    full = _book(client, INFRADEV)                               # InfraDev: everything
    text = _all_text(full)
    assert "Bank Secretive" in text and "Secretive SG link" in text and "Customer Demand" in full.sheetnames

    fc = _book(client, FORECASTING)                              # Forecasting: NDA deals as quantities only
    text = _all_text(fc)
    assert not any(w in text for w in words[:2])
    assert "Bea private" in text and "Bea Customer" in text
    nda_rows = [r for r in _table(fc["Deals"]) if r["Name"] == "NDA deal"]
    assert len(nda_rows) == 1 and nda_rows[0]["Deal ID"] != nda["id"] and nda_rows[0]["RouteWise weighted (Gbps)"] == pytest.approx(50)
    hidden = [r for r in _table(fc["Demand Lines"]) if r["Deal"] == "NDA deal"]
    assert hidden and all(not r["Segments"] and not r["A city"] and not r["Customer"] for r in hidden)
    assert all(r["Deal"] != "NDA deal" for r in _table(fc["Solutions"]))     # no solution detail for it at all
    assert nda["id"] not in text

    sales = _book(client, SALES_A)                               # Sales: own deals in the raw tabs, totals in the summaries
    text = _all_text(sales)
    assert not any(w in text for w in words)
    assert "Customer Demand" not in sales.sheetnames
    assert [r["Deal ID"] for r in _table(sales["Deals"])] == [deal["id"]]
    assert all(r["Deal ID"] == deal["id"] for r in _table(sales["Demand Lines"]))
    seg_rows = {r["Segment ID"]: r for r in _table(sales["Segment Demand"])}     # but the totals include everyone's demand
    assert seg_rows[route["segments"][0]["segment_id"]]["Deals"] == 3


def test_cells_that_look_like_formulas_are_written_as_text(client):
    deal, seg, route = _routed_deal(client, SALES_A, prob=0.5)
    r = client.put(f"/api/forecast/opportunities/{deal['id']}", headers=SALES_A, json={"name": '=HYPERLINK("http://evil","x")'})
    assert r.status_code == 200, r.text
    wb = _book(client, SALES_A)
    cell = next(c for row in wb["Deals"].iter_rows() for c in row if c.value and "HYPERLINK" in str(c.value))
    assert cell.data_type == "s" and cell.value.startswith("'=")
    z = zipfile.ZipFile(io.BytesIO(_export(client, SALES_A, "csv").content))
    deals = z.read(next(n for n in z.namelist() if "Deals" in n)).decode("utf-8-sig")
    assert "'=HYPERLINK" in deals and ',"=HYPERLINK' not in deals and "\n=HYPERLINK" not in deals


def test_csv_export_is_a_zip_with_a_file_per_tab(client):
    _stack(client)
    r = _export(client, fmt="csv")
    assert r.headers["content-type"] == "application/zip" and ".zip" in r.headers["content-disposition"]
    z = zipfile.ZipFile(io.BytesIO(r.content))
    names = z.namelist()
    assert names[0].startswith("01-Read_me") and any("Segment_Demand" in n for n in names) and any("Demand_Lines" in n for n in names)
    assert len(names) == int(r.headers["x-export-tabs"])
    for n in names:
        assert z.read(n).startswith("﻿".encode("utf-8"))
    for tab in ("Deals", "Solutions", "Circuit_Options", "Demand_Lines"):      # every raw row is as wide as its header
        rows = list(csv.reader(io.StringIO(z.read(next(n for n in names if tab in n)).decode("utf-8-sig"))))
        assert len(rows) >= 3 and all(len(r) == len(rows[1]) for r in rows[1:]), tab


def test_export_honours_filters_and_the_window(client):
    _stack(client)
    full = _table(_book(client)["Demand Lines"])
    one = _table(_book(client, INFRADEV, customer="Bank Secretive")["Demand Lines"])
    assert 0 < len(one) < len(full)
    assert "customer: Bank Secretive" in _all_text(_book(client, INFRADEV, customer="Bank Secretive"))
    wb = _book(client, INFRADEV, **{"from": "2027-Q2", "to": "2027-Q3"})
    head = [c.value for c in next(wb["Segment Demand"].iter_rows(min_row=2, max_row=2))]
    assert [h for h in head if str(h).startswith("RouteWise cum.")] == ["RouteWise cum. 2027-Q2", "RouteWise cum. 2027-Q3"]
    assert client.get("/api/forecast/export/master", headers=INFRADEV, params={"from": "nonsense"}).status_code == 422
    assert client.get("/api/forecast/export/master", headers=SALES_A, params={"customer": "x"}).status_code == 200      # counts only their own deals


def test_the_export_is_audited(client):
    _stack(client)
    _export(client, fmt="xlsx")
    log = client.get("/api/forecast/audit", headers=INFRADEV, params={"entity_id": "master"}).json()
    assert any(e["entity"] == "export" and "xlsx" in str(e["after"]) for e in log)
