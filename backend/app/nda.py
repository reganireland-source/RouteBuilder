# ─────────────────────────────────────────────────────────────────────────────
# nda.py — InfraDev NDA cables stay out of sight of anyone who does not hold InfraDev NDA (spec §32).
#
# A cable system flagged `confidential` is a confidential project known by a code name; so are its segments and the landings
# (nodes flagged `confidential`) that exist only for it. For a viewer without InfraDev NDA the public network lists leave them out
# entirely; route search ignores them; and the forecast views show the cable only as an anonymous "NDA cable N".
# ─────────────────────────────────────────────────────────────────────────────
from typing import Iterable, Optional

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


def require_visible(request: Optional[Request], hidden: bool, detail: str) -> None:
    """A record the viewer may not see does not exist for them: answer 404 (as the GET lists do), never 403, so the write does not
    confirm it. Use it where the target record itself is confidential; use `require_nda_to_set` (403) where the record is visible
    and only the change is NDA-only. No request (a direct call from Python, not over HTTP) means no InfraDev NDA."""
    if hidden and not (request is not None and sees_nda(request)):
        raise HTTPException(status_code=404, detail=detail)


def snapshots_use_nda_cable(snapshots: Iterable[Optional[dict]]) -> bool:
    """Does any route snapshot run over a confidential cable? Judged on the segments' `system_id`, and on their `segment_id` against
    the stored segments (so a snapshot that omits or alters the system id still counts). Ids compared stripped and upper-cased."""
    from .data_loader import load_segments, load_systems
    systems = load_systems()
    conf = {str(s.id).strip().upper() for s in systems if getattr(s, "confidential", False)}
    if not conf:
        return False
    conf_segments = {str(s.id).strip().upper() for s in load_segments() if str(s.system_id).strip().upper() in conf}
    for snap in snapshots:
        for seg in (snap or {}).get("segments") or []:
            if str(seg.get("system_id") or "").strip().upper() in conf or str(seg.get("segment_id") or "").strip().upper() in conf_segments:
                return True
    return False


def nda_ownership_error(ownership, what: str = "A segment of an InfraDev NDA cable") -> Optional[str]:
    """A confidential cable is "no rights held" (spec §32): every one of its segments carries ownership `target`. Returns the
    message for a segment that does not, else None. It is a validation error, never a silent rewrite of the value."""
    own = str(getattr(ownership, "value", ownership))
    if own == "target":
        return None
    return (f"{what} must have ownership 'target' (no rights held): an InfraDev NDA cable is never a contracted or leasable right. "
            f"Got '{own}'.")
