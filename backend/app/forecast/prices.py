# ────────────────────────────────────────────────────────
# forecast/prices.py — market prices and ASV, Annual Sales Value (business-rules BR-96).
#
# ASV is a rough view of what the capacity we expect to sell is worth: 12 x the monthly price (MRC) of the circuit, for every circuit.
# It is there to put capacity next to revenue. It is NOT a quote, it does not compete with the CRM, and it never mixes with it.
#
# The price comes from TeleGeography's wavelength price file ("Wavelengths, All, Statistical Summary"). It is licensed, so it is never
# put in the repository: Forecasting / InfraDev NDA upload it, and only they see ASV. The price depends on the COUNTRY PAIR and the
# circuit SIZE, not on which cable carries it (a cable that earns a premium for latency or reliability is not modelled yet).
#
# The rules, in the order they apply:
#   price       the weighted median monthly price in USD for one circuit, in the file's newest quarter, held flat for every future
#               quarter. The file has one line per city pair, so the lines of a country pair are averaged, weighted by how many quotes
#               each rests on.
#   size        each solution is priced at its own circuit size: 100G with the 100G price, 10G with the 10G price. A size that is not
#               in the file (200G, say) is split into sizes that are (2 x 100G).
#   no price    a pair with no price in the newest quarter uses its newest earlier one, and says so ("as of 2024-Q2"). A pair that
#               never had one uses the average of its region pair, and says so (an estimate). A pair with neither stays unpriced.
#   thin        a price resting on fewer than 3 quotes is marked thin.
#   not priced  only lit circuits on a lease get an ASV. An IRU, dark fibre and spectrum are not priced by a wavelength price, and a
#               circuit that stays inside one country has no country pair. Their capacity is counted instead, so nothing is hidden.
# ────────────────────────────────────────────────────────
# Where it sits: api/forecast_prices.py calls parse() when someone uploads the workbook. demand.services() asks a PriceBook (built
# from the stored PriceData by book_for()) for the price of each lit lease as it builds the demand lines, so ASV flows through every
# aggregate and the Monte Carlo projection exactly like capacity does. The one idea: ASV is just another weighted metric on a demand
# line (capacity x price), so nothing downstream needs to know how it was priced.
import io
import math
import re
from functools import lru_cache
from typing import NamedTuple, Optional

from ..models import PriceData, PriceHistory, PriceRow
from . import places, subregions


class PriceFileError(ValueError):
    """The workbook is not the TeleGeography wavelength price file (the message says what is missing)."""


# TeleGeography's circuit sizes, in Gbps, and the names the file uses for them.
SIZE_LABELS = {1.0: "GigE", 2.5: "2.5G", 10.0: "10G", 40.0: "40G", 100.0: "100G", 400.0: "400G"}
SIZES = tuple(sorted(SIZE_LABELS))
LABEL_SIZE = {v: k for k, v in SIZE_LABELS.items()}

# Fewer quotes than this and a price is marked thin.
THIN_BELOW = 3
# Region averages use the file's last four quarters (a year), so one odd quarter does not decide them.
REGION_QUARTERS = 4
# A size that is not in the file is split into at most this many standard circuits.
MAX_PARTS = 24

# The names TeleGeography uses for countries, matched to our two-letter codes. Names we already know (United States, Japan ...) are
# found through places.country_name(); these are the ones that differ or that places.py does not list.
_TG_NAMES = {
    "Netherlands": "NL", "Venezuela": "VE", "Côte d'Ivoire": "CI", "Czech Republic": "CZ", "Tanzania": "TZ", "Slovakia": "SK",
    "Uganda": "UG", "Rwanda": "RW", "Guatemala": "GT", "Croatia": "HR", "Costa Rica": "CR", "Latvia": "LV", "Nicaragua": "NI",
    "El Salvador": "SV", "Honduras": "HN", "Senegal": "SN", "Zimbabwe": "ZW", "Mozambique": "MZ", "Slovenia": "SI",
    "Puerto Rico": "PR", "Lithuania": "LT", "Dominican Republic": "DO", "Serbia": "RS", "Moldova": "MD", "Benin": "BJ",
    "Jamaica": "JM", "Mali": "ML", "Virgin Islands (U.S.)": "VI", "Zambia": "ZM", "Trinidad and Tobago": "TT", "Uruguay": "UY",
    "Monaco": "MC", "Bahamas": "BS", "Barbados": "BB", "Liberia": "LR", "Burkina Faso": "BF", "Luxembourg": "LU",
    "Curaçao": "CW", "Belize": "BZ", "Turks and Caicos Islands": "TC", "Myanmar": "MM", "Grenada": "GD", "Saint Lucia": "LC",
    "Paraguay": "PY", "Tonga": "TO", "Namibia": "NA", "Guyana": "GY", "Congo, Dem. Rep.": "CD", "Suriname": "SR",
    "Cape Verde": "CV", "Congo, Rep.": "CG", "Somalia": "SO", "Bolivia": "BO", "Togo": "TG", "Anguilla": "AI", "Aruba": "AW",
    "Martinique": "MQ", "Saint Kitts and Nevis": "KN", "Sint Maarten": "SX", "Bermuda": "BM", "Cayman Islands": "KY",
    "Guadeloupe": "GP", "South Korea": "KR", "Hong Kong": "HK", "Taiwan": "TW", "United States": "US", "United Kingdom": "GB",
    "United Arab Emirates": "AE", "Russia": "RU", "Vietnam": "VN", "Macau": "MO", "Brunei": "BN", "Laos": "LA",
}


def _norm(s: str) -> str:
    return re.sub(r"[^a-z]", "", (s or "").lower())


# Looked up by name with spaces, accents and punctuation ignored. Built once: the explicit names above, then every country
# places.py knows by its display name ("Australia" -> "AU").
def _build_name_index() -> dict[str, str]:
    idx = {_norm(name): code for name, code in _TG_NAMES.items()}
    for code in places.COUNTRY_NAMES:
        idx.setdefault(_norm(places.country_name(code)), code)
    return idx


_NAME_INDEX = _build_name_index()


@lru_cache(maxsize=4096)       # the same few hundred names repeat over tens of thousands of lines
def iso_of(name: str) -> Optional[str]:
    """TeleGeography's country name -> our two-letter code, or None when we do not know it."""
    return _NAME_INDEX.get(_norm(name))


# "Q3 2026" -> "2026-Q3" (the form the rest of RouteForecaster uses), or None if it is not a quarter.
@lru_cache(maxsize=1024)
def _quarter(text) -> Optional[str]:
    m = re.fullmatch(r"\s*Q([1-4])\s+(\d{4})\s*", "" if text is None else str(text))
    return f"{m.group(2)}-Q{m.group(1)}" if m else None


# A quarter as a whole number, so quarters can be compared and counted back from.
def _qnum(q: str) -> int:
    y, n = q.split("-Q")
    return int(y) * 4 + int(n)


# Two country codes as one key, sorted, so A to B and B to A are the same price.
def pair_key(a: str, b: str) -> str:
    x, y = sorted([(a or "").upper(), (b or "").upper()])
    return f"{x}|{y}"


# The region pair of two countries, from the same sub-region table the Pyramid uses. Used for the fallback average.
def region_pair(a: str, b: str) -> Optional[str]:
    ra = subregions.region_of(subregions.subregion_of(a))
    rb = subregions.region_of(subregions.subregion_of(b))
    if subregions.UNASSIGNED in (ra, rb):
        return None
    x, y = sorted([ra, rb])
    return f"{x}|{y}"


def _num(v) -> Optional[float]:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    try:
        return float(str(v).strip().replace(",", ""))
    except ValueError:
        return None


# How many of the file's first lines the import table shows, and how many skipped lines from further down are added to it.
SAMPLE_ROWS = 40
SAMPLE_SKIPPED = 15


# What becomes of one line of the file: "used", or the reason it is skipped.
def _verdict(names, size, q, price, a, b) -> str:
    if len(names) != 2:
        return "bad line"
    if a is None or b is None:
        return "unknown country"
    if size not in LABEL_SIZE:
        return "size TeleGeography does not price"
    if q is None or price is None:
        return "no price or quarter"
    return "used"


# Steps:
#   1. Check the file name looks like an Excel workbook, and open the first sheet read-only.
#   2. Find the header row and work out which column is which from the header names, so column order does not matter.
#   3. Read every line. Each is one city pair, one circuit size and one quarter. Turn the country pair into two ISO codes (a name we
#      cannot match is noted and its lines are skipped) and add the line into the country pair's total for that size and quarter,
#      weighted by its number of quotes.
#   4. Keep the newest quarter of each country pair and size as the LATEST table (what the calculations read), and the whole
#      series as the HISTORY (kept for the Price Trend Analyser, read by nothing else).
#   5. Average the last four quarters per region pair and size, as the fallback for pairs with no price.
def parse(filename: str, content: bytes) -> tuple[PriceData, PriceHistory]:
    """Read the TeleGeography wavelength price workbook by its header names (Country Pair, Circuit, Date, Weighted Median, Count ...)."""
    if not (filename or "").lower().endswith((".xlsx", ".xlsm")):
        raise PriceFileError("Upload the TeleGeography wavelength price workbook (.xlsx).")
    from openpyxl import load_workbook          # only imported when a workbook is actually read
    try:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception as exc:  # noqa: BLE001
        raise PriceFileError(f"Could not read the workbook: {exc}") from exc
    try:
        rows = wb.worksheets[0].iter_rows(values_only=True)
        head = next(rows, None)
        if not head:
            raise PriceFileError("The file is empty.")
        low = [("" if h is None else str(h)).strip().lower() for h in head]
        need = ("country pair", "circuit", "date")
        if any(h not in low for h in need) or not ("weighted median" in low or "median" in low):
            raise PriceFileError("This is not the TeleGeography wavelength price file: it needs the columns Country Pair, Circuit, Date and Weighted Median.")
        c_pair, c_size, c_date = (low.index(h) for h in need)
        c_price = low.index("weighted median") if "weighted median" in low else low.index("median")
        c_med = low.index("median") if "median" in low else None
        c_n = low.index("count") if "count" in low else None
        # (pair key, size, quarter) -> [sum of price x n, sum of n]
        acc: dict[tuple[str, str, str], list[float]] = {}
        unmatched: set[str] = set()
        # The import report: how many lines were read and what became of them, and a table of the first lines with the verdict on each
        # (plus a few skipped ones from further down, so the reasons are visible). The screen shows it as the import table.
        read, skipped = 0, {"unknown country": 0, "size TeleGeography does not price": 0, "no price or quarter": 0, "bad line": 0}
        first, rejected = [], []
        line = 1
        try:
            for line, r in enumerate(rows, start=2):
                if not r or len(r) <= max(c_pair, c_size, c_date, c_price):
                    continue
                read += 1
                size, q = str(r[c_size] or "").strip(), _quarter(r[c_date])
                names = str(r[c_pair] or "").split("-")
                price = _num(r[c_price])
                if price is None and c_med is not None and c_med < len(r):
                    price = _num(r[c_med])
                n = max(1, int(_num(r[c_n]) or 1)) if c_n is not None and c_n < len(r) else 1
                a, b = (iso_of(names[0]), iso_of(names[1])) if len(names) == 2 else (None, None)
                verdict = _verdict(names, size, q, price, a, b)
                if verdict != "used":
                    skipped[verdict] += 1
                row = {"line": line, "pair": str(r[c_pair] or ""), "size": size, "quarter": q or str(r[c_date] or ""), "price": price, "n": n, "result": verdict}
                if len(first) < SAMPLE_ROWS:
                    first.append(row)
                elif verdict != "used" and len(rejected) < SAMPLE_SKIPPED:
                    rejected.append(row)
                if verdict == "unknown country":
                    unmatched.update(name.strip() for name, code in zip(names, (a, b)) if code is None)
                if verdict != "used":
                    continue
                cell = acc.setdefault((pair_key(a, b), size, q), [0.0, 0.0])
                cell[0] += price * n
                cell[1] += n
        except PriceFileError:
            raise
        except Exception as exc:  # noqa: BLE001 — an odd cell must not crash the upload: say which line it was
            raise PriceFileError(f"Could not read line {line} of the file: {type(exc).__name__}: {exc}") from exc
    finally:
        wb.close()
    if not acc:
        raise PriceFileError("The file has no prices we could read (check the Country Pair, Circuit, Date and Weighted Median columns).")

    history = [[p, s, q, round(v[0] / v[1], 2), int(v[1])] for (p, s, q), v in sorted(acc.items())]
    latest_q = max((k[2] for k in acc), key=_qnum)
    # The newest quarter that has a price, for each country pair and size.
    newest: dict[tuple[str, str], tuple[str, float, int]] = {}
    for (p, s, q), v in acc.items():
        cur = newest.get((p, s))
        if cur is None or _qnum(q) > _qnum(cur[0]):
            newest[(p, s)] = (q, v[0] / v[1], int(v[1]))
    rows_out = [PriceRow(pair=p, size=s, quarter=q, price=round(pr, 2), n=n) for (p, s), (q, pr, n) in sorted(newest.items())]
    # Region averages: every country-pair line from the last four quarters, weighted by its quotes.
    cutoff = _qnum(latest_q) - REGION_QUARTERS + 1
    reg: dict[tuple[str, str], list[float]] = {}
    for (p, s, q), v in acc.items():
        if _qnum(q) < cutoff:
            continue
        a, b = p.split("|")
        rp = region_pair(a, b)
        if rp is None:
            continue
        cell = reg.setdefault((rp, s), [0.0, 0.0])
        cell[0] += v[0]
        cell[1] += v[1]
    regions = [PriceRow(pair=rp, size=s, quarter=latest_q, price=round(v[0] / v[1], 2), n=int(v[1])) for (rp, s), v in sorted(reg.items()) if v[1] > 0]
    report = {
        "stages": [f"Read the workbook: {read:,} lines", f"Matched countries: {len(unmatched)} names not recognised" if unmatched else "Matched every country name",
                   f"Combined city pairs into {len({k[0] for k in acc}):,} country pairs over {len({k[2] for k in acc})} quarters",
                   f"Kept the newest price for {len(rows_out):,} pair-and-size combinations", f"Averaged {len(regions):,} region-pair prices (the fallback)",
                   f"Kept {len(history):,} history points for the Price Trend Analyser"],
        "read": read, "used": read - sum(skipped.values()), "skipped": {k: v for k, v in skipped.items() if v},
        "columns": ["Line", "Country pair", "Circuit", "Quarter", "Weighted median (USD/month)", "Quotes", "Result"],
        "rows": [[x["line"], x["pair"], x["size"], x["quarter"], x["price"], x["n"], x["result"]] for x in first + rejected],
    }
    data = PriceData(filename=filename, latest_quarter=latest_q, quarters=len({k[2] for k in acc}), rows=rows_out, regions=regions,
                     unmatched=sorted(unmatched)[:60], import_report=report)
    return data, PriceHistory(rows=history)


class Quote(NamedTuple):
    """The monthly price of ONE circuit, and how far to trust it."""
    monthly: float
    estimated: bool      # an older quarter, a region average, or a size worked out from another size
    thin: bool           # rests on fewer than THIN_BELOW quotes


class PriceBook:
    """Looks up the monthly price of a circuit between two countries. Built once from the stored PriceData and kept until a new file
    is uploaded, so a lookup is a dictionary read."""

    def __init__(self, data: PriceData):
        self.latest = data.latest_quarter
        self._pair: dict[tuple[str, str], PriceRow] = {(r.pair, r.size): r for r in data.rows}
        self._region: dict[tuple[str, str], PriceRow] = {(r.pair, r.size): r for r in data.regions}
        self._memo: dict[tuple[str, float], Optional[Quote]] = {}

    # The price of one circuit of a size TeleGeography names, for a pair of countries. Returns (monthly price, estimated, thin) or None.
    #   1. The pair's own price for this size. It is an estimate only if it is older than the file's newest quarter.
    #   2. Else the pair's price for the nearest other size, scaled by size (price per Gbps x size). An estimate.
    #   3. Else the same two steps with the region pair's average. An estimate.
    def _standard(self, a: str, b: str, size: float) -> Optional[Quote]:
        pk, rk = pair_key(a, b), region_pair(a, b)
        for table, key, always_estimate in ((self._pair, pk, False), (self._region, rk, True)):
            if key is None:
                continue
            row = table.get((key, SIZE_LABELS[size]))
            if row is not None:
                return Quote(row.price, always_estimate or row.quarter != self.latest, table is self._pair and row.n < THIN_BELOW)
            # No price for this size here, so borrow the nearest size we do have and scale it.
            others = [(abs(_log_ratio(s, size)), s, table[(key, SIZE_LABELS[s])]) for s in SIZES if s != size and (key, SIZE_LABELS[s]) in table]
            if others:
                _, s, row = min(others, key=lambda t: t[0])
                return Quote(row.price / s * size, True, table is self._pair and row.n < THIN_BELOW)
        return None

    # Price of one circuit of ANY size. A standard size is looked up directly. Anything else is split into standard sizes, biggest
    # first (200G -> 100G + 100G, 50G -> 40G + 10G), and the parts are added up. A bit smaller than GigE is left out.
    def quote(self, a: str, b: str, size_gbps: float) -> Optional[Quote]:
        """Monthly price of one circuit of `size_gbps` between countries `a` and `b`, or None when there is no price to be had."""
        if not a or not b or a.upper() == b.upper() or not size_gbps or size_gbps <= 0:
            return None
        key = (pair_key(a, b), round(size_gbps, 3))
        if key in self._memo:
            return self._memo[key]
        out: Optional[Quote] = None
        if size_gbps in SIZE_LABELS:
            out = self._standard(a, b, size_gbps)
        else:
            left, parts, total, est, thin = size_gbps, 0, 0.0, False, False
            while left >= SIZES[0] - 1e-9 and parts < MAX_PARTS:
                part = max(s for s in SIZES if s <= left + 1e-9)
                q = self._standard(a, b, part)
                if q is None:
                    total = -1
                    break
                total, est, thin, left, parts = total + q.monthly, est or q.estimated, thin or q.thin, left - part, parts + 1
            if total > 0:
                # Splitting a size is itself an estimate, so say so.
                out = Quote(total, True, thin)
        self._memo[key] = out
        return out


# How far apart two sizes are, as a ratio, in log terms (10G and 100G are as far apart as 100G and 1000G).
def _log_ratio(x: float, y: float) -> float:
    return math.log(x / y)


# The book for a stored PriceData, built once and reused until a new file is stored (a new upload is a new object).
_book_cache: dict = {"data": None, "book": None}


def book_for(data: Optional[PriceData]) -> Optional[PriceBook]:
    if data is None or not data.rows:
        return None
    if _book_cache["data"] is not data:
        _book_cache.update(data=data, book=PriceBook(data))
    return _book_cache["book"]


# Whether an ASV figure is needed for this solution at all: lit capacity on a lease, with a size.
def priceable(service_type: str, commercial: str, size: Optional[float]) -> bool:
    return service_type == "lit" and commercial == "lease" and bool(size)


def summary(data: Optional[PriceData]) -> dict:
    """What the screen needs to know about the loaded price file, without sending its rows."""
    if data is None:
        return {"loaded": False}
    pairs = {r.pair for r in data.rows}
    return {"loaded": True, "source": data.source, "unit": data.unit, "filename": data.filename, "uploaded_by": data.uploaded_by,
            "uploaded_at": data.uploaded_at, "latest_quarter": data.latest_quarter, "quarters": data.quarters, "country_pairs": len(pairs),
            "prices": len(data.rows), "unmatched": data.unmatched, "import_report": data.import_report}
