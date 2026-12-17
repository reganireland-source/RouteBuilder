"""
Pydantic domain models — the single source of truth for the shape of every
entity RouteBuilder deals with: network topology (Node, CableSystem,
CableSegment, capacity, interconnect rules), route search (RouteRequest,
Route, RouteResponse), solution/project data (Project, ProjectCircuit) and a
few smaller lookups (interface types, tech enrichment lookups, outages/notes).

These classes are the API contract in both directions: FastAPI uses them to
validate incoming request bodies (a bad field is rejected as an HTTP 422
before any endpoint code runs) and to shape outgoing JSON responses, and
data_loader.py uses the same classes to parse the on-disk/DB JSON documents
back into typed objects. Because one model serves both the "full record" POST
shape and the persisted-row shape, most entities also get a companion
`*Update` model here (e.g. NodeUpdate, CableSegmentUpdate) — an all-Optional
sibling used for PATCH/PUT partial updates, so a client can send only the
fields it wants to change.

Other modules that lean heavily on these models: app/rfs.py (reads
rfs_status/rfs_quarter/eol_status/eol_quarter off CableSystem/CableSegment),
app/graph.py (builds the routing graph from Node/CableSegment/SegmentCapacity),
app/api/bulk.py (CSV import derives its allow-lists from these enums so they
can never drift from the API's own validation), and app/data_checks.py
(cross-references raw JSON against the ID/type vocabularies defined here).

Validation conventions used throughout this file (see individual models for
specifics): geographic coordinates are constrained to valid WGS-84 ranges,
physical/derived quantities (length, capacity, cost) are constrained
non-negative, probabilities (reliability) are constrained to (0, 1], and
paired lifecycle status/quarter fields (rfs_status/rfs_quarter,
eol_status/eol_quarter) are cross-validated so a quarter is required exactly
when the status says "not yet" / "retired" and forbidden otherwise.
"""
from pydantic import BaseModel, Field, field_validator, model_validator
from typing import Any, Literal, Optional
import re as _re
from enum import Enum


class NodeType(str, Enum):
    """The role a Node plays in the network topology.

    landing_station: where a submarine cable comes ashore.
    primary_pop / secondary_pop / extension_pop: terrestrial points of
      presence, in decreasing order of network significance.
    branching_unit: an undersea junction where a cable system splits, not a
      physical building — carries no address/verification fields in practice.
    off_net: a node outside Telstra's own network, present for reference/
      routing-boundary purposes only (see Node.on_net and the coverage checks
      in data_checks.py, which exclude off_net nodes from "isolated node"
      warnings since they are never expected to be wired in).
    """
    landing_station = "landing_station"
    primary_pop     = "primary_pop"
    secondary_pop   = "secondary_pop"
    extension_pop   = "extension_pop"
    branching_unit  = "branching_unit"
    off_net         = "off_net"


class SegmentType(str, Enum):
    """Physical medium of a CableSegment: undersea fibre, or a terrestrial
    (land-based) link. Used to gate wet-hop/terrestrial-hop limits in route
    search (RouteRequest.max_wet_hops / max_terrestrial_hops) and to pick
    which speed-of-light plausibility check applies in data_checks.py."""
    wet = "wet"
    terrestrial = "terrestrial"


class Ownership(str, Enum):
    """How a CableSegment is held, from a commercial/capacity perspective —
    owned outright, an IRU (indefeasible right of use), a consortium share,
    a lit (managed) lease, or an off-net resale arrangement. Feeds the
    on-net/off-net route styling (see app/api/config.py's on_net_ownership
    setting) and the interconnect rules in InterconnectRule."""
    owned = "owned"
    iru = "iru"
    consortium = "consortium"
    integrated_lit_lease = "integrated_lit_lease"
    offnet_resell = "offnet_resell"
    # Demand Forecasting (spec §32): a cable we hold no contract on but could likely lease from an existing partner if required.
    # Available — routed by default — but not contracted, and with no known Free capacity.
    leasable = "leasable"
    # Demand Forecasting: a cable we hold no rights on (shown as a PROSPECTIVE cable). Modelled so demand can
    # be pathed over it ("we would need capacity on X"), but excluded from
    # route search unless a request explicitly includes it (graph.build_graph).
    # Promoted to a commercial tier once terms are agreed.
    target = "target"


class DiversityType(str, Enum):
    """A route-search constraint requesting that primary/protect route pairs
    not share risk in the specified way — e.g. 'wet' asks for no shared
    undersea segments, 'full' asks for no shared segments or nodes at all
    (see 'full_nodes' for the node-only variant). Consumed by the route
    search/diversity logic in app/pathfinder.py and app/graph.py."""
    none = "none"
    terrestrial_origin = "terrestrial_origin"
    terrestrial_destination = "terrestrial_destination"
    terrestrial_both = "terrestrial_both"
    wet = "wet"
    full = "full"
    full_nodes = "full_nodes"


class VerificationStatus(str, Enum):
    """Data-quality/review state of a Node or CableSegment record: 'draft'
    (unreviewed, the default), 'under_verification' (review in progress), or
    'verified' (checked against a source of truth). Purely informational —
    does not gate route search — surfaced in the UI so operators know how
    much to trust a given record."""
    draft = "draft"
    under_verification = "under_verification"
    verified = "verified"


class RfsStatus(str, Enum):
    """Ready for Service — whether a CableSystem/CableSegment is already live
    (in_service, the default — everything in the dataset today is) or a
    future build that hasn't been commissioned yet (planned, paired with an
    rfs_quarter). Used as a route-search constraint via RouteRequest's
    service_date: see app/rfs.py for how the pair resolves to a date and
    graph.build_graph for where not-yet-live segments are dropped."""
    in_service = "in_service"
    planned = "planned"


class EolStatus(str, Enum):
    """End of Life — whether a CableSystem/CableSegment is staying in the
    network (active, the default — everything in the dataset today is) or is
    scheduled for decommissioning (eol, paired with an eol_quarter). The exact
    mirror of RfsStatus: RFS excludes cable that is not built YET, EOL excludes
    cable that will be RETIRED by the requested service date. See app/rfs.py for
    how the pair resolves to a date and graph.build_graph for where both
    not-yet-live and already-retired segments are dropped."""
    active = "active"
    eol = "eol"


class BackboneCapabilities(BaseModel):
    """Backbone product speed grades a Node can offer, one list per product:
    IPT, EPL and EVPL. Each list holds speed-grade strings (e.g. "10G",
    "100G") from the bulk-import vocabularies VALID_BB_SPEEDS in
    app/api/bulk.py; None means "not offered / not recorded" rather than
    "offered at no speed"."""
    ipt:  Optional[list[str]] = None
    epl:  Optional[list[str]] = None
    evpl: Optional[list[str]] = None


class UnderlayCapabilities(BaseModel):
    """Underlay product speed grades a Node can offer: GID and IP-VPN. See
    BackboneCapabilities for the list/None convention and where the allowed
    speed-grade vocabulary (VALID_UL_SPEEDS) lives."""
    gid:   Optional[list[str]] = None
    ipvpn: Optional[list[str]] = None


class ColocationCapabilities(BaseModel):
    # Constrained, not a bare int: the five categories are a closed set with
    # named meanings (see COLO_LABELS in the frontend's ProductCoverageMatrix),
    # and an unbounded int let the API accept "Cat 99", which then rendered
    # against an undefined label. The frontend type has always said 1-5; this
    # makes the backend agree rather than trusting the client to.
    category: int = Field(ge=1, le=5)


class NodeCapabilities(BaseModel):
    """Aggregates the three product-coverage facets a Node may advertise —
    backbone, underlay and colocation — each independently optional since a
    given node may offer none, some, or all of them. Nested one level under
    Node.capabilities; round-tripped through the coverage CSV importer/
    exporter in app/api/bulk.py (export_coverage / validate_coverage /
    import_coverage)."""
    backbone:   Optional[BackboneCapabilities]   = None
    underlay:   Optional[UnderlayCapabilities]   = None
    colocation: Optional[ColocationCapabilities] = None


class Node(BaseModel):
    """A physical or logical point in the network topology — a cable landing
    station, a terrestrial PoP, a branching unit, or a reference off-net
    location (see NodeType). This is the full POST/stored shape; NodeUpdate
    below is the partial-update (PATCH/PUT) sibling with every field
    Optional."""
    id: str
    name: str
    # Review finding #11: constrain fields whose domain is fixed, so bad input is
    # rejected at the API boundary (422) instead of silently poisoning the map /
    # the routing graph. lat/lng are WGS-84 degrees, so the valid range is fixed.
    lat: float = Field(ge=-90,  le=90)
    lng: float = Field(ge=-180, le=180)
    type: NodeType
    country: str
    owner: str = "Telstra"
    trading_name: Optional[str] = None
    city: Optional[str] = None
    # The market the node's demand belongs to (Greater Tokyo, US West Coast North…): groups city pairs. Blank = the city. forecast/markets.py
    market: Optional[str] = None
    street_address: Optional[str] = None
    description: Optional[str] = None
    capabilities: Optional[NodeCapabilities] = None
    # A landing or PoP that belongs to an InfraDev NDA cable (spec §32): hidden from anyone without InfraDev NDA, never routed over for them.
    confidential: bool = False
    verification_status: VerificationStatus = VerificationStatus.draft
    last_verified_date: Optional[str] = None
    on_net: Optional[str] = None  # 'on_net' | 'off_net'


# "YYYY-QN" — e.g. "2027-Q3". Quarter-precision, not a specific day, since RFS
# and EOL dates are planning-level estimates that shift; matches the shape used
# whenever the frontend renders/edits it (see frontend/src/types/index.ts).
# One constant for both lifecycle dates on purpose — they are the same shape and
# must stay the same shape, so there is nothing for them to drift apart on.
_QUARTER_PATTERN = r"^\d{4}-Q[1-4]$"


def _check_rfs_quarter(status: "RfsStatus", quarter: Optional[str]) -> None:
    """Shared cross-field rule for rfs_status/rfs_quarter on CableSystem and
    CableSegment: a quarter is required once something is 'planned' (that's
    the whole point of recording it), and cleared once it's 'in_service' so
    a system/segment can't carry a stale future date after it goes live."""
    if status == RfsStatus.planned and not quarter:
        raise ValueError("rfs_quarter is required when rfs_status is 'planned'")
    if status == RfsStatus.in_service and quarter:
        raise ValueError("rfs_quarter must be empty when rfs_status is 'in_service'")


def _check_eol_quarter(status: "EolStatus", quarter: Optional[str]) -> None:
    """The exact mirror of _check_rfs_quarter, for eol_status/eol_quarter: a
    quarter is required once something is 'eol' (that's the whole point of
    recording it), and cleared once it is back to 'active' so a system/segment
    can't carry a stale retirement date after a decommission is called off."""
    if status == EolStatus.eol and not quarter:
        raise ValueError("eol_quarter is required when eol_status is 'eol'")
    if status == EolStatus.active and quarter:
        raise ValueError("eol_quarter must be empty when eol_status is 'active'")


class CableSystem(BaseModel):
    """A named cable system (e.g. a submarine cable consortium build or a
    terrestrial fibre network) that one or more CableSegments belong to via
    CableSegment.system_id. Carries the RFS/EOL lifecycle dates that act as a
    floor/ceiling on every segment underneath it (see app/rfs.py's
    effective_rfs_date / effective_eol_date) plus system-level facts
    (fiber_pair_count, consortium_owners) that don't belong on individual
    nodes or segments."""
    id: str
    name: str
    description: str
    margin: Optional[float] = None
    # Ready for Service — see RfsStatus. Constrains route search whenever the
    # request carries a service_date (app/rfs.py).
    rfs_status: RfsStatus = RfsStatus.in_service
    rfs_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    # End of Life — see EolStatus. The other end of the same constraint: RFS
    # says when this system starts carrying traffic, EOL when it stops.
    eol_status: EolStatus = EolStatus.active
    eol_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    # Fibre pair count and consortium ownership are system-level facts (a
    # single cable's total pair count, its list of member operators) rather
    # than per-node/per-segment ones — a landing station's own `owner` stays
    # a single string even when the system it belongs to is a multi-party
    # consortium. Both optional: most systems predate this field.
    fiber_pair_count: Optional[int] = Field(default=None, ge=0)
    consortium_owners: Optional[list[str]] = None
    # Demand Forecasting: lit capacity one fibre pair is designed to carry
    # (Tbps). Lets fibre-pair / spectrum demand and lit demand be expressed in
    # one unit (spec §8.9). A segment may override it.
    design_capacity_per_fp_t: Optional[float] = Field(default=None, gt=0)
    # An InfraDev NDA cable (spec §32): a confidential project known by a code name. Never routed over in a solution, never shown
    # to anyone without InfraDev NDA by its real name or detail; it gathers demand under its code name. Always "no rights held".
    confidential: bool = False
    code_name: Optional[str] = None

    @model_validator(mode="after")
    def _rfs_consistent(self):
        _check_rfs_quarter(self.rfs_status, self.rfs_quarter)
        return self

    @model_validator(mode="after")
    def _eol_consistent(self):
        _check_eol_quarter(self.eol_status, self.eol_quarter)
        return self


class CableSegment(BaseModel):
    """A single point-to-point link in the network graph — one edge between
    start_node_id and end_node_id, belonging to a CableSystem via system_id.
    This is the full POST/stored shape used by app/graph.py to build the
    routing graph; CableSegmentUpdate below is the partial-update sibling.
    Carries its own RFS/EOL lifecycle pair in addition to (and constrained
    by) its owning CableSystem's — see app/rfs.py for how the two combine."""
    id: str
    name: str
    system_id: str
    start_node_id: str
    end_node_id: str
    type: SegmentType
    # Review finding #11: physical/derived quantities can never be negative, and
    # reliability is a probability. gt=0 (not ge=0) on reliability because a
    # zero-availability segment would make end_to_end_reliability collapse to 0
    # for every route through it — that is a data error, not a valid segment.
    length_km: float   = Field(ge=0)
    reliability: float = Field(gt=0, le=1)   # 0-1, annualised availability
    cost_weight: float = Field(ge=0)         # relative cost units
    ownership: Ownership
    latency: Optional[float] = Field(default=None, ge=0)
    waypoints: Optional[list[list[float]]] = None
    verification_status: VerificationStatus = VerificationStatus.draft
    last_verified_date: Optional[str] = None
    # Ready for Service — see RfsStatus. Constrains route search whenever the
    # request carries a service_date (app/rfs.py).
    rfs_status: RfsStatus = RfsStatus.in_service
    rfs_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    # End of Life — see EolStatus. The other end of the same constraint: RFS
    # says when this segment starts carrying traffic, EOL when it stops.
    eol_status: EolStatus = EolStatus.active
    eol_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    # Demand Forecasting: overrides the system's design capacity per fibre pair.
    design_capacity_per_fp_t: Optional[float] = Field(default=None, gt=0)

    @model_validator(mode="after")
    def _rfs_consistent(self):
        _check_rfs_quarter(self.rfs_status, self.rfs_quarter)
        return self

    @model_validator(mode="after")
    def _eol_consistent(self):
        _check_eol_quarter(self.eol_status, self.eol_quarter)
        return self


class DisallowedPair(BaseModel):
    """One blacklisted (system_a, system_b) transition at a node — see
    InterconnectRule.disallowed_pairs. Used by the route search to reject a
    path that would hand off between these two specific systems there."""
    system_a: str
    system_b: str
    reason: str = "Pair is not allowed"


class AllowedPair(BaseModel):
    """One whitelisted (system_a, system_b) transition at a node — see
    InterconnectRule.allowed_pairs. Naming a system here restricts it: once
    a system appears in any AllowedPair for a node, ONLY the listed pairings
    for that system are permitted there (other systems not mentioned are
    unaffected — see InterconnectRule's own comment)."""
    system_a: str
    system_b: str
    reason: str = "Only this pair is allowed at this node"


class AllowedHandoffSegment(BaseModel):
    """One segment permitted to terminate (be a circuit endpoint) at a node
    whose InterconnectRule.allowed_handoff_segments is non-empty — see that
    field's comment for the restricted-handoff semantics."""
    segment_id: str
    reason: str = "Segment is allowed to terminate at this node"


class InterconnectRule(BaseModel):
    """Per-node routing constraints layered on top of the raw graph — which
    system-to-system handoffs are blocked or exclusively allowed at this
    node, whether the node can be a circuit endpoint at all, and which
    segments (if restricted) may terminate here. Looked up by node_id during
    route search; a node with no InterconnectRule has no extra constraints."""
    node_id: str
    # Blacklist: these system pairs are always rejected at this node
    disallowed_pairs: list[DisallowedPair] = []
    # Whitelist: for any system named here, ONLY the listed transitions are
    # permitted. Systems not mentioned in allowed_pairs are unaffected.
    allowed_pairs: list[AllowedPair] = []
    # No handoff: this node cannot be the circuit endpoint (destination)
    no_handoff: bool = False
    # Restricted handoff: if non-empty, only these segments may terminate here
    allowed_handoff_segments: list[AllowedHandoffSegment] = []


class InterconnectRuleUpdate(BaseModel):
    """Partial-update sibling of InterconnectRule for PATCH/PUT — every list
    field is replaced wholesale when supplied (there is no per-item merge),
    and an omitted field leaves the stored rule's value for that field
    untouched."""
    disallowed_pairs: Optional[list[DisallowedPair]] = None
    allowed_pairs: Optional[list[AllowedPair]] = None
    no_handoff: Optional[bool] = None
    allowed_handoff_segments: Optional[list[AllowedHandoffSegment]] = None


# Float slack for the Free + Reserved <= Total check, so figures typed to a
# couple of decimals (0.1 + 0.2) don't trip it on rounding alone.
CAPACITY_EPSILON = 1e-9


def capacity_split_error(total: float, available: float, reserved: float) -> Optional[str]:
    """The user-facing reason a Total / Free / Reserved split is impossible,
    or None if it is valid. Shared by the models, the PUT merge and bulk import."""
    if available + reserved > total + CAPACITY_EPSILON:
        return (
            f"Free ({available:g} Tbps) + Reserved ({reserved:g} Tbps) cannot exceed "
            f"Total ({total:g} Tbps)"
        )
    return None


class SegmentCapacity(BaseModel):
    """Capacity accounting for one CableSegment (1:1 via segment_id), in
    terabits/sec. Total installed capacity splits three ways:

        total_capacity_t = available_capacity_t (Free / spare)
                         + reserved_capacity_t  (held back: committed to a
                                                 customer or project, or kept
                                                 for restoration, but not yet
                                                 carrying traffic)
                         + Used                 (derived, not stored:
                                                 total - free - reserved)

    Route search and every "how much can I sell" view use Free only — reserved
    capacity is not available to a new circuit. Kept as a separate model/table
    from CableSegment (rather than inline fields) because capacity changes on
    a different cadence than the segment's physical attributes; see
    SegmentCapacityUpdate for the partial-update sibling. Stored as a JSONB
    document, so rows saved before reserved existed load as 0 reserved."""
    segment_id: str
    # Review finding #11: capacity is in Tbps — never negative, and the parts
    # can never add up to more than the segment physically has.
    total_capacity_t: float     = Field(ge=0)
    available_capacity_t: float = Field(ge=0)
    reserved_capacity_t: float  = Field(default=0, ge=0)

    @model_validator(mode="after")
    def _parts_within_total(self):
        """Cross-field check: Free + Reserved cannot exceed Total."""
        err = capacity_split_error(self.total_capacity_t, self.available_capacity_t, self.reserved_capacity_t)
        if err:
            raise ValueError(err)
        return self

    @property
    def used_capacity_t(self) -> float:
        """Total minus Free minus Reserved (never negative)."""
        return max(0.0, self.total_capacity_t - self.available_capacity_t - self.reserved_capacity_t)


class RouteRequest(BaseModel):
    """The full route-search query contract — POSTed to the route-search
    endpoint and consumed by app/pathfinder.py / app/graph.py. Combines a
    start/end pair with a battery of optional constraints: hard node/segment/
    system/country include-avoid lists, hop caps, a diversity requirement for
    primary/protect pairing, an optimisation objective, and an optional
    service_date that filters the graph down to what is actually RFS and not
    yet EOL on that day (see app/rfs.py). Every list defaults to empty and
    every scalar constraint defaults to None/none, so the bare
    start_node_id/end_node_id pair is itself a valid, unconstrained request."""
    start_node_id: str
    end_node_id: str
    must_include_nodes: list[str] = []
    must_avoid_nodes: list[str] = []
    must_avoid_segments: list[str] = []
    must_include_segments: list[str] = []
    must_include_systems: list[str] = []
    must_avoid_systems: list[str] = []
    must_include_countries: list[str] = []
    must_avoid_countries: list[str] = []
    diversity: DiversityType = DiversityType.none
    # Review finding #11: a hop cap below 1 can never match any route, so treat it
    # as a client bug (422) rather than silently returning zero routes. None means
    # "no cap" and stays allowed.
    max_wet_hops: Optional[int]         = Field(default=None, ge=1)
    max_terrestrial_hops: Optional[int] = Field(default=None, ge=1)
    optimise_for: Optional[str] = None
    # Ready-For-Service constraint: an ISO "YYYY-MM-DD" date meaning "only route
    # over what is actually in service on this day". The frontend sends today's
    # date by default, so the common case is "what can I sell right now".
    # None (the default) means NO filtering at all, so API clients that never
    # send the field — and every existing test — behave exactly as before.
    # Resolution rules live in app/rfs.py; the filter is applied in
    # graph.build_graph so unavailable segments never enter the search graph.
    service_date: Optional[str] = None
    # Demand Forecasting: also route over Prospective Cables (cables we hold no
    # rights on). Off by default so ordinary searches never propose them.
    include_target_cables: bool = False
    # Also route over InfraDev NDA cables. Honoured only for a viewer who holds InfraDev NDA; ignored for everyone else.
    include_nda_cables: bool = False
    # Demand Forecasting (spec §32): assume a local loop from the landing of a LEASED cable to one of our sites in the same city. Virtual,
    # never stored and never owned; off by default so the main RouteBuilder search is unchanged.
    include_assumed_loops: bool = False
    # How many candidate paths the search enumerates before it ranks them (default: the full 1,000). The Option Finder asks for fewer:
    # it keeps one route per distinct wet core, so it never needs a thousand variants of the same backhaul.
    candidate_pool: Optional[int] = Field(None, ge=20, le=1000)
    # Subsea only: leave every terrestrial segment (assumed local loops included) out of the search. Landing station to landing station,
    # the question for a city pair ("which wet cores connect them"), is answered in a fraction of the time — no backhaul variants.
    subsea_only: bool = False

    @field_validator("service_date")
    @classmethod
    def _service_date_is_iso(cls, v: Optional[str]) -> Optional[str]:
        # Reject a malformed date at the API boundary (422) instead of silently
        # ignoring it and quoting planned cable as if it were live.
        # Imported inside the function: app/rfs.py imports this module, so a
        # module-level import here would be a cycle.
        from .rfs import parse_service_date
        parse_service_date(v)
        return v


class RouteSegmentDetail(BaseModel):
    """A denormalised snapshot of one CableSegment as it appears within a
    found Route — enough of the segment's own fields (copied at search time)
    for the response to be self-contained, without the client needing a
    second lookup per segment."""
    segment_id: str
    system_id: str
    start_node_id: str
    end_node_id: str
    type: SegmentType
    length_km: float
    reliability: float
    cost_weight: float
    ownership: Ownership
    latency: Optional[float] = None


class Route(BaseModel):
    """One complete path found by the route search: the ordered node
    sequence, the segments traversed (with detail), and the aggregate
    metrics computed over them (summed cost/length/latency, multiplied
    end-to-end reliability). diversity_group distinguishes primary vs.
    protect routes when a diversity constraint produced a paired set — see
    RouteResponse.primary_routes / diverse_routes."""
    id: str
    nodes: list[str]
    segments: list[RouteSegmentDetail]
    total_cost: float
    total_length_km: float
    total_latency: float = 0.0
    end_to_end_reliability: float
    diversity_group: int = 1


class RouteResponse(BaseModel):
    """The route-search endpoint's response envelope. `routes` is every route
    found; `primary_routes` / `diverse_routes` split that same set by role
    when a diversity search paired each primary with a protect route (both
    are empty for a non-diversity search, where only `routes` is populated)."""
    routes: list[Route]
    primary_routes: list[Route]
    diverse_routes: list[Route]
    total_found: int = 0


# ── Partial-update models (PATCH/PUT) ─────────────────────────────────────────
# Every field below is Optional and defaults to None; the router merges only
# the fields a caller actually supplied onto the stored record (see e.g.
# app/api/bulk.py's _merged for the equivalent merge used by bulk import).
# Field-level constraints mirror the full model's — see the review-finding
# comments on each — so a PATCH cannot be used to sneak in a value the
# corresponding POST would have rejected.

class NodeUpdate(BaseModel):
    """Partial update for Node — see the module comment above this section."""
    name: Optional[str] = None
    # Review finding #11: mirror the Node constraints here — a PUT must not be a
    # back door around the validation the POST enforces.
    lat: Optional[float] = Field(default=None, ge=-90,  le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)
    type: Optional[NodeType] = None
    country: Optional[str] = None
    owner: Optional[str] = None
    trading_name: Optional[str] = None
    city: Optional[str] = None
    market: Optional[str] = None
    street_address: Optional[str] = None
    description: Optional[str] = None
    capabilities: Optional[NodeCapabilities] = None
    confidential: Optional[bool] = None
    verification_status: Optional[VerificationStatus] = None
    last_verified_date: Optional[str] = None
    on_net: Optional[str] = None  # 'on_net' | 'off_net'

class CableSegmentUpdate(BaseModel):
    """Partial update for CableSegment — see the module comment above this section."""
    name: Optional[str] = None
    system_id: Optional[str] = None
    start_node_id: Optional[str] = None
    end_node_id: Optional[str] = None
    type: Optional[SegmentType] = None
    # Review finding #11: same constraints as CableSegment (see above).
    length_km: Optional[float]   = Field(default=None, ge=0)
    reliability: Optional[float] = Field(default=None, gt=0, le=1)
    cost_weight: Optional[float] = Field(default=None, ge=0)
    ownership: Optional[Ownership] = None
    latency: Optional[float] = Field(default=None, ge=0)
    waypoints: Optional[list[list[float]]] = None
    verification_status: Optional[VerificationStatus] = None
    last_verified_date: Optional[str] = None
    rfs_status: Optional[RfsStatus] = None
    rfs_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    eol_status: Optional[EolStatus] = None
    eol_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    design_capacity_per_fp_t: Optional[float] = Field(default=None, gt=0)

class CableSystemUpdate(BaseModel):
    """Partial update for CableSystem — see the module comment above this section."""
    name: Optional[str] = None
    description: Optional[str] = None
    margin: Optional[float] = None
    rfs_status: Optional[RfsStatus] = None
    rfs_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    eol_status: Optional[EolStatus] = None
    eol_quarter: Optional[str] = Field(default=None, pattern=_QUARTER_PATTERN)
    fiber_pair_count: Optional[int] = Field(default=None, ge=0)
    consortium_owners: Optional[list[str]] = None
    design_capacity_per_fp_t: Optional[float] = Field(default=None, gt=0)
    confidential: Optional[bool] = None
    code_name: Optional[str] = None

_MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"


class FutureBuild(BaseModel):
    """A scheduled capacity upgrade on one segment: extra capacity that does not exist yet (so none of it can be used), part of which may
    already be held back (reserved). It is a SEPARATE list from SegmentCapacity (Free / Total / Reserved) on purpose: the two come from
    different sources. A segment can have several builds, each adds on top from its own timeframe. Capacity is in Tbps, like SegmentCapacity.

    `timeframe` is a quarter ("2027-Q3") or a month ("2027-05"). In a quarterly view a build counts from the end of the quarter that
    contains it. The sellable part of a build is build_capacity_t minus reserved_capacity_t. Once its quarter has passed, a build is "due":
    it stops adding supply and is flagged, because the capacity file should by then carry it (see future_builds.py). Stored as a JSONB
    document in the `future_builds` table, id = a hash of segment + timeframe, so loading the same row again replaces it."""
    id: str
    segment_id: str
    build_capacity_t: float = Field(gt=0)
    reserved_capacity_t: float = Field(default=0, ge=0)
    timeframe: str
    updated_by: Optional[str] = None
    updated_at: Optional[str] = None

    @model_validator(mode="after")
    def _check(self):
        import re
        if not (re.match(_QUARTER_PATTERN, self.timeframe) or re.match(_MONTH_PATTERN, self.timeframe)):
            raise ValueError("timeframe must be a quarter like 2027-Q3 or a month like 2027-05")
        if self.reserved_capacity_t > self.build_capacity_t + 1e-9:
            raise ValueError("Amount reserved cannot be more than the build capacity")
        return self


class SegmentCapacityUpdate(BaseModel):
    """Partial update for SegmentCapacity. The Free + Reserved <= Total rule
    needs all three figures, so it is checked by the router against the merged
    record (capacity.py's update_capacity), not here."""
    # Review finding #11: same non-negativity constraints as SegmentCapacity.
    total_capacity_t: Optional[float]     = Field(default=None, ge=0)
    available_capacity_t: Optional[float] = Field(default=None, ge=0)
    reserved_capacity_t: Optional[float]  = Field(default=None, ge=0)


class SegmentOutage(BaseModel):
    """A time-bound event on a cable segment — either a live fault ("outage")
    or a future scheduled work window ("planned_event"). Both share this one
    model/table (see data_loader.py's module docstring: JSONB documents, so
    adding fields needs no migration and old rows without them parse fine via
    the Optional/default values below), distinguished purely by `event_type`.

    Field usage differs by event_type:
      - fault_date: doubles as "date this record was raised/logged" for BOTH
        types (the fault report date for an outage, the notification/raised
        date for a planned event).
      - repair_start / estimated_repair_date: the OUTAGE repair window. Only
        populated when event_type == "outage".
      - planned_start / planned_end: the PLANNED EVENT maintenance window.
        Only populated when event_type == "planned_event".
      - service_impact: OUTAGE only (never populated on a planned_event) —
        how materially the fault affects customer traffic: "impacting" |
        "partial_impacting" | "non_impacting". None means not yet
        classified — either a row that predates this field, or one the
        Outage Parser found no explicit wording for (it reads the table by
        rule and never guesses; see outage_reader/rows.py read_impact). The frontend treats a
        None here as "impacting" for DISPLAY (red, matching every outage's
        colour before this field existed — see
        frontend/src/utils/outageImpact.ts's resolveImpact), but treats it
        as "needs a human decision" wherever the value is being EDITED
        (OutageParserModal's review table blocks committing a matched
        outage row until this is set; RefDataModal's manual outage form
        requires it with no default).
    A given row only populates the pair matching its own event_type — the
    other pair stays null.
    """
    segment_id: str
    fault_id: str
    fault_date: str
    repair_start: Optional[str] = None
    estimated_repair_date: Optional[str] = None
    description: str
    event_type: str = "outage"   # "outage" (a current live fault) | "planned_event" (a future scheduled work window)
    service_impact: Optional[str] = None   # "impacting" | "partial_impacting" | "non_impacting" | None — outages only, see docstring above
    planned_start: Optional[str] = None   # Planned Events only: window start date (YYYY-MM-DD)
    planned_end: Optional[str] = None     # Planned Events only: window end date (YYYY-MM-DD)


class SolutionNote(BaseModel):
    """A free-text annotation attached to either a node or a segment (exactly
    one of node_id/segment_id is expected to be set by convention — not
    enforced here), categorised via category_id (see NoteCategory) and
    carrying a UI severity for styling."""
    id: str
    node_id: Optional[str] = None
    segment_id: Optional[str] = None
    category_id: str
    title: str
    text: str
    severity: str = "info"  # 'info' | 'warning' | 'critical'
    created_at: Optional[str] = None


class SolutionNoteUpdate(BaseModel):
    """Partial update for SolutionNote."""
    node_id: Optional[str] = None
    segment_id: Optional[str] = None
    category_id: Optional[str] = None
    title: Optional[str] = None
    text: Optional[str] = None
    severity: Optional[str] = None


class NoteCategory(BaseModel):
    """A lookup row defining one category SolutionNote.category_id can
    reference — its display label, whether it applies to nodes or segments,
    and a manual sort order for the UI's category list."""
    id: str
    label: str
    applies_to: str  # 'node' | 'segment'
    order: int = 0


class NoteCategoryUpdate(BaseModel):
    """Partial update for NoteCategory."""
    label: Optional[str] = None
    applies_to: Optional[str] = None
    order: Optional[int] = None


class SegmentOutageUpdate(BaseModel):
    """Partial update for SegmentOutage — see that model's docstring for which
    field pair (repair_* vs planned_*) applies to which event_type."""
    fault_id: Optional[str] = None
    fault_date: Optional[str] = None
    repair_start: Optional[str] = None
    estimated_repair_date: Optional[str] = None
    description: Optional[str] = None
    event_type: Optional[str] = None
    planned_start: Optional[str] = None
    planned_end: Optional[str] = None
    service_impact: Optional[str] = None


# ── Interface Types (reference table) ────────────────────────────────────────

class InterfaceType(BaseModel):
    """A lookup row for the physical/logical interface types offered at a
    customer handoff (e.g. "10GE LAN", "100GE"); referenced by
    EndpointConfig.interface_id."""
    id: str
    name: str
    description: Optional[str] = None


# ── Technical Enrichment Lookups ──────────────────────────────────────────────

class TechLookupItem(BaseModel):
    """A generic labelled, ordered lookup row used by several small
    technical-enrichment vocabularies (the specific table is determined by
    which endpoint/collection loads it, not by a field on this model)."""
    id: str
    label: str
    order: int = 0
    description: Optional[str] = None

class TechLookupItemUpdate(BaseModel):
    """Partial update for TechLookupItem."""
    label: Optional[str] = None
    order: Optional[int] = None
    description: Optional[str] = None


class InterfaceTypeUpdate(BaseModel):
    """Partial update for InterfaceType."""
    name: Optional[str] = None
    description: Optional[str] = None


# ── Customer Solution Projects ────────────────────────────────────────────────

class SldConfig(BaseModel):
    """Which optional fields render on a Solution/Level Diagram (SLD) export
    for a Project — a display toggle set, not domain data. Project.sld_config
    is the project-wide default; ProjectCircuit.sld_config_override can
    override it per circuit."""
    show_latency: bool = True
    show_segment_latency: bool = True
    show_distance: bool = True
    show_ownership: bool = True
    show_reliability: bool = False
    show_rtd: bool = True


class EndpointConfig(BaseModel):
    """The customer-side (A-end or Z-end) access arrangement for one
    ProjectCircuit — site details plus how the circuit is handed off there
    (cross-connect vs. local loop, who supplies/arranges each, and the
    interface/bandwidth/protection it terminates on)."""
    customer_site_name: Optional[str] = None
    customer_site_address: Optional[str] = None
    access_type: Optional[str] = None          # "X-Connect" | "Local Loop" | "Direct"
    cc_supplier: Optional[str] = None
    cc_arranged_by: Optional[str] = None       # "Customer" | "Telstra"
    ll_supplier: Optional[str] = None
    ll_arranged_by: Optional[str] = None       # "Customer" | "Service Provider"
    interface_id: Optional[str] = None         # FK → InterfaceType
    bandwidth: Optional[str] = None
    protection: Optional[str] = None


class ProjectCircuit(BaseModel):
    """One customer circuit within a Project — a saved route (route_snapshot,
    a frozen copy of a Route search result, not a live reference) plus its
    optional protect route, commercial/technical metadata, and its A-end/
    Z-end access configuration. route_snapshot/protect_route_snapshot are
    stored as plain dicts (not typed as Route) because they are a point-in-
    time snapshot that must keep rendering correctly even if the Route shape
    evolves later."""
    circuit_id: str
    label: Optional[str] = None
    order: int = 0
    route_snapshot: dict
    protect_route_snapshot: Optional[dict] = None
    search_label: str = ""
    pin_color: str = "#94e2d5"
    circuit_description: Optional[str] = None
    service_type: Optional[str] = None
    bandwidth: Optional[str] = None
    protection: Optional[str] = None
    frame_size: Optional[str] = None
    l1_settings: Optional[str] = None
    a_end: EndpointConfig = EndpointConfig()
    z_end: EndpointConfig = EndpointConfig()
    # Demand Forecasting: this circuit is one CIRCUIT OPTION of a solution
    # (route_snapshot = primary path, protect_route_snapshot = protect path).
    # share = chance this option is the one the customer picks; None means
    # "even split" with the solution's other non-overridden options (ALG-03).
    solution_id: Optional[str] = None
    share: Optional[float] = Field(default=None, ge=0, le=1)
    share_overridden: bool = False
    sld_config_override: Optional[dict] = None


# ── Demand Forecasting (docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md) ──

_QUARTER_RE = _re.compile(r"^\d{4}-Q[1-4]$")


def _check_quarter(v: Optional[str]) -> Optional[str]:
    if v in (None, ""):
        return None
    v = v.strip().upper()
    if not _QUARTER_RE.match(v):
        raise ValueError("Quarter must look like 2027-Q3")
    return v


class ForecastEndpoint(BaseModel):
    """One end of a forecast solution, at one of three precision levels
    (spec §8.4 / BR-13): a PoP or site (node_id), a Target Site
    (target_site_id), or just a city — all valid, complete end points."""
    level: Literal["pop", "target_site", "city"]
    node_id: Optional[str] = None
    target_site_id: Optional[str] = None
    city: Optional[str] = None
    country: Optional[str] = None

    @model_validator(mode="after")
    def _ref_matches_level(self):
        if self.level == "pop" and not self.node_id:
            raise ValueError("A PoP end point needs node_id")
        if self.level == "target_site" and not self.target_site_id:
            raise ValueError("A Target Site end point needs target_site_id")
        if self.level == "city" and not (self.city and self.country):
            raise ValueError("A city end point needs city and country")
        return self


class RouteConstraints(BaseModel):
    """The technical routing a solution must respect — the same constraint types RouteBuilder's route search takes
    (nodes, segments, systems, countries: each include or avoid), a diversity mode, hop caps, an objective, a
    service date and whether Prospective Cables may be used. Read from text by the Solution Parser and the CRM wizard,
    stored on the solution, and applied whenever circuit options are generated for it. All empty = unconstrained."""
    must_include_nodes: list[str] = []
    must_avoid_nodes: list[str] = []
    must_include_segments: list[str] = []
    must_avoid_segments: list[str] = []
    must_include_systems: list[str] = []
    must_avoid_systems: list[str] = []
    must_include_countries: list[str] = []
    must_avoid_countries: list[str] = []
    # None = the default for the solution: full diversity if it is protected, none if not.
    diversity: Optional[DiversityType] = None
    max_wet_hops: Optional[int] = Field(default=None, ge=1)
    max_terrestrial_hops: Optional[int] = Field(default=None, ge=1)
    optimise_for: Optional[Literal["hops", "distance", "latency", "ownership", "capacity"]] = None
    service_date: Optional[str] = None
    include_target_cables: bool = False

    def is_empty(self) -> bool:
        return not any(self.model_dump(exclude_defaults=True).values())


class ForecastSolution(BaseModel):
    """The end product a customer buys within an opportunity, e.g.
    "Singapore–Tokyo Protected 100G" (spec §8.2). Its circuit options are the
    Project's circuits whose solution_id points here."""
    solution_id: str
    name: str = Field(min_length=1)
    a_end: Optional[ForecastEndpoint] = None
    z_end: Optional[ForecastEndpoint] = None
    # What is sold (spec §8.2a): lit capacity (bandwidth_gbps per circuit), a
    # whole dark fibre pair, or a slice of a fibre pair's spectrum
    # (spectrum_fraction, e.g. 0.25 = quarter). quantity multiplies each.
    service_type: Literal["lit", "fibre", "spectrum"] = "lit"
    bandwidth_gbps: Optional[float] = Field(default=None, gt=0)
    spectrum_fraction: Optional[float] = Field(default=None, gt=0, le=1)
    quantity: int = Field(default=1, ge=1)
    protected: bool = False
    # The solution's commercial construct (spec §31): a LEASE is paid monthly (the default); an IRU — indefeasible right of use — is paid
    # up front. It belongs to the solution, not the deal: a deal can hold both, though most hold one kind.
    commercial: Literal["lease", "iru"] = "lease"
    rfs_quarter: Optional[str] = None
    probability: float = Field(default=1.0, ge=0, le=1)
    # Technical routing constraints (via / avoid, diversity, hop caps …) applied when circuit options are generated.
    routing: RouteConstraints = RouteConstraints()
    channel: Literal["direct", "indirect"] = "direct"
    channel_partner: Optional[str] = None
    channel_share: float = Field(default=1.0, ge=0, le=1)
    # Price signals (spec §8.2b): what the customer wants to pay, and what was
    # actually agreed once won — per circuit, in ForecastSettings.currency,
    # monthly (lease/MRC) or one-off (IRU/NRC). Feed the price–demand curves.
    target_price: Optional[float] = Field(default=None, ge=0)
    win_price: Optional[float] = Field(default=None, ge=0)
    price_basis: Literal["monthly", "one_off"] = "monthly"      # follows `commercial`: an IRU is paid once, up front; a lease monthly
    # Phase 4: an indirect solution that is the same need as a direct
    # solution elsewhere — "<opportunity id>/<solution id>" (ALG-04).
    duplicates_solution: Optional[str] = None
    # Enrichment level (spec §4a, BR-18/19): entered or confirmed by a person
    # = verified; read automatically from CRM text = auto_high / auto_low by
    # how sure the reading was. Only verified and auto_high count.
    enrichment: Literal["verified", "auto_high", "auto_low"] = "verified"
    auto_confidence: dict[str, str] = {}

    @model_validator(mode="before")
    @classmethod
    def _commercial_and_price_basis(cls, data):
        """A lease or an IRU, never "not known": a solution saved before the choice existed (or read with no word on it) is a lease — unless it
        was priced one-off, which is how an IRU was said. The price basis always follows the commercial construct."""
        if isinstance(data, dict):
            commercial = data.get("commercial")
            if commercial not in ("lease", "iru"):
                commercial = "iru" if data.get("price_basis") == "one_off" else "lease"
            data = {**data, "commercial": commercial, "price_basis": "one_off" if commercial == "iru" else "monthly"}
        return data
    auto_source: Optional[str] = None
    verified_by: Optional[str] = None
    verified_at: Optional[str] = None

    _q = field_validator("rfs_quarter")(classmethod(lambda cls, v: _check_quarter(v)))

    @model_validator(mode="after")
    def _unit_consistent(self):
        if self.service_type == "spectrum" and self.spectrum_fraction is None:
            raise ValueError("Say how much of the fibre pair's spectrum (e.g. 0.25 for a quarter)")
        return self

    def unit_demand(self) -> tuple[float, float]:
        """(lit Gbps, fibre pairs) for ONE circuit of this solution."""
        if self.service_type == "fibre":
            return 0.0, 1.0
        if self.service_type == "spectrum":
            return 0.0, float(self.spectrum_fraction or 0)
        return float(self.bandwidth_gbps or 0), 0.0


class TargetSite(BaseModel):
    """A location where we have no presence but see demand (spec §8.5). Never
    part of route search (BR-10). `id` is the temporary node code
    TGT-<CC>-<CITY3>-<NNN> (ALG-07); deleted sites are kept as tombstones so a
    code is never reused."""
    id: str
    name: str = Field(min_length=1)
    facility: Optional[str] = None
    operator: Optional[str] = None
    city: str = Field(min_length=1)
    country: str = Field(min_length=2, max_length=2)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    notes: Optional[str] = None
    created_by: Optional[str] = None
    created_at: Optional[str] = None
    promoted_to_node_id: Optional[str] = None
    deleted: bool = False


class ForecastRole(BaseModel):
    """In-app persona assignment — the fallback until identity-provider groups
    exist (spec §3). Keyed by the user's lower-cased email / username."""
    user: str
    roles: list[Literal["sales", "forecasting", "infradev_nda"]] = []


class ForecastAudit(BaseModel):
    """One audited change (BR-15): who changed which field on what, when."""
    id: str
    at: str
    user: str
    entity: str
    entity_id: str
    field: str
    before: Any = None
    after: Any = None


class CableDraft(BaseModel):
    """A half-built cable in the Cable Wizard (app/cable_wizard.py): a stored work
    document, NOT part of the network, so it is never routed over or counted until
    it is published. `doc` is the wizard document (WizardDoc) as plain JSON; it is
    validated against WizardDoc by the API on every save, and kept here as a dict so
    the storage layer needs no knowledge of the wizard."""
    id: str
    step: str = "cable"
    author: str = ""
    updated_at: str = ""
    doc: dict = {}


class ForecastSettings(BaseModel):
    """Forecast-wide settings (one document, id "default"). Bands apply to
    P(opportunity) × P(solution) (spec §6); crm_columns adds header names per
    import field on top of the built-in aliases (spec §11)."""
    id: str = "default"
    band_firm: float = Field(default=0.75, gt=0, le=1)
    band_likely: float = Field(default=0.40, ge=0, lt=1)
    horizon_quarters: int = Field(default=8, ge=1, le=40)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    # A manual signal nobody has touched for this many days is flagged stale (spec §27).
    stale_days: int = Field(default=45, ge=7, le=365)
    # Auto-enrichment also runs route search for high-confidence readings, so
    # they count on segments and systems, not just city pairs.
    auto_enrich_routes: bool = True
    crm_columns: dict[str, list[str]] = {}
    won_stages: list[str] = ["closed won", "won"]
    lost_stages: list[str] = ["closed lost", "lost", "closed - lost", "dead", "no bid"]
    # The Projection overlay on the analytics bars (forecast/projection.py): a Monte Carlo of win / lose and slip.
    projection_runs: int = Field(default=2000, ge=200, le=10000)
    projection_slip: float = Field(default=0.25, ge=0, le=1)     # chance a winning deal lands one or two quarters late
    projection_low: float = Field(default=0.10, gt=0, lt=0.5)    # the lower edge of the band (a percentile)
    projection_high: float = Field(default=0.90, gt=0.5, lt=1)   # the upper edge
    show_asv: bool = True                                      # show Annual Sales Value (12 x market MRC) beside RouteWise capacity; off hides it everywhere
    assume_fuzzy_backhaul: bool = True                         # a solution with no route and a city at an end is assumed to have one backhaul leg there, to our primary PoP (BR-97)
    # Network Value (forecast/network_value.py, BR-101): the levers of the capacity optimiser.
    nv_market_share: float = Field(default=0.10, gt=0, le=1)   # the share of TeleGeography's used capacity per sub-region pair that the Perfect case may sell
    nv_reference_gbps: float = Field(default=100, gt=0)        # the circuit size a country pair's price is quoted at (USD a year per Gbps = 12 x monthly price / this)
    nv_protection_multiplier: float = Field(default=1.4, ge=0) # what a protected circuit is worth per Gbps compared with an unprotected one; it takes 2x the capacity. 0 turns protection off
    nv_routes_per_pair: int = Field(default=3, ge=1, le=6)     # how many best routes are tried between each pair of markets
    nv_max_circuity: float = Field(default=2.0, ge=1, le=10)    # a route may be at most this many times the straight-line distance between its two ends (no UK to Greece by way of Asia)
    nv_max_detour: float = Field(default=1.5, ge=1, le=5)       # a route may be at most this many times as long as the shortest one between the same two markets

    @model_validator(mode="after")
    def _bands_ordered(self):
        if self.band_likely >= self.band_firm:
            raise ValueError("The 'likely' threshold must be below the 'firm' threshold")
        return self


class MarketRow(BaseModel):
    """One TeleGeography row: a pair of sub-regions with its bandwidth per year (Gbps) — see forecast/market.py."""
    sub1: str
    sub2: str
    region1: Optional[str] = None
    region2: Optional[str] = None
    network_type: str = "Total Used"
    values: dict[str, float] = {}            # year → Gbps connected across borders at year-end (history and forecast)
    cagr: Optional[float] = None             # the file's 2025–2035 CAGR


class MarketData(BaseModel):
    """The TeleGeography capacity data loaded through the Market page (document table `forecast_market_data`, id "telegeography").
    Licensed (© TeleGeography): never committed to the repository, loaded by Forecasting / InfraDev NDA, shown only to them."""
    id: str = "telegeography"
    source: str = "TeleGeography"
    report: Optional[str] = None
    unit: str = "Gbps"
    filename: Optional[str] = None
    uploaded_by: Optional[str] = None
    uploaded_at: Optional[str] = None
    years: list[int] = []
    rows: list[MarketRow] = []
    notes: Optional[str] = None
    # What the last import did with the file, for the import table on the Market tab: counts, and how the first rows were read.
    import_report: Optional[dict] = None


class PriceRow(BaseModel):
    """One market price: what a circuit of one size costs per month between two countries (or two regions), in USD."""
    pair: str                        # two ISO codes joined by "|", in sorted order ("AU|JP"); for a region row, two region names ("Asia|Oceania")
    size: str                        # the circuit size as TeleGeography names it: GigE, 2.5G, 10G, 40G, 100G, 400G
    quarter: str                     # the quarter the price is from, "2026-Q3"
    price: float                     # USD per month for ONE circuit
    n: int = 0                       # how many quotes it rests on


class PriceData(BaseModel):
    """The LATEST TeleGeography wavelength prices, loaded through the Market page (document table `forecast_price_data`, id "telegeography_prices").
    This small table is all the ASV calculation reads. The full history is kept apart (PriceHistory) so it never slows the live figures.
    Licensed (© TeleGeography): never committed to the repository, loaded by Forecasting / InfraDev NDA, shown only to them."""
    id: str = "telegeography_prices"
    source: str = "TeleGeography"
    unit: str = "USD per month per circuit"
    filename: Optional[str] = None
    uploaded_by: Optional[str] = None
    uploaded_at: Optional[str] = None
    latest_quarter: Optional[str] = None
    quarters: int = 0                # how many quarters the file covers
    rows: list[PriceRow] = []        # newest price for each country pair and size
    regions: list[PriceRow] = []     # region-pair averages, the fallback when a country pair has no price
    unmatched: list[str] = []        # country names in the file that we could not match to a country code
    # What the last import did with the file, for the import table on the Market tab: counts, and how the first rows were read.
    import_report: Optional[dict] = None


class PriceHistory(BaseModel):
    """Every quarter of the price file, one compact line per country pair, size and quarter: [pair, size, quarter, price, n].
    Kept for a future Price Trend Analyser. Nothing in the live calculations reads it (document table `forecast_price_history`)."""
    id: str = "telegeography_prices"
    rows: list[list] = []


class MarketIntel(BaseModel):
    """Qualitative market knowledge that changes the odds or the price but has
    no quantity of its own — a competitor's move, a new cable, a rule change
    (spec §27). Attaches to customers, places and systems, and can spawn
    demand signals."""
    id: str
    title: str = Field(min_length=1)
    family: str
    type: str
    summary: Optional[str] = None
    evidence: Literal["confirmed_written", "confirmed_verbal", "third_party", "inference", "rumour"] = "third_party"
    evidence_source: Optional[str] = None
    heard_on: Optional[str] = None
    effective_date: Optional[str] = None             # when it bites (a competitor cable's RFS, a rule's start)
    date_basis: Optional[Literal["hard", "customer_quarter", "estimate", "placeholder"]] = None
    impact: Literal["more_demand", "less_demand", "price_pressure", "threat", "opportunity", "neutral"] = "neutral"
    competitors: list[str] = []
    customers: list[str] = []
    places: list[ForecastEndpoint] = []              # city / PoP / Target Site it concerns
    system_ids: list[str] = []
    status: Literal["open", "actioned", "expired"] = "open"
    spawned_ids: list[str] = []                      # demand signals raised from it
    nda: bool = False
    created_by: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class AliasRule(BaseModel):
    """Enrichment Wizard learning (ALG-09): text that should always mean a
    particular end point, cable system, or nothing at all."""
    id: str
    pattern: str = Field(min_length=1)
    kind: Literal["endpoint", "system", "ignore"]
    endpoint: Optional[ForecastEndpoint] = None
    system_id: Optional[str] = None
    created_by: Optional[str] = None
    created_at: Optional[str] = None

    @model_validator(mode="after")
    def _target_matches_kind(self):
        if self.kind == "endpoint" and self.endpoint is None:
            raise ValueError("An end-point rule needs the end point it means")
        if self.kind == "system" and not self.system_id:
            raise ValueError("A system rule needs the system it means")
        return self


class CrmImportBatch(BaseModel):
    """One applied CRM snapshot import (history)."""
    id: str
    uploaded_by: str
    uploaded_at: str
    filename: str
    row_count: int
    opportunities: int
    added: list[str] = []
    changed: list[str] = []
    absent: list[str] = []
    reappeared: list[str] = []
    merged: list[str] = []
    auto_enriched: dict[str, int] = {}
    errors: list[str] = []
    profile: str = "crm"                       # crm | feasibility
    queued_for_enrichment: int = 0             # imported flat: opportunities now waiting for the auto-enrichment run
    skipped: dict[str, int] = {}               # …and the ones that need no reading, by reason


class LinkedMember(BaseModel):
    opportunity_id: str
    role: Literal["direct", "indirect"]
    partner: Optional[str] = None


class LinkedGroup(BaseModel):
    """Deals that are the same underlying need (spec §8.6, Phase 4): one direct
    deal plus the partners bidding it indirectly. Channel shares on their
    solutions keep the need from being counted more than once (ALG-04)."""
    id: str
    name: str = Field(min_length=1)
    members: list[LinkedMember] = []
    notes: Optional[str] = None
    created_by: Optional[str] = None
    created_at: Optional[str] = None


class Feasibility(BaseModel):
    """One Engineering feasibility of a CRM opportunity (docs/routeforecaster/feasibility-import.md): the raw cells of the
    flat file's feasibility columns, kept so the opportunity can be re-read when a node code is mapped later. `resolved`
    and `notes` are derived at import / re-read: resolved = both end codes AND the cable path were understood."""
    number: str
    created: Optional[str] = None            # ISO date the feasibility was created
    a_code: Optional[str] = None             # "A End POP" — one of our node ids (or not yet)
    z_code: Optional[str] = None             # "Z End POP (P2P only)"
    path_text: Optional[str] = None          # "Cable Path (TX platform only)" as typed
    a_info: Optional[str] = None             # "A End CLS / Backhaul / Diversity info"
    z_info: Optional[str] = None
    bandwidth_type: Optional[str] = None     # "Bandwidth Type" of this feasibility row
    resolved: bool = False
    notes: Optional[str] = None              # what the reader noted: comments, backhaul circuit ids, what could not be read
    protected_backhaul: bool = False         # an info cell says "protected backhaul"
    diverse_from: Optional[str] = None       # an info cell says "diverse from …"

    def raw_key(self) -> tuple:
        """What the file said (not what the reader derived) — the change detection of a re-import."""
        return (self.number, self.created, self.a_code, self.z_code, self.path_text, self.a_info, self.z_info, self.bandwidth_type)


class UnmappedCode(BaseModel):
    """A node code from a feasibility that is none of our nodes, an alias rule or an earlier resolution (document table
    `forecast_unmapped_codes`; id = the code). Resolved by a person on the Unmapped Node Codes page."""
    id: str
    code: str
    status: Literal["open", "target_site", "mapped", "error"] = "open"
    uses: int = 0                            # feasibility rows (end cells) that carry the code
    opportunity_count: int = 0
    opportunity_ids: list[str] = []          # CRM opportunity ids, capped (the count above is exact)
    first_seen: Optional[str] = None
    last_seen: Optional[str] = None
    resolution: Optional[dict] = None        # {action, node_id, target_site_id, by, at, note, alias_rule_id, created_site}


class EnrichRun(BaseModel):
    """One run of the automatic enrichment (docs/routeforecaster/feasibility-import.md §9): a resumable background job that
    reads the pending opportunities in priority order, in batches, committing after each batch. Stored in the document table
    `forecast_enrich_runs`."""
    id: str
    started_by: str = ""
    started_at: str = ""
    finished_at: Optional[str] = None
    state: Literal["running", "paused", "done", "cancelled", "failed", "interrupted"] = "running"
    scope: str = "pending"
    total: int = 0
    done: int = 0
    outcomes: dict[str, int] = {"auto_high": 0, "auto_low": 0, "unenriched": 0, "kept_verified": 0, "skipped": 0, "failed": 0}
    current: Optional[str] = None                 # name of the deal being read
    errors: list[dict] = []                       # capped list of {opportunity_id, message}
    batch_size: int = 25
    stats: dict[str, int] = {}                    # route work: chained, fallbacks (route-finder calls), found, failed, skipped
    ids: list[str] = []                           # the queue, in priority order (internal; not sent to the browser)
    include_nda: bool = False                     # the starter may read NDA deals (InfraDev NDA)
    min_asv: Optional[float] = None
    limit: Optional[int] = None


class Project(BaseModel):
    """A customer solution project — the top-level container for a set of
    saved circuits (ProjectCircuit) plus the commercial/administrative
    metadata (account manager, opportunity link, visibility) used when
    producing a customer-facing solution document."""
    id: str
    name: str
    account_manager: Optional[str] = None
    solution_architect: Optional[str] = None
    opportunity_id: Optional[str] = None
    opportunity_name: Optional[str] = None
    description: Optional[str] = None
    date_prepared: Optional[str] = None
    visibility: str = "confidential"
    sld_config: SldConfig = SldConfig()
    circuits: list[ProjectCircuit] = []
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    # ── Demand Forecasting: a Project IS an opportunity (spec §8.1). Projects
    # saved before forecasting existed load with in_forecast=False and are
    # shown as "not yet in the forecast" until an architect adds the detail.
    # opportunity_id above doubles as the CRM opportunity id.
    in_forecast: bool = False
    source: Literal["crm", "pre_opportunity"] = "pre_opportunity"
    pre_opportunity_id: Optional[str] = None
    customer: Optional[str] = None
    owner: Optional[str] = None
    close_quarter: Optional[str] = None
    crm_probability: Optional[float] = Field(default=None, ge=0, le=1)
    probability_override: Optional[float] = Field(default=None, ge=0, le=1)
    probability_override_reason: Optional[str] = None
    crm_stage: Optional[str] = None
    # merged = a pre-opportunity folded into its CRM opportunity (BR-17);
    # it no longer counts and points at the survivor via merged_into.
    status: Literal["open", "won", "lost", "absent", "merged", "retired"] = "open"
    nda: bool = False
    notes: Optional[str] = None
    solutions: list[ForecastSolution] = []
    # ── Lead classification (spec §27): what drives a manually-entered signal,
    # how sure we are, and how certain its dates are. RouteBuilder-owned and
    # kept permanently; carried onto the CRM opportunity when a pre-opportunity
    # is merged into it, so conversion can be measured per class.
    lead_family: Optional[str] = None
    lead_type: Optional[str] = None
    evidence: Optional[Literal["confirmed_written", "confirmed_verbal", "third_party", "inference", "rumour"]] = None
    evidence_source: Optional[str] = None            # who told us / where we saw it
    heard_on: Optional[str] = None                   # ISO date we learned of it
    date_basis: Optional[Literal["hard", "customer_quarter", "estimate", "placeholder"]] = None
    decision_date: Optional[str] = None              # when the customer decides (ISO date)
    need_by_date: Optional[str] = None               # when the service must be ready (ISO date)
    source_intel_id: Optional[str] = None            # the market intel this signal was raised from
    competitors: list[str] = []                      # competitors involved (incumbent, bidders)
    retired_reason: Optional[str] = None
    retired_on: Optional[str] = None
    # Phase 2: what the latest CRM snapshot said (raw columns of its first
    # row) and its line items' free text, kept for the Enrichment Wizard.
    crm_fields: dict = {}
    crm_lines: list[dict] = []
    # Salesforce forecast category / commit status ("Commit", "Best Case",
    # "Pipeline", "Omitted") as the CRM states it.
    crm_commit_status: Optional[str] = None
    # Customer Segment and Vertical (industry) from the CRM — aggregation and
    # filtering levels (spec §24). Free text as the CRM states it.
    segment: Optional[str] = None
    vertical: Optional[str] = None
    crm_last_seen: Optional[str] = None
    merged_into: Optional[str] = None
    # Feasibility import: the Engineering feasibilities of this CRM opportunity (raw, for re-reading), the CRM's Annual Sales
    # Value (CRM-owned; prioritises the architect queue) and, for an order type that is not new demand (a renewal, say),
    # why the deal is imported but not counted (in_forecast is then False).
    feasibilities: list[Feasibility] = []
    asv: Optional[float] = None
    asv_currency: Optional[str] = None
    not_counted_reason: Optional[str] = None
    # Contract term in months (a future column of the flat file): stored for later, used in no calculation yet.
    contract_term_months: Optional[int] = Field(default=None, ge=1)
    # Automatic enrichment is a separate step from the import (feasibility-import.md §9): the import marks an opportunity
    # `pending`; a run reads it and marks it done (or failed); `skipped` carries why no reading is needed.
    enrich_status: Optional[Literal["pending", "done", "skipped", "failed"]] = None
    enriched_at: Optional[str] = None
    enrich_note: Optional[str] = None
    # Phase 4: the Linked Group this deal belongs to, if any.
    linked_group_id: Optional[str] = None

    _q = field_validator("close_quarter")(classmethod(lambda cls, v: _check_quarter(v)))


class ProjectUpdate(BaseModel):
    """Partial update for Project. Notably excludes `circuits` — circuits are
    managed through their own dedicated endpoints/sub-resource, not via a
    bulk overwrite here."""
    name: Optional[str] = None
    account_manager: Optional[str] = None
    solution_architect: Optional[str] = None
    opportunity_id: Optional[str] = None
    opportunity_name: Optional[str] = None
    description: Optional[str] = None
    date_prepared: Optional[str] = None
    visibility: Optional[str] = None
    sld_config: Optional[SldConfig] = None


# ── NLP route parsing ─────────────────────────────────────────────────────────

class NlpParseRequest(BaseModel):
    # Review findings #11 / #19: /api/nlp/parse is an unauthenticated POST that
    # spends real LLM API budget, so the free-text field must be capped. 2000
    # chars is far more than any genuine route query needs, and stops the
    # endpoint being used to push arbitrarily large prompts upstream.
    text: str = Field(max_length=2000)


class NlpParseResponse(BaseModel):
    """The LLM-assisted /api/nlp/parse endpoint's output: a best-effort
    translation of NlpParseRequest.text into RouteRequest-shaped fields, plus
    metadata about how much to trust it. `confidence` and `ambiguities` let
    the frontend prompt the user to confirm/clarify rather than silently
    running a possibly-wrong search; `explanation` is a human-readable
    summary of how the text was interpreted."""
    start_node_id: Optional[str] = None
    end_node_id: Optional[str] = None
    must_include_nodes: list[str] = []
    must_avoid_nodes: list[str] = []
    must_include_segments: list[str] = []
    must_avoid_segments: list[str] = []
    must_include_systems: list[str] = []
    must_avoid_systems: list[str] = []
    must_include_countries: list[str] = []
    must_avoid_countries: list[str] = []
    diversity: str = "none"
    max_wet_hops: Optional[int] = None
    max_terrestrial_hops: Optional[int] = None
    optimise_for: Optional[str] = None
    sort_mode: Optional[str] = None
    explanation: str = ""
    confidence: str = "low"
    ambiguities: list[str] = []


# ── Cable Import research (Phase 3) ────────────────────────────────────────
# See app/cableimport/research.py's own header for why this fans out to
# whatever public sources are actually reachable (Wikipedia today) plus the
# LLM's own general knowledge, rather than scraping submarinenetworks.com
# directly — that site returns a JS bot-challenge to any non-browser client.

class CableResearchRequest(BaseModel):
    """Request body for the admin-gated cable-research endpoint — a cable
    system name to look up via app/cableimport/research.py's public-source +
    LLM-knowledge pipeline (see the module comment above)."""
    # Same reasoning as NlpParseRequest's cap: this endpoint spends real LLM
    # budget per call, so the input is bounded even though it's admin-gated.
    cable_name: str = Field(max_length=200, min_length=1)


class ResearchedLandingStation(BaseModel):
    """One landing station found while researching a cable system — a
    candidate for turning into a Node, with only approximate coordinates
    (see the lat/lng comment below)."""
    name: str
    city: Optional[str] = None
    country: Optional[str] = None
    # Rough city-centre approximations at best — never presented as surveyed.
    # See CableResearchResult.notes for how untrustworthy a given result is.
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lng: Optional[float] = Field(default=None, ge=-180, le=180)


class CableResearchResult(BaseModel):
    """The cable-research endpoint's response — a best-effort, LLM-assisted
    draft of a CableSystem plus its landing stations, meant to pre-fill an
    import form for an operator to review, not to be trusted or imported
    unmodified. See sources_used/notes for how to judge a given result, and
    the module comment above for where the underlying data comes from."""
    cable_name: str
    description: str = ""
    consortium_owners: list[str] = []
    fiber_pair_count: Optional[int] = Field(default=None, ge=0)
    rfs_status: RfsStatus = RfsStatus.planned
    rfs_quarter: Optional[str] = None
    landing_stations: list[ResearchedLandingStation] = []
    # Where this came from — ["wikipedia", "model_knowledge"], either or both.
    # Never empty: model_knowledge is always the fallback of last resort.
    sources_used: list[str] = []
    confidence: str = "low"
    # Caveats a reviewer should read before trusting any of the above, e.g.
    # "no source article found" or "fibre pair count not publicly disclosed".
    notes: str = ""


class TrackedShipLive(BaseModel):
    """One ship's most recent AIS position report, held only in
    AisStreamClient's in-memory cache (see shiptracker/ais_client.py) —
    never written to the database. All fields are None until the first
    PositionReport for this MMSI actually arrives over the aisstream.io
    WebSocket; a ship can be tracked (have a TrackedShip row) with no live
    data yet if it hasn't transmitted since the backend started, or if
    MARITIME_AISSTREAM_API_KEY isn't configured at all.

    Also reused as TrackedShip.last_known — the most recent fix ever received,
    persisted (throttled) so it survives restarts. aisstream.io's free feed is
    shore-receiver only and patchy, so a ship can go unheard for hours."""
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lon: Optional[float] = Field(default=None, ge=-180, le=180)
    sog: Optional[float] = None            # speed over ground, knots
    cog: Optional[float] = None            # course over ground, degrees
    true_heading: Optional[int] = None     # degrees, 511 = "not available" per AIS spec (normalised to None)
    nav_status: Optional[int] = None       # raw AIS navigational-status code (0 = under way using engine, 5 = moored, ...)
    last_seen_utc: Optional[str] = None    # ISO 8601 timestamp of the last PositionReport received
    source: Optional[str] = None           # which provider supplied this fix, e.g. "aisstream" (see shiptracker/hub.py)


class TrackedShip(BaseModel):
    """A cable repair ship RouteBuilder is tracking for mobilisation planning
    — e.g. "which ship is closest to the fault" when a repair needs to be
    arranged. Keyed by MMSI (Maritime Mobile Service Identity), the
    identifier the AIS live-position feed (app/shiptracker/ais_client.py)
    actually indexes by, not MarineTraffic's own internal `shipid`.

    This model is what's PERSISTED (data_loader.py's ships table/file).
    Live position fields are never stored here — they live only in
    AisStreamClient's in-memory cache and are merged onto this record by
    GET /api/ships at read time, because they change every few seconds and
    persisting them would mean a database write per AIS broadcast."""
    mmsi: str
    name: str
    imo: Optional[str] = None
    added_at: str  # ISO 8601 timestamp, set server-side on creation
    # Slug into the static pixel-art sprite set (frontend/public/ships/),
    # e.g. "teneo" -> teneo.png. "generic" is the fallback for any ship
    # added without a custom sprite.
    sprite: str = "generic"
    # Most recent AIS fix ever received for this ship, persisted (at most every
    # few minutes per ship — see AisStreamClient._maybe_persist) so it survives
    # restarts. None until the ship has been heard once.
    last_known: Optional["TrackedShipLive"] = None


class TrackedShipUpdate(BaseModel):
    """Partial update for TrackedShip — currently only the name and sprite
    are editable after creation; mmsi/imo/added_at are fixed at add-time."""
    name: Optional[str] = None
    sprite: Optional[str] = None


class TrackedShipView(TrackedShip):
    """TrackedShip + its position, merged at read time — what GET /api/ships
    returns. `live` is the fix received since this process started, falling
    back to the persisted `last_known`; None only if the ship has never been
    heard. The frontend judges staleness from live.last_seen_utc."""
    live: Optional[TrackedShipLive] = None
