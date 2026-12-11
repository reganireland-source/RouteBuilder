# ─────────────────────────────────────────────────────────────────────────────
# forecast/market.py — TeleGeography market data and our share of it (business-rules BR-92).
#
# The file is TeleGeography's "Subregion-to-Subregion" capacity workbook: per pair of sub-regions (13 of them, forecast/subregions.py),
# the bandwidth USED across international borders at year-end, in Gbps, per year (history and forecast), with a 2025–2035 CAGR. It is
# licensed, so it is never put in the repository: Forecasting / InfraDev NDA upload it, it is stored in `forecast_market_data`, and only
# they see it.
#
# Our SHARE OF NEW GROWTH for a pair and a period of years (BR-92). Our demand is sales — growth — so it is compared with the market's growth,
# not its stock:
#   ours    NEW lit demand landing in the period: the probability-weighted Gbps of circuits needed in those quarters (RouteWise, the
#           end-to-end circuit once, not the cumulative total), across the bands and slice that are on; border-crossing circuits only,
#           as TeleGeography excludes domestic.
#   market  the growth in the file's used Gbps over the period: used at the end of the last year less used at the end of the year before
#           the first (negative or nil growth has no share).
# A total share of the market (our in-service capacity ÷ all used capacity, at a point in time) is NOT computed: it needs our consumed
# capacity by sub-region pair, which the segment-level capacity records cannot give (a segment carries many pairs). It is planned.
# ─────────────────────────────────────────────────────────────────────────────
# Where it sits: api/forecast_market.py calls parse() when someone uploads the workbook.
# api/forecast_analytics.py (the market-share view) calls our_demand() and share_rows() to put our
# demand next to the market's. Both sides are keyed by the same sub-region pair so they line up. The
# one idea: compare our NEW demand with the market's GROWTH over the same years, never with the
# market's total stock (see the header).
import io
import re
from typing import Iterable, Optional

from ..models import MarketData, MarketRow
from . import demand, subregions
from .demand import Network, Record, Service


# How many lines of the file the import table shows.
REPORT_ROWS = 40


class MarketFileError(ValueError):
    """The workbook is not the TeleGeography Subregion-to-Subregion file (the message says what is missing)."""


# Reads one spreadsheet cell as a number. A bool is refused (in Python True is also the number 1),
# and text like "1,200" is accepted.
def _num(v) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).strip().replace(",", ""))
    except ValueError:
        return None


# A header cell counts as a year column if it looks like 2025 or "2025.0" and is between 1990 and
# 2100.
def _year(h) -> Optional[int]:
    m = re.fullmatch(r"\s*(\d{4})(?:\.0)?\s*", "" if h is None else str(h))
    return int(m.group(1)) if m and 1990 <= int(m.group(1)) <= 2100 else None


# Steps:
#   1. Check the file name looks like an Excel workbook.
#   2. Open the first sheet read-only, and read every row.
#   3. Find the header row: the first row whose first cell is "Subregion1".
#   4. Work out which column is which from the header names, so the column order in the file does
#      not matter.
#   5. Walk the rows below it. A row with both sub-regions becomes a MarketRow. A row without them
#      is treated as a footnote line, and the "Report:" and "Notes:" ones are kept.
#   6. Return it all as one MarketData document.
def parse(filename: str, content: bytes) -> MarketData:
    """Read the workbook by its header names (Subregion1, Subregion2, Region1, Region2, Network Type, one column per year, CAGR)."""
    if not (filename or "").lower().endswith((".xlsx", ".xlsm")):
        raise MarketFileError("Upload the TeleGeography workbook (.xlsx).")
    # openpyxl is only imported when a workbook is actually read.
    from openpyxl import load_workbook
    try:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001
        raise MarketFileError(f"Could not read the workbook: {exc}") from exc
    try:
        rows = [list(r) for r in wb.worksheets[0].iter_rows(values_only=True)]
    finally:
        wb.close()
    hi = next((i for i, r in enumerate(rows) if r and str(r[0] or "").strip().lower() == "subregion1"), None)
    if hi is None:
        raise MarketFileError("This is not the TeleGeography Subregion-to-Subregion file: no 'Subregion1' header row.")
    head = [("" if h is None else str(h)).strip() for h in rows[hi]]
    low = [h.lower() for h in head]
    col = {k: low.index(k) for k in ("subregion1", "subregion2") if k in low}
    if len(col) < 2:
        raise MarketFileError("The header row needs Subregion1 and Subregion2.")
    # Map of column position to year, for every header that looks like a year.
    years = {i: y for i, h in enumerate(head) if (y := _year(h)) is not None}
    if not years:
        raise MarketFileError("No year columns (2005 … 2035) found.")
    idx = lambda name: low.index(name) if name in low else None  # noqa: E731
    r1, r2, nt = idx("region1"), idx("region2"), idx("network type")
    cagr_i = next((i for i, h in enumerate(low) if "cagr" in h), None)
    out: list[MarketRow] = []
    notes: list[str] = []
    # The import report: how each line of the file was read, shown as the import table on the Market tab. The first lines are listed with
    # their verdict; note and footnote lines are counted and the first few shown.
    shown: list[list] = []
    note_lines = 0
    for line, r in enumerate(rows[hi + 1:], start=hi + 2):
        a, b = (str(r[col["subregion1"]] or "").strip(), str(r[col["subregion2"]] or "").strip()) if len(r) > col["subregion2"] else ("", "")
        if not a or not b:
            text = " ".join(str(c).strip() for c in r if c not in (None, ""))
            if text:
                notes.append(text)
                note_lines += 1
                if len(shown) < REPORT_ROWS:
                    shown.append([line, text[:70], "", "", "", "", "note line, kept as a note"])
            continue
        out.append(MarketRow(sub1=a, sub2=b, region1=str(r[r1] or "").strip() or None if r1 is not None else None,
                             region2=str(r[r2] or "").strip() or None if r2 is not None else None,
                             # When the file has no "Network Type" column the rows are taken as
                             # "Total Used", which is the type share_rows() asks for by default.
                             network_type=(str(r[nt] or "").strip() or "Total Used") if nt is not None else "Total Used",
                             # Only years that have a number in this row are kept, so a blank cell
                             # is a missing year, not zero.
                             values={str(y): v for i, y in years.items() if i < len(r) and (v := _num(r[i])) is not None},
                             cagr=_num(r[cagr_i]) if cagr_i is not None and cagr_i < len(r) else None))
        if len(shown) < REPORT_ROWS:
            last = out[-1]
            yrs = sorted(last.values)
            shown.append([line, last.sub1, last.sub2, last.network_type, len(yrs), f"{yrs[-1]}: {last.values[yrs[-1]]:,.0f} Gbps" if yrs else "", "read"])
    if not out:
        raise MarketFileError("The file has no rows under the header.")
    report = next((n.split(":", 1)[1].strip() for n in notes if n.lower().startswith("report:")), None)
    keep = [n for n in notes if n.lower().startswith("notes:")]
    import_report = {
        "stages": [f"Read the workbook: {len(rows) - hi - 1:,} lines under the header", f"Found {len(years)} year columns ({min(years.values())} to {max(years.values())})",
                   f"Read {len(out):,} sub-region pair rows", f"Kept {note_lines} note lines" if note_lines else "No note lines"],
        "read": len(rows) - hi - 1, "used": len(out), "skipped": {"note or blank line": note_lines} if note_lines else {},
        "columns": ["Line", "Sub-region 1", "Sub-region 2", "Network type", "Years", "Newest value", "Result"],
        "rows": shown,
    }
    return MarketData(filename=filename, years=sorted(years.values()), rows=out, report=report, notes=(keep[0][:1200] if keep else None),
                      import_report=import_report)


# Same key as the rest of the demand code (a sorted pair), so a market row and our demand for the
# same two sub-regions land on the same row.
def _pair_key(a: str, b: str) -> tuple[str, str]:
    return demand._pair(a, b)


# Steps:
#   1. Skip circuits that stay inside one country. The market file only counts border-crossing
#      capacity, so ours must too. We keep a running total of what was skipped (`domestic`).
#   2. Work out each end's sub-region, and note any country the table does not name.
#   3. Build one Record per service, with no segments (RouteWise only: the circuit counted once).
#   4. Aggregate over the quarters. `value` is the NEW demand in those quarters, summed over every
#      band that is in `svcs`. Demand that started earlier is not in it.
def our_demand(svcs: Iterable[Service], net: Network, quarters: list[str], metric: str = "gbps") -> tuple[dict, float, set]:
    """Our NEW demand landing in `quarters`, per sub-region pair: ({key: {label, value, deals}}, domestic value left out, countries the table
    does not name). `value` is the sum of the new-each-quarter figures, so demand that started before the window is not in it."""
    recs: list[Record] = []
    domestic, unassigned = 0.0, set()
    for s in svcs:
        a, z = (s.a.country if s.a else None), (s.z.country if s.z else None)
        if a and a == z:
            # Domestic is only tracked in Gbps. For any other metric it stays 0.
            domestic += s.gbps if metric == "gbps" else 0.0
            continue
        sa, sz = subregions.subregion_of(a), subregions.subregion_of(z)
        for c, sub in ((a, sa), (z, sz)):
            if sub == subregions.UNASSIGNED:
                unassigned.add(c or "?")
        key, label = _pair_key(sa, sz)
        recs.append(Record(key, label, s, s.design_t, (), net))
    groups = demand.aggregate(recs, quarters)
    out = {}
    for k, g in groups.items():
        new = sum(sum(g["new"][metric][b]) for b in demand.BANDS)
        out[k] = {"label": g["label"], "value": new, "deals": g["deals"]}
    return out, domestic, unassigned


# Steps:
#   1. One row per sub-region pair in the file (only the chosen network type).
#   2. Market growth is the value at the end of the last year minus the value at the end of the
#      year
#      BEFORE the first year. That is why `from_year - 1` is looked up.
#   3. Add our side. A pair that only we have still gets a row, with no market figures.
#   4. Share is ours divided by the market growth, only when that growth is above zero.
#   5. Biggest of ours first, then biggest market growth, then name.
def share_rows(md: MarketData, ours: dict, from_year: int, to_year: int, network_type: str = "Total Used") -> list[dict]:
    """Market growth and ours side by side, one row per sub-region pair that either side has."""
    rows: dict[str, dict] = {}
    blank = {"sub1": None, "sub2": None, "region1": None, "region2": None, "market_start_gbps": None, "market_end_gbps": None,
             "market_growth_gbps": None, "market_cagr": None, "ours_new_gbps": 0.0, "deals": 0, "share": None}
    for r in md.rows:
        if r.network_type != network_type:
            continue
        key, label = _pair_key(r.sub1, r.sub2)
        start, end = r.values.get(str(from_year - 1)), r.values.get(str(to_year))
        rows[key] = {**blank, "key": key, "label": label, "sub1": r.sub1, "sub2": r.sub2, "region1": r.region1, "region2": r.region2,
                     "market_start_gbps": start, "market_end_gbps": end, "market_cagr": r.cagr,
                     "market_growth_gbps": (end - start) if start is not None and end is not None else None}
    for key, o in ours.items():
        row = rows.setdefault(key, {**blank, "key": key, "label": o["label"]})
        row["ours_new_gbps"], row["deals"] = o["value"], o["deals"]
    for row in rows.values():
        g = row["market_growth_gbps"]
        if g is not None and g > 0:
            row["share"] = row["ours_new_gbps"] / g
    return sorted(rows.values(), key=lambda r: (-(r["ours_new_gbps"] or 0), -(r["market_growth_gbps"] or 0), r["label"]))
