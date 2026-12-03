# ─────────────────────────────────────────────────────────────────────────────
# outage_reader/dates.py — read dates out of the many ways an outage table writes them.
#
# "12th Oct 2025", "12-Oct-25", "Oct 12, 2025", "2025-10-12", "12/10/2025", "12.10.25", an Excel serial number,
# two of them in one cell ("12 Oct - 15 Oct 2025"), or nothing useful at all ("TBC"). Rule-based: a handful of
# patterns, no model. A numeric day/month date is read day-first unless the column itself proves otherwise
# (one cell whose first number is above 12 settles it for the whole column).
# ─────────────────────────────────────────────────────────────────────────────
import re
from dataclasses import dataclass, field
from datetime import date, timedelta

_MONTHS = {
    "jan": 1, "january": 1, "feb": 2, "february": 2, "mar": 3, "march": 3, "apr": 4, "april": 4, "may": 5,
    "jun": 6, "june": 6, "jul": 7, "july": 7, "aug": 8, "august": 8, "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10, "nov": 11, "november": 11, "dec": 12, "december": 12,
}
_MON = "(" + "|".join(sorted(_MONTHS, key=len, reverse=True)) + ")"
_WEEKDAY = re.compile(r"\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b[,.]?", re.I)

_ISO = re.compile(r"(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)")
_DAY_MON = re.compile(rf"(?<![a-z\d])(\d{{1,2}})(?:st|nd|rd|th)?[\s\-/.,]*(?:of\s+)?{_MON}(?![a-z])\.?(?:[\s\-/.,']?(\d{{4}}|\d{{2}})(?![\d:]|\s*{_MON}))?", re.I)
_MON_DAY = re.compile(rf"(?<![a-z\d]){_MON}(?![a-z])\.?[\s\-/.]*(\d{{1,2}})(?:st|nd|rd|th)?(?![\d:])(?:,?[\s\-/.]*(\d{{4}})(?!\d))?", re.I)
_NUMERIC = re.compile(r"(?<![\d.:/-])(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})(?![\d:])")

#: "Not known yet" in every spelling a table uses for it.
TBC_RE = re.compile(
    r"^\W*(tbc|tbd|tba|unknown|unk|n/?a|pending|ongoing|open|none|nil|null|-+|—|–|\?+|"
    r"to be (?:confirmed|determined|advised|announced)|not (?:yet )?(?:known|available|confirmed|set))\W*$", re.I)


@dataclass
class CellDates:
    """What a cell says about time: the dates in order of appearance (ISO), and whether it said 'not known yet'."""
    dates: list[str] = field(default_factory=list)
    tbc: bool = False
    guessed_year: bool = False           # a date written without a year, filled from the rest of the column


def _iso(y: int, m: int, d: int) -> str | None:
    try:
        return date(y, m, d).isoformat()
    except ValueError:
        return None


def _year(raw: str | None, ref_year: int) -> tuple[int, bool]:
    if not raw:
        return ref_year, True
    y = int(raw)
    if y < 100:
        y += 2000 if y < 70 else 1900
    return y, False


def excel_serial(value: str) -> str | None:
    """A bare Excel date serial (45940, 45940.5) → ISO, only for numbers in a plausible range (2009–2064)."""
    if not re.fullmatch(r"\d{5}(?:\.\d+)?", value.strip()):
        return None
    n = float(value)
    if not 40000 <= n <= 60000:
        return None
    return (date(1899, 12, 30) + timedelta(days=int(n))).isoformat()


def _find(text: str, day_first: bool, ref_year: int) -> tuple[list[tuple[int, int, str, bool]], bool]:
    """Every date in `text` as (start, end, iso, year_was_guessed), left to right, with no two overlapping."""
    found: list[tuple[int, int, str, bool]] = []
    for m in _ISO.finditer(text):
        iso = _iso(int(m[1]), int(m[2]), int(m[3]))
        if iso:
            found.append((m.start(), m.end(), iso, False))
    for m in _DAY_MON.finditer(text):
        y, g = _year(m[3], ref_year)
        iso = _iso(y, _MONTHS[m[2].lower()], int(m[1]))
        if iso:
            found.append((m.start(), m.end(), iso, g))
    for m in _MON_DAY.finditer(text):
        y, g = _year(m[3], ref_year)
        iso = _iso(y, _MONTHS[m[1].lower()], int(m[2]))
        if iso:
            found.append((m.start(), m.end(), iso, g))
    for m in _NUMERIC.finditer(text):
        a, b = int(m[1]), int(m[2])
        d, mo = (a, b) if day_first else (b, a)
        if mo > 12:
            d, mo = mo, d                       # the other reading is impossible, so it must be the other way round
        y, _ = _year(m[3], ref_year)
        iso = _iso(y, mo, d)
        if iso:
            found.append((m.start(), m.end(), iso, False))
    found.sort(key=lambda f: (f[0], -(f[1] - f[0])))
    kept: list[tuple[int, int, str, bool]] = []
    for f in found:
        if not kept or f[0] >= kept[-1][1]:
            kept.append(f)
    return _borrow_year(kept), all(f[3] for f in kept)


def _borrow_year(found: list[tuple[int, int, str, bool]]) -> list[tuple[int, int, str, bool]]:
    """'28 Dec - 3 Jan 2026': a date with no year takes it from the dated one after it (a year earlier if that
    would put it after the dated one), so the pair stays in order."""
    anchor = next((f for f in found if not f[3]), None)
    if anchor is None:
        return found
    out = []
    for f in found:
        if f[3]:
            guess = date.fromisoformat(f[2]).replace(year=date.fromisoformat(anchor[2]).year)
            if f[0] < anchor[0] and guess > date.fromisoformat(anchor[2]):
                guess = guess.replace(year=guess.year - 1)
            f = (f[0], f[1], guess.isoformat(), True)
        out.append(f)
    return out


def read_cell(raw: str, day_first: bool = True, ref_year: int | None = None) -> CellDates:
    """The dates in one cell. 'TBC'-style text is `tbc`; a cell with neither is empty (no dates, not tbc)."""
    text = _WEEKDAY.sub(" ", (raw or "").strip())
    if not text:
        return CellDates()
    if TBC_RE.match(text):
        return CellDates(tbc=True)
    serial = excel_serial(text)
    if serial:
        return CellDates(dates=[serial])
    found, guessed = _find(text, day_first, ref_year or date.today().year)
    if found:
        return CellDates(dates=[f[2] for f in found], guessed_year=guessed)
    return CellDates(tbc=bool(re.search(r"\b(?:tbc|tbd|tba)\b", text, re.I)))


def day_first_for(values: list[str]) -> tuple[bool, bool]:
    """(day_first, certain) for a column of numeric dates: one 'first number above 12' proves day-first, one
    'second number above 12' proves month-first; with neither it is read day-first (the usual order for a cable
    operator) and reported as not certain."""
    day_proof = month_proof = False
    for v in values:
        for m in _NUMERIC.finditer(v or ""):
            a, b = int(m[1]), int(m[2])
            day_proof = day_proof or a > 12
            month_proof = month_proof or (b > 12 and a <= 12)
    if day_proof and not month_proof:
        return True, True
    if month_proof and not day_proof:
        return False, True
    return True, False


def has_numeric_dates(values: list[str]) -> bool:
    return any(_NUMERIC.search(v or "") for v in values)


def looks_like_date(raw: str) -> bool:
    c = read_cell(raw)
    return bool(c.dates)
