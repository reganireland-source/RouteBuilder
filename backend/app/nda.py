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


def _key(value) -> str:
    """An id compared the way ids are stored elsewhere in the NDA guards: stripped and upper-cased (seed ids are mixed-case)."""
    return str(value or "").strip().upper()


def hidden_node_keys(nodes) -> set[str]:
    return {_key(n.id) for n in nodes if getattr(n, "confidential", False)}


def hidden_segment_keys(segments, systems) -> set[str]:
    """Keys of the segments of confidential cables."""
    hidden = {_key(i) for i in hidden_system_ids(systems)}
    return {_key(s.id) for s in segments if _key(s.system_id) in hidden}


def visible_outages(outages: list, segments: list, systems: list, allowed: bool) -> list:
    """Outages and planned events on a segment of a confidential cable are left out for a viewer without InfraDev NDA."""
    if allowed:
        return outages
    hidden = hidden_segment_keys(segments, systems)
    return [o for o in outages if _key(o.segment_id) not in hidden]


def note_is_hidden(note, hidden_nodes: set[str], hidden_segments: set[str]) -> bool:
    return (note.node_id is not None and _key(note.node_id) in hidden_nodes) or (note.segment_id is not None and _key(note.segment_id) in hidden_segments)


def visible_notes(notes: list, nodes: list, segments: list, systems: list, allowed: bool) -> list:
    """Solution notes attached to a confidential landing, or to a segment of a confidential cable, are left out."""
    if allowed:
        return notes
    hn, hs = hidden_node_keys(nodes), hidden_segment_keys(segments, systems)
    return [n for n in notes if not note_is_hidden(n, hn, hs)]


def visible_note_categories(categories: list, notes: list, nodes: list, segments: list, systems: list, allowed: bool) -> list:
    """A note category that only confidential notes use (so its label may name a hidden cable) is left out with them. A category
    nobody uses yet stays."""
    if allowed:
        return categories
    hn, hs = hidden_node_keys(nodes), hidden_segment_keys(segments, systems)
    used_hidden = {n.category_id for n in notes if note_is_hidden(n, hn, hs)}
    used_visible = {n.category_id for n in notes if not note_is_hidden(n, hn, hs)}
    return [c for c in categories if c.id not in used_hidden or c.id in used_visible]


_RULE_LISTS = ("disallowed_pairs", "allowed_pairs", "allowed_handoff_segments")


def _rule_entry_hidden(entry, hidden_systems: set[str], hidden_segments: set[str]) -> bool:
    if hasattr(entry, "segment_id"):
        return _key(entry.segment_id) in hidden_segments
    return _key(entry.system_a) in hidden_systems or _key(entry.system_b) in hidden_systems


def _rule_filtered(rule, hidden_systems: set[str], hidden_segments: set[str]):
    """The rule with every pair naming a confidential cable, and every handoff segment of one, taken out."""
    return rule.model_copy(update={
        k: [e for e in getattr(rule, k) if not _rule_entry_hidden(e, hidden_systems, hidden_segments)] for k in _RULE_LISTS})


def hidden_rule_entries(rule, segments: list, systems: list) -> dict[str, list]:
    """The pairs and handoff segments of a rule that a viewer without InfraDev NDA is never shown (the part `_rule_filtered` removes)."""
    hsys = {_key(i) for i in hidden_system_ids(systems)}
    hseg = hidden_segment_keys(segments, systems)
    return {k: [e for e in getattr(rule, k) if _rule_entry_hidden(e, hsys, hseg)] for k in _RULE_LISTS}


def visible_rules(rules: list, nodes: list, segments: list, systems: list, allowed: bool) -> list:
    """Interconnect rules on a confidential landing are left out; on any other node, the pairs that name a confidential cable and the
    handoff segments that belong to one are taken out of the rule."""
    if allowed:
        return rules
    hn = hidden_node_keys(nodes)
    hsys = {_key(i) for i in hidden_system_ids(systems)}
    hseg = hidden_segment_keys(segments, systems)
    return [_rule_filtered(r, hsys, hseg) for r in rules if _key(r.node_id) not in hn]


def require_admin(request: Optional[Request]) -> None:
    """Admin-only reads (the guard in main.py gates writes; these are reads that must not reach everyone). Admin means what it means
    for writes: the ADMIN_KEY holder (or open dev mode) in admin-key mode, the configured admin group/role in SSO mode. No request
    (a direct call from Python) is not admin."""
    if request is None or not viewer_from_request(request).app_admin:
        raise HTTPException(status_code=403, detail="Admin access required.")


def nda_system_rights_error(system_id, segments: Iterable) -> Optional[str]:
    """Making a cable confidential needs every one of its segments to be "no rights held" (`target`) already (spec §32): a cable
    that carries rights is not turned into a hidden one by a flag. Returns the message naming the segments that still carry
    rights, else None. A validation error (422), never a rewrite of the segments."""
    key = _key(system_id)
    bad = [s for s in segments if _key(s.system_id) == key and str(getattr(s.ownership, "value", s.ownership)) != "target"]
    if not bad:
        return None
    ids = ", ".join(str(s.id) for s in bad[:10]) + (f" and {len(bad) - 10} more" if len(bad) > 10 else "")
    return (f"{len(bad)} segment(s) of {system_id} still carry rights ({ids}): "
            f"set them to no rights held (target) first")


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
