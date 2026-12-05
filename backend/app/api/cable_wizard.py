# ─────────────────────────────────────────────────────────────────────────────
# cable_wizard.py (API) — the Cable Wizard: build a new cable from scratch, or review a live one.
#
# Route prefix: /api/cable-wizard. The logic (document model, checks, build, all-or-nothing write)
# lives in app/cable_wizard.py; this module is the HTTP layer and the draft store.
#
# A DRAFT is a half-built cable kept server-side in the `cable_drafts` document table — outside the
# network, so it is never routed over or counted until it is published. An InfraDev NDA draft (cable
# type "nda", or any confidential landing) is invisible to a viewer without InfraDev NDA: it is left
# out of the list and every call that names it answers 404.
#
# Endpoints:
#   POST   /api/cable-wizard/estimate                default length / latency / cost / reliability
#   POST   /api/cable-wizard/check                   blocking errors + advisory warnings (never writes)
#   GET    /api/cable-wizard/drafts                  the viewer's visible drafts
#   POST   /api/cable-wizard/drafts                  save a new draft
#   GET    /api/cable-wizard/drafts/{id}             one draft
#   PUT    /api/cable-wizard/drafts/{id}             replace a draft's document
#   DELETE /api/cable-wizard/drafts/{id}             discard a draft
#   POST   /api/cable-wizard/drafts/{id}/publish     re-check, then write system + landings + segments
#   GET    /api/cable-wizard/from-system/{id}        a review document built from the live cable
#   POST   /api/cable-wizard/review/{id}             start (or reopen) the review draft for a cable
#
# Auth: writes (and the POST helpers, which are reference-data edits too) sit behind the same
# admin guard as every other reference write (app/main.py). GETs are open reads, narrowed by NDA.
# ─────────────────────────────────────────────────────────────────────────────
import threading
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

from .. import cable_wizard as wiz
from .. import nda
from ..data_loader import delete_cable_draft_row, load_cable_drafts, upsert_cable_draft
from ..forecast.access import viewer_from_request
from ..models import CableDraft, SegmentType

router = APIRouter(prefix="/cable-wizard", tags=["cable-wizard"])

# One publish at a time: the checks and the write must see the same network.
_publish_lock = threading.Lock()


class LatLng(BaseModel):
    lat: float
    lng: float


class EstimateRequest(BaseModel):
    start: LatLng
    end: LatLng
    type: SegmentType = SegmentType.wet


class ReviewBody(BaseModel):
    doc: Optional[wiz.WizardDoc] = None
    step: str = "cable"


@router.post("/estimate")
def estimate(body: EstimateRequest) -> dict:
    """POST /api/cable-wizard/estimate — the default numbers for a segment between two points:
    {length_km, latency, cost_weight, reliability}."""
    return wiz.estimate(body.start.lat, body.start.lng, body.end.lat, body.end.lng, body.type)


@router.post("/check", response_model=wiz.CheckResult)
def check(doc: wiz.WizardDoc, request: Request):
    """POST /api/cable-wizard/check — every blocking error and advisory warning for a wizard document. Never writes."""
    return wiz.check(doc, viewer_from_request(request))


# ── Drafts ────────────────────────────────────────────────────────────────────

def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _doc_of(draft: CableDraft) -> Optional[wiz.WizardDoc]:
    try:
        return wiz.WizardDoc.model_validate(draft.doc)
    except Exception:
        return None


def _visible(draft: CableDraft, viewer) -> bool:
    if viewer.sees_nda:
        return True
    doc = _doc_of(draft)
    return doc is not None and not wiz.is_nda_doc(doc)      # an unreadable document is treated as hidden


def _find(draft_id: str, viewer) -> CableDraft:
    for d in load_cable_drafts():
        if d.id == draft_id and _visible(d, viewer):
            return d
    raise HTTPException(status_code=404, detail=f"Draft '{draft_id}' not found")


def _summary(draft: CableDraft, viewer, ref: wiz.Reference) -> wiz.DraftSummary:
    doc = _doc_of(draft) or wiz.WizardDoc()
    result = wiz.check(doc, viewer, ref)
    return wiz.DraftSummary(
        id=draft.id, title=wiz.title_of(doc), mode=doc.mode, cable_type=doc.system.cable_type,
        system_id=doc.system.id.strip() or None, author=draft.author, updated_at=draft.updated_at, step=draft.step,
        errors=len(result.errors), warnings=len(result.warnings))


def _full(draft: CableDraft, viewer, ref: wiz.Reference) -> wiz.Draft:
    doc = _doc_of(draft) or wiz.WizardDoc()
    return wiz.Draft(**_summary(draft, viewer, ref).model_dump(), doc=doc)


def _new_id() -> str:
    taken = {d.id for d in load_cable_drafts()}
    while True:
        draft_id = "cwd-" + uuid.uuid4().hex[:8]
        if draft_id not in taken:
            return draft_id


@router.get("/drafts", response_model=list[wiz.DraftSummary])
def list_drafts(request: Request):
    """GET /api/cable-wizard/drafts — the drafts the viewer may see (an NDA draft only to InfraDev NDA), newest first."""
    viewer = viewer_from_request(request)
    ref = wiz.Reference.load()
    drafts = sorted((d for d in load_cable_drafts() if _visible(d, viewer)), key=lambda d: d.updated_at, reverse=True)
    return [_summary(d, viewer, ref) for d in drafts]


@router.post("/drafts", response_model=wiz.Draft, status_code=201)
def create_draft(body: wiz.DraftBody, request: Request):
    """POST /api/cable-wizard/drafts — save a new draft. A viewer without InfraDev NDA may not save an NDA one (403)."""
    nda.require_nda_to_set(request, wiz.is_nda_doc(body.doc))
    viewer = viewer_from_request(request)
    draft = upsert_cable_draft(CableDraft(id=_new_id(), step=body.step, author=viewer.user or "", updated_at=_now(),
                                          doc=body.doc.model_dump(mode="json")))
    return _full(draft, viewer, wiz.Reference.load())


@router.get("/drafts/{draft_id}", response_model=wiz.Draft)
def get_draft(draft_id: str, request: Request):
    viewer = viewer_from_request(request)
    return _full(_find(draft_id, viewer), viewer, wiz.Reference.load())


@router.put("/drafts/{draft_id}", response_model=wiz.Draft)
def update_draft(draft_id: str, body: wiz.DraftBody, request: Request):
    """PUT /api/cable-wizard/drafts/{id} — replace the draft's document and step (the author stays the first saver)."""
    viewer = viewer_from_request(request)
    old = _find(draft_id, viewer)
    nda.require_nda_to_set(request, wiz.is_nda_doc(body.doc))
    draft = upsert_cable_draft(old.model_copy(update={"step": body.step, "updated_at": _now(), "doc": body.doc.model_dump(mode="json")}))
    return _full(draft, viewer, wiz.Reference.load())


@router.delete("/drafts/{draft_id}", status_code=204)
def delete_draft(draft_id: str, request: Request):
    draft = _find(draft_id, viewer_from_request(request))
    delete_cable_draft_row(draft.id)
    return Response(status_code=204)


@router.post("/drafts/{draft_id}/publish")
def publish_draft(draft_id: str, request: Request):
    """POST /api/cable-wizard/drafts/{id}/publish — run the checks again; any error answers HTTP 422 with
    {errors, warnings} and writes nothing. Otherwise write the system, the new (and, in review, the changed) landings and the
    segments in one go, delete the draft and return what was created and updated."""
    viewer = viewer_from_request(request)
    with _publish_lock:
        draft = _find(draft_id, viewer)
        doc = _doc_of(draft)
        if doc is None:
            raise HTTPException(status_code=422, detail="The draft's document cannot be read.")
        ref = wiz.Reference.load()
        result = wiz.check(doc, viewer, ref)
        if result.errors:
            return JSONResponse(status_code=422, content=result.model_dump(mode="json"))
        try:
            built = wiz.build(doc, viewer, ref)
            wiz.commit(built)
        except (ValueError, TypeError) as exc:      # unreachable after a clean check; kept so a model surprise is a 422, not a 500
            return JSONResponse(status_code=422, content={"errors": [{"step": "review", "field": None, "ref": None, "message": str(exc)[:300]}],
                                                          "warnings": []})
        except Exception:
            raise HTTPException(status_code=500, detail="The cable could not be saved; nothing was changed.") from None
        delete_cable_draft_row(draft.id)
    return {
        "system": built.system.model_dump(mode="json"),
        "created_nodes": [n.id for n in built.new_nodes],
        "updated_nodes": [n.id for n in built.updated_nodes],
        "created_segments": [s.id for s in built.new_segments],
        "updated_segments": [s.id for s in built.updated_segments],
        "warnings": [w.model_dump(mode="json") for w in result.warnings],
    }


# ── Review ────────────────────────────────────────────────────────────────────

@router.get("/from-system/{system_id}", response_model=wiz.WizardDoc)
def from_system(system_id: str, request: Request):
    """GET /api/cable-wizard/from-system/{id} — the review document for a live cable. 404 when it does not exist or is an
    InfraDev NDA cable the viewer may not see."""
    doc = wiz.from_system(system_id.strip().upper(), viewer_from_request(request))
    if doc is None:
        raise HTTPException(status_code=404, detail=f"System '{system_id}' not found")
    return doc


@router.post("/review/{system_id}", response_model=wiz.Draft)
def start_review(system_id: str, request: Request, body: Optional[ReviewBody] = None):
    """POST /api/cable-wizard/review/{id} — start the review draft for a cable, or return the one already open for it.
    The body's document is used when given; otherwise the draft starts from the live cable."""
    viewer = viewer_from_request(request)
    system_id = system_id.strip().upper()
    ref = wiz.Reference.load()
    live = wiz.from_system(system_id, viewer, ref)
    if live is None:
        raise HTTPException(status_code=404, detail=f"System '{system_id}' not found")
    for d in sorted(load_cable_drafts(), key=lambda x: x.updated_at, reverse=True):
        doc = _doc_of(d)
        if doc is not None and doc.mode == "review" and doc.system.id.strip().upper() == system_id and _visible(d, viewer):
            return _full(d, viewer, ref)
    doc = body.doc if body and body.doc else live
    if doc.mode != "review" or doc.system.id.strip().upper() != system_id:
        raise HTTPException(status_code=422, detail="The document is not a review of this cable.")
    nda.require_nda_to_set(request, wiz.is_nda_doc(doc))
    draft = upsert_cable_draft(CableDraft(id=_new_id(), step=(body.step if body else "cable"), author=viewer.user or "",
                                          updated_at=_now(), doc=doc.model_dump(mode="json")))
    return _full(draft, viewer, ref)
