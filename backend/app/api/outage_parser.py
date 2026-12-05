# ─────────────────────────────────────────────────────────────────────────────
# outage_parser.py — bulk outage / planned-event entry from a pasted or uploaded table. No AI.
#
# Route: POST /api/outages/parse  (registered under "/api" in main.py).
#
# A network engineer pastes (or uploads as CSV / XLSX) their current outage table — or a planned-events
# (scheduled maintenance) table. Tables are mostly structured but never identical: the columns, their order,
# their headers and the date formats all vary. app/outage_reader reads the table by rule:
#   1. splits it into rows and cells (tab / comma / semicolon / pipe / spaced columns / one line per fault),
#   2. finds the header row and maps each column to a field — by its header, else by what is in it,
#   3. reads dates, reference numbers and service impact out of the cells,
#   4. matches each cable / segment description to a real segment id, with a confidence.
# It returns PROPOSED rows plus how the table was read (which column became which field), so the screen can show
# the mapping and let the person correct it. A corrected mapping is sent back in `mappings` and the table is
# read again. It never writes data: the save is the separate destructive PUT /api/outages?event_type=....
#
# Request (multipart form):
#   text        pasted table (optional)
#   files       CSV / TXT / XLSX files (optional, repeatable) — pictures and PDFs cannot be read without AI
#   event_type  "outage" (default) | "planned_event"
#   mappings    JSON {"<table #>": {"header_row": int, "columns": {"<col #>": "<field>" | ""}, "day_first": bool}}
#               — the person's corrections (optional)
# Response:
#   { proposals: [...], existing_count, sources: [{name, format, rows, header_row, columns[], day_first, ...}],
#     warnings: [...], fields: {field: label} }
#
# Confidence per row: "high" one clear segment · "low" best guess / several plausible (amber) · "none" no match.
# Auth: admin-only — a POST, so the admin_write_guard middleware requires x-admin-token when ADMIN_KEY is set.
# ─────────────────────────────────────────────────────────────────────────────
import json
import logging

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from .. import nda
from ..data_loader import load_nodes, load_outages, load_segments, load_systems
from ..outage_reader import ReadResult, SegmentMatcher, UnreadableInput, Upload, read_tables

router = APIRouter()
logger = logging.getLogger("routebuilder.outage_parser")

# Combined cap across all uploaded files. Kept in step with the body-size middleware in main.py.
_MAX_UPLOAD_TOTAL = 25 * 1024 * 1024  # 25 MB


def _matcher(allowed: bool = False) -> SegmentMatcher:
    """Matches against the network the caller may see: without InfraDev NDA, no confidential landing, cable or segment, so a proposal
    never names one."""
    systems = load_systems()
    return SegmentMatcher(nda.visible_nodes(load_nodes(), allowed), nda.visible_systems(systems, allowed),
                          nda.visible_segments(load_segments(), systems, allowed))


def _overrides(raw: str | None) -> dict:
    if not raw or not raw.strip():
        return {}
    try:
        data = json.loads(raw)
    except ValueError:
        raise HTTPException(status_code=400, detail="`mappings` must be JSON.")
    return data if isinstance(data, dict) else {}


async def _uploads(files: list[UploadFile] | None) -> list[Upload]:
    out, total = [], 0
    for f in files or []:
        raw = await f.read()
        total += len(raw)
        if total > _MAX_UPLOAD_TOTAL:
            raise HTTPException(status_code=413, detail="Uploaded files too large (max 25 MB total).")
        if raw:
            out.append(Upload(f.filename or "upload", raw))
    return out


@router.post("/outages/parse")
async def parse_outages(
    text: str = Form(None),
    files: list[UploadFile] = File(None),
    event_type: str = Form("outage"),
    mappings: str = Form(None),
    request: Request = None,  # type: ignore[assignment]
):
    """POST /api/outages/parse — read a pasted/uploaded outage OR planned-event table into proposed rows
    (does NOT save). See the file header for the request and response shape."""
    event_type = event_type if event_type == "planned_event" else "outage"
    allowed = request is not None and nda.sees_nda(request)
    uploads = await _uploads(files)
    try:
        result: ReadResult = read_tables(text, uploads, event_type, _matcher(allowed), _overrides(mappings))
    except UnreadableInput as e:
        raise HTTPException(status_code=422, detail=str(e))
    except ValueError as e:                      # an unopenable workbook
        raise HTTPException(status_code=400, detail=str(e))
    existing_count = len([o for o in nda.visible_outages(load_outages(), load_segments(), load_systems(), allowed) if o.event_type == event_type])
    return {
        "proposals": result.proposals, "existing_count": existing_count, "sources": result.sources,
        "warnings": result.warnings, "fields": result.fields,
    }
