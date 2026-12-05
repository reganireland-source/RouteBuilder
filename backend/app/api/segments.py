# ─────────────────────────────────────────────────────────────────────────────
# segments.py — CRUD for segments (the cable hops that connect nodes).
#
# Route prefix: /api/segments  (this router has prefix="/segments"; main.py
# mounts it under "/api", so the paths are /api/segments...).
#
# Domain: a "segment" is one cable hop between two nodes — the edges of the
# routing graph. type is "wet" (submarine cable) or "terrestrial" (over land).
# A segment usually belongs to a "system" (a named submarine cable such as EAC
# or C2C) via system_id, and carries routing weights (length_km, latency,
# reliability, cost_weight) and an ownership type. IDs are normalised on write
# via normalize_id.
#
# Endpoints:
#   GET    /api/segments               — list all segments.
#   POST   /api/segments               — create a segment.
#   PUT    /api/segments/{segment_id}  — patch a segment.
#   DELETE /api/segments/{segment_id}  — delete a segment.
# ─────────────────────────────────────────────────────────────────────────────
from fastapi import APIRouter, HTTPException, Request
from .. import nda
from ..models import CableSegment, CableSegmentUpdate
from ..data_loader import load_segments, load_systems, save_segments
from ..id_utils import merge_validated, normalize_id

router = APIRouter(prefix="/segments", tags=["segments"])


def _confidential_systems() -> set[str]:
    return nda.hidden_system_ids(load_systems())


def _on_nda_cable(system_id) -> bool:
    """Whether a segment's system_id names an InfraDev NDA cable (compared the way ids are stored: stripped and upper-cased)."""
    return bool(system_id) and str(system_id).strip().upper() in _confidential_systems()


def _require_target_on_nda_cable(system_id, ownership) -> None:
    """A segment of an InfraDev NDA cable must carry ownership `target` (422, with the reason; the value is never rewritten)."""
    if _on_nda_cable(system_id):
        problem = nda.nda_ownership_error(ownership)
        if problem:
            raise HTTPException(status_code=422, detail=problem)


@router.get("", response_model=list[CableSegment])
def get_segments(request: Request):
    """GET /api/segments — list all cable segments.

    Params: none.
    Response: a JSON array of CableSegment objects (the graph edges).

    Auth: public read endpoint; no token required.
    """
    # Segments of InfraDev NDA cables are left out for anyone without InfraDev NDA (spec §32).
    return nda.visible_segments(load_segments(), load_systems(), nda.sees_nda(request))


@router.post("", response_model=CableSegment, status_code=201)
def create_segment(segment: CableSegment, request: Request):
    """POST /api/segments — create a new cable segment.

    Params: request body is a CableSegment (id, system_id, start/end node ids,
    type wet|terrestrial, routing weights, ...).
    Response: the created CableSegment (HTTP 201). Returns HTTP 409 if the
    (normalised) id already exists, HTTP 422 if the segment is on an InfraDev NDA
    cable and its ownership is not 'target'.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    # A segment of an InfraDev NDA cable is InfraDev NDA's to create (spec §32). Normalise the id before the uniqueness check
    # (same as nodes/systems).
    nda.require_nda_to_set(request, _on_nda_cable(segment.system_id))
    _require_target_on_nda_cable(segment.system_id, segment.ownership)
    segment = segment.model_copy(update={"id": normalize_id(segment.id, "segment")})
    segments = load_segments()
    if any(s.id == segment.id for s in segments):
        raise HTTPException(status_code=409, detail=f"Segment '{segment.id}' already exists")
    segments.append(segment)
    save_segments(segments)
    return segment


@router.put("/{segment_id}", response_model=CableSegment)
def update_segment(segment_id: str, updates: CableSegmentUpdate, request: Request):
    """PUT /api/segments/{segment_id} — partially update a segment.

    Params:
      - segment_id (path): which segment to update.
      - request body: a CableSegmentUpdate with only the fields to change.
    Response: the updated CableSegment. Returns HTTP 404 if unknown, HTTP 422 if the merged
    record breaks a model rule or leaves an InfraDev NDA cable's segment without ownership 'target'.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    # Review finding #7: create_segment() stores normalize_id(id) (upper-cased),
    # so the path id MUST be normalised the same way before comparing —
    # otherwise a segment created as "EAC-S1" would 404 at PUT
    # /api/segments/eac-s1.
    segment_id = normalize_id(segment_id, "segment")
    segments = load_segments()
    for i, seg in enumerate(segments):
        if seg.id == segment_id:
            # A segment of an InfraDev NDA cable is InfraDev NDA's to change, and so is moving one onto such a cable.
            changes = updates.model_dump(exclude_unset=True)
            nda.require_nda_to_set(request, _on_nda_cable(seg.system_id) or _on_nda_cable(changes.get("system_id")))
            # Merge only supplied fields onto the existing segment and re-run the model's validators (422 on a bad combination).
            updated = merge_validated(CableSegment, seg, changes)
            # Changing the cable or the ownership must leave an NDA cable's segment at `target` (a stored legacy mismatch does not
            # block unrelated edits such as a verification status).
            if "system_id" in changes or "ownership" in changes:
                _require_target_on_nda_cable(updated.system_id, updated.ownership)
            segments[i] = updated
            save_segments(segments)
            return updated
    raise HTTPException(status_code=404, detail=f"Segment '{segment_id}' not found")


@router.delete("/{segment_id}", status_code=204)
def delete_segment(segment_id: str, request: Request):
    """DELETE /api/segments/{segment_id} — delete a segment.

    Params: segment_id (path) — which segment to remove.
    Response: empty body, HTTP 204 on success. Returns HTTP 404 if unknown.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    # Review finding #7: normalise the path id so DELETE matches the identity
    # create_segment() stored (see update_segment above).
    segment_id = normalize_id(segment_id, "segment")
    segments = load_segments()
    gone = next((s for s in segments if s.id == segment_id), None)
    if gone is not None:
        nda.require_nda_to_set(request, _on_nda_cable(gone.system_id))    # an NDA cable's segment is InfraDev NDA's
    new_segments = [s for s in segments if s.id != segment_id]
    # No rows removed => id did not exist.
    if len(new_segments) == len(segments):
        raise HTTPException(status_code=404, detail=f"Segment '{segment_id}' not found")
    save_segments(new_segments)
