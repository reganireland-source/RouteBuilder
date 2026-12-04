# ─────────────────────────────────────────────────────────────────────────────
# routes.py — THE main route-search endpoint (the core feature of the app).
#
# Route prefix: /api/routes  (this router has prefix="/routes"; main.py mounts
# it under "/api", so the path is exactly /api/routes).
#
# What it does: given a start and end node plus a bag of constraints, it finds
# candidate paths across the cable network. The overall flow is:
#
#     RouteRequest (JSON body)  →  build_graph(nodes, segments)  →
#     pathfinder.find_routes(...)  →  RouteResponse (ranked routes)
#
# Along the way it loads the live network state — nodes (locations), segments
# (cable hops: wet=submarine, terrestrial=land), interconnect rules (which
# systems may hand off at a node), per-segment capacity, and current outages —
# so the search respects real constraints. Constraints in the request include
# must-include / must-avoid nodes/segments/systems/countries, hop limits, a
# diversity flag, and an optimisation objective.
#
# Endpoints:
#   POST /api/routes  — search for routes between two nodes.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

from fastapi import APIRouter, Request
from ..models import RouteRequest, RouteResponse
from ..data_loader import (
    load_nodes, load_segments, load_systems, load_rules, load_capacity, load_outages,
)
from ..graph import build_graph
from ..pathfinder import find_routes

router = APIRouter(prefix="/routes", tags=["routes"])


@router.post("", response_model=RouteResponse)
def search_routes(request: RouteRequest, http_request: Request = None):  # type: ignore[assignment]
    """POST /api/routes — find routes between two nodes (the main search).

    Loads the full network state (nodes, segments, interconnect rules, capacity,
    outages), builds the routing graph, and hands everything plus the request's
    constraints to pathfinder.find_routes, returning its ranked results.

    Params: request body is a RouteRequest, whose fields include:
      - start_node_id / end_node_id: the endpoints of the search.
      - must_include_nodes / must_avoid_nodes: node-level constraints.
      - must_include_segments / must_avoid_segments: segment-level constraints.
      - must_include_systems / must_avoid_systems: cable-system constraints.
      - must_include_countries / must_avoid_countries: country constraints.
      - max_wet_hops / max_terrestrial_hops: limits on submarine/land hops.
      - diversity: request physically diverse alternative routes.
      - optimise_for: the objective to rank by (e.g. latency/cost).
      - service_date: optional ISO "YYYY-MM-DD"; when present, segments whose
        Ready-For-Service date (or whose system's) is later than this date, and
        segments whose End-Of-Life date (or whose system's) is earlier than it,
        are excluded from the graph entirely. Omitted/None = no filtering.
    Response: a RouteResponse containing the matching routes.

    Auth: this is a read-style QUERY that happens to use POST (it never mutates
    data), so it is one of the EXEMPT write paths in app/main.py — no admin
    token is required even when ADMIN_KEY is set. It IS rate limited by the
    admin_write_guard middleware to protect the server from scripted abuse.
    """
    nodes = load_nodes()
    segments = load_segments()
    rules = load_rules()
    capacities = load_capacity()
    outages = load_outages()

    # Ready-For-Service: when the request names a service_date, segments that
    # are not yet live on that date are never added to the graph, so the
    # pathfinder cannot route over cable that has not been built yet. A None
    # service_date (no field sent) means no filtering — unchanged behaviour.
    systems_by_id = {s.id: s for s in load_systems()} if request.service_date else None

    # InfraDev NDA cables (confidential) are never routed over — unless the caller asks AND holds InfraDev NDA (spec §32).
    from ..forecast.access import viewer_from_request
    allow_nda = bool(request.include_nda_cables and http_request is not None and viewer_from_request(http_request).sees_nda)
    hidden_systems = None if allow_nda else {s.id for s in load_systems() if s.confidential}
    hidden_nodes = None if allow_nda else {n.id for n in nodes if n.confidential}
    if request.subsea_only:
        segments = [s for s in segments if str(getattr(s.type, "value", s.type)) != "terrestrial"]
    if request.include_assumed_loops and not request.subsea_only:
        # Assumed local loops (spec §32): only where we have a site in the landing's city, and never from an NDA landing we may not see.
        from ..data_loader import load_config
        from ..forecast.local_loops import DEFAULT_OWNERS, assumed_loops
        visible_n = [n for n in nodes if allow_nda or not n.confidential]
        visible_s = [s for s in segments if s.system_id not in (hidden_systems or ())]
        segments = [*segments, *assumed_loops(visible_n, visible_s, load_config().get("our_owners") or DEFAULT_OWNERS)]
    G = build_graph(
        nodes, segments,
        service_date=request.service_date,
        systems_by_id=systems_by_id,
        include_target_cables=request.include_target_cables or allow_nda,
        exclude_systems=hidden_systems,
        exclude_nodes=hidden_nodes,
    )
    segments_by_id = {s.id: s for s in segments}
    capacities_by_id = {c.segment_id: c for c in capacities}
    # Planned Events share this table with real outages but are purely
    # informational (a future maybe, not a current fault) — they must never
    # cause a segment to be treated as down for routing/avoidance purposes, so
    # only event_type == "outage" rows feed the pathfinder's avoidance set.
    outage_segment_ids = {o.segment_id for o in outages if o.event_type == "outage"}

    # Build non-BU node index by country for country constraints.
    # Branching units (undersea splits) are excluded because they are not real
    # "in-country" locations a route should be counted as visiting.
    from collections import defaultdict
    country_to_node_ids: dict[str, set[str]] = defaultdict(set)
    for n in nodes:
        if n.type != "branching_unit":
            country_to_node_ids[n.country].add(n.id)

    return find_routes(
        G=G,
        start=request.start_node_id,
        end=request.end_node_id,
        must_include_nodes=request.must_include_nodes,
        must_avoid_nodes=request.must_avoid_nodes,
        must_avoid_segments=request.must_avoid_segments,
        must_include_segments=request.must_include_segments,
        must_include_systems=request.must_include_systems,
        must_avoid_systems=request.must_avoid_systems,
        diversity=request.diversity,
        segments_by_id=segments_by_id,
        rules=rules,
        max_wet_hops=request.max_wet_hops,
        max_terrestrial_hops=request.max_terrestrial_hops,
        capacities_by_id=capacities_by_id,
        optimise_for=request.optimise_for,
        outage_segment_ids=outage_segment_ids,
        must_avoid_countries=request.must_avoid_countries,
        must_include_countries=request.must_include_countries,
        country_to_node_ids=dict(country_to_node_ids),
        candidate_pool=request.candidate_pool or 1000,
    )
