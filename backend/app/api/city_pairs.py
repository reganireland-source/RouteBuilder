# ─────────────────────────────────────────────────────────────────────────────
# city_pairs.py — City-to-city route lookup (a friendlier front door to search).
#
# Route prefix: /api/city-pairs  (this router has no prefix of its own; the
# paths below start with "/city-pairs", and main.py mounts the router under
# "/api").
#
# Domain: end users often think in cities ("Singapore to Hong Kong"), but the
# network graph is made of nodes (individual locations — CLS/PoP/branching
# units) joined by segments (cable hops) that belong to systems (named cables).
# One city can contain several nodes. This module groups nodes by city and then
# finds routes between all node pairs of two cities.
#
# Endpoints:
#   GET  /api/city-pairs/cities  — list all cities and which node IDs each holds.
#   POST /api/city-pairs/search  — find routes between two named cities.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, field_validator
from .. import nda
from ..data_loader import load_nodes, load_segments, load_systems
from ..city_pair_finder import get_cities, find_city_pair_routes

router = APIRouter()


class CityPairRequest(BaseModel):
    # Request body for POST /api/city-pairs/search.
    origin_city: str          # source city name (as returned by /city-pairs/cities)
    destination_city: str     # destination city name
    max_results: int = 15     # cap on the number of routes returned
    # Ready-For-Service constraint, same contract as RouteRequest.service_date:
    # an ISO "YYYY-MM-DD" meaning "only cable that is in service on this day".
    # None = no filtering, so existing clients are unaffected.
    service_date: Optional[str] = None

    @field_validator("service_date")
    @classmethod
    def _service_date_is_iso(cls, v: Optional[str]) -> Optional[str]:
        from ..rfs import parse_service_date
        parse_service_date(v)
        return v


@router.get("/city-pairs/cities")
def list_cities(request: Request):
    """GET /api/city-pairs/cities — list selectable cities and their nodes.

    Groups every node by its city name so the frontend can offer city pickers
    without exposing individual node IDs.

    Params: none.
    Response: a JSON array of {"name", "node_ids", "country"} objects, sorted by
    country then city name. "node_ids" is the list of node IDs located in that
    city; "country" is taken from the city's first node.

    InfraDev NDA: confidential landings are left out for a viewer without InfraDev
    NDA, so a city only they serve is not listed.

    Auth: public read endpoint; no token required.
    """
    nodes = nda.visible_nodes(load_nodes(), nda.sees_nda(request))
    cities = get_cities(nodes)
    node_map = {n.id: n for n in nodes}
    result = []
    for city_name, node_ids in cities.items():
        # Every node in a city shares a country, so read it off the first node.
        country = node_map[node_ids[0]].country if node_ids else ""
        result.append({"name": city_name, "node_ids": node_ids, "country": country})
    result.sort(key=lambda x: (x["country"], x["name"]))
    return result


@router.post("/city-pairs/search")
def search_city_pairs(req: CityPairRequest, request: Request):
    """POST /api/city-pairs/search — find routes between two cities.

    Loads the network (nodes, segments without Prospective "target" cables,
    systems), then delegates to
    find_city_pair_routes, which expands each city to its member nodes and
    searches for paths between them.

    Params: request body is a CityPairRequest (origin_city, destination_city,
    optional max_results, default 15, optional service_date — an ISO
    "YYYY-MM-DD" that drops cable not yet Ready For Service on that date).
    Response: {"origin_city", "destination_city", "routes"} where "routes" is
    the list of matching routes. Returns HTTP 400 if either city name is unknown
    or otherwise invalid (raised as ValueError by the finder).

    Auth: this is a read-style query that happens to use POST, so it is one of
    the EXEMPT write paths in app/main.py — no admin token is required even when
    ADMIN_KEY is set. It is rate limited instead by the admin_write_guard
    middleware.
    """
    # InfraDev NDA: a viewer without it searches a network with no confidential landing, cable or segment, so a city only those serve
    # is an unknown city (the same 400 as a made-up name).
    allowed = nda.sees_nda(request)
    nodes = nda.visible_nodes(load_nodes(), allowed)
    # BR-11: Prospective cables (ownership "target": no rights held) are never offered as a way to connect two cities, exactly as
    # /api/routes leaves them out unless include_target_cables asks. There is no include flag here, so they are always left out.
    systems = load_systems()
    segments = [s for s in nda.visible_segments(load_segments(), systems, allowed) if str(getattr(s.ownership, "value", s.ownership)) != "target"]
    systems = nda.visible_systems(systems, allowed)
    systems_by_id = {s.id: s for s in systems}
    try:
        routes = find_city_pair_routes(
            origin_city=req.origin_city,
            destination_city=req.destination_city,
            nodes=nodes,
            segments=segments,
            systems_by_id=systems_by_id,
            max_results=req.max_results,
            service_date=req.service_date,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {
        "origin_city": req.origin_city,
        "destination_city": req.destination_city,
        "routes": routes,
    }
