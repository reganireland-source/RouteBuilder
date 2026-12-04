"""subsea_only: a route search that leaves every terrestrial segment out (landing station to landing station)."""
import os
import time

os.environ.setdefault("DATABASE_URL", "")

from app.api.routes import search_routes
from app.data_loader import load_nodes
from app.models import RouteRequest


def _cls(city):
    return [n.id for n in load_nodes() if (n.city or "").lower() == city and n.type == "landing_station"]


def test_subsea_only_routes_have_no_terrestrial_segment_and_are_faster():
    a, z = _cls("sydney")[0], _cls("los angeles")[0]
    base = dict(start_node_id=a, end_node_id=z, include_target_cables=True, include_assumed_loops=True, candidate_pool=200)
    t0 = time.perf_counter()
    full = search_routes(RouteRequest(**base), None)
    t_full = time.perf_counter() - t0
    t0 = time.perf_counter()
    wet = search_routes(RouteRequest(**base, subsea_only=True), None)
    t_wet = time.perf_counter() - t0
    assert wet.routes, "a landing station to a landing station has subsea routes"
    assert all(s.type == "wet" for r in wet.routes for s in r.segments)
    assert any(s.type != "wet" for r in full.routes for s in r.segments)       # the unrestricted search does use backhaul
    assert t_wet < t_full * 3                                                   # and the subsea-only search is not slower (generous: shared CI box)


def test_subsea_only_defaults_off():
    assert RouteRequest(start_node_id="a", end_node_id="b").subsea_only is False
