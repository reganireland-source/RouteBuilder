# ─────────────────────────────────────────────────────────────────────────────
# forecast/logic.py — Demand Forecasting rules that don't touch HTTP.
#
# Spec references (docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md):
#   ALG-01 weighted demand · ALG-03 option shares · ALG-07 Target Site codes ·
#   ALG-08 Target Site duplicate check · ALG-10 project migration ·
#   ALG-11 NDA redaction · BR-04 probability · BR-07 protected = two paths.
#
# A Project IS an opportunity. Its `solutions` are the end products; each
# solution's circuit options are the Project's `circuits` whose solution_id
# points at it (route_snapshot = primary path, protect_route_snapshot =
# protect path). Projects saved before forecasting existed have circuits with
# no solution: normalise() gives each one its own solution on read (ALG-10),
# persisted the next time the project is saved.
# ─────────────────────────────────────────────────────────────────────────────
# How to read this file. It is the plain-Python rulebook for one opportunity (a "Project" in the
# code). No HTTP in here, so the API files, the demand code, search and the exports all call it.
# The sections, top to bottom: migrate old projects (normalise), work out probability and weighted
# demand (summary), say what a viewer may see (can_view / redact / present), make ids and codes,
# check Target Sites for duplicates, and check channel shares on linked deals.
# The idea to hold on to: weighted demand = unit size x quantity x probability x channel share x
# option share. Everything else here is guarding that number or hiding it from the wrong people.
import math
import re
from datetime import date
from difflib import SequenceMatcher
from typing import Optional

from ..models import ForecastEndpoint, ForecastSolution, Node, Project, ProjectCircuit, TargetSite
from . import markets, redaction
from .access import Viewer

# Floating point slack. Shares are fractions, so three shares of 1/3 can add up to 1.0000000000000002.
# Without this, a perfectly good split would be refused as "over 100%".
SHARE_EPSILON = 1e-9
# Two Target Sites closer than this are probably the same place (ALG-08).
DUPLICATE_RADIUS_KM = 2.0
# Same city and a name this alike (0..1, see similar_names) also counts as a likely duplicate.
DUPLICATE_NAME_SIMILARITY = 0.8

# Detail stripped from an NDA opportunity for anyone without InfraDev NDA (ALG-11, decision D1 — see forecast/redaction.py). What a
# redacted deal DOES show: quantities, timing, probability, band / status, service type, commercial construct, city-level end points and an
# anonymised path. Everything else is dropped; `redact` below builds the circuits and end points afresh rather than editing the real ones.
_NDA_OPPORTUNITY_FIELDS = (
    "name", "customer", "account_manager", "solution_architect", "opportunity_id",
    "opportunity_name", "description", "notes", "owner", "crm_stage",
    "probability_override_reason", "pre_opportunity_id", "sld_config", "date_prepared",
    "crm_fields", "crm_lines", "merged_into", "linked_group_id", "crm_commit_status", "segment", "vertical",
    "lead_family", "lead_type", "evidence", "evidence_source", "heard_on", "date_basis", "decision_date",
    "need_by_date", "source_intel_id", "retired_reason", "retired_on", "competitors",
    "feasibilities", "asv", "asv_currency", "not_counted_reason", "enrich_note",
)
# Commercial detail stripped from each solution of a redacted NDA deal.
_NDA_SOLUTION_FIELDS = ("channel_partner", "duplicates_solution", "target_price", "win_price",
                        "auto_source", "verified_by", "routing", "auto_confidence")


# The three pipe stages, in order: pre_opp (orange, a lead we found), CRM opp (blue), CRM opp plus
# feasibility (green). They are worked out from the data, never typed in.
PIPE_STAGES = ("pre_opportunity", "opp_no_feasibility", "opp_with_feasibility")


def pipe_stage(project: Project) -> str:
    """The pipe stage of a deal (derived, never typed): a hand-entered signal, a CRM opportunity with no Engineering feasibility
    (read from its text), or one with at least one (read from its PoP codes and cable path). feasibility-import.md §1."""
    if project.source == "pre_opportunity":
        return "pre_opportunity"
    return "opp_with_feasibility" if project.feasibilities else "opp_no_feasibility"


# ── Migration (ALG-10) ───────────────────────────────────────────────────────

# Finds things like "100G", "10 Gbps", "1T", "500M" in free text. The unit has to be followed by a
# word boundary so "10Gbps" works but a stray "G" in a longer word does not.
_BW_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(T|Tbps|G|GE|Gbps|Gb|M|Mbps)\b", re.IGNORECASE)


# Always returns Gbps: T is x1000, M is /1000. "GE" and "Gb" are treated as plain Gbps.
# Only used by normalise() below, to migrate old circuits that stored their size as free text.
def parse_bandwidth_gbps(text: Optional[str]) -> Optional[float]:
    """'100G' → 100, '10 Gbps' → 10, '1T' → 1000, '500M' → 0.5; None if unknown."""
    m = _BW_RE.search(text or "")
    if not m:
        return None
    value, unit = float(m.group(1)), m.group(2).lower()
    if unit.startswith("t"):
        return value * 1000
    if unit.startswith("m"):
        return value / 1000
    return value


# A route snapshot lists its nodes in order, so the first and last are the two ends of the circuit.
def _snapshot_end_nodes(snapshot: Optional[dict]) -> tuple[Optional[str], Optional[str]]:
    nodes = (snapshot or {}).get("nodes") or []
    return (nodes[0], nodes[-1]) if nodes else (None, None)


# Old projects were saved before forecasting existed, so their circuits point at no solution.
# This gives each such circuit a solution of its own (id "sol-<circuit id>") and links them up.
# It runs on every read, and a copy comes back, so nothing is saved until the project is next
# saved. Running it twice changes nothing, which is why it is safe to call from everywhere.
def normalise(project: Project) -> Project:
    """Give every circuit a solution (ALG-10). Idempotent; returns a copy."""
    known = {s.solution_id for s in project.solutions}
    solutions = list(project.solutions)
    circuits = []
    for c in project.circuits:
        # Already linked to a real solution, so leave it alone.
        if c.solution_id and c.solution_id in known:
            circuits.append(c)
            continue
        # Make the solution only once even if the loop sees this circuit's id again (it is added to `known`).
        sid = f"sol-{c.circuit_id}"
        if sid not in known:
            a, z = _snapshot_end_nodes(c.route_snapshot)
            solutions.append(ForecastSolution(
                solution_id=sid,
                name=c.label or c.search_label or f"Circuit {c.circuit_id}",
                a_end=ForecastEndpoint(level="pop", node_id=a) if a else None,
                z_end=ForecastEndpoint(level="pop", node_id=z) if z else None,
                bandwidth_gbps=parse_bandwidth_gbps(c.bandwidth),
                protected=c.protect_route_snapshot is not None,
            ))
            known.add(sid)
        circuits.append(c.model_copy(update={"solution_id": sid}))
    return project.model_copy(update={"solutions": solutions, "circuits": circuits})


# ── Shares and weighted demand (ALG-01, ALG-03, BR-04) ───────────────────────

# An "option" is a circuit that belongs to a solution. A solution can have several alternatives
# for the customer to pick between, each one a circuit with its own route.
def options_of(project: Project, solution_id: str) -> list[ProjectCircuit]:
    return [c for c in project.circuits if c.solution_id == solution_id]


# The share is the odds that the customer picks this option. The user can pin some options to a
# number (share_overridden). Whatever is left of 100% is split evenly over the options that are
# not pinned. If everything is pinned and it adds to less than 100%, the rest is simply not
# assigned (the solution then carries less than its full demand, on purpose, see ALG-03).
def effective_shares(project: Project, solution_id: str) -> dict[str, float]:
    """Overridden shares as set; the rest split what is left evenly."""
    opts = options_of(project, solution_id)
    fixed = {c.circuit_id: (c.share or 0.0) for c in opts if c.share_overridden}
    free = [c.circuit_id for c in opts if not c.share_overridden]
    # max() so that pinned shares over 100% do not give the free options a negative share. Going over
    # 100% is refused when saving anyway (share_error), this is just a safety net.
    remainder = max(0.0, 1.0 - sum(fixed.values()))
    out = dict(fixed)
    for cid in free:
        out[cid] = remainder / len(free)
    return out


# Only the pinned shares are checked, because the unpinned ones are worked out from what is left.
def share_error(project: Project) -> Optional[str]:
    """Why the option shares are impossible, or None (BR-06)."""
    for s in project.solutions:
        total = sum(c.share or 0.0 for c in options_of(project, s.solution_id) if c.share_overridden)
        if total > 1 + SHARE_EPSILON:
            return f"Option shares for '{s.name}' add up to {round(total * 100)}% — they cannot exceed 100%."
    return None


# The order matters: the architect's own figure beats the CRM stage, and with neither we assume
# 100% (so an unweighted deal counts in full). The CRM figure is kept so both stay visible.
def opportunity_probability(project: Project) -> float:
    """BR-04: architect override, else CRM / creator's figure, else 100%."""
    if project.probability_override is not None:
        return project.probability_override
    if project.crm_probability is not None:
        return project.crm_probability
    return 1.0


# The numbered steps in the body are done once for each solution.
def summary(project: Project) -> dict:
    """Probability and weighted demand per solution and option (ALG-01), in
    both demand units: lit Gbps and fibre pairs (dark fibre = 1 FP per
    circuit, spectrum = its fraction of an FP). A solution has one unit, so
    one of the two figures is always zero for it."""
    p_opp = opportunity_probability(project)
    out = {"probability": p_opp, "solutions": {}, "weighted_gbps": 0.0, "weighted_fp": 0.0}
    for s in project.solutions:
        # 1. How much the options split it: each option's share of the solution.
        shares = effective_shares(project, s.solution_id)
        # 2. The size of ONE circuit, in two units. Lit capacity is Gbps. Dark fibre and spectrum are
        # fibre pairs (FP). A solution has only one kind, so one of these two is always 0.
        unit_gbps, unit_fp = s.unit_demand()
        # 3. Everything that scales the size: how many circuits, how likely the deal is, how likely this
        # solution is within the deal, and how much of the need is ours when the deal is linked to others
        # (channel share, BR-08). Then each option gets size x factor x its share.
        factor = s.quantity * p_opp * s.probability * s.channel_share
        opts = {}
        for cid, share in shares.items():
            opts[cid] = {"share": share, "weighted_gbps": unit_gbps * factor * share,
                         "weighted_fp": unit_fp * factor * share}
        # A solution with no options yet still carries its demand (BR-16).
        # 4. The solution total is the sum of its options. With no options yet we still count the demand
        # (as an "unrouted" service). This is NOT filtered by enrichment level here. demand.services
        # decides which solutions count.
        total_gbps = unit_gbps * factor if not opts else sum(o["weighted_gbps"] for o in opts.values())
        total_fp = unit_fp * factor if not opts else sum(o["weighted_fp"] for o in opts.values())
        out["solutions"][s.solution_id] = {"options": opts, "weighted_gbps": total_gbps,
                                           "weighted_fp": total_fp, "has_options": bool(opts)}
        out["weighted_gbps"] += total_gbps
        out["weighted_fp"] += total_fp
    return out


# From least to most trusted. A person (the Solution Architect) moves a solution to "verified".
ENRICHMENT_LEVELS = ("unenriched", "auto_low", "auto_high", "verified")
# Only these two levels feed any total, chart or export (BR-18). auto_low and unenriched readings
# are guesses, so they stay out until someone checks them.
COUNTED_ENRICHMENT = ("verified", "auto_high")


# A deal is only as good as its weakest solution, so the loop looks for the lowest level first.
def enrichment_status(project: Project) -> str:
    """The opportunity's weakest enrichment level (spec §4a):
    unenriched (no solutions) < auto_low < auto_high < verified."""
    if not project.solutions:
        return "unenriched"
    levels = {s.enrichment for s in project.solutions}
    for level in ("auto_low", "auto_high"):
        if level in levels:
            return level
    return "verified"


def routing_status(project: Project) -> str:
    """How many solutions have circuit options: none / partial / complete."""
    if not project.solutions:
        return "none"
    with_options = sum(1 for s in project.solutions if options_of(project, s.solution_id))
    if with_options == len(project.solutions):
        return "complete"
    return "partial" if with_options else "none"


# ── Visibility and redaction (spec §3, ALG-11) ───────────────────────────────

# Ownership is by name, lower-cased. The owner OR the solution architect counts. In admin-key mode
# anyone can type any name, so this is advisory there (see access.py).
def owns(project: Project, viewer: Viewer) -> bool:
    if not viewer.user:
        return False
    people = {(project.owner or "").strip().lower(), (project.solution_architect or "").strip().lower()}
    return viewer.user in people


# For an NDA deal, owning it is not enough: you also need a Forecasting or InfraDev role, so that
# case is checked first. Whether you then see it whole or cut-down is decided in present().
def can_view(project: Project, viewer: Viewer) -> bool:
    """Whether the viewer may see this opportunity at all (full or redacted)."""
    if project.nda:
        return viewer.sees_all          # Forecasting (redacted) and InfraDev (full)
    return viewer.sees_all or owns(project, viewer)


# Editing is stricter than viewing. Forecasting can see an NDA deal (as quantities) but cannot
# edit it, only InfraDev NDA can.
def can_edit(project: Project, viewer: Viewer) -> bool:
    if project.nda:
        return viewer.sees_nda
    return viewer.sees_all or owns(project, viewer)


def _opaque(value: str) -> str:
    """The opaque id of a deal / solution / option (and, via forecast/redaction.py, of an NDA cable, segment or landing)."""
    return redaction.opaque(value)


# A short place name for a solution end, used to name a redacted solution "A – Z". It gives a city
# or a market (markets.place_of), never a PoP or Target Site name.
def _endpoint_label(ep: Optional[ForecastEndpoint], nodes: dict, sites: dict) -> str:
    if ep is None:
        return "?"
    if ep.level == "city":
        return ep.city or "?"
    if ep.level == "target_site":
        site = sites.get(ep.target_site_id)
        return site.city if site else "?"
    node = nodes.get(ep.node_id)
    if node is None:
        return ep.node_id or "?"
    # A confidential landing is never named, only placed by its MARKET (forecast/markets.py), else its country.
    return markets.place_of(node)


def _city_end(ep: Optional[ForecastEndpoint], nodes: dict, sites: dict) -> Optional[dict]:
    """A solution end as a redacted deal shows it (D1): city and country only — never a PoP / landing node id, never a Target Site."""
    if ep is None:
        return None
    if ep.level == "city":
        city, country = ep.city, ep.country
    elif ep.level == "target_site":
        site = sites.get(ep.target_site_id)
        city, country = (site.city, site.country) if site else (None, None)
    else:
        node = nodes.get(ep.node_id)
        city, country = (markets.place_of(node), node.country) if node else (None, None)
    if not (city or country):
        return None
    return {"level": "city", "node_id": None, "target_site_id": None, "city": city or country, "country": country}


# The steps are numbered in the body.
def redact(project: Project, nodes: dict, sites: dict) -> dict:
    """An NDA opportunity as seen without InfraDev NDA (D1): quantities, timing, probability, status, service type and commercial
    construct, city-level end points and an anonymised path — no customer, names, notes, people, routing constraints, enrichment
    evidence, real route snapshots, circuit descriptions or node ids."""
    # 1. A cloak with no viewer is always the ACTIVE one, so route paths are anonymised.
    cloak = redaction.cloak_for(None)
    # 2. Start from the real deal as a plain dict, then drop every detail field (customer, notes,
    # people and so on). We also build the circuits and ends again further down, rather than trying
    # to scrub the real ones, so nothing can leak by being left in.
    doc = project.model_dump()
    for key in _NDA_OPPORTUNITY_FIELDS:
        doc.pop(key, None)
    # 3. New identity: opaque id and a fixed name. The same real id always gives the same fake one,
    # so Forecasting can reopen the deal later.
    doc["id"] = _opaque(project.id)
    doc["name"] = "NDA deal"
    doc["redacted"] = True
    # 4. Solutions: keep the numbers, but swap the name for "<city> – <city>" and the ends for
    # city-level ends. `orig` is the real solution at the same position (the dump keeps the order).
    sol_ids = {}
    for i, s in enumerate(doc["solutions"], 1):
        orig = project.solutions[i - 1]
        sol_ids[orig.solution_id] = _opaque(f"{project.id}/{orig.solution_id}")
        s["solution_id"] = sol_ids[orig.solution_id]
        s["name"] = f"{_endpoint_label(orig.a_end, nodes, sites)} – {_endpoint_label(orig.z_end, nodes, sites)}"
        s["a_end"], s["z_end"] = _city_end(orig.a_end, nodes, sites), _city_end(orig.z_end, nodes, sites)
        for key in _NDA_SOLUTION_FIELDS:
            s.pop(key, None)
    # 5. Circuits: only the opaque id, which solution they belong to, their share, and an anonymous
    # path (legs only, no node ids).
    circuits = []
    circ_ids = {c.circuit_id: _opaque(f"{project.id}/{c.circuit_id}") for c in project.circuits}
    for c in project.circuits:
        circuits.append({
            "circuit_id": circ_ids[c.circuit_id],
            "solution_id": sol_ids.get(c.solution_id),
            "share": c.share, "share_overridden": c.share_overridden,
            "route_snapshot": cloak.anonymous_path(c.route_snapshot),
            "protect_route_snapshot": cloak.anonymous_path(c.protect_route_snapshot),
        })
    doc["circuits"] = circuits
    # 6. The totals are worked out from the REAL project and then re-keyed by opaque ids. This is how
    # NDA quantities still reach the totals (BR-09) without any detail.
    full = summary(project)
    doc["summary"] = {
        "probability": full["probability"], "weighted_gbps": full["weighted_gbps"],
        "weighted_fp": full["weighted_fp"],
        "solutions": {sol_ids[sid]: {
            "weighted_gbps": v["weighted_gbps"], "weighted_fp": v["weighted_fp"], "has_options": v["has_options"],
            "options": {circ_ids[cid]: o for cid, o in v["options"].items()},
        } for sid, v in full["solutions"].items()},
    }
    doc["enrichment_status"] = enrichment_status(project)
    doc["routing_status"] = routing_status(project)
    doc["pipe_stage"] = pipe_stage(project)
    doc["can_edit"] = False
    return doc


# The one entry point for "give me this deal as this person may see it". Three outcomes:
# nothing (None, which the API turns into a 404 so the deal's existence is not revealed), the
# cut-down copy, or the full document with the computed fields added.
def present(project: Project, viewer: Viewer, nodes: dict, sites: dict) -> Optional[dict]:
    """The opportunity as this viewer may see it, or None if not at all."""
    if not can_view(project, viewer):
        return None
    if project.nda and not viewer.sees_nda:
        return redact(project, nodes, sites)
    # A deal shown in full to a viewer without InfraDev NDA may still carry an NDA cable's ids in its routes: opaque ones go out (D2).
    doc = redaction.cloak_for(viewer).project(project).model_dump()
    doc["summary"] = summary(project)
    doc["enrichment_status"] = enrichment_status(project)
    doc["routing_status"] = routing_status(project)
    doc["pipe_stage"] = pipe_stage(project)
    doc["counts_demand"] = project.not_counted_reason is None
    doc["can_edit"] = can_edit(project, viewer)
    doc["redacted"] = False
    return doc


# ── IDs and codes (ALG-07) ───────────────────────────────────────────────────

# Ids for hand-entered signals look like PRE-2026-0007. The number restarts each year, and the
# next one is the highest used this year plus one (so gaps are not refilled).
def next_pre_opportunity_id(projects: list[Project], today: Optional[date] = None) -> str:
    year = (today or date.today()).year
    prefix = f"PRE-{year}-"
    used = [int(p.pre_opportunity_id[len(prefix):]) for p in projects
            if (p.pre_opportunity_id or "").startswith(prefix) and p.pre_opportunity_id[len(prefix):].isdigit()]
    return f"{prefix}{(max(used) + 1 if used else 1):04d}"


# Strips accents and anything that is not a plain A-Z letter ("Zürich" gives "ZURICH").
def _ascii_upper(text: str) -> str:
    import unicodedata
    return "".join(ch for ch in unicodedata.normalize("NFKD", text) if ch.isascii() and ch.isalpha()).upper()


# "XXX" is added before cutting to three letters so short city names ("Ho") still give three.
# It takes the highest number used so far, tombstoned (deleted) sites included, so a code is
# never handed out twice (ALG-07).
def next_target_site_code(sites: list[TargetSite], country: str, city: str) -> str:
    """TGT-<CC>-<CITY3>-<NNN>; tombstoned sites still count, so codes are never reused."""
    prefix = f"TGT-{country.upper()}-{(_ascii_upper(city) + 'XXX')[:3]}-"
    used = [int(s.id[len(prefix):]) for s in sites if s.id.startswith(prefix) and s.id[len(prefix):].isdigit()]
    return f"{prefix}{(max(used) + 1 if used else 1):03d}"


# ── Target Site checks (ALG-08) ──────────────────────────────────────────────

# Great-circle distance between two lat/lng points, in km (6371 is the Earth's radius). The min()
# keeps rounding from pushing the value just over 1.0, which asin cannot take.
def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = math.radians
    dlat, dlng = r(lat2 - lat1), r(lng2 - lng1)
    h = math.sin(dlat / 2) ** 2 + math.cos(r(lat1)) * math.cos(r(lat2)) * math.sin(dlng / 2) ** 2
    return 2 * 6371 * math.asin(min(1.0, math.sqrt(h)))


# Lower-case words with punctuation stripped and sorted, so "Equinix SG3" and "SG3 Equinix" match.
def _norm_name(text: str) -> str:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    return " ".join(sorted(words))


def similar_names(a: str, b: str) -> float:
    return SequenceMatcher(None, _norm_name(a), _norm_name(b)).ratio()


# A site is a likely duplicate if it is within DUPLICATE_RADIUS_KM, or it is in the same city with
# a similar enough name. Name match only counts inside one city on purpose, so two "Equinix"
# sites in different cities do not get flagged. Closest first.
def duplicate_candidates(sites: list[TargetSite], *, name: str, facility: Optional[str],
                         city: str, lat: float, lng: float, exclude_id: Optional[str] = None) -> list[dict]:
    """Existing Target Sites that are probably the same place."""
    out = []
    for s in sites:
        if s.deleted or s.id == exclude_id:
            continue
        dist = haversine_km(lat, lng, s.lat, s.lng)
        same_city = s.city.strip().lower() == (city or "").strip().lower()
        # We take the better of name-vs-name and facility-vs-facility, since people fill in either.
        sim = max(similar_names(name, s.name),
                  similar_names(facility or name, s.facility or s.name)) if same_city else 0.0
        if dist <= DUPLICATE_RADIUS_KM or sim >= DUPLICATE_NAME_SIMILARITY:
            reason = f"{dist:.1f} km away" if dist <= DUPLICATE_RADIUS_KM else "similar name in the same city"
            out.append({"site": s.model_dump(), "distance_km": round(dist, 2), "reason": reason})
    return sorted(out, key=lambda d: d["distance_km"])


def nearest_on_net(nodes: list[Node], lat: float, lng: float) -> Optional[dict]:
    """Closest on-net PoP — how far this site is from being served. A node is
    ours unless marked off-net (its on_net field or its node type); most PoPs
    leave on_net empty, so requiring an explicit "on_net" would skip them."""
    on_net = [n for n in nodes if n.on_net != "off_net" and str(getattr(n.type, "value", n.type)) != "off_net"]
    if not on_net:
        return None
    best = min(on_net, key=lambda n: haversine_km(lat, lng, n.lat, n.lng))
    return {"node_id": best.id, "name": best.name, "city": best.city,
            "distance_km": round(haversine_km(lat, lng, best.lat, best.lng), 1)}


# ── Linked deals (ALG-04, BR-08) ─────────────────────────────────────────────

# The key for one solution across deals: "<deal id>/<solution id>". It is what duplicates_solution
# stores, so a solution in one deal can say "I am the same need as that one in the other deal".
def solution_key(project_id: str, solution_id: str) -> str:
    return f"{project_id}/{solution_id}"


# Linked deals (the same customer need bid by several routes, e.g. direct and via two partners)
# must not count the need more than once (BR-08). Each need is a direct solution plus every
# solution that points at it with duplicates_solution. Their channel shares must add up to 100%
# at most. A solution that points at nothing is its own need.
def channel_errors(projects: list[Project]) -> list[str]:
    """Each direct solution plus every indirect solution marked as the same
    need (duplicates_solution) may share at most 100% between them."""
    names = {solution_key(p.id, s.solution_id): f"{p.name} · {s.name}" for p in projects for s in p.solutions}
    totals: dict[str, float] = {}
    for p in projects:
        for s in p.solutions:
            key = s.duplicates_solution if s.duplicates_solution else solution_key(p.id, s.solution_id)
            totals[key] = totals.get(key, 0.0) + s.channel_share
    return [f"'{names.get(k, k)}' and the deals marked as the same need add up to {round(v * 100)}% — at most 100%."
            for k, v in totals.items() if v > 1 + SHARE_EPSILON]


def _end_city(ep: Optional[ForecastEndpoint], nodes: dict, sites: dict) -> str:
    return _endpoint_label(ep, nodes, sites).lower()


# Used when a deal is linked to a direct one. We guess which solution it duplicates: same two
# cities (either way round) and same service type. If the direct deal has just one solution, it is
# that one. Otherwise there is no guess and it returns None.
def match_direct_solution(sol: ForecastSolution, direct: Project, nodes: dict, sites: dict) -> Optional[str]:
    """The direct deal's solution an indirect solution most likely duplicates:
    same city pair (either direction) and unit; else the only solution."""
    ends = {_end_city(sol.a_end, nodes, sites), _end_city(sol.z_end, nodes, sites)}
    for d in direct.solutions:
        if d.service_type == sol.service_type and \
                {_end_city(d.a_end, nodes, sites), _end_city(d.z_end, nodes, sites)} == ends:
            return solution_key(direct.id, d.solution_id)
    if len(direct.solutions) == 1:
        return solution_key(direct.id, direct.solutions[0].solution_id)
    return None
