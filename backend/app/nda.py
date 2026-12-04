# ─────────────────────────────────────────────────────────────────────────────
# nda.py — InfraDev NDA cables stay out of sight of anyone who does not hold InfraDev NDA (spec §32).
#
# A cable system flagged `confidential` is a confidential project known by a code name; so are its segments and the landings
# (nodes flagged `confidential`) that exist only for it. For a viewer without InfraDev NDA the public network lists leave them out
# entirely; route search ignores them; and the forecast views show the cable only as an anonymous "NDA cable N".
# ─────────────────────────────────────────────────────────────────────────────
from fastapi import HTTPException, Request

from .forecast.access import viewer_from_request


def sees_nda(request: Request) -> bool:
    return viewer_from_request(request).sees_nda


def hidden_system_ids(systems) -> set[str]:
    return {s.id for s in systems if getattr(s, "confidential", False)}


def visible_systems(systems: list, allowed: bool) -> list:
    return systems if allowed else [s for s in systems if not getattr(s, "confidential", False)]


def visible_segments(segments: list, systems: list, allowed: bool) -> list:
    if allowed:
        return segments
    hidden = hidden_system_ids(systems)
    return [s for s in segments if s.system_id not in hidden]


def visible_nodes(nodes: list, allowed: bool) -> list:
    return nodes if allowed else [n for n in nodes if not getattr(n, "confidential", False)]


def visible_capacity(capacity: list, segments: list, systems: list, allowed: bool) -> list:
    if allowed:
        return capacity
    keep = {s.id for s in visible_segments(segments, systems, False)}
    return [c for c in capacity if c.segment_id in keep]


def require_nda_to_set(request: Request, wants_confidential: bool) -> None:
    """Only InfraDev NDA can create or change a confidential cable, node or code name."""
    if wants_confidential and not sees_nda(request):
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can create or change an InfraDev NDA cable.")
