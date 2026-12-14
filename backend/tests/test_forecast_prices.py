"""
Demand Forecasting — market prices and ASV, Annual Sales Value (forecast/prices.py, BR-96).

SYNTHETIC workbooks only: the real TeleGeography price file is licensed and is never in the repository.
Run with:  pytest backend/tests/test_forecast_prices.py -v
"""
import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from openpyxl import Workbook

from app import data_loader
from app.forecast import prices
from app.models import ForecastEndpoint, ForecastSolution, Project
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401

HEAD = ["Region Pair", "Country Pair", "City Pair", "Circuit", "Date", "Minimum", "25th Percentile", "Median", "Weighted Median",
        "Average", "75th Percentile", "Maximum", "Count"]


def _line(pair, city, size, date, wmed, count, region="Asia-Oceania"):
    return [region, pair, city, size, date, wmed, wmed, wmed, wmed, wmed, wmed, wmed, count]


# A small file: Australia–Japan has two city pairs (so the country price is their quote-weighted average), Japan–Singapore has an older
# quarter only for 10G, Hong Kong–Singapore is thin (1 quote), and one pair names a country we cannot match.
def _workbook(rows=None, header=None) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Results"
    ws.append(header or HEAD)
    for r in rows if rows is not None else [
        _line("Australia-Japan", "Sydney-Tokyo", "100G", "Q3 2026", 30000, 3),
        _line("Australia-Japan", "Melbourne-Tokyo", "100G", "Q3 2026", 38000, 1),       # (30000*3 + 38000*1) / 4 = 32000
        _line("Australia-Japan", "Sydney-Tokyo", "100G", "Q2 2026", 36000, 2),
        _line("Australia-Japan", "Sydney-Tokyo", "10G", "Q3 2026", 9000, 5),
        _line("Japan-Singapore", "Singapore-Tokyo", "100G", "Q3 2026", 14000, 40, "Intra-Asia"),
        _line("Japan-Singapore", "Singapore-Tokyo", "10G", "Q1 2026", 3600, 9, "Intra-Asia"),   # no 10G since: newest is Q1
        _line("Hong Kong-Singapore", "Hong Kong-Singapore", "100G", "Q3 2026", 12000, 1, "Intra-Asia"),
        _line("Japan-Narnia", "Cair Paravel-Tokyo", "100G", "Q3 2026", 1, 1),
        _line("Australia-Japan", "Sydney-Tokyo", "20G", "Q3 2026", 1, 1),               # not a size TeleGeography prices: skipped
    ]:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _book():
    data, _ = prices.parse("tg.xlsx", _workbook())
    return prices.PriceBook(data), data


# ── Reading the file ─────────────────────────────────────────────────────────

def test_a_country_pair_price_is_the_quote_weighted_average_of_its_city_pairs_in_the_newest_quarter():
    data, _ = prices.parse("tg.xlsx", _workbook())
    row = next(r for r in data.rows if r.pair == "AU|JP" and r.size == "100G")
    assert (row.quarter, row.price, row.n) == ("2026-Q3", 32000.0, 4)
    assert data.latest_quarter == "2026-Q3" and data.quarters == 3      # Q1, Q2 and Q3 2026 are in the file


def test_each_pair_and_size_keeps_its_own_newest_quarter():
    data, _ = prices.parse("tg.xlsx", _workbook())
    ten = next(r for r in data.rows if r.pair == "JP|SG" and r.size == "10G")
    assert ten.quarter == "2026-Q1" and ten.price == 3600.0


def test_the_whole_history_is_kept_apart_from_the_latest_table():
    data, hist = prices.parse("tg.xlsx", _workbook())
    assert ["AU|JP", "100G", "2026-Q2", 36000.0, 2] in hist.rows and ["AU|JP", "100G", "2026-Q3", 32000.0, 4] in hist.rows
    assert not hasattr(data, "history") and len(data.rows) < len(hist.rows) + 1


def test_unknown_countries_and_sizes_are_skipped_and_reported():
    data, _ = prices.parse("tg.xlsx", _workbook())
    assert "Narnia" in data.unmatched
    assert not any(r.size == "20G" for r in data.rows)


def test_region_averages_are_built_from_our_own_region_pairs():
    data, _ = prices.parse("tg.xlsx", _workbook())
    asia_oc = next(r for r in data.regions if r.pair == "Asia|Oceania" and r.size == "100G")
    assert asia_oc.quarter == "2026-Q3" and asia_oc.price > 0


@pytest.mark.parametrize("name,content", [("tg.csv", b"a,b"), ("tg.xlsx", b"not a workbook"), ("tg.xlsx", _workbook(header=["A", "B", "C"]))])
def test_a_file_that_is_not_the_price_workbook_is_refused_with_a_reason(name, content):
    with pytest.raises(prices.PriceFileError):
        prices.parse(name, content)


def test_telegeography_country_names_map_to_our_codes():
    assert prices.iso_of("United States") == "US" and prices.iso_of("Hong Kong") == "HK" and prices.iso_of("Netherlands") == "NL"
    assert prices.iso_of("Narnia") is None


# ── Looking up a circuit's price ─────────────────────────────────────────────

def test_a_standard_size_is_the_pairs_own_price_in_either_direction():
    book, _ = _book()
    q = book.quote("AU", "JP", 100)
    assert q.monthly == 32000.0 and not q.estimated and not q.thin
    assert book.quote("JP", "AU", 100) == q


def test_an_odd_size_is_split_into_standard_sizes():
    book, _ = _book()
    two = book.quote("AU", "JP", 200)
    assert two.monthly == 64000.0 and two.estimated                      # 100G + 100G, and a split is an estimate
    odd = book.quote("AU", "JP", 110)
    assert odd.monthly == 32000.0 + 9000.0 and odd.estimated             # 100G + 10G


def test_an_older_quarter_is_an_estimate_and_a_thin_price_is_flagged():
    book, _ = _book()
    old = book.quote("JP", "SG", 10)
    assert old.monthly == 3600.0 and old.estimated                       # as of 2026-Q1
    thin = book.quote("HK", "SG", 100)
    assert thin.monthly == 12000.0 and thin.thin and not thin.estimated  # one quote, but it is the newest


def test_a_size_the_pair_has_no_price_for_is_scaled_from_its_nearest_size():
    book, _ = _book()
    q = book.quote("HK", "SG", 10)                                       # only 100G exists: 12000 / 100 x 10
    assert q.monthly == pytest.approx(1200.0) and q.estimated


def test_a_pair_with_no_price_uses_its_region_pair_average_and_says_so():
    book, _ = _book()
    q = book.quote("AU", "PH", 100)                                      # Philippines: not in the file, but Asia–Oceania is
    assert q is not None and q.estimated and q.monthly > 0


def test_domestic_and_unknown_pairs_have_no_price():
    book, _ = _book()
    assert book.quote("JP", "JP", 100) is None
    assert book.quote("", "JP", 100) is None
    assert book.quote("BR", "ZA", 100) is None                           # no pair, no region pair in the file


# ── The upload API ───────────────────────────────────────────────────────────

def _upload(client, headers, content=None, name="tg.xlsx"):
    return client.post("/api/forecast/prices", headers=headers, files={"file": (name, content or _workbook(),
                       "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})


def test_only_forecasting_and_infradev_can_upload_see_or_remove_prices(client):
    assert _upload(client, SALES_A).status_code == 403
    assert client.delete("/api/forecast/prices", headers=SALES_A).status_code == 403
    sales = client.get("/api/forecast/prices", headers=SALES_A).json()
    assert sales == {"enabled": True, "visible": False}                  # no details for sales
    r = _upload(client, FORECASTING)
    assert r.status_code == 200 and r.json()["loaded"] and r.json()["visible"] and r.json()["latest_quarter"] == "2026-Q3"
    assert client.get("/api/forecast/prices", headers=SALES_A).json()["visible"] is False


def test_an_upload_stores_the_latest_table_and_the_history_and_replaces_the_last(client):
    assert _upload(client, INFRADEV).status_code == 200
    latest = data_loader.load_forecast_docs("forecast_price_data", prices.PriceData)
    hist = data_loader.load_forecast_docs("forecast_price_history", prices.PriceHistory)
    assert len(latest) == 1 and len(hist) == 1 and len(hist[0].rows) > len(latest[0].rows)
    again = _upload(client, INFRADEV, _workbook([_line("Australia-Japan", "Sydney-Tokyo", "100G", "Q4 2026", 1000, 1)]))
    assert again.json()["latest_quarter"] == "2026-Q4"
    assert len(data_loader.load_forecast_docs("forecast_price_data", prices.PriceData)) == 1
    assert client.delete("/api/forecast/prices", headers=INFRADEV).json()["loaded"] is False
    assert data_loader.load_forecast_docs("forecast_price_history", prices.PriceHistory) == []


def test_a_bad_file_is_refused_and_nothing_is_stored(client):
    r = _upload(client, INFRADEV, b"not a workbook")
    assert r.status_code == 422
    assert client.get("/api/forecast/prices", headers=INFRADEV).json()["loaded"] is False


# ── ASV in the demand views ──────────────────────────────────────────────────

def _deal(pid, a, z, *, size=100, qty=2, commercial="lease", service="lit", prob=0.5, name="d"):
    sol = ForecastSolution(solution_id=f"{pid}-s", name=name, service_type=service, bandwidth_gbps=size if service == "lit" else None,
                           quantity=qty, commercial=commercial, enrichment="verified",
                           a_end=ForecastEndpoint(level="pop", node_id=a), z_end=ForecastEndpoint(level="pop", node_id=z))
    return Project(id=pid, name=name, customer="C", owner="o", source="crm", opportunity_id=f"006{pid}", crm_stage="Proposal",
                   crm_probability=prob, close_quarter="2027-Q2", in_forecast=True, solutions=[sol])


def _overall(client, headers, **q):
    r = client.get("/api/forecast/demand", headers=headers, params={"group_by": "reason", "from": "2027-Q1", "to": "2027-Q4", **q})
    assert r.status_code == 200, r.text
    return r.json()["overall"]


def test_asv_is_twelve_times_the_monthly_price_times_the_weighted_circuits(client):
    _upload(client, INFRADEV)
    # Sydney (AU) to Osaka (JP): 2 x 100G at 50% = 1 weighted circuit of 100G, at 32,000 a month
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1")])
    o = _overall(client, INFRADEV)
    assert o["gbps"] == pytest.approx(100.0)
    assert o["asv"] == pytest.approx(12 * 32000 * 1.0)
    assert o["asv_est"] == 0 and o["asv_thin"] == 0 and o["unpriced_gbps"] == 0


def test_what_cannot_be_priced_is_counted_as_unpriced_capacity_not_hidden(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([
        _deal("iru", "SYD1", "OSA1", commercial="iru"),                  # an IRU is not paid by the month
        _deal("home", "OSA1", "MNB1"),                                   # both in Japan: no country pair
        _deal("far", "SYD1", "LAX1"),                                    # Australia–US: not in the file, and no region fallback for it
    ])
    o = _overall(client, INFRADEV)
    assert o["asv"] == 0 and o["unpriced_gbps"] == pytest.approx(300.0)


def test_a_dark_fibre_deal_has_no_asv_and_no_unpriced_gbps(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal("df", "SYD1", "OSA1", service="fibre", qty=2)])
    o = _overall(client, INFRADEV)
    assert o["asv"] == 0 and o["unpriced_gbps"] == 0


def test_a_size_split_and_an_old_quarter_show_up_as_estimated_asv(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal("odd", "SYD1", "OSA1", size=200, qty=1, prob=1.0)])
    o = _overall(client, INFRADEV)
    assert o["asv"] == pytest.approx(12 * 64000) and o["asv_est"] == pytest.approx(o["asv"])


def test_asv_is_hidden_from_sales_when_the_switch_is_off_and_before_any_upload(client):
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1", prob=1.0)])
    assert _overall(client, INFRADEV)["asv"] == 0                        # nothing uploaded yet
    _upload(client, INFRADEV)
    assert _overall(client, INFRADEV)["asv"] > 0
    assert _overall(client, SALES_A)["asv"] == 0                         # sales never see it
    client.put("/api/forecast/settings", headers=INFRADEV, json={**client.get("/api/forecast/settings", headers=INFRADEV).json(), "show_asv": False})
    assert _overall(client, INFRADEV)["asv"] == 0                        # the Settings switch is off
    client.put("/api/forecast/settings", headers=INFRADEV, json={**client.get("/api/forecast/settings", headers=INFRADEV).json(), "show_asv": True})
    assert _overall(client, INFRADEV)["asv"] > 0


def test_a_new_upload_changes_the_asv_straight_away(client):
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1", prob=1.0, qty=1)])
    _upload(client, INFRADEV)
    first = _overall(client, INFRADEV)["asv"]
    _upload(client, INFRADEV, _workbook([_line("Australia-Japan", "Sydney-Tokyo", "100G", "Q3 2026", 1000, 5)]))
    assert _overall(client, INFRADEV)["asv"] == pytest.approx(12 * 1000) and first == pytest.approx(12 * 32000)


def test_the_projection_gives_asv_a_p10_to_p90_range(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal(f"p{i}", "SYD1", "OSA1", prob=0.5, qty=1) for i in range(6)])
    r = client.get("/api/forecast/demand/projection", headers=INFRADEV,
                   params={"group_by": "reason", "from": "2027-Q1", "to": "2027-Q4", "metrics": "eq_gbps,asv"})
    assert r.status_code == 200, r.text
    asv = r.json()["series"]["asv"]["cumulative"]
    assert asv["low"][-1] <= asv["mean"][-1] <= asv["high"][-1] and asv["mean"][-1] > 0


# ── The import report (the import table on the Market tab) ───────────────────

def test_the_import_report_says_what_became_of_each_line():
    data, _ = prices.parse("tg.xlsx", _workbook())
    rep = data.import_report
    assert rep["read"] == 9 and rep["used"] == 7 and rep["skipped"] == {"unknown country": 1, "size TeleGeography does not price": 1}
    assert rep["columns"][-1] == "Result" and len(rep["stages"]) >= 5
    by_pair = {(r[1], r[2], r[3]): r[-1] for r in rep["rows"]}
    assert by_pair[("Australia-Japan", "100G", "2026-Q3")] == "used"
    assert by_pair[("Japan-Narnia", "100G", "2026-Q3")] == "unknown country"
    assert by_pair[("Australia-Japan", "20G", "2026-Q3")] == "size TeleGeography does not price"


def test_the_report_is_stored_and_comes_back_in_the_status(client):
    r = _upload(client, INFRADEV).json()
    assert r["import_report"]["read"] == 9 and r["import_report"]["rows"][0][0] == 2          # line 2 is the first line under the header
    assert client.get("/api/forecast/prices", headers=INFRADEV).json()["import_report"]["used"] == 7
    assert "import_report" not in client.get("/api/forecast/prices", headers=SALES_A).json()   # only for those who may see it


def test_a_long_file_shows_only_the_first_lines_and_a_few_skipped_ones():
    rows = [_line("Australia-Japan", f"City{i}-Tokyo", "100G", "Q3 2026", 30000 + i, 2) for i in range(200)]
    rows += [_line("Japan-Narnia", "A-B", "100G", "Q3 2026", 1, 1)] * 30
    rep = prices.parse("tg.xlsx", _workbook(rows))[0].import_report
    assert rep["read"] == 230 and len(rep["rows"]) == prices.SAMPLE_ROWS + prices.SAMPLE_SKIPPED
    assert [r[-1] for r in rep["rows"]].count("unknown country") == prices.SAMPLE_SKIPPED


# ── Filling target prices around the market price (forecast/price_fill.py) ───

def _fill(client, headers, **q):
    return client.post("/api/forecast/prices/target-prices", headers=headers, params=q)


def _targets():
    return {p.id: p.solutions[0].target_price for p in data_loader.load_projects()}


def test_target_prices_are_spread_above_level_and_below_the_market_price(client):
    _upload(client, INFRADEV)
    # Sydney (AU) to Osaka (JP), 100G: the market price is 32,000 a month per circuit.
    data_loader.upsert_projects([_deal(f"f{i}", "SYD1", "OSA1", name=f"Deal {i}") for i in range(60)])
    r = _fill(client, FORECASTING)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["filled"] == 60 and out["deals"] == 60 and out["kept"] == 0
    assert out["higher"] > 5 and out["around"] > 5 and out["lower"] > 5 and out["higher"] + out["around"] + out["lower"] == 60
    t = _targets().values()
    assert any(v > 32000 * 1.04 for v in t) and any(32000 * 0.96 < v < 32000 * 1.04 for v in t) and any(v < 32000 * 0.91 for v in t)
    assert all(32000 * 0.75 - 10 <= v <= 32000 * 1.2 + 10 for v in t)


def test_filling_twice_gives_the_same_prices_and_keeps_prices_already_set_unless_asked(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal(f"g{i}", "SYD1", "OSA1") for i in range(10)])
    _fill(client, INFRADEV)
    first = _targets()
    again = _fill(client, INFRADEV).json()
    assert again["filled"] == 0 and again["kept"] == 10 and _targets() == first
    assert _fill(client, INFRADEV, replace="true").json()["replaced"] == 10 and _targets() == first      # same hash, same prices


def test_only_lit_leases_between_two_countries_with_a_price_are_filled(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([
        _deal("ok", "SYD1", "OSA1"), _deal("iru", "SYD1", "OSA1", commercial="iru"), _deal("dark", "SYD1", "OSA1", service="fibre"),
        _deal("home", "SYD1", "SYD1"),
    ])
    out = _fill(client, INFRADEV).json()
    t = _targets()
    assert out["filled"] == 1 and t["ok"] is not None
    assert t["iru"] is None and t["dark"] is None and t["home"] is None


def test_the_filled_prices_show_up_on_the_price_curve_and_do_not_change_demand_or_asv(client):
    _upload(client, INFRADEV)
    data_loader.upsert_projects([_deal(f"c{i}", "SYD1", "OSA1", name=f"Deal {i}") for i in range(12)])
    before = _overall(client, INFRADEV)
    _fill(client, INFRADEV)
    # a target price is only a price signal: the forecast (Gbps, weighted circuits) and ASV (which uses the market price) stay as they were
    assert _overall(client, INFRADEV) == before
    r = client.get("/api/forecast/price-curve", headers=INFRADEV, params={"group_by": "country_pair", "key": "AU|JP", "unit": "lit"})
    pts = r.json()["points"]
    assert len(pts) == 12 and [p["price"] for p in pts] == sorted((p["price"] for p in pts), reverse=True)
    assert max(p["price"] for p in pts) > 320 and min(p["price"] for p in pts) < 290          # per Gbps: market is 32,000 / 100G = 320


def test_the_fill_prices_a_solution_that_does_not_count_yet_and_never_touches_the_crm_asv(client):
    _upload(client, INFRADEV)
    deal = _deal("u1", "SYD1", "OSA1")
    deal.solutions[0].enrichment = "auto_low"                                     # not counted in the forecast, but its two ends are clear
    deal.asv = 123456.0                                                           # the CRM's own Annual Sales Value
    deal.asv_currency = "USD"
    data_loader.upsert_projects([deal])
    out = _fill(client, INFRADEV).json()
    assert out["filled"] == 1 and _targets()["u1"] is not None
    kept = next(p for p in data_loader.load_projects() if p.id == "u1")
    assert kept.asv == 123456.0 and kept.asv_currency == "USD"                    # the CRM ASV and the Forecast Circuit ASV are never mixed


def test_the_fill_is_refused_when_settings_are_not_in_usd(client):
    _upload(client, INFRADEV)
    s = client.get("/api/forecast/settings", headers=INFRADEV).json()
    client.put("/api/forecast/settings", headers=FORECASTING, json={**s, "currency": "EUR"})
    r = _fill(client, INFRADEV)
    assert r.status_code == 409 and "USD" in r.json()["detail"]


def test_filling_needs_a_price_file_and_a_forecasting_role(client):
    assert _fill(client, INFRADEV).status_code == 409
    _upload(client, INFRADEV)
    assert _fill(client, SALES_A).status_code == 403


# ── City pairs and country pairs say which sub-region pair they sit under (for the grouped route picker on the Price tab) ──

def test_city_and_country_pairs_come_back_with_their_subregion_pair_as_parent(client):
    data_loader.upsert_projects([_deal("p1", "SYD1", "OSA1")])                                           # Sydney (AU) to Osaka (JP)
    for group_by in ("city_pair", "country_pair"):
        r = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": group_by, "from": "2027-Q1", "to": "2027-Q4"})
        assert r.status_code == 200 and [g["parent"] for g in r.json()["groups"]] == ["East Asia ↔ Oceania"], group_by
    cable = client.get("/api/forecast/demand", headers=INFRADEV, params={"group_by": "system", "from": "2027-Q1", "to": "2027-Q4"})
    assert all(g["parent"] == "" for g in cable.json()["groups"])
