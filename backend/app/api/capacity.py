# ─────────────────────────────────────────────────────────────────────────────
# capacity.py — CRUD for per-segment spectrum/wavelength capacity.
#
# Route prefix: /api/capacity  (this router has no prefix of its own; the paths
# below already start with "/capacity", and main.py mounts the router under
# "/api").
#
# Domain: "capacity" = how much bandwidth (available spectrum / wavelengths,
# measured in Tbps here) exists on a cable segment. A "segment" is one cable hop
# between two nodes. Each capacity record is keyed by its segment_id (one record
# per segment) and stores total_capacity_t, available_capacity_t (Free) and
# reserved_capacity_t; Used is derived (Total - Free - Reserved). The
# route-search pathfinder reads Free only — reserved capacity can't carry a
# new circuit.
#
# Endpoints:
#   GET    /api/capacity                — list every segment's capacity record.
#   POST   /api/capacity                — create a capacity record for a segment.
#   PUT    /api/capacity/{segment_id}   — patch an existing capacity record.
#   DELETE /api/capacity/{segment_id}   — remove a capacity record.
#   POST   /api/capacity/limit-free?system_id=&max_t=&apply= — cap the Free capacity of every segment of a cable at max_t (preview first).
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from .. import nda
from pydantic import ValidationError
from ..data_loader import load_capacity, load_segments, load_systems, save_capacity, upsert_capacity
from ..models import SegmentCapacity, SegmentCapacityUpdate

router = APIRouter()


def _on_nda_cable(segment_id: str) -> bool:
    """Whether a capacity record's segment belongs to an InfraDev NDA cable. Ids are compared stripped and upper-cased, as the
    segment writes do (seed ids are mixed-case: G4)."""
    hidden = {str(i).strip().upper() for i in nda.hidden_system_ids(load_systems())}
    if not hidden:
        return False
    key = str(segment_id).strip().upper()
    return any(str(s.id).strip().upper() == key and str(s.system_id).strip().upper() in hidden for s in load_segments())


def _segment_exists(segment_id: str) -> bool:
    key = str(segment_id).strip().upper()
    return any(str(s.id).strip().upper() == key for s in load_segments())


def _guard(request: Optional[Request], segment_id: str) -> None:
    """Capacity of a confidential cable's segment is hidden by GET, so for a viewer without InfraDev NDA the record does not exist:
    404, the same as for an id with no record (see nda.require_visible)."""
    nda.require_visible(request, _on_nda_cable(segment_id), f"Capacity entry for '{segment_id}' not found")


@router.get("/capacity", response_model=list[SegmentCapacity])
def get_capacity(request: Request):
    """GET /api/capacity — list all segment capacity records.

    Params: none.
    Response: a JSON array of SegmentCapacity objects, one per segment that has
    a capacity record (segment_id, total_capacity_t, available_capacity_t,
    reserved_capacity_t).

    Auth: public read endpoint; no token required.
    """
    return nda.visible_capacity(load_capacity(), load_segments(), load_systems(), nda.sees_nda(request))


@router.post("/capacity", response_model=SegmentCapacity, status_code=201)
def create_capacity(entry: SegmentCapacity, request: Request = None):  # type: ignore[assignment]
    """POST /api/capacity — create a capacity record for one segment.

    Params: request body is a SegmentCapacity JSON object (segment_id plus the
    total/available Tbps figures).
    Response: the created SegmentCapacity (HTTP 201). Returns HTTP 409 if a
    record for that segment_id already exists (capacity is one-per-segment).

    NDA: a segment of an InfraDev NDA cable has no capacity record for a caller
    without InfraDev NDA: HTTP 404, nothing written (GET leaves those rows out).
    A segment_id that matches no segment at all answers the same 404 (no
    existence oracle), and nothing is written.

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    _guard(request, entry.segment_id)
    # An id that names no segment answers exactly like a hidden one (404, same text), so the status does not tell which ids exist.
    if not _segment_exists(entry.segment_id):
        raise HTTPException(status_code=404, detail=f"Capacity entry for '{entry.segment_id}' not found")
    capacity = load_capacity()
    # Reject duplicates: capacity is keyed by segment_id, one record per segment.
    if any(c.segment_id == entry.segment_id for c in capacity):
        raise HTTPException(status_code=409, detail=f"Capacity entry for '{entry.segment_id}' already exists")
    capacity.append(entry)
    save_capacity(capacity)
    return entry


@router.post("/capacity/limit-free")
def limit_free(system_id: str, max_t: float, request: Request, apply: bool = False):
    """POST /api/capacity/limit-free — cap the Free capacity of every segment of one cable.

    Params (query): system_id (the cable), max_t (Tbps: 0.1 is 100G), apply (default false: only PREVIEW).
    A segment whose Free is already at or under max_t is left alone, so Free ends up between 0 and max_t. Total and Reserved are not touched, so the
    Free + Reserved <= Total rule still holds.
    Response: {applied, system_id, max_t, changes: [{segment_id, name, free_t, new_free_t}], unchanged}. 404 for an unknown cable (and for a
    confidential one to someone without InfraDev NDA).

    Auth: a write, so the central guard needs the admin token (also for the preview).
    """
    if max_t < 0:
        raise HTTPException(status_code=422, detail="The limit cannot be negative")
    key = system_id.strip().upper()
    hidden = {str(i).strip().upper() for i in nda.hidden_system_ids(load_systems())} if not nda.sees_nda(request) else set()
    if not any(str(s.id).strip().upper() == key for s in load_systems()) or key in hidden:
        raise HTTPException(status_code=404, detail=f"Cable '{system_id}' not found")
    seg_ids = {str(s.id).strip().upper(): s for s in load_segments() if str(s.system_id).strip().upper() == key}
    changes, unchanged = [], 0
    for c in load_capacity():
        seg = seg_ids.get(str(c.segment_id).strip().upper())
        if seg is None:
            continue
        if c.available_capacity_t <= max_t + 1e-12:
            unchanged += 1
            continue
        changes.append({"segment_id": c.segment_id, "name": seg.name, "free_t": c.available_capacity_t, "new_free_t": max_t})
        if apply:
            upsert_capacity(c.model_copy(update={"available_capacity_t": max_t}))
    return {"applied": bool(apply), "system_id": system_id, "max_t": max_t, "changes": changes, "unchanged": unchanged}


@router.put("/capacity/{segment_id}", response_model=SegmentCapacity)
def update_capacity(segment_id: str, updates: SegmentCapacityUpdate, request: Request = None):  # type: ignore[assignment]
    """PUT /api/capacity/{segment_id} — partially update a capacity record.

    Params:
      - segment_id (path): which segment's capacity record to update.
      - request body: a SegmentCapacityUpdate with only the fields to change.
    Response: the updated SegmentCapacity. Returns HTTP 404 if no record exists
    for that segment_id, HTTP 422 if the merged record breaks Free + Reserved
    <= Total (e.g. raising Reserved alone past what Total allows).

    NDA: a segment of an InfraDev NDA cable has no capacity record for a caller
    without InfraDev NDA: HTTP 404, nothing written (GET leaves those rows out).

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    _guard(request, segment_id)
    capacity = load_capacity()
    for i, cap in enumerate(capacity):
        if cap.segment_id == segment_id:
            # Merge only the explicitly-supplied fields (exclude_unset) onto the
            # existing record so omitted fields keep their current values, then
            # re-validate the result: model_copy() alone does not, so a
            # one-field change could otherwise break Free + Reserved <= Total
            # (review finding #11).
            merged = {**cap.model_dump(), **updates.model_dump(exclude_unset=True)}
            try:
                updated = SegmentCapacity.model_validate(merged)
            except ValidationError as exc:
                raise HTTPException(status_code=422, detail=exc.errors()[0]["msg"].removeprefix("Value error, ")) from None
            capacity[i] = updated
            save_capacity(capacity)
            return updated
    raise HTTPException(status_code=404, detail=f"Capacity entry for '{segment_id}' not found")


@router.delete("/capacity/{segment_id}", status_code=204)
def delete_capacity(segment_id: str, request: Request = None):  # type: ignore[assignment]
    """DELETE /api/capacity/{segment_id} — delete a segment's capacity record.

    Params: segment_id (path) — which record to remove.
    Response: empty body, HTTP 204 on success. Returns HTTP 404 if there was no
    record for that segment_id.

    NDA: a segment of an InfraDev NDA cable has no capacity record for a caller
    without InfraDev NDA: HTTP 404, nothing written (GET leaves those rows out).

    Auth: requires the x-admin-token header when ADMIN_KEY is set — enforced
    centrally by the admin_write_guard middleware in app/main.py, not here.
    """
    _guard(request, segment_id)
    capacity = load_capacity()
    new_capacity = [c for c in capacity if c.segment_id != segment_id]
    # If nothing was filtered out, the id did not exist — surface a 404.
    if len(new_capacity) == len(capacity):
        raise HTTPException(status_code=404, detail=f"Capacity entry for '{segment_id}' not found")
    save_capacity(new_capacity)
