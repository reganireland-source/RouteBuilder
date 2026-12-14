"""
Demand Forecasting — ASV in the Master Export (forecast/export.py, prices.py BR-96).

SYNTHETIC price workbook only: the real TeleGeography file is licensed and is never in the repository.
Run with:  pytest backend/tests/test_forecast_export_asv.py -v
"""
import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from openpyxl import load_workbook

from app import data_loader
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401
from tests.test_forecast_prices import _deal, _upload

WINDOW = {"from": "2027-Q1", "to": "2027-Q4"}
ASV_HEADS = ["Forecast circuit ASV (USD/yr)", "Forecast circuit ASV estimated (USD/yr)", "Forecast circuit ASV thin (USD/yr)", "Not priced (Gbps)"]


def _book(client, headers):
    r = client.get("/api/forecast/export/master", headers=headers, params={"format": "xlsx", **WINDOW})
    assert r.status_code == 200, r.text
    return load_workbook(io.BytesIO(r.content))


def _table(ws):
    """A single-table tab as a list of dicts (note on row 1, header on row 2)."""
    rows = list(ws.iter_rows(values_only=True))
    return [dict(zip(rows[1], r)) for r in rows[2:] if any(v not in (None, "") for v in r)]


def _headers(wb) -> set:
    return {c for ws in wb for row in ws.iter_rows(values_only=True) for c in row if isinstance(c, str)}


def _set_switch(client, on):
    cur = client.get("/api/forecast/settings", headers=INFRADEV).json()
    client.put("/api/forecast/settings", headers=INFRADEV, json={**cur, "show_asv": on})


# Sydney (AU) to Osaka (JP), 2 x 100G at 100%: 200 Gbps at the 32,000 a month price, so 12 x 32,000 x 2 a year.
# An IRU on the same pair is not priced, so its 100G (1 x 100G) shows up as not priced capacity. A 200G lease is a split (2 x 100G), an estimate.
def _stack():
    data_loader.upsert_projects([
        _deal("p1", "SYD1", "OSA1", prob=1.0, qty=2),
        _deal("iru", "SYD1", "OSA1", prob=1.0, qty=1, commercial="iru"),
        _deal("odd", "SYD1", "OSA1", prob=1.0, qty=1, size=200),
    ])


def test_infradev_gets_asv_columns_with_the_right_numbers(client):
    _upload(client, INFRADEV)
    _stack()
    wb = _book(client, INFRADEV)

    pair = next(r for r in _table(wb["Country Pair Demand"]) if r["Country A"] == "Australia" or r["Pair"].startswith("AU"))
    assert pair["Forecast circuit ASV (USD/yr)"] == pytest.approx(12 * 32000 * 2 + 12 * 64000)         # the 2 x 100G, and the 200G split
    assert pair["Forecast circuit ASV estimated (USD/yr)"] == pytest.approx(12 * 64000)                  # only the split is an estimate
    assert pair["Forecast circuit ASV thin (USD/yr)"] == 0
    assert pair["Not priced (Gbps)"] == pytest.approx(100.0)                            # the IRU
    # next to RouteWise capacity, before any SegmentWise column
    heads = list(pair)
    assert heads.index("Forecast circuit ASV (USD/yr)") > heads.index("RouteWise total (FP eq)") and heads.index("Not priced (Gbps)") < heads.index("SegmentWise total (Gbps eq)")

    # the Overview headline and the PoP tab (RouteWise only) carry it too, and agree with the demand view
    # (the Overview stacks several blocks, so read its rows by their first cell; the last filled cell of a headline row is its Total)
    head = {r[0]: [c for c in r if c is not None][-1] for r in wb["Overview"].iter_rows(values_only=True) if r and isinstance(r[0], str)}
    assert head["RouteWise · Forecast circuit ASV (USD/yr)"] == pytest.approx(pair["Forecast circuit ASV (USD/yr)"])
    assert head["RouteWise · Not priced (Gbps)"] == pytest.approx(100.0)
    assert all(h in _table(wb["PoP Demand"])[0] for h in ASV_HEADS)
    view = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "reason", **WINDOW}).json()["overall"]
    assert view["asv"] == pytest.approx(pair["Forecast circuit ASV (USD/yr)"])

    # the raw feed: one line each, ASV of the line, and the lines add up to the summary
    lines = _table(wb["Demand Lines"])
    assert sum(r["Forecast circuit ASV (USD/yr)"] for r in lines) == pytest.approx(pair["Forecast circuit ASV (USD/yr)"])
    assert {r["Forecast circuit ASV (USD/yr)"] for r in lines} == {12 * 32000 * 2, 0, 12 * 64000}
    # SegmentWise never gets ASV, and the Read me explains it
    assert not any("ASV" in h and "SegmentWise" in h for h in _headers(wb) if len(h) < 60)       # headings, not the Read me prose
    text = "\n".join(str(c) for row in wb["Read me"].iter_rows(values_only=True) for c in row if c)
    assert "12 ×" in text and "not a quote" in text


def test_asv_columns_are_absent_for_sales_and_when_the_switch_is_off_or_no_file(client):
    _stack()
    plain = _headers(_book(client, INFRADEV))                      # no price file yet: the workbook as it was
    assert not any("ASV" in h or "Not priced" in h for h in plain)

    _upload(client, INFRADEV)
    on = _headers(_book(client, INFRADEV))
    assert set(ASV_HEADS) <= on
    assert not any("ASV" in h or "Not priced" in h for h in _headers(_book(client, SALES_A)))     # sales never see it
    assert set(ASV_HEADS) <= _headers(_book(client, FORECASTING))                                   # forecasting does

    _set_switch(client, False)
    assert _headers(_book(client, INFRADEV)) == plain               # exactly the workbook as it was
    _set_switch(client, True)
    assert set(ASV_HEADS) <= _headers(_book(client, INFRADEV))
