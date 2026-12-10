# ─────────────────────────────────────────────────────────────────────────────
# forecast/cable_types.py — the three kinds of cable system (spec §32).
#
#   AVAILABLE      we hold rights, or can readily get them from an existing partner. Two states:
#                    contracted — owned, IRU, consortium, lit lease, off-net resale
#                    leasable   — likely available to lease if required, but not contracted (no known Free capacity)
#   PROSPECTIVE    a publicly known project (under construction or built) on which we hold no capacity and have no agreement.
#                  Off by default in solutions; toggled in. Shown as "Prospective Cable" (the stored ownership value is "target").
#   INFRADEV NDA   a confidential project known by a code name. Always "no rights held"; never in a solution's routes; its demand is
#                  gathered under the code name. Becomes Available when we hold rights.
#
# Rights are held per SEGMENT (Ownership); a system's type is DERIVED from its segments: NDA if the system is flagged confidential;
# else Available if any segment is Available (contracted if any is contracted, else leasable) with its Prospective segments
# flagged as a mixed cable; else Prospective. Build status (RFS / end-of-life) is a separate axis and never changes the type.
#
# In plain words: this file answers one question, "what kind of cable is this?". It is pure logic, no database and no HTTP.
# The cables report in api/forecast_analytics.py calls `system_type`, `label_of` and `display_name`, and the Cable Wizard
# (cable_wizard.py) calls `system_type` when it reviews a cable. The one idea to hold: nothing here is stored. The type of a cable is worked out from its segments each
# time, so if a segment's ownership changes, the cable's type changes with it and there is no second field to keep in step.
# Rules: BR-66 (the three kinds), BR-68 (what a viewer without NDA sees), BR-79 (NDA segments must be "target").
# ─────────────────────────────────────────────────────────────────────────────
from typing import Iterable, Optional

# The three kinds, as stored keys. The labels below are what people see on screen.
TYPES = ("available", "prospective", "nda")
TYPE_LABEL = {"available": "Available", "prospective": "Prospective", "nda": "InfraDev NDA"}
STATE_LABEL = {"contracted": "Contracted", "leasable": "Leasable (not contracted)"}

# Ownership values that count as "contracted". Nothing in this file reads this set: segment_rights treats every value that is
# not "target" or "leasable" as contracted. It is only a list of what those values are.
_CONTRACTED = {"owned", "iru", "consortium", "integrated_lit_lease", "offnet_resell"}


# Ownership is an enum in the models but can arrive as a plain string (JSON, tests), so we read `.value` when there is one.
def _own(seg) -> str:
    return str(getattr(seg.ownership, "value", seg.ownership))


def segment_rights(seg) -> str:
    """'contracted' | 'leasable' | 'prospective' for one segment (the rights we hold on it)."""
    # The stored word "target" is what the UI calls "Prospective Cable" (BR-66). Anything that is not target or leasable is
    # one of the owned / IRU / consortium / lit lease / off-net resale values, so it counts as contracted.
    own = _own(seg)
    if own == "target":
        return "prospective"
    if own == "leasable":
        return "leasable"
    return "contracted"


# The one place a cable's type is decided. Everything else (labels, the cables report, the wizard)
# asks this function rather than working it out again.
def system_type(system, segments: Iterable) -> dict:
    """A cable system's type, derived from its segments (see the header). {type, state, mixed, prospective_segments}."""
    # Step 1: take only this system's segments and work out the rights on each one. Rights live on segments, not on the system.
    segs = [s for s in segments if s.system_id == system.id]
    rights = [segment_rights(s) for s in segs]
    prospective = sorted(s.id for s, r in zip(segs, rights, strict=True) if r == "prospective")
    # Step 2: pick the type. Order matters. A confidential cable is NDA whatever its segments say, so that check goes first.
    # Then contracted beats leasable, because one contracted segment is enough to call the cable Available / contracted.
    # `mixed` just means "Available, but some of its segments are still Prospective", so the UI can flag it.
    if getattr(system, "confidential", False):
        return {"type": "nda", "state": None, "mixed": False, "prospective_segments": []}
    if "contracted" in rights:
        return {"type": "available", "state": "contracted", "mixed": bool(prospective), "prospective_segments": prospective}
    if "leasable" in rights:
        return {"type": "available", "state": "leasable", "mixed": bool(prospective), "prospective_segments": prospective}
    # Nothing contracted or leasable is left, so every segment is Prospective (or the system has no segments at all).
    return {"type": "prospective", "state": None, "mixed": False, "prospective_segments": prospective}


# The short text for a badge: "Available · Contracted", "Prospective", "InfraDev NDA". `kind` is what system_type returned.
def label_of(kind: dict) -> str:
    base = TYPE_LABEL[kind["type"]]
    return f"{base} · {STATE_LABEL[kind['state']]}" if kind.get("state") else base


def display_name(system, viewer_sees_nda: bool, nda_index: Optional[dict] = None) -> str:
    """What a viewer may call the system: its real name, or for a confidential cable the code name (InfraDev NDA) or an anonymous
    "NDA cable N" (everyone else)."""
    # Only confidential cables are ever renamed. Everyone else sees the real name.
    if not getattr(system, "confidential", False):
        return system.name
    # InfraDev NDA people see the code name (BR-68). If a cable has no code name yet we fall back to its real name.
    if viewer_sees_nda:
        return system.code_name or system.name
    # Everybody else gets "NDA cable N". `nda_index` maps system id to its number, built by the caller so the same cable
    # keeps the same number across a whole response. With no number we still hide the name and just say "NDA cable".
    n = (nda_index or {}).get(system.id, 0)
    return f"NDA cable {n}" if n else "NDA cable"
