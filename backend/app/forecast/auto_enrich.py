# ─────────────────────────────────────────────────────────────────────────────
# forecast/auto_enrich.py — automatic enrichment levels (spec §4a, BR-18–20).
#
# An opportunity moves through four levels, and only the last two count:
#
#   unenriched   no solutions                              → not counted
#   auto_low     read from CRM text, unsure                → not counted
#   auto_high    read from CRM text, sure                  → counted
#   verified     entered or confirmed by a solution architect → counted
#
# Auto-enrichment runs the Enrichment Wizard's rules (wizard.propose) with no
# person involved, on import and on request. A reading is HIGH confidence
# when both end points matched exactly (or by a taught alias), and the unit
# and size were stated (not guessed); anything else is LOW. High readings
# also get route options so they count on segments and systems.
#
# Never overwrite people: a deal with any verified solution is left alone.
# Re-running replaces only the deal's earlier automatic solutions. The
# architect's job is to verify every deal; the queue orders work by level.
# ─────────────────────────────────────────────────────────────────────────────
import json
import uuid
from typing import Callable, Optional

from fastapi import HTTPException

from ..models import DiversityType, ForecastEndpoint, ForecastSolution, Node, Project, ProjectCircuit, RouteConstraints, RouteRequest
from . import crm_import, wizard

HIGH = {"exact", "alias"}


def classify(prop: dict) -> str:
    conf = prop["confidence"]
    ends = prop["a_end"]["confidence"] in HIGH and prop["z_end"]["confidence"] in HIGH
    size = conf.get("size") == "exact" and conf.get("service_type") == "exact"
    return "auto_high" if ends and size else "auto_low"


class RouteFinder:
    """Route options for a proposal (ALG-09 step 6), cached per end-point
    pair so a snapshot with many similar deals searches each route once."""

    def __init__(self, nodes: list[Node], sites: dict, segments: list, systems: list, cache: Optional[dict] = None):
        self.nodes, self.sites = nodes, sites
        self.connected = {x for s in segments for x in (s.start_node_id, s.end_node_id)}
        self.system_names = {s.id: s.name for s in systems}
        # A caller may pass a longer-lived cache (the simulated-data loader does,
        # so loading it twice does not repeat ~200 route searches).
        self.cache: dict[str, list[dict]] = cache if cache is not None else {}
        self.searches = 0          # route searches actually run (cache misses), for progress display

    def options(self, prop: dict, limit: int = 3, include_target: bool = False) -> list[dict]:
        a, z = prop["a_end"]["endpoint"], prop["z_end"]["endpoint"]
        if not a or not z:
            return []
        routing = prop.get("routing") or {}
        key = json.dumps([a, z, prop["protected"], prop.get("systems_hint") or [], include_target, routing], sort_keys=True)
        if key not in self.cache:
            self.searches += 1
            self.cache[key] = self._search(a, z, prop["protected"], prop.get("systems_hint") or [], limit, include_target, routing)
        return self.cache[key]

    def _search(self, a: dict, z: dict, protected: bool, hints: list[str], limit: int,
                include_target: bool = False, routing: Optional[dict] = None) -> list[dict]:
        from ..api.routes import search_routes
        starts = wizard.candidate_nodes(ForecastEndpoint(**a), self.nodes, self.sites, self.connected)
        ends = wizard.candidate_nodes(ForecastEndpoint(**z), self.nodes, self.sites, self.connected)
        if not starts or not ends or starts[0].id == ends[0].id:
            return []
        names = self.system_names

        rc = RouteConstraints(**(routing or {}))
        extra = rc.model_dump(exclude={"diversity", "must_include_systems", "include_target_cables"})
        diversity = rc.diversity or (DiversityType.full if protected else DiversityType.none)

        def run(hint: list[str]) -> list[dict]:
            req = RouteRequest(start_node_id=starts[0].id, end_node_id=ends[0].id,
                               must_include_systems=sorted({*rc.must_include_systems, *hint}),
                               diversity=diversity, include_target_cables=include_target or rc.include_target_cables, **extra)
            try:
                res = search_routes(req)
            except HTTPException:
                return []
            pairs = list(zip(res.primary_routes, res.diverse_routes)) if protected else [(r, None) for r in res.routes]
            out = []
            for prim, prot in pairs[:limit]:
                label = " → ".join(dict.fromkeys(names.get(s.system_id, s.system_id) for s in prim.segments))
                if prot is not None:
                    label += " / protect " + " → ".join(dict.fromkeys(names.get(s.system_id, s.system_id) for s in prot.segments))
                out.append({"label": label, "search_label": f"{starts[0].id} → {ends[0].id}",
                            "route_snapshot": prim.model_dump(mode="json"),
                            "protect_route_snapshot": prot.model_dump(mode="json") if prot is not None else None,
                            "length_km": round(prim.total_length_km)})
            return out

        return (run(hints) if hints else []) or run([])


def solution_from(prop: dict, level: str) -> ForecastSolution:
    st = prop["service_type"]
    return ForecastSolution(
        solution_id=f"auto-{uuid.uuid4().hex[:8]}", name=prop["name"] or "Read from CRM",
        a_end=prop["a_end"]["endpoint"], z_end=prop["z_end"]["endpoint"], service_type=st,
        bandwidth_gbps=prop["bandwidth_gbps"] if st == "lit" else None,
        spectrum_fraction=(prop["spectrum_fraction"] or 0.25) if st == "spectrum" else None,
        quantity=prop["quantity"], protected=prop["protected"], commercial=prop["commercial"],
        rfs_quarter=prop["rfs_quarter"], target_price=prop.get("target_price"),
        routing=RouteConstraints(**(prop.get("routing") or {})),
        price_basis="one_off" if prop["commercial"] == "iru" else "monthly",
        enrichment=level, auto_source=(prop.get("source_text") or "")[:500],
        auto_confidence={"a_end": prop["a_end"]["confidence"], "z_end": prop["z_end"]["confidence"],
                         **{k: v for k, v in prop["confidence"].items()}},
    )


def has_verified(project: Project) -> bool:
    return any(s.enrichment == "verified" for s in project.solutions)


def auto_enrich(project: Project, gaz: wizard.Gazetteer, finder: Optional[RouteFinder],
                today: str) -> Optional[Project]:
    """The project with fresh automatic solutions, or None when it must not
    be touched (an architect has verified part of it)."""
    if has_verified(project):
        return None
    props = wizard.propose(project, gaz, crm_import.parse_quarter)
    sols, circuits = [], [c for c in project.circuits
                          if c.solution_id not in {s.solution_id for s in project.solutions}]
    for prop in props:
        level = classify(prop)
        try:
            sol = solution_from(prop, level)
        except ValueError:
            continue
        sols.append(sol)
        if level == "auto_high" and finder is not None:
            for opt in finder.options(prop):
                if sol.protected and not opt["protect_route_snapshot"]:
                    continue
                circuits.append(ProjectCircuit(
                    circuit_id=uuid.uuid4().hex[:8], solution_id=sol.solution_id, order=len(circuits),
                    label=opt["label"], search_label=opt["search_label"], route_snapshot=opt["route_snapshot"],
                    protect_route_snapshot=opt["protect_route_snapshot"] if sol.protected else None))
    return project.model_copy(update={"solutions": sols, "circuits": circuits, "updated_at": today})


def level_counts(projects: list[Project], level_of: Callable[[Project], str]) -> dict[str, int]:
    out = {"unenriched": 0, "auto_low": 0, "auto_high": 0, "verified": 0}
    for p in projects:
        out[level_of(p)] += 1
    return out
