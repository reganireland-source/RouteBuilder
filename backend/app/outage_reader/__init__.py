# ─────────────────────────────────────────────────────────────────────────────
# outage_reader — a rule-based reader for pasted / uploaded outage and planned-event tables. No model, no network.
#
#   text or file  →  grid (grid.py)  →  header row + column mapping (columns.py)  →  rows with dates, refs and
#   service impact read by rule (dates.py, rows.py)  →  each cable / segment text matched to a real segment id
#   (segments.py).  Returns the same proposals the review screen has always shown, plus how the table was read.
# ─────────────────────────────────────────────────────────────────────────────
from dataclasses import dataclass, field

from .columns import FIELDS_OUTAGE, FIELDS_PLANNED, map_columns
from .grid import Source, decode_text, text_to_source, workbook_sources
from .rows import Notes, build_line_proposals, build_proposals
from .segments import SegmentMatcher

IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".heic")
SHEET_EXTENSIONS = (".xlsx", ".xlsm")
TEXT_EXTENSIONS = (".csv", ".tsv", ".txt", ".md", ".text")


@dataclass
class Upload:
    name: str
    data: bytes


@dataclass
class ReadResult:
    proposals: list[dict] = field(default_factory=list)
    sources: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    fields: dict[str, str] = field(default_factory=dict)


class UnreadableInput(ValueError):
    """The input cannot be read by rule at all (a screenshot, an old .xls). The message says what to do instead."""


def _sources(text: str | None, uploads: list[Upload], notes: Notes) -> list[Source]:
    out: list[Source] = []
    for up in uploads:
        low = up.name.lower()
        if low.endswith(IMAGE_EXTENSIONS):
            notes.add(f"{up.name}: a picture cannot be read without AI — paste the table's text, or upload it as CSV / XLSX.")
        elif low.endswith(SHEET_EXTENSIONS):
            out += workbook_sources(up.data, up.name)
        elif low.endswith((".xls", ".xlsb", ".pdf", ".doc", ".docx")):
            notes.add(f"{up.name}: this file type cannot be read — save it as XLSX or CSV, or paste the table.")
        else:
            out.append(text_to_source(decode_text(up.data), up.name))
    if text and text.strip():
        out.insert(0, text_to_source(text, "Pasted text"))
    return [s for s in out if s.grid]


def read_tables(text: str | None, uploads: list[Upload], event_type: str, matcher: SegmentMatcher, overrides: dict | None = None) -> ReadResult:
    """Read every table in the input. `overrides` is {source index (str): {"header_row", "columns", "day_first"}}."""
    planned = event_type == "planned_event"
    notes = Notes()
    sources = _sources(text, uploads, notes)
    if not sources:
        raise UnreadableInput(notes.warnings[0] if notes.warnings else "Paste a table or upload a CSV / XLSX file to read.")
    result = ReadResult(fields=dict(FIELDS_PLANNED if planned else FIELDS_OUTAGE))
    for idx, src in enumerate(sources):
        if src.format == "lines":
            _read_lines(src, idx, planned, matcher, notes, result)
            continue
        cmap = map_columns(src.grid, planned, matcher, (overrides or {}).get(str(idx)))
        proposals = build_proposals(src.grid, cmap, planned, matcher, notes)
        for p in proposals:
            p["source"] = idx
        result.proposals += proposals
        result.sources.append({
            "name": src.name, "format": src.format, "rows": len(proposals), "header_row": cmap.header_row,
            "day_first": all(cmap.day_first.values()) if cmap.day_first else True, "day_first_certain": cmap.day_first_certain,
            "columns": [{"index": c.index, "header": c.header, "field": c.field, "how": c.how, "sample": c.sample} for c in cmap.columns],
            "preview": src.grid[:6],
        })
        if not proposals:
            notes.add(f"{src.name}: no rows could be read from this table — check the column mapping.")
        if cmap.day_first and not cmap.day_first_certain:
            notes.add(f"{src.name}: dates like 12/10/2025 are read day first (12 October). Change the date order if that is wrong.")
    result.warnings = notes.warnings
    if not result.proposals and not result.warnings:
        result.warnings.append("Nothing readable was found.")
    return result


def _read_lines(src: Source, idx: int, planned: bool, matcher: SegmentMatcher, notes: Notes, result: ReadResult) -> None:
    proposals = build_line_proposals([r[0] for r in src.grid], planned, matcher, notes)
    for p in proposals:
        p["source"] = idx
    result.proposals += proposals
    result.sources.append({
        "name": src.name, "format": "lines", "rows": len(proposals), "header_row": -1, "day_first": True, "day_first_certain": True,
        "columns": [], "preview": src.grid[:6],
    })
    if not proposals:
        notes.add(f"{src.name}: no faults could be read from these lines — each needs a reference, a date or a cable name.")
