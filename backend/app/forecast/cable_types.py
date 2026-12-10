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
# ─────────────────────────────────────────────────────────────────────────────
from typing import Iterable, Optional

TYPES = ("available", "prospective", "nda")
TYPE_LABEL = {"available": "Available", "prospective": "Prospective", "nda": "InfraDev NDA"}
STATE_LABEL = {"contracted": "Contracted", "leasable": "Leasable (not contracted)"}

_CONTRACTED = {"owned", "iru", "consortium", "integrated_lit_lease", "offnet_resell"}


def _own(seg) -> str:
    return str(getattr(seg.ownership, "value", seg.ownership))


def segment_rights(seg) -> str:
    """'contracted' | 'leasable' | 'prospective' for one segment (the rights we hold on it)."""
    own = _own(seg)
    if own == "target":
        return "prospective"
    if own == "leasable":
        return "leasable"
    return "contracted"


def system_type(system, segments: Iterable) -> dict:
    """A cable system's type, derived from its segments (see the header). {type, state, mixed, prospective_segments}."""
    segs = [s for s in segments if s.system_id == system.id]
    rights = [segment_rights(s) for s in segs]
    prospective = sorted(s.id for s, r in zip(segs, rights, strict=True) if r == "prospective")
    if getattr(system, "confidential", False):
        return {"type": "nda", "state": None, "mixed": False, "prospective_segments": []}
    if "contracted" in rights:
        return {"type": "available", "state": "contracted", "mixed": bool(prospective), "prospective_segments": prospective}
    if "leasable" in rights:
        return {"type": "available", "state": "leasable", "mixed": bool(prospective), "prospective_segments": prospective}
    return {"type": "prospective", "state": None, "mixed": False, "prospective_segments": prospective}


def label_of(kind: dict) -> str:
    base = TYPE_LABEL[kind["type"]]
    return f"{base} · {STATE_LABEL[kind['state']]}" if kind.get("state") else base


def display_name(system, viewer_sees_nda: bool, nda_index: Optional[dict] = None) -> str:
    """What a viewer may call the system: its real name, or for a confidential cable the code name (InfraDev NDA) or an anonymous
    "NDA cable N" (everyone else)."""
    if not getattr(system, "confidential", False):
        return system.name
    if viewer_sees_nda:
        return system.code_name or system.name
    n = (nda_index or {}).get(system.id, 0)
    return f"NDA cable {n}" if n else "NDA cable"
