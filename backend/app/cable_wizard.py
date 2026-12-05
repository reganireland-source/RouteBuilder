# ─────────────────────────────────────────────────────────────────────────────
# cable_wizard.py — the pure logic behind the Cable Wizard (spec: "Cable Wizard (new
# cable from scratch, and Cable Review)" in docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md).
#
# A cable is a system, its landings (nodes) and the segments along it. The wizard builds all three
# as ONE document (WizardDoc), keeps it as a draft outside the network, checks it, and publishes it
# in a single all-or-nothing write. The same document, prefilled from the live network, is the
# Cable Review. No HTTP here — app/api/cable_wizard.py is the thin layer on top — so everything in
# this module is unit-testable with plain objects:
#
#   estimate(...)            the default length / latency / cost / reliability for a segment
#   check(doc, viewer)       blocking errors and advisory warnings (never writes)
#   build(doc, viewer)       the CableSystem / Node / CableSegment models a publish would write
#   commit(built)            write them (nodes, systems, segments), restoring the snapshot on failure
#   from_system(id, viewer)  a review document built from the live cable
#
# Rules that hold throughout: ids are normalised with normalize_id before any clash test; an
# InfraDev NDA cable (and a confidential landing) is only visible to, and only changeable by, a
# viewer who holds InfraDev NDA — to everyone else it simply does not exist. No AI anywhere.
# ─────────────────────────────────────────────────────────────────────────────
import logging
import math
import re
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Literal, Optional

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from .data_loader import (
    load_nodes, load_segments, load_systems, save_nodes, save_segments, save_systems,
)
from .forecast import cable_types
from .forecast.local_loops import OUR_SITE_TYPES, is_ours
from .forecast.logic import haversine_km
from .id_utils import normalize_id
from .nda import nda_ownership_error, nda_system_rights_error
from .models import (
    _QUARTER_PATTERN, CableSegment, CableSystem, EolStatus, Node, NodeType, Ownership, RfsStatus,
    SegmentType, VerificationStatus, _check_eol_quarter, _check_rfs_quarter,
)

log = logging.getLogger("routebuilder.cable_wizard")

# ── Defaults (the numbers are the same everywhere: spec "Numbers") ────────────

DETOUR = {"wet": 1.2, "terrestrial": 1.3}          # fibre is longer than the great-circle line
RELIABILITY = {"wet": 0.9999, "terrestrial": 0.999}
MS_PER_KM = 0.005                                   # one-way fibre latency
COST_WEIGHT = 1.0

CableType = Literal["contracted", "leasable", "prospective", "nda"]
Step = Literal["cable", "landings", "segments", "review"]

#: Ownership values that are a contracted right (an Available · contracted cable).
CONTRACTED = ("owned", "iru", "consortium", "integrated_lit_lease", "offnet_resell")

_QUARTER_RE = re.compile(_QUARTER_PATTERN)


def estimate(start_lat: float, start_lng: float, end_lat: float, end_lng: float, kind: str = "wet") -> dict:
    """length = great-circle × 1.2 (wet) / × 1.3 (terrestrial); latency = length × 0.005 ms; cost weight 1;
    reliability 0.9999 (wet) / 0.999 (terrestrial)."""
    kind = getattr(kind, "value", kind)
    if kind not in DETOUR:
        raise ValueError(f"type must be 'wet' or 'terrestrial', not {kind!r}")
    length = round(haversine_km(start_lat, start_lng, end_lat, end_lng) * DETOUR[kind], 1)
    return {"length_km": length, "latency": round(length * MS_PER_KM, 3), "cost_weight": COST_WEIGHT,
            "reliability": RELIABILITY[kind]}


# ── The wizard document ───────────────────────────────────────────────────────
# Deliberately lenient (blank ids, missing coordinates): a draft is saved half-built, and it is check()
# that says what is still wrong. Only shapes that can never be right (an unknown enum value) are a 422.

class _Lax(BaseModel):
    model_config = ConfigDict(extra="ignore")


def _blank_to_none(v):
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


class WizardSystem(_Lax):
    id: str = ""
    name: str = ""
    code_name: Optional[str] = None
    description: str = ""
    cable_type: CableType = "contracted"
    default_ownership: Optional[Ownership] = None       # None: the cable type's own default (contracted must pick one)
    rfs_status: RfsStatus = RfsStatus.in_service
    rfs_quarter: Optional[str] = None
    eol_status: EolStatus = EolStatus.active
    eol_quarter: Optional[str] = None
    fiber_pair_count: Optional[int] = None
    design_capacity_per_fp_t: Optional[float] = None
    consortium_owners: list[str] = []
    margin: Optional[float] = None

    _blank = field_validator("code_name", "rfs_quarter", "eol_quarter", "default_ownership", mode="before")(_blank_to_none)


class WizardNode(_Lax):
    ref: str = ""                  # an existing node id, or a temporary id for a new one
    existing: bool = False
    id: str = ""                   # final id (for a new node; = ref for an existing one)
    name: str = ""
    type: NodeType = NodeType.landing_station
    country: str = ""
    city: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    owner: str = ""
    on_net: Optional[str] = None   # 'on_net' | 'off_net'
    confidential: bool = False
    description: Optional[str] = None

    _blank = field_validator("city", "description", "on_net", mode="before")(_blank_to_none)


class WizardSegment(_Lax):
    id: str = ""
    name: str = ""
    start: str = ""                # node refs
    end: str = ""
    type: SegmentType = SegmentType.wet
    ownership: Optional[Ownership] = None       # None = the cable's default_ownership
    length_km: Optional[float] = None
    latency: Optional[float] = None
    cost_weight: float = COST_WEIGHT
    reliability: float = RELIABILITY["wet"]
    waypoints: Optional[list[list[float]]] = None
    rfs_status: RfsStatus = RfsStatus.in_service
    rfs_quarter: Optional[str] = None
    eol_status: EolStatus = EolStatus.active
    eol_quarter: Optional[str] = None
    design_capacity_per_fp_t: Optional[float] = None
    estimated: bool = False

    _blank = field_validator("rfs_quarter", "eol_quarter", "ownership", mode="before")(_blank_to_none)


class WizardDoc(_Lax):
    mode: Literal["new", "review"] = "new"
    system: WizardSystem = Field(default_factory=WizardSystem)
    nodes: list[WizardNode] = []
    segments: list[WizardSegment] = []
    verify: bool = False           # publish also marks the touched nodes/segments verified


class Issue(BaseModel):
    step: Step
    field: Optional[str] = None
    ref: Optional[str] = None
    message: str


class CheckResult(BaseModel):
    errors: list[Issue] = []
    warnings: list[Issue] = []


class DraftBody(BaseModel):
    doc: WizardDoc
    step: str = "cable"


class DraftSummary(BaseModel):
    id: str
    title: str
    mode: str
    cable_type: str
    system_id: Optional[str] = None
    author: str = ""
    updated_at: str = ""
    step: str = "cable"
    errors: int = 0
    warnings: int = 0


class Draft(DraftSummary):
    doc: WizardDoc


# ── The network the document is checked against ───────────────────────────────

@dataclass
class Reference:
    """The live network (everything, hidden or not: a clash with a hidden record is still a clash)."""
    nodes: dict = field(default_factory=dict)
    systems: dict = field(default_factory=dict)
    segments: dict = field(default_factory=dict)

    @classmethod
    def load(cls) -> "Reference":
        return cls(nodes={n.id: n for n in load_nodes()}, systems={s.id: s for s in load_systems()},
                   segments={s.id: s for s in load_segments()})

    def node(self, node_id: str, sees_nda: bool) -> Optional[Node]:
        n = self.nodes.get(node_id)
        return n if n is not None and (sees_nda or not n.confidential) else None

    def system(self, system_id: str, sees_nda: bool) -> Optional[CableSystem]:
        s = self.systems.get(system_id)
        return s if s is not None and (sees_nda or not s.confidential) else None

    def segments_of(self, system_id: str) -> list:
        return [s for s in self.segments.values() if s.system_id == system_id]


def _sees_nda(viewer) -> bool:
    return bool(getattr(viewer, "sees_nda", False))


def _val(v: Any) -> Any:
    return getattr(v, "value", v)


def _norm(raw: Optional[str], entity: str) -> tuple[str, Optional[str]]:
    """(normalised id, problem or None) — normalize_id's rules, as a message rather than an exception."""
    try:
        return normalize_id(raw or "", entity), None
    except HTTPException as exc:
        return (raw or "").strip().upper(), str(exc.detail)


def default_ownership_of(system: WizardSystem) -> Optional[Ownership]:
    """The ownership a segment gets when it names none: leasable → leasable, prospective and NDA → target, contracted → the
    right picked on step 1 (None until it is picked)."""
    if system.default_ownership is not None:
        return system.default_ownership
    return {"leasable": Ownership.leasable, "prospective": Ownership.target, "nda": Ownership.target}.get(system.cable_type)


def _coherent(cable_type: str, ownership: Optional[Ownership]) -> bool:
    own = _val(ownership)
    if cable_type == "contracted":
        return own in CONTRACTED
    if cable_type == "leasable":
        return own == "leasable"
    return own == "target"


def is_nda_doc(doc: WizardDoc) -> bool:
    """An NDA draft: an InfraDev NDA cable, or one touching a confidential landing."""
    return doc.system.cable_type == "nda" or any(n.confidential for n in doc.nodes)


def title_of(doc: WizardDoc) -> str:
    s = doc.system
    return s.name.strip() or (s.code_name or "").strip() or s.id.strip() or "Untitled cable"


# ── Resolution: refs → final ids ──────────────────────────────────────────────

@dataclass
class Resolved:
    sys_id: str = ""
    sys_err: Optional[str] = None
    node_ids: list = field(default_factory=list)          # parallel to doc.nodes
    node_errs: list = field(default_factory=list)
    by_ref: dict = field(default_factory=dict)            # node ref (and final id) → final id
    seg_ids: list = field(default_factory=list)           # parallel to doc.segments
    seg_errs: list = field(default_factory=list)
    ends: list = field(default_factory=list)              # (start final id | None, end final id | None)


def resolve(doc: WizardDoc, ref: Reference, sees_nda: bool) -> Resolved:
    r = Resolved()
    r.sys_id, r.sys_err = _norm(doc.system.id, "system")
    for n in doc.nodes:
        raw = (n.ref or n.id) if n.existing else (n.id or n.ref)
        final, err = _norm(raw, "node")
        r.node_ids.append(final)
        r.node_errs.append(err)
        key = (n.ref or "").strip()
        if key:
            r.by_ref.setdefault(key, final)
        r.by_ref.setdefault(final, final)
    finals = set(r.node_ids)

    def endpoint(value: str) -> Optional[str]:
        v = (value or "").strip()
        if not v:
            return None
        if v in r.by_ref:
            return r.by_ref[v]
        nid, err = _norm(v, "node")
        if err:
            return None
        if nid in finals or ref.node(nid, sees_nda) is not None:
            return nid
        return None

    for s in doc.segments:
        sid, err = _norm(s.id, "segment")
        r.seg_ids.append(sid)
        r.seg_errs.append(err)
        r.ends.append((endpoint(s.start), endpoint(s.end)))
    return r


# ── check ─────────────────────────────────────────────────────────────────────

class _Issues:
    def __init__(self) -> None:
        self.errors: list[Issue] = []
        self.warnings: list[Issue] = []

    def error(self, step: str, message: str, field: Optional[str] = None, ref: Optional[str] = None) -> None:
        self.errors.append(Issue(step=step, field=field, ref=ref or None, message=message))

    def warn(self, step: str, message: str, field: Optional[str] = None, ref: Optional[str] = None) -> None:
        self.warnings.append(Issue(step=step, field=field, ref=ref or None, message=message))


def _quarters(out: _Issues, step: str, ref: Optional[str], what: str, rfs_status, rfs_quarter, eol_status, eol_quarter) -> None:
    """The rfs/eol quarter rules of models._check_*_quarter, reported as Issues instead of raised."""
    for kind, status, quarter, check in (("rfs", rfs_status, rfs_quarter, _check_rfs_quarter),
                                         ("eol", eol_status, eol_quarter, _check_eol_quarter)):
        field_name = f"{kind}_quarter"
        if quarter and not _QUARTER_RE.match(quarter):
            out.error(step, f"{what}: {field_name} '{quarter}' must look like 2027-Q3.", field_name, ref)
            continue
        try:
            check(status, quarter)
        except ValueError as exc:
            out.error(step, f"{what}: {exc}.", field_name, ref)


def _num(v: Optional[float]) -> bool:
    return v is not None and math.isfinite(v)


def check(doc: WizardDoc, viewer, ref: Optional[Reference] = None) -> CheckResult:
    """Every blocking error and advisory warning for a wizard document. Never writes."""
    ref = ref or Reference.load()
    sees_nda = _sees_nda(viewer)
    out = _Issues()
    res = resolve(doc, ref, sees_nda)
    sysd = doc.system
    review = doc.mode == "review"
    live = ref.system(res.sys_id, sees_nda) if review else None
    nda_cable = sysd.cable_type == "nda"

    # ── 1 Cable ──
    if not sysd.id.strip():
        out.error("cable", "The cable needs an id.", "id")
    elif res.sys_err:
        out.error("cable", res.sys_err, "id")
    elif review and live is None:
        out.error("cable", f"Cable '{res.sys_id}' does not exist, so it cannot be reviewed.", "id")
    elif not review and res.sys_id in ref.systems:
        out.error("cable", f"A cable with id '{res.sys_id}' already exists.", "id")
    if not sysd.name.strip():
        out.error("cable", "The cable needs a name.", "name")
    if nda_cable and not (sysd.code_name or "").strip():
        out.error("cable", "An InfraDev NDA cable needs a code name.", "code_name")
    if (nda_cable or any(n.confidential for n in doc.nodes)) and not sees_nda:
        out.error("cable", "Only InfraDev NDA can create or change an InfraDev NDA cable or a confidential landing.", "cable_type")
    elif sysd.code_name and not sees_nda and sysd.code_name != (live.code_name if live else None):
        out.error("cable", "Only InfraDev NDA can set a code name.", "code_name")
    if review and nda_cable and live is not None and not live.confidential:
        # Making an existing cable confidential is refused while a stored segment of it still carries rights: they must be `target` first.
        problem = nda_system_rights_error(res.sys_id, ref.segments.values())
        if problem:
            out.error("cable", problem, "cable_type")
    own = default_ownership_of(sysd)
    if own is None:
        out.error("cable", "Pick which contracted right the cable is held under (owned, IRU, consortium, lit lease or off-net resale).",
                  "default_ownership")
    elif not _coherent(sysd.cable_type, own):
        wanted = {"contracted": "one of " + ", ".join(CONTRACTED), "leasable": "leasable"}.get(sysd.cable_type, "target")
        out.error("cable", f"A {sysd.cable_type} cable's default ownership must be {wanted}, not {_val(own)}.", "default_ownership")
    _quarters(out, "cable", None, "Cable", sysd.rfs_status, sysd.rfs_quarter, sysd.eol_status, sysd.eol_quarter)
    if sysd.fiber_pair_count is not None and sysd.fiber_pair_count < 0:
        out.error("cable", "Fibre pairs cannot be negative.", "fiber_pair_count")
    if sysd.design_capacity_per_fp_t is not None and not (_num(sysd.design_capacity_per_fp_t) and sysd.design_capacity_per_fp_t > 0):
        out.error("cable", "Design capacity per fibre pair must be greater than 0.", "design_capacity_per_fp_t")
    if sysd.fiber_pair_count is None:
        out.warn("cable", "No fibre pair count: fibre-pair demand cannot be sized on this cable.", "fiber_pair_count")
    if sysd.design_capacity_per_fp_t is None and not any(s.design_capacity_per_fp_t for s in doc.segments):
        out.warn("cable", "No design capacity per fibre pair, on the cable or on any segment.", "design_capacity_per_fp_t")
    if _val(own) == "consortium" and not any(o.strip() for o in sysd.consortium_owners):
        out.warn("cable", "A consortium cable with no consortium members listed.", "consortium_owners")

    # ── 2 Landings ──
    seen_nodes: dict[str, str] = {}
    used = {e for pair in res.ends for e in pair if e}
    for i, n in enumerate(doc.nodes):
        nid, err = res.node_ids[i], res.node_errs[i]
        key = (n.ref or n.id or "").strip() or None
        if not (n.ref or n.id).strip():
            out.error("landings", "A landing has no id.", "id", key)
            continue
        if err:
            out.error("landings", err, "id", key)
            continue
        if nid in seen_nodes:
            out.error("landings", f"Landing '{nid}' is listed twice.", "id", key)
            continue
        seen_nodes[nid] = key or nid
        stored = ref.node(nid, sees_nda)
        if n.existing:
            if stored is None:
                out.error("landings", f"Landing '{nid}' is marked as existing but is not in the network.", "ref", key)
                continue
        elif nid in ref.nodes:
            out.error("landings", f"Landing id '{nid}' already exists: pick the existing node instead of creating it.", "id", key)
            continue
        else:
            near = _lookalike(n, ref, sees_nda)
            if near:
                out.warn("landings", f"'{n.name or nid}' looks like the existing node {near.id} ({near.name}): pick it instead if it is the same site.",
                         "name", key)
        if n.confidential and not sees_nda:
            out.error("landings", f"Landing '{nid}' cannot be made confidential without InfraDev NDA.", "confidential", key)
        # Fields that will be written: all of a new landing's, and a reviewed landing's.
        if not n.existing or review:
            if not n.name.strip():
                out.error("landings", f"Landing '{nid}' needs a name.", "name", key)
            if not n.country.strip():
                out.error("landings", f"Landing '{nid}' needs a country.", "country", key)
            if not (_num(n.lat) and _num(n.lng)):
                out.error("landings", f"Landing '{nid}' needs coordinates.", "lat", key)
            elif not (-90 <= n.lat <= 90 and -180 <= n.lng <= 180):
                out.error("landings", f"Landing '{nid}' has coordinates outside the valid range.", "lat", key)
            if n.on_net not in (None, "on_net", "off_net"):
                out.error("landings", f"Landing '{nid}': on_net must be 'on_net' or 'off_net'.", "on_net", key)
        if nda_cable and not n.confidential:
            others = {s.system_id for s in ref.segments.values() if nid in (s.start_node_id, s.end_node_id) and s.system_id != res.sys_id}
            extra = (f" It also serves {len(others)} other cable(s), which would lose it too." if others else "")
            out.warn("landings", f"Landing '{nid}' is visible to everyone although the cable is InfraDev NDA: flag it confidential to hide it.{extra}",
                     "confidential", key)
        elif n.confidential and not nda_cable:
            out.warn("landings", f"Landing '{nid}' is confidential, so it is hidden from everyone without InfraDev NDA, "
                                 f"including on this public cable.", "confidential", key)
        if sysd.cable_type == "contracted" and n.type != NodeType.branching_unit and not is_ours(n):
            out.warn("landings", f"Landing '{nid}' is not ours (flagged off-net, owner '{n.owner or 'unknown'}') on a contracted cable: "
                                 f"we will rely on the partner's landing.", "owner", key)
        if nid not in used and doc.segments:
            out.warn("landings", f"Landing '{nid}' is not used by any segment.", "ref", key)
    if doc.nodes:
        ours = {(n.country or "").upper() for n in ref.nodes.values()
                if not n.confidential and _val(n.type) in OUR_SITE_TYPES and is_ours(n)}
        countries = {(n.country or "").upper() for n in doc.nodes if n.country.strip()}
        if countries and not (countries & ours):
            out.warn("landings", f"None of the landings is in a country where we have a site ({', '.join(sorted(countries))}).", "country")

    # ── 3 Segments ──
    def coords(node_id: str):
        for i, n in enumerate(doc.nodes):
            if res.node_ids[i] == node_id and (not n.existing or review) and _num(n.lat) and _num(n.lng):
                return n.lat, n.lng
        stored = ref.nodes.get(node_id)
        return (stored.lat, stored.lng) if stored is not None else None

    if not doc.segments:
        out.error("segments", "A cable needs at least one segment.")
    seen_segs: set[str] = set()
    edges: list[tuple[str, str]] = []
    for i, s in enumerate(doc.segments):
        sid, err = res.seg_ids[i], res.seg_errs[i]
        key = s.id.strip() or None
        a, b = res.ends[i]
        if not s.id.strip():
            out.error("segments", "A segment has no id.", "id", key)
        elif err:
            out.error("segments", err, "id", key)
        elif sid in seen_segs:
            out.error("segments", f"Segment id '{sid}' is used twice in this cable.", "id", key)
        else:
            clash = ref.segments.get(sid)
            if clash is not None and (not review or clash.system_id != res.sys_id):
                where = "." if not review else f" and belongs to cable '{clash.system_id}'."
                out.error("segments", f"Segment id '{sid}' already exists{where}", "id", key)
        seen_segs.add(sid)
        if not s.name.strip():
            out.error("segments", f"Segment '{sid or key or i + 1}' needs a name.", "name", key)
        for fld, value, end in (("start", s.start, a), ("end", s.end, b)):
            if end is None:
                if not value.strip():
                    out.error("segments", f"Segment '{sid or key or i + 1}' has no {fld} landing.", fld, key)
                else:
                    out.error("segments", f"Segment '{sid or key or i + 1}' has an unknown {fld} landing '{value}': it is neither "
                                          f"one of this cable's landings nor in the network.", fld, key)
        if a and b and a == b:
            out.error("segments", f"Segment '{sid or key or i + 1}' starts and ends at the same landing ({a}).", "end", key)
        elif a and b:
            edges.append((a, b))
        if s.length_km is None or not _num(s.length_km) or s.length_km <= 0:
            out.error("segments", f"Segment '{sid or key or i + 1}' needs a length greater than 0.", "length_km", key)
        if not (_num(s.reliability) and 0 < s.reliability <= 1):
            out.error("segments", f"Segment '{sid or key or i + 1}': reliability must be above 0 and at most 1.", "reliability", key)
        if not (_num(s.cost_weight) and s.cost_weight >= 0):
            out.error("segments", f"Segment '{sid or key or i + 1}': cost weight cannot be negative.", "cost_weight", key)
        if s.latency is not None and not (_num(s.latency) and s.latency >= 0):
            out.error("segments", f"Segment '{sid or key or i + 1}': latency cannot be negative.", "latency", key)
        if s.design_capacity_per_fp_t is not None and not (_num(s.design_capacity_per_fp_t) and s.design_capacity_per_fp_t > 0):
            out.error("segments", f"Segment '{sid or key or i + 1}': design capacity must be greater than 0.", "design_capacity_per_fp_t", key)
        if s.waypoints is not None and not all(
                len(p) == 2 and _num(p[0]) and _num(p[1]) and -90 <= p[0] <= 90 and -180 <= p[1] <= 180 for p in s.waypoints):
            out.error("segments", f"Segment '{sid or key or i + 1}': each waypoint must be a valid lat,lng pair.", "waypoints", key)
        _quarters(out, "segments", key, f"Segment '{sid or key or i + 1}'", s.rfs_status, s.rfs_quarter, s.eol_status, s.eol_quarter)
        if nda_cable and (s.ownership or own) is not None:
            # An InfraDev NDA cable is "no rights held": a segment that names any other right is an error, never rewritten.
            problem = nda_ownership_error(s.ownership or own, f"Segment '{sid or key or i + 1}' of an InfraDev NDA cable")
            if problem:
                out.error("segments", problem, "ownership", key)
        if s.estimated:
            out.warn("segments", f"Segment '{sid or key or i + 1}' still has an estimated length ({s.length_km} km): confirm or edit it.",
                     "length_km", key)
        elif a and b and a != b and _num(s.length_km) and s.length_km > 0:
            p, q = coords(a), coords(b)
            if p and q:
                direct = haversine_km(p[0], p[1], q[0], q[1])
                if direct > 1 and s.length_km < direct * 0.95:
                    out.warn("segments", f"Segment '{sid or key or i + 1}' is {s.length_km:g} km but its landings are {direct:.0f} km apart "
                                         f"in a straight line.", "length_km", key)
    # chain connectivity: one connected graph
    if edges:
        parent: dict[str, str] = {}

        def find(x: str) -> str:
            parent.setdefault(x, x)
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for a, b in edges:
            parent[find(a)] = find(b)
        groups: dict[str, list[str]] = {}
        for node_id in list(parent):
            groups.setdefault(find(node_id), []).append(node_id)
        if len(groups) > 1:
            listing = "; ".join(", ".join(sorted(g)) for g in sorted(groups.values(), key=lambda g: sorted(g)[0]))
            out.error("segments", f"The segments do not form one connected cable ({len(groups)} separate pieces: {listing}). "
                                  f"Add the segment that joins them.")

    # ── 4 Review (extra checks on a cable already in the network) ──
    if review and live is not None:
        for i, n in enumerate(doc.nodes):
            stored = ref.node(res.node_ids[i], sees_nda) if n.existing else None
            if stored is not None and _val(stored.verification_status) != "verified":
                out.warn("review", f"Landing '{stored.id}' is still '{_val(stored.verification_status)}'.", "verification_status", n.ref or n.id)
        for i, s in enumerate(doc.segments):
            stored = ref.segments.get(res.seg_ids[i])
            key = s.id.strip() or None
            if stored is not None and stored.system_id == res.sys_id and _val(stored.verification_status) != "verified":
                out.warn("review", f"Segment '{stored.id}' is still '{_val(stored.verification_status)}'.", "verification_status", key)
            eff = _val(s.ownership or own)
            if eff == "target" and sysd.cable_type in ("contracted", "leasable"):
                out.warn("review", f"Segment '{res.seg_ids[i] or key}' has no rights held on a {sysd.cable_type} cable.", "ownership", key)
            if sysd.rfs_status == RfsStatus.planned and s.rfs_status == RfsStatus.in_service:
                out.warn("review", f"Segment '{res.seg_ids[i] or key}' is in service although the cable is planned.", "rfs_status", key)

    result = CheckResult(errors=out.errors, warnings=out.warnings)
    if not result.errors:
        # Safety net: whatever the explicit rules above missed, the real models would still reject.
        try:
            build(doc, viewer, ref, _resolved=res)
        except (ValidationError, ValueError) as exc:
            result.errors.append(Issue(step="review", message=f"The cable cannot be saved as it stands: {_one_line(exc)}"))
    return result


def _one_line(exc: Exception) -> str:
    return " ".join(str(exc).split())[:300]


def _lookalike(n: WizardNode, ref: Reference, sees_nda: bool) -> Optional[Node]:
    """An existing node that is probably the same site as this new one: same name, or within 2 km (and the same city if both state one)."""
    name = re.sub(r"[^a-z0-9]+", " ", (n.name or "").lower()).strip()
    for e in ref.nodes.values():
        if e.confidential and not sees_nda:
            continue
        if name and re.sub(r"[^a-z0-9]+", " ", e.name.lower()).strip() == name and (e.country or "").upper() == (n.country or "").upper():
            return e
        if _num(n.lat) and _num(n.lng) and haversine_km(n.lat, n.lng, e.lat, e.lng) < 2.0 and _val(e.type) == _val(n.type):
            return e
    return None


# ── build: the models a publish would write ───────────────────────────────────

@dataclass
class Built:
    system: CableSystem
    system_is_new: bool
    new_nodes: list = field(default_factory=list)
    updated_nodes: list = field(default_factory=list)
    new_segments: list = field(default_factory=list)
    updated_segments: list = field(default_factory=list)


def build(doc: WizardDoc, viewer, ref: Optional[Reference] = None, today: Optional[str] = None, _resolved: Optional[Resolved] = None) -> Built:
    """Construct every model the publish would write (so any model validation error surfaces before anything is stored). Assumes
    check() found no errors; raises ValueError / ValidationError otherwise."""
    ref = ref or Reference.load()
    sees_nda = _sees_nda(viewer)
    res = _resolved or resolve(doc, ref, sees_nda)
    today = today or date.today().isoformat()
    sysd = doc.system
    review = doc.mode == "review"
    verified = {"verification_status": VerificationStatus.verified, "last_verified_date": today} if doc.verify else {}

    stored_sys = ref.systems.get(res.sys_id) if review else None
    sys_values = dict(
        id=res.sys_id, name=sysd.name.strip(), description=sysd.description or "", margin=sysd.margin,
        rfs_status=sysd.rfs_status, rfs_quarter=sysd.rfs_quarter, eol_status=sysd.eol_status, eol_quarter=sysd.eol_quarter,
        fiber_pair_count=sysd.fiber_pair_count, design_capacity_per_fp_t=sysd.design_capacity_per_fp_t,
        consortium_owners=[o.strip() for o in sysd.consortium_owners if o.strip()] or None,
        confidential=sysd.cable_type == "nda", code_name=(sysd.code_name or None),
    )
    system = CableSystem(**{**(stored_sys.model_dump() if stored_sys else {}), **sys_values})

    built = Built(system=system, system_is_new=stored_sys is None)
    for i, n in enumerate(doc.nodes):
        nid = res.node_ids[i]
        stored = ref.nodes.get(nid)
        values = dict(id=nid, name=n.name.strip(), lat=n.lat, lng=n.lng, type=n.type, country=n.country.strip().upper(),
                      city=n.city, owner=n.owner.strip() or "Telstra", on_net=n.on_net, confidential=n.confidential,
                      description=n.description)
        if n.existing:
            if stored is None or not review:
                continue                                    # a new cable only references an existing landing
            node = Node(**{**stored.model_dump(), **values, **verified})
            if node.model_dump() != stored.model_dump():
                built.updated_nodes.append(node)
        else:
            built.new_nodes.append(Node(**{**values, "verification_status": VerificationStatus.draft, **verified}))
    default = default_ownership_of(sysd)
    for i, s in enumerate(doc.segments):
        sid = res.seg_ids[i]
        a, b = res.ends[i]
        stored = ref.segments.get(sid)
        latency = s.latency if s.latency is not None else round(float(s.length_km) * MS_PER_KM, 3)
        values = dict(id=sid, name=s.name.strip(), system_id=res.sys_id, start_node_id=a, end_node_id=b, type=s.type,
                      length_km=s.length_km, reliability=s.reliability, cost_weight=s.cost_weight,
                      ownership=s.ownership or default, latency=latency, waypoints=s.waypoints,
                      rfs_status=s.rfs_status, rfs_quarter=s.rfs_quarter, eol_status=s.eol_status, eol_quarter=s.eol_quarter,
                      design_capacity_per_fp_t=s.design_capacity_per_fp_t)
        if stored is not None and review:
            seg = CableSegment(**{**stored.model_dump(), **values, **verified})
            if seg.model_dump() != stored.model_dump():
                built.updated_segments.append(seg)
        else:
            built.new_segments.append(CableSegment(**{**values, "verification_status": VerificationStatus.draft, **verified}))
    return built


# ── commit: all-or-nothing as far as the storage allows ───────────────────────

def commit(built: Built) -> None:
    """Write nodes, then the system, then segments. If a later write raises, every table is restored from the snapshot taken first.
    The loaders are re-read at the end (while the snapshot is still held) so every cache keyed on the identity of those lists —
    route search, forecast search, the demand services — sees the change."""
    snap_nodes, snap_systems, snap_segments = list(load_nodes()), list(load_systems()), list(load_segments())

    def replaced(items: list, updated: list, new: list) -> list:
        by_id = {u.id: u for u in updated}
        return [by_id.get(x.id, x) for x in items] + list(new)

    nodes = replaced(snap_nodes, built.updated_nodes, built.new_nodes)
    systems = replaced(snap_systems, [] if built.system_is_new else [built.system], [built.system] if built.system_is_new else [])
    segments = replaced(snap_segments, built.updated_segments, built.new_segments)
    try:
        save_nodes(nodes)
        save_systems(systems)
        save_segments(segments)
    except Exception:
        log.exception("Cable Wizard publish failed part-way; restoring the previous network")
        for save, snap in ((save_nodes, snap_nodes), (save_systems, snap_systems), (save_segments, snap_segments)):
            try:
                save(snap)
            except Exception:
                log.exception("Cable Wizard rollback of %s failed", getattr(save, "__name__", "table"))
        raise
    load_nodes(), load_systems(), load_segments()


# ── review: a document built from the live cable ──────────────────────────────

def from_system(system_id: str, viewer, ref: Optional[Reference] = None) -> Optional[WizardDoc]:
    """The Cable Review document for a live cable, or None when it does not exist or the viewer may not see it."""
    ref = ref or Reference.load()
    sees_nda = _sees_nda(viewer)
    system = ref.system(system_id, sees_nda)
    if system is None:
        return None
    segs = ref.segments_of(system.id)
    kind = cable_types.system_type(system, segs)
    cable_type = {"nda": "nda", "prospective": "prospective"}.get(kind["type"]) or kind["state"] or "contracted"

    counts: dict[str, int] = {}
    for s in segs:
        own = _val(s.ownership)
        if _coherent(cable_type, own):                       # the default must agree with the cable type
            counts[own] = counts.get(own, 0) + 1
    if counts:
        default = Ownership(max(counts, key=lambda k: counts[k]))      # the first of the most common wins a tie
    else:
        default = default_ownership_of(WizardSystem(cable_type=cable_type)) or Ownership.owned

    nodes: list[WizardNode] = []
    seen: set[str] = set()
    for s in segs:
        for nid in (s.start_node_id, s.end_node_id):
            node = ref.node(nid, sees_nda)
            if node is None or nid in seen:
                continue
            seen.add(nid)
            nodes.append(WizardNode(ref=node.id, existing=True, id=node.id, name=node.name, type=node.type, country=node.country,
                                    city=node.city, lat=node.lat, lng=node.lng, owner=node.owner, on_net=node.on_net,
                                    confidential=node.confidential, description=node.description))
    segments = [WizardSegment(
        id=s.id, name=s.name, start=s.start_node_id, end=s.end_node_id, type=s.type,
        ownership=None if _val(s.ownership) == _val(default) else s.ownership, length_km=s.length_km, latency=s.latency,
        cost_weight=s.cost_weight, reliability=s.reliability, waypoints=s.waypoints, rfs_status=s.rfs_status,
        rfs_quarter=s.rfs_quarter, eol_status=s.eol_status, eol_quarter=s.eol_quarter,
        design_capacity_per_fp_t=s.design_capacity_per_fp_t, estimated=False) for s in segs]
    return WizardDoc(
        mode="review",
        system=WizardSystem(
            id=system.id, name=system.name, code_name=system.code_name, description=system.description, cable_type=cable_type,
            default_ownership=default, rfs_status=system.rfs_status, rfs_quarter=system.rfs_quarter, eol_status=system.eol_status,
            eol_quarter=system.eol_quarter, fiber_pair_count=system.fiber_pair_count,
            design_capacity_per_fp_t=system.design_capacity_per_fp_t, consortium_owners=list(system.consortium_owners or []),
            margin=system.margin),
        nodes=nodes, segments=segments, verify=False)
