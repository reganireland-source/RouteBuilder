"""
Demand Forecasting — TeleGeography market data and our share of it (forecast/market.py, forecast/subregions.py, BR-92).

SYNTHETIC workbooks only: the real TeleGeography file is licensed and is never in the repository.
Run with:  pytest backend/tests/test_forecast_market.py -v
"""
import io
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from openpyxl import Workbook

from app.forecast import demand, market, subregions
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401

Q = "2027-Q1"


def _workbook(rows=None, header="Subregion1") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.append(["Subregion-to-Subregion"])
    ws.append([])
    ws.append([header, "Subregion2", "Region1", "Region2", "Network Type", "2025", "2026", "2027", "2025-2035 CAGR"])
    for r in rows if rows is not None else [
        ["East Asia", "Oceania", "Asia", "Oceania", "Total Used", 23052.1, 30708.1, 40000.0, 0.27],
        ["East Asia", "U.S. & Canada", "Asia", "U.S. & Canada", "Total Used", 458773, 599435, 700000, 0.26],
        ["East Asia", "East Asia", "Asia", "Asia", "Total Used", 850689.8, 1115653.4, 1400000, 0.27],
        ["Central Asia & Caucasus", "U.S. & Canada", "Asia", "U.S. & Canada", "Total Used", 0, 0, 0, " "],
    ]:
        ws.append(r)
    ws.append([])
    ws.append(["Notes: Data represents bandwidth in Gbps connected across international borders."])
    ws.append(["Source: TeleGeography"])
    ws.append(["Report: Transport Networks Research"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_the_workbook_is_read_by_its_header_names_with_years_notes_and_cagr():
    md = market.parse("tg.xlsx", _workbook())
    assert md.years == [2025, 2026, 2027] and len(md.rows) == 4 and md.report == "Transport Networks Research"
    r = md.rows[0]
    assert (r.sub1, r.sub2, r.region1, r.region2) == ("East Asia", "Oceania", "Asia", "Oceania") and r.values["2026"] == 30708.1 and r.cagr == 0.27
    assert md.rows[3].cagr is None and md.notes.startswith("Notes: Data represents bandwidth in Gbps")


@pytest.mark.parametrize("name,content", [("tg.csv", b"a,b"), ("tg.xlsx", b"not a workbook"), ("tg.xlsx", _workbook(header="Country1"))])
def test_a_file_that_is_not_the_telegeography_workbook_is_refused_with_a_reason(name, content):
    with pytest.raises(market.MarketFileError):
        market.parse(name, content)


def _net():
    return demand.Network(nodes={}, segments={}, systems={}, sites={}, capacity={})


def _svc(a, z, gbps, deal="d"):
    end = lambda c: demand.End(f"city:{c}", c, c, c, None)  # noqa: E731
    return SimpleNamespace(gbps=gbps, fp=0.0, quarter=Q, band="firm", reason="serviceable", design_t=None, a=end(a), z=end(z),
                           opp=SimpleNamespace(id=deal), paths=[])


def test_our_new_demand_is_grouped_by_subregion_pair_and_domestic_circuits_are_left_out():
    svcs = [_svc("JP", "AU", 100, "a"), _svc("SG", "AU", 50, "b"), _svc("AU", "AU", 70, "c"), _svc("HK", "US", 30, "d")]
    ours, domestic, unassigned = market.our_demand(svcs, _net(), [Q])
    assert ours["East Asia|Oceania"]["value"] == pytest.approx(150) and ours["East Asia|Oceania"]["deals"] == 2     # Japan and Singapore are both East Asia
    assert ours["East Asia|U.S. & Canada"]["value"] == pytest.approx(30)
    assert domestic == pytest.approx(70) and unassigned == set()


def test_demand_that_started_before_the_period_is_not_new_growth():
    old = _svc("JP", "AU", 100, "a")
    old.quarter = "2026-Q4"
    ours, _d, _u = market.our_demand([old, _svc("JP", "AU", 40, "b")], _net(), [Q, "2027-Q2"])
    assert ours["East Asia|Oceania"]["value"] == pytest.approx(40)


def test_a_country_the_table_does_not_name_is_unassigned_and_reported():
    ours, _d, unassigned = market.our_demand([_svc("JP", "ZZ", 10)], _net(), [Q])
    assert unassigned == {"ZZ"} and "East Asia|Unassigned" in ours


def test_share_is_our_new_demand_over_the_markets_growth_for_the_period():
    md = market.parse("tg.xlsx", _workbook())
    ours, _d, _u = market.our_demand([_svc("JP", "AU", 765.6)], _net(), [Q])
    rows = {r["key"]: r for r in market.share_rows(md, ours, 2026, 2026)}
    r = rows["East Asia|Oceania"]
    assert r["market_start_gbps"] == pytest.approx(23052.1) and r["market_end_gbps"] == pytest.approx(30708.1)
    assert r["market_growth_gbps"] == pytest.approx(7656.0) and r["share"] == pytest.approx(0.1)          # 765.6 of the 7,656 G the market added
    # two years: growth is end of the last year less the end of the year before the first
    two = {r["key"]: r for r in market.share_rows(md, ours, 2026, 2027)}["East Asia|Oceania"]
    assert two["market_growth_gbps"] == pytest.approx(40000.0 - 23052.1)
    assert rows["East Asia|U.S. & Canada"]["share"] == 0 and rows["Central Asia & Caucasus|U.S. & Canada"]["share"] is None    # no growth there: no share
    only_ours = market.share_rows(md, market.our_demand([_svc("JP", "ZA", 5)], _net(), [Q])[0], 2026, 2026)
    assert any(x["label"] == "East Asia ↔ Sub-Saharan Africa" and x["market_growth_gbps"] is None and x["share"] is None for x in only_ours)


def test_every_country_of_our_network_has_a_subregion_and_the_hierarchy_rolls_up_to_seven_regions():
    from app.data_loader import load_nodes
    assert {n.country for n in load_nodes() if n.country and subregions.subregion_of(n.country) == subregions.UNASSIGNED} == set()
    assert subregions.subregion_of("sg") == "East Asia" and subregions.subregion_of("AU") == "Oceania" and subregions.subregion_of("") == "Unassigned"
    assert len(set(subregions.REGION_OF.values())) == 7 and len(subregions.REGION_OF) == 13


def test_the_upload_status_share_and_delete_api_and_who_may_use_it(client):
    files = {"file": ("tg.xlsx", _workbook(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}
    assert client.post("/api/forecast/market", headers=SALES_A, files=files).status_code == 403
    assert client.get("/api/forecast/market", headers=SALES_A).status_code == 403
    assert client.get("/api/forecast/market", headers=INFRADEV).json()["loaded"] is False
    assert client.get("/api/forecast/demand/market-share?from_year=2027", headers=INFRADEV).status_code == 404       # nothing loaded yet
    bad = client.post("/api/forecast/market", headers=INFRADEV, files={"file": ("x.xlsx", b"nope", "application/octet-stream")})
    assert bad.status_code == 422
    up = client.post("/api/forecast/market", headers=FORECASTING, files={"file": ("tg.xlsx", _workbook(), "application/octet-stream")})
    assert up.status_code == 200 and up.json()["loaded"] and up.json()["rows"] == 4 and up.json()["years"] == [2025, 2026, 2027]
    assert "East Asia" in up.json()["subregions"]
    r = client.get("/api/forecast/demand/market-share?from_year=2026&to_year=2027", headers=INFRADEV)
    assert r.status_code == 200 and (r.json()["from_year"], r.json()["to_year"]) == (2026, 2027) and {x["label"] for x in r.json()["rows"]} >= {"East Asia ↔ Oceania"}
    assert client.get("/api/forecast/demand/market-share?from_year=2027", headers=SALES_A).status_code == 403
    assert client.get("/api/forecast/demand/market-share?from_year=2030&to_year=2027", headers=INFRADEV).status_code == 422
    assert client.get("/api/forecast/demand?group_by=subregion_pair", headers=INFRADEV).status_code == 200
    assert client.delete("/api/forecast/market", headers=INFRADEV).json()["loaded"] is False


def test_subregion_centres_place_each_subregion_for_the_map(client):
    r = client.get("/api/forecast/subregions", headers=SALES_A)
    assert r.status_code == 200
    by = {x["name"]: x for x in r.json()["subregions"]}
    assert {"East Asia", "Oceania", "U.S. & Canada"} <= set(by)
    assert by["U.S. & Canada"]["lng"] > 180 and by["East Asia"]["lat"] > 0 > by["Oceania"]["lat"]       # Pacific-normalised, like the map
    assert by["East Asia"]["region"] == "Asia"


def test_the_import_report_lists_the_lines_read_and_the_notes():
    rep = market.parse("tg.xlsx", _workbook()).import_report
    assert rep["read"] >= rep["used"] == 4 and rep["columns"][-1] == "Result"
    first = rep["rows"][0]
    assert first[1:4] == ["East Asia", "Oceania", "Total Used"] and first[-1] == "read"
    assert any(r[-1].startswith("note line") for r in rep["rows"])
