# ─────────────────────────────────────────────────────────────────────────────
# outage_reader/grid.py — turn whatever was pasted or uploaded into rows and cells.
#
# Pasted text arrives in many shapes: tab-separated (copied from Excel or a web table), comma / semicolon CSV,
# a markdown or box-drawn table with | bars, columns lined up with runs of spaces, or just one fault per line.
# The delimiter is detected from the lines themselves (the one that splits most lines into the same number of
# cells wins). Spreadsheets are read with openpyxl: dates become ISO text, merged cells repeat down their rows.
# ─────────────────────────────────────────────────────────────────────────────
import csv
import io
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime

MAX_ROWS = 2000

Grid = list[list[str]]


@dataclass
class Source:
    """One table read from the input (a paste, a CSV file, or one sheet of a workbook)."""
    name: str
    format: str                              # 'tab' | 'comma' | 'semicolon' | 'pipe' | 'spaces' | 'lines' | 'xlsx'
    grid: Grid = field(default_factory=list)


def _clean(cell: object) -> str:
    return re.sub(r"[ \t]+", " ", str(cell or "").replace("\xa0", " ").replace("​", "")).strip()


def _pad(rows: Grid) -> Grid:
    width = max((len(r) for r in rows), default=0)
    return [r + [""] * (width - len(r)) for r in rows]


def _drop_empty(rows: Grid) -> Grid:
    return [r for r in rows if any(c for c in r)]


def _consistent(counts: list[int], need: float = 0.6) -> int:
    """The cell count most lines agree on (≥ 2), or 0 when lines do not agree enough to call it a table."""
    if not counts:
        return 0
    n, freq = Counter(counts).most_common(1)[0]
    return n if n >= 2 and freq / len(counts) >= need else 0


_RULE_LINE = re.compile(r"^[\s|:+\-=─━│┃┌┐└┘├┤┬┴┼╔╗╚╝║═]+$")


def _split_pipes(lines: list[str]) -> Grid:
    rows: Grid = []
    for line in lines:
        if _RULE_LINE.match(line):
            continue
        cells = re.split(r"[|│┃║]", line.strip())
        if cells and not cells[0].strip():
            cells = cells[1:]
        if cells and not cells[-1].strip():
            cells = cells[:-1]
        rows.append([_clean(c) for c in cells])
    return rows


def text_to_source(text: str, name: str = "Pasted text") -> Source:
    """Detect the layout of pasted text and split it into a grid."""
    text = text.replace("﻿", "").replace("\r\n", "\n").replace("\r", "\n")
    lines = [ln for ln in text.split("\n") if ln.strip()][:400]
    if not lines:
        return Source(name, "lines", [])
    sample = lines[:60]

    tabs = [ln.count("\t") + 1 for ln in sample]
    if sum(1 for n in tabs if n > 1) / len(sample) >= 0.6:
        rows = list(csv.reader(io.StringIO(text), delimiter="\t"))
        return Source(name, "tab", _pad(_drop_empty([[_clean(c) for c in r] for r in rows])[:MAX_ROWS]))

    bars = [len(re.split(r"[|│┃║]", ln.strip().strip("|│┃║"))) for ln in sample if not _RULE_LINE.match(ln)]
    if bars and _consistent(bars):
        rows = _split_pipes([ln for ln in text.split("\n") if ln.strip()])
        return Source(name, "pipe", _pad(_drop_empty(rows)[:MAX_ROWS]))

    for delim, label in ((",", "comma"), (";", "semicolon")):
        counts = [len(next(csv.reader([ln], delimiter=delim))) for ln in sample]
        if _consistent(counts):
            rows = list(csv.reader(io.StringIO(text), delimiter=delim))
            return Source(name, label, _pad(_drop_empty([[_clean(c) for c in r] for r in rows])[:MAX_ROWS]))

    spaced = [len(re.split(r"\s{2,}", ln.strip())) for ln in sample]
    if _consistent(spaced):
        rows = [[_clean(c) for c in re.split(r"\s{2,}", ln.strip())] for ln in text.split("\n") if ln.strip()]
        return Source(name, "spaces", _pad(rows[:MAX_ROWS]))

    return Source(name, "lines", [[_clean(ln)] for ln in text.split("\n") if ln.strip()][:MAX_ROWS])


def _cell_text(v: object) -> str:
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return _clean(v)


def workbook_sources(data: bytes, filename: str) -> list[Source]:
    """One Source per sheet that has at least two filled rows. Raises ValueError for an unreadable file."""
    from openpyxl import load_workbook
    try:
        wb = load_workbook(io.BytesIO(data), data_only=True)
    except Exception as e:                                          # noqa: BLE001 — any parse failure is "not a workbook"
        raise ValueError(f"{filename}: could not be opened as an Excel workbook ({type(e).__name__}).") from e
    out: list[Source] = []
    for ws in wb.worksheets:
        if ws.sheet_state != "visible":
            continue
        values = [[_cell_text(c) for c in row] for row in ws.iter_rows(values_only=True)]
        for rng in ws.merged_cells.ranges:                          # a cable name merged down several rows
            if rng.max_row > rng.min_row and rng.min_row - 1 < len(values) and rng.min_col - 1 < len(values[rng.min_row - 1]):
                top = values[rng.min_row - 1][rng.min_col - 1]
                for r in range(rng.min_row, min(rng.max_row, len(values))):
                    if rng.min_col - 1 < len(values[r]) and not values[r][rng.min_col - 1]:
                        values[r][rng.min_col - 1] = top
        rows = _pad(_drop_empty(values)[:MAX_ROWS])
        if len(rows) >= 2:
            out.append(Source(f"{filename} · {ws.title}" if len(wb.worksheets) > 1 else filename, "xlsx", rows))
    return out


def decode_text(data: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1", errors="replace")
