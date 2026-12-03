# ─────────────────────────────────────────────────────────────────────────────
# outage_reader/rows.py — turn mapped rows into proposed outage / planned-event records.
#
# The field rules are the ones the review screen relies on:
#   · fault_id      the reference as written; a blank or "TBD"-style placeholder gets a unique TMP- id (it is the
#                   table's primary key, so two placeholders must never collide)
#   · fault_date    ISO; two dates in the cell → the first, the second noted in the description
#   · repair_start  ISO or null ("TBC" and blanks are null)          · estimated_repair_date  ISO, "TBC" when the
#   · planned_*     ISO or null — a date is never invented            table says to be confirmed, null when absent
#   · service_impact  outages only, and only from explicit wording ("service impacting", "no customer impact",
#                   "degraded"...) — silence is null, which the review screen makes a person decide
# ─────────────────────────────────────────────────────────────────────────────
import re
import uuid
from collections import Counter
from dataclasses import dataclass, field

from .columns import ColumnMap
from .dates import CellDates, TBC_RE, read_cell
from .segments import Match, SegmentMatcher

_MISSING_REF = {"tbd", "pn tbd", "pending", "tbc", "n/a", "na", "-", "none", "unknown", ""}


def is_missing_ref(value: str) -> bool:
    """True for an empty ref or a "not yet assigned" token (an optional PN / REF / CHANGE label is ignored)."""
    return re.sub(r"^(pn|ref|change)[\s:.-]*", "", value.strip().lower()).strip() in _MISSING_REF


_NON = re.compile(r"\bnon[\s\-]*(?:service|customer|traffic)?[\s\-]*(?:impact|affect)\w*|\bno\s+(?:customer|service|traffic)\s+(?:impact|affect)\w*|"
                  r"\b(?:not|nil)\s+(?:service|customer|traffic)?\s*(?:impact|affect)\w*|\btraffic\s+(?:is\s+)?unaffected\b|\bno\s+outage\s+to\s+(?:traffic|service|customers?)\b|\bnsi\b", re.I)
_PARTIAL = re.compile(r"\bpartial(?:ly)?[\s\-]*(?:service|customer|traffic|capacity)?[\s\-]*(?:impact|affect|loss|outage)\w*|\bdegraded\b|\breduced\s+capacity\b|"
                      r"\bcapacity\s+(?:reduced|reduction|degraded)\b|\bpartial\s+capacity\b", re.I)
_FULL = re.compile(r"\b(?:service|customer|traffic)[\s\-]*(?:impacting|affecting|impacted|affected)\b|\bcustomers?\s+(?:are\s+)?(?:impacted|affected)\b|"
                   r"\btraffic\s+(?:is\s+)?down\b|\b(?:full|total|complete)\s+(?:outage|loss)\b|\bsi\b", re.I)
_YES = {"yes", "y", "true", "si", "impacting", "impact", "affecting", "outage", "down"}
_NO = {"no", "n", "false", "nsi", "none", "nil", "non impacting", "not impacting", "no impact"}


def read_impact(text: str, from_impact_column: bool) -> str | None:
    """'impacting' | 'partial_impacting' | 'non_impacting' from explicit wording, else None. Never a guess."""
    t = (text or "").strip()
    if not t:
        return None
    flat = t.lower().strip(" .!")
    if from_impact_column and len(t) <= 40:
        if flat in _YES:
            return "impacting"
        if flat in _NO:
            return "non_impacting"
    if _NON.search(t):
        return "non_impacting"
    if _PARTIAL.search(t):
        return "partial_impacting"
    if _FULL.search(t):
        return "impacting"
    return None


@dataclass
class Notes:
    """What the reader did that the person should know about."""
    warnings: list[str] = field(default_factory=list)

    def add(self, message: str) -> None:
        if message not in self.warnings:
            self.warnings.append(message)


def _ref_year(grid_rows: list[list[str]], cmap: ColumnMap, day_first: dict[int, bool]) -> int | None:
    years: Counter = Counter()
    for r in grid_rows:
        for i in cmap.day_first:
            if i < len(r):
                for d in read_cell(r[i], day_first.get(i, True)).dates:
                    years[int(d[:4])] += 1
    return years.most_common(1)[0][0] if years else None


def _dates(cell: str, col: int, cmap: ColumnMap, ref_year: int | None) -> CellDates:
    return read_cell(cell, cmap.day_first.get(col, True), ref_year)


def _join(cells: list[str]) -> str:
    return " ".join(c for c in cells if c).strip()


def _looks_like_header(cells: list[str], cmap: ColumnMap) -> bool:
    """A header row repeated mid-table (a paste of several pages, a page break): most of its cells repeat the real header."""
    if cmap.header_row < 0:
        return False
    heads = [c.header.strip().lower() for c in cmap.columns]
    same = sum(1 for i, c in enumerate(cells) if c and i < len(heads) and c.strip().lower() == heads[i])
    return same >= 2 and same >= sum(1 for c in cells if c) / 2


def build_proposals(grid: list[list[str]], cmap: ColumnMap, planned: bool, matcher: SegmentMatcher, notes: Notes) -> list[dict]:
    body = grid[cmap.header_row + 1:]
    ref_year = _ref_year(body, cmap, cmap.day_first)
    cable_cols, seg_cols = cmap.indexes("cable"), cmap.indexes("segment")
    text_cols = cmap.indexes("description")
    out: list[dict] = []
    context_cable = ""
    skipped = 0
    for offset, cells in enumerate(body):
        filled = [i for i, c in enumerate(cells) if c]
        if not filled or _looks_like_header(cells, cmap):
            continue
        if len(filled) == 1:
            only = filled[0]
            fld = cmap.field_of(only)
            if out and fld in ("description", "note", None) and not matcher.systems_in(cells[only]):
                out[-1]["description"] = f"{out[-1]['description']} {cells[only]}".strip()    # a wrapped line of the row above
                continue
            if fld in ("cable", "segment", None) or only == 0:
                context_cable = cells[only]                                                      # a group heading: "SEA-ME-WE 3"
                continue
        row = _row(cells, cmap, planned, matcher, ref_year, context_cable, cable_cols, seg_cols, text_cols)
        if row is None:
            skipped += 1
            continue
        context_cable = row["raw_cable"] or context_cable
        row["source_row"] = cmap.header_row + 2 + offset
        out.append(row)
    if skipped:
        notes.add(f"{skipped} row{'s' if skipped != 1 else ''} had no reference, date or recognisable cable and {'were' if skipped != 1 else 'was'} left out.")
    return out


def _row(cells, cmap: ColumnMap, planned: bool, matcher: SegmentMatcher, ref_year, context_cable: str, cable_cols, seg_cols, text_cols) -> dict | None:
    def one(fld: str) -> str:
        idx = cmap.indexes(fld)
        return cells[idx[0]] if idx else ""

    def dates_of(fld: str) -> CellDates:
        idx = cmap.indexes(fld)
        return _dates(cells[idx[0]], idx[0], cmap, ref_year) if idx and cells[idx[0]] else CellDates()

    raw_cable, raw_segment = _join([cells[i] for i in cable_cols]), _join([cells[i] for i in seg_cols])
    if not raw_cable and (raw_segment or text_cols) and context_cable:
        raw_cable = context_cable
    description = _description(cells, cmap, text_cols)
    ref = one("ref").strip()
    match = matcher.match(raw_cable, raw_segment) if (raw_cable or raw_segment) else Match("", "none")
    fault, window = dates_of("fault_date"), dates_of("window")
    row_dates = [dates_of(f) for f in (("planned_start", "planned_end") if planned else ("repair_start", "etr"))]
    anchored = bool(ref and not is_missing_ref(ref)) or fault.dates or window.dates or any(d.dates for d in row_dates) or match.confidence != "none"
    if not anchored:
        return None

    fault_date = fault.dates[0] if fault.dates else ""
    if len(fault.dates) > 1:
        description = f"{description} (also {', '.join(fault.dates[1:])})".strip()
    start, end = row_dates
    s_val = start.dates[0] if start.dates else (window.dates[0] if window.dates else None)
    e_val = (end.dates[-1] if len(end.dates) > 1 else end.dates[0]) if end.dates else (window.dates[-1] if len(window.dates) > 1 else None)
    if not end.dates and start.dates and len(start.dates) > 1 and not window.dates:
        e_val = start.dates[-1]                       # "12 Oct - 15 Oct" in a single start cell
    impact = None if planned else _impact(cells, cmap, description)

    row = {
        "segment_id": match.segment_id, "fault_id": ref if ref and not is_missing_ref(ref) else f"TMP-{uuid.uuid4().hex[:8].upper()}",
        "fault_date": fault_date, "repair_start": None, "estimated_repair_date": None, "planned_start": None, "planned_end": None,
        "description": description, "event_type": "planned_event" if planned else "outage", "service_impact": impact,
        "matched": bool(match.segment_id), "confidence": match.confidence, "candidates": match.candidates,
        "raw_cable": raw_cable, "raw_segment": raw_segment, "match_reason": match.why,
    }
    if planned:
        row["planned_start"], row["planned_end"] = s_val, e_val
    else:
        row["repair_start"] = s_val
        row["estimated_repair_date"] = e_val or ("TBC" if end.tbc or window.tbc else None)
    return row


def _description(cells, cmap: ColumnMap, text_cols: list[int]) -> str:
    parts = [re.sub(r"\s*\n\s*", " ", cells[i]).strip() for i in text_cols if cells[i]]
    notes = [f"{cmap.columns[i].header}: {cells[i]}" for i in cmap.indexes("note") if cells[i] and not TBC_RE.match(cells[i])]
    return " — ".join(parts + notes)


def _impact(cells, cmap: ColumnMap, description: str) -> str | None:
    col = cmap.indexes("impact")
    if col and cells[col[0]]:
        found = read_impact(cells[col[0]], True)
        if found:
            return found
    return read_impact(description, False)


# ── one fault per line (no columns at all) ────────────────────────────────────

_LINE_REF = re.compile(r"(?<![\w.-])(?=[A-Za-z0-9._/#-]*\d)(?=[A-Za-z0-9._/#-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9._/#-]{4,27}(?![\w-])")


def _line_ref(line: str) -> str:
    for m in _LINE_REF.finditer(line):
        if not read_cell(m.group()).dates:
            return m.group().rstrip(".,;:")
    return ""


def build_line_proposals(lines: list[str], planned: bool, matcher: SegmentMatcher, notes: Notes) -> list[dict]:
    """A table pasted as plain sentences — "SNI3976365 C2C Segment 3C (Korea-Japan) raised 12th Oct 2025 …" — one per
    line. The reference is the first token shaped like one, the dates are every date in the line in order, and the
    whole line is both the text matched to a segment and the description."""
    from .dates import day_first_for
    day_first, certain = day_first_for(lines)
    if not certain:
        notes.add("Dates like 12/10/2025 are read day first (12 October). Paste the dates as 12 Oct 2025 if that is wrong.")
    years = Counter(int(d[:4]) for ln in lines for d in read_cell(ln, day_first).dates)
    ref_year = years.most_common(1)[0][0] if years else None
    out: list[dict] = []
    for n, line in enumerate(lines, 1):
        ref = _line_ref(line)
        dates = read_cell(line, day_first, ref_year).dates
        match = matcher.match("", line)
        if not (ref or dates or match.confidence != "none"):
            continue
        fault, a, b = _line_dates(dates, planned)
        row = {
            "segment_id": match.segment_id, "fault_id": ref or f"TMP-{uuid.uuid4().hex[:8].upper()}", "fault_date": fault,
            "repair_start": None, "estimated_repair_date": None, "planned_start": None, "planned_end": None, "description": line.strip(),
            "event_type": "planned_event" if planned else "outage", "service_impact": None if planned else read_impact(line, False),
            "matched": bool(match.segment_id), "confidence": match.confidence, "candidates": match.candidates,
            "raw_cable": "", "raw_segment": re.sub(r"\s+", " ", line.replace(ref, "")).strip()[:120] if ref else line.strip()[:120],
            "match_reason": match.why, "source_row": n,
        }
        if planned:
            row["planned_start"], row["planned_end"] = a, b
        else:
            row["repair_start"], row["estimated_repair_date"] = a, b
        out.append(row)
    return out


def _line_dates(dates: list[str], planned: bool) -> tuple[str, str | None, str | None]:
    """(raised / fault date, first window date, last window date) from the dates found in a line, in order."""
    if planned:
        if len(dates) >= 3:
            return dates[0], dates[1], dates[-1]
        return ("", dates[0], dates[1]) if len(dates) == 2 else ("", dates[0] if dates else None, None)
    if len(dates) >= 3:
        return dates[0], dates[1], dates[-1]
    return (dates[0], None, dates[1]) if len(dates) == 2 else (dates[0] if dates else "", None, None)
