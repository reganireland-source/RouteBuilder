# ─────────────────────────────────────────────────────────────────────────────
# forecast/search.py — searching, filtering, faceting and sorting thousands of
# opportunities (spec §24). Pure functions over Project objects; no HTTP.
#
# QUERY LANGUAGE (one box, predictable rules)
#   tokyo bank            every word must match somewhere (AND)
#   "global rfp"          a phrase
#   owner:priya           one field (substring, case-insensitive)
#   customer:"meridian"   field with a quoted value
#   -lost  -stage:prop    exclude (a word, or a field)
#   prob>=50  prob<30     probability in percent (>, >=, <, <=, =)
#   gbps>=400  fp>=1      weighted demand: lit Gbps / fibre pairs
# Plain words look in: name, customer, ids (CRM / pre-opportunity), seller,
# architect, stage, commit status, segment, vertical, description and notes —
# AND everything about the solutions and circuits: solution names and service
# (lit / dark fibre / spectrum, bandwidth), every end point (city, country,
# PoP, Target Site) and every node a circuit passes through, the cable systems
# and segments it uses, and the circuit labels. So "australia", "tokyo", "eac",
# "c2c", "sin1" or "100g" each find the deals that touch them.
# Fields: id, name, customer (account), owner (seller), sa (architect),
# stage, commit, status, level (enrichment), source, segment, vertical
# (industry), quarter (close), solution, service, notes, description, and
#   place:    (also city: country: node: pop: site:)  where a deal goes or passes
#   cable:    (also system:)                          which cable systems and segment names
#   route:    (also circuit: option: path:)           circuit labels and routes
#
# NDA: a deal under NDA seen without InfraDev NDA has no searchable detail. It
# never matches a word or a field term, and fails any filter on a restricted
# dimension; it still matches filters on open ones (status, level, source,
# quarter, probability, service type) so totals stay honest — and, since a
# redacted deal shows city-level end points and an anonymised path (decision
# D1, forecast/redaction.py), the city / country pair filters and the filters
# on an NDA cable (on_system / on_segment, by the opaque id the viewer was
# shown). The server never reveals that a hidden deal matched a hidden word.
# ─────────────────────────────────────────────────────────────────────────────
# How to read this file. It answers one question: "which deals does this person see, in what order,
# with what counts?". The pieces, in order of use:
#   1. parse_query turns the search box text into Terms (words, field:value) and Compares
#      (prob>=50).
#   2. _derive works out, once per deal, everything that does not depend on who is looking
#      (weighted demand, level, route ids, pair names, searchable text). It is cached.
#   3. Filters is the set of filter choices the browser sends. _pred_dim and _pred_other test one
#      deal against them.
#   4. run() applies the visibility rules and the filters and also counts the facets.
#   5. sort_matched, totals and build_row finish the job. build_row makes the slim row sent to
#      the browser, and it is the place that hides NDA detail from the row itself.
# Called by api/forecast_search.py (the Deals list), and by the analytics, pipeline, queue, leads
# and export code, which reuse _derive and run so a slice is the same set of deals everywhere
# (BR-29). The thing to remember: for a deal under NDA that the viewer may not open, almost every
# filter and every search word must find nothing, but the open ones (status, level, quarter ...)
# still match, so the totals stay honest (BR-09).
import re
from dataclasses import dataclass, field
from typing import Optional

from datetime import date as _date

from ..data_loader import load_nodes, load_segments, load_systems, load_target_sites
from ..models import ForecastEndpoint, Project
from .local_loops import LOOP_SYSTEM
from . import lead_taxonomy as lead
from . import places
from .places import country_name, country_text
from . import logic, markets, redaction, subregions
from .access import Viewer

# Maps what a person may type before the colon to the one field name we use. "seller" and "owner"
# are the same field, "industry" is "vertical", and so on.
FIELD_ALIASES = {
    "id": "code", "code": "code", "name": "name", "customer": "customer", "account": "customer",
    "owner": "owner", "seller": "owner", "sa": "architect", "architect": "architect", "stage": "stage",
    "commit": "commit", "status": "status", "level": "level", "enrichment": "level", "source": "source",
    "segment": "segment", "vertical": "vertical", "industry": "vertical", "quarter": "quarter", "close": "quarter",
    "solution": "solution", "service": "service", "notes": "notes", "description": "description", "desc": "description",
    "lead": "lead", "type": "lead", "family": "family", "evidence": "evidence", "competitor": "competitors",
    "place": "place", "city": "place", "country": "place", "node": "place", "pop": "place", "site": "place", "location": "place",
    "cable": "cable", "system": "cable",
    "route": "route", "circuit": "route", "option": "route", "path": "route",
}
# A plain word with no field in front of it looks in these fields only. Status, level, source,
# quarter and service are not in the list, so a plain "open" does not match every open deal. They
# can still be searched with their field name (status:open).
PLAIN_FIELDS = ("name", "customer", "code", "owner", "architect", "stage", "commit", "segment", "vertical",
                "solution", "description", "notes", "lead", "competitors", "place", "cable", "route")
# Dimensions an NDA deal hides from viewers without InfraDev NDA.
RESTRICTED = {"name", "customer", "code", "owner", "architect", "stage", "commit", "segment", "vertical",
              "solution", "description", "notes", "linked", "lead", "family", "evidence", "competitors", "place", "cable", "route"}

# Used to sort by enrichment level, least to most trusted.
LEVEL_RANK = {"unenriched": 0, "auto_low": 1, "auto_high": 2, "verified": 3}

# A number test such as prob>=50, gbps<400 or asv>100. Probability is a percent, gbps and fp are
# weighted demand. A trailing % is allowed.
_COMPARE = re.compile(r"^(prob|probability|gbps|fp|asv)(>=|<=|>|<|=)(\d+(?:\.\d+)?)%?$", re.IGNORECASE)
# One piece of the search box: an optional minus (exclude), an optional "field:", then either a
# "quoted phrase" or a bare word.
_TOKEN = re.compile(r'(-?)(?:([a-zA-Z]+):)?(?:"([^"]*)"?|(\S+))')


@dataclass
class Term:
    field: Optional[str]
    value: str
    negate: bool = False


@dataclass
class Query:
    terms: list[Term] = field(default_factory=list)
    compares: list[tuple[str, str, float]] = field(default_factory=list)


# Steps for each piece of text found by _TOKEN:
#   1. A bare number test (prob>=50) becomes a Compare. A minus in front stops that, so it falls
#      through and is treated as an ordinary word.
#   2. An unknown field name ("foo:bar") is not an error. The whole thing is searched as plain
#      text.
#   3. Otherwise it becomes a Term. The value is lower-cased because every haystack is lower-case.
def parse_query(text: str) -> Query:
    q = Query()
    for m in _TOKEN.finditer((text or "").strip()):
        neg, fld, quoted, bare = m.group(1) == "-", m.group(2), m.group(3), m.group(4)
        raw = (quoted if quoted is not None else bare) or ""
        if fld is None and quoted is None:
            cm = _COMPARE.match(("-" if neg else "") + raw)
            if cm and not neg:
                q.compares.append((cm.group(1).lower().replace("probability", "prob"), cm.group(2), float(cm.group(3))))
                continue
        if fld is not None and fld.lower() not in FIELD_ALIASES:
            # "foo:bar" with an unknown field is just text.
            raw, fld = f"{fld}:{raw}", None
        value = raw.strip().lower()
        if not value:
            continue
        q.terms.append(Term(FIELD_ALIASES[fld.lower()] if fld else None, value, neg))
    return q


# "=" uses a tiny tolerance so 0.5 and 0.5000000001 are equal.
def _cmp(a: float, op: str, b: float) -> bool:
    return {">": a > b, ">=": a >= b, "<": a < b, "<=": a <= b, "=": abs(a - b) < 1e-9}[op]


# ── Rows ─────────────────────────────────────────────────────────────────────

# Per-deal cache, one entry per deal id. An entry is reused only while it holds the SAME Project
# object, so an edit (which makes a new object) recomputes it. Careful: if code copies a project
# before handing it here, the cache misses every time.
_derived: dict[str, tuple[Project, dict]] = {}
_ref_cache: dict = {"key": None, "nodes": {}, "segments": {}, "systems": {}, "sites": {}, "markets": {}}


# The lookup tables that turn ids on a route into words. They are rebuilt only when the loaders'
# lists change. We compare list IDENTITY (id()), not contents, so this is cheap, and it means a
# reload in data_loader automatically invalidates everything derived from it.
def _reference() -> dict:
    """Nodes, segments, systems and Target Sites by id — what turns the ids on a
    deal's routes into words people search for. The loaders cache their lists, so
    the identity of those lists says whether the data changed."""
    nodes, segs, systems, sites = load_nodes(), load_segments(), load_systems(), load_target_sites()
    key = (id(nodes), id(segs), id(systems), id(sites))
    if _ref_cache["key"] != key:
        _ref_cache.update(key=key, nodes={n.id: n for n in nodes}, segments={s.id: s for s in segs},
                          systems={s.id: s for s in systems}, sites={s.id: s for s in sites}, markets=markets.lookup(nodes))
    return _ref_cache


# Everything a person might type for a node: its code, name, city and country name.
def _node_text(ref: dict, node_id: str) -> str:
    n = ref["nodes"].get(node_id)
    if n is None:
        return node_id
    return " ".join(x for x in (n.id, n.name, n.city or "", country_text(n.country)) if x)


def _end_text(ref: dict, ep: Optional[ForecastEndpoint]) -> str:
    if ep is None:
        return ""
    if ep.level == "pop" and ep.node_id:
        return _node_text(ref, ep.node_id)
    if ep.level == "target_site" and ep.target_site_id:
        s = ref["sites"].get(ep.target_site_id)
        return " ".join(x for x in (ep.target_site_id, s.name if s else "", s.facility or "" if s else "", s.city if s else "",
                                    country_text(s.country) if s else "") if x)
    return " ".join(x for x in (ep.city or "", country_text(ep.country)) if x)


# The text a solution adds to the search. It spells things several ways on purpose ("fibre" and
# "fiber", "100g" and "100 gbps", "iru" and "indefeasible right of use") so any of them finds it.
def _service_text(s) -> str:
    kind = {"lit": "lit capacity", "fibre": "dark fibre fiber", "spectrum": "spectrum"}.get(s.service_type, s.service_type)
    gb = f" {s.bandwidth_gbps:g}g {s.bandwidth_gbps:g} gbps" if s.bandwidth_gbps else ""
    prot = " protected" if s.protected else ""
    words = "iru indefeasible right of use up front" if s.commercial == "iru" else "lease monthly"
    return f"{kind}{gb}{prot} {words} {s.channel} {s.channel_partner or ''} {s.rfs_quarter or ''}"


def _pick(o, key: str):
    """A field of a stored route (a plain dict in the project document, or a model)."""
    return o.get(key) if isinstance(o, dict) else getattr(o, key, None)


def _route_ids(n: Project) -> tuple[frozenset, frozenset]:
    """The cable segments and cable systems a deal's circuit options run over (primary and protect)."""
    segs: set[str] = set()
    systems: set[str] = set()
    for c in n.circuits:
        for snap in (c.route_snapshot, c.protect_route_snapshot):
            for rs in (_pick(snap, "segments") or []) if snap is not None else []:
                seg_id, sys_id = _pick(rs, "segment_id"), _pick(rs, "system_id")
                if seg_id:
                    segs.add(seg_id)
                if sys_id:
                    systems.add(sys_id)
    return frozenset(segs), frozenset(systems)


# How many cable badges a deal row shows (BR-74).
TOP_SYSTEMS = 3


def _top_systems(n: Project, limit: Optional[int] = TOP_SYSTEMS) -> list[tuple[str, float]]:
    """The cable systems a deal's circuit options run over, most-used first: (system id, circuits through it). A solution's circuits are
    split over its options by their shares, so a system on every option carries the whole quantity and one on a minority option a part.
    Wet systems only — backhaul is on nearly every route and says nothing — falling back to the terrestrial ones for an all-land deal.
    The assumed local loop is never a system the deal drives."""
    wet: dict[str, float] = {}
    land: dict[str, float] = {}
    for sol in n.solutions:
        shares = logic.effective_shares(n, sol.solution_id)
        for c in logic.options_of(n, sol.solution_id):
            # How many of the solution's circuits are expected on this option: quantity x the
            # option's share.
            weight = sol.quantity * shares.get(c.circuit_id, 0.0)
            # For this one option, each system counts once whether it is on the primary or the
            # protect path. The flag says whether any leg of that system on the route is wet.
            used: dict[str, bool] = {}
            for snap in (c.route_snapshot, c.protect_route_snapshot):
                for rs in (_pick(snap, "segments") or []) if snap is not None else []:
                    sys_id = _pick(rs, "system_id")
                    if sys_id and sys_id != LOOP_SYSTEM:
                        used[sys_id] = used.get(sys_id, False) or str(getattr(_pick(rs, "type"), "value", _pick(rs, "type"))) == "wet"
            for sys_id, is_wet in used.items():
                bucket = wet if is_wet else land
                bucket[sys_id] = bucket.get(sys_id, 0.0) + weight
    # Wet cables if there are any. Only an all-land deal falls back to its terrestrial systems.
    pool = wet or land
    return sorted(pool.items(), key=lambda kv: (-kv[1], kv[0]))[:limit]


def _end_place(ref: dict, ep) -> tuple[str, str]:
    """(city, country) of a solution end, as the demand views read it (forecast/demand.resolve_end)."""
    if ep is None:
        return "", ""
    if ep.level == "pop":
        n = ref["nodes"].get(ep.node_id)
        return (markets.place_of(n), n.country) if n else ("", "")      # a confidential landing is placed by its market, never named
    if ep.level == "target_site":
        s = ref["sites"].get(ep.target_site_id)
        if s is None:
            return "", ""
        return markets.market_for_city(ref["markets"], s.city, s.country, getattr(s, "lat", None), getattr(s, "lng", None)), s.country
    return markets.market_for_city(ref["markets"], ep.city, ep.country) if ep.city else "", ep.country or ""


# Sorted case-insensitively so "A ↔ B" and "B ↔ A" give one label.
def _pair_label(a: str, b: str) -> str:
    x, y = sorted([a, b], key=str.lower)
    return f"{x} ↔ {y}"


# A dict with None values is used as an ordered set, so the pairs keep first-seen order and repeats
# collapse.
def _pairs(n: Project) -> tuple[list[str], list[str], list[str]]:
    """The city pairs (market pairs), country pairs and sub-region pairs a deal's solutions run between (either way round), for the pair filters.
    A solution with an end that is not placed yet has no pair."""
    ref = _reference()
    cities: dict[str, None] = {}
    countries: dict[str, None] = {}
    subs: dict[str, None] = {}
    for s in n.solutions:
        (ca, na), (cz, nz) = _end_place(ref, s.a_end), _end_place(ref, s.z_end)
        if ca and cz:
            cities[_pair_label(ca, cz)] = None
        a, z = country_name(na), country_name(nz)
        if a and z:
            countries[_pair_label(a, z)] = None
        if na and nz:
            subs[_pair_label(subregions.subregion_of(na), subregions.subregion_of(nz))] = None
    return list(cities), list(countries), list(subs)


def _pop_ids(n: Project) -> list[str]:
    """The PoPs / nodes a deal's circuits TERMINATE at, for the PoP filter: the first and last node of each circuit
    option's primary route, plus any solution end that is a PoP end point (or a Target Site already promoted to a PoP,
    as the demand views follow it). A city-level end resolves to nothing. Node ids, in first-seen order."""
    ref = _reference()
    out: dict[str, None] = {}
    for c in n.circuits:
        nodes = (_pick(c.route_snapshot, "nodes") or []) if c.route_snapshot is not None else []
        for nid in (nodes[0], nodes[-1]) if nodes else ():
            if nid:
                out[nid] = None
    for s in n.solutions:
        for ep in (s.a_end, s.z_end):
            if ep is None:
                continue
            if ep.level == "pop" and ep.node_id:
                out[ep.node_id] = None
            elif ep.level == "target_site":
                site = ref["sites"].get(ep.target_site_id)
                if site is not None and site.promoted_to_node_id:
                    out[site.promoted_to_node_id] = None
    return list(out)


def _route_pop_ids(n: Project) -> list[str]:
    """Every PoP / node a deal's circuits USE, end or transit, for the PoP-on-route filter: all the nodes of each circuit option's
    primary and protect route, plus the PoP end points as in `_pop_ids`. Branching units are left out (a passive undersea junction).
    Node ids, in first-seen order."""
    nodes = _reference()["nodes"]
    out: dict[str, None] = dict.fromkeys(_pop_ids(n))
    for c in n.circuits:
        for snap in (c.route_snapshot, c.protect_route_snapshot):
            for nid in ((_pick(snap, "nodes") or []) if snap is not None else []):
                if nid:
                    out[nid] = None
    return [nid for nid in out if nid not in nodes or str(getattr(nodes[nid].type, "value", nodes[nid].type)) != "branching_unit"]


def pop_label(node_id: str) -> str:
    """"SGCH - Singapore Changi" — a node id with its name, as the demand views label a PoP."""
    node = _reference()["nodes"].get(node_id)
    return places.node_label(node_id, node.name) if node is not None and node.name else node_id


# Builds four big lower-case strings per deal (place, cable, route, spec). Each is de-duplicated and
# joined with spaces, so a search is one `in` test on a string.
def _elements(n: Project) -> dict[str, str]:
    """Everything about a deal's solutions and circuits, as lower-case text for
    searching: places (end points and every node on a route), cable systems and
    segments, route/circuit labels, and the service spec of each solution."""
    ref = _reference()
    place: list[str] = []
    cable: list[str] = []
    route: list[str] = []
    spec: list[str] = []
    for s in n.solutions:
        place += [_end_text(ref, s.a_end), _end_text(ref, s.z_end)]
        spec.append(_service_text(s))
    for c in n.circuits:
        route += [c.label or "", c.search_label or "", c.circuit_description or ""]
        for snap in (c.route_snapshot, c.protect_route_snapshot):
            if snap is None:
                continue
            place += [_node_text(ref, nid) for nid in (_pick(snap, "nodes") or [])]
            for rs in _pick(snap, "segments") or []:
                seg_id, sys_id = _pick(rs, "segment_id") or "", _pick(rs, "system_id") or ""
                seg, sysm = ref["segments"].get(seg_id), ref["systems"].get(sys_id)
                cable += [seg_id, sys_id, seg.name if seg else "", sysm.name if sysm else ""]
    flat = lambda xs: " ".join(x for x in dict.fromkeys(xs) if x).lower()  # noqa: E731 — de-duplicated, lower-cased
    return {"place": flat(place), "cable": flat(cable), "route": flat(route), "spec": flat(spec)}


# This is the expensive part, so it is done once per deal and reused by every filter, facet, sort
# and row. Nothing in here may depend on the viewer. Anything viewer-specific is applied later.
def _derive(p: Project) -> dict:
    """Per-deal figures that do not depend on who is looking. Cached against
    the Project object itself, so an edit (a new object) recomputes."""
    hit = _derived.get(p.id)
    key = _reference()["key"]
    if hit is not None and hit[0] is p and hit[1]["ref_key"] == key:
        return hit[1]
    n = logic.normalise(p)
    summ = logic.summary(n)
    d = {
        "n": n, "prob": summ["probability"], "gbps": summ["weighted_gbps"], "fp": summ["weighted_fp"],
        "level": logic.enrichment_status(n), "routing": logic.routing_status(n),
        "solutions": [s.name for s in n.solutions],
        "services": sorted({s.service_type for s in n.solutions}),
        "commercials": sorted({s.commercial for s in n.solutions}),
        "protected": any(s.protected for s in n.solutions),
        "options": len(n.circuits),
        "elements": _elements(n), "ref_key": key, "pipe": logic.pipe_stage(p),
    }
    d["segment_ids"], d["system_ids"] = _route_ids(n)
    ref = _reference()
    # A "confidential" system is an InfraDev NDA cable.
    conf_systems = {sid for sid, sy in ref["systems"].items() if sy.confidential}
    # The part of the route a redacted deal shows, by opaque id: its NDA cables and their segments.
    d["nda_system_ids"] = frozenset(d["system_ids"] & conf_systems)
    d["nda_segment_ids"] = frozenset(sid for sid in d["segment_ids"] if getattr(ref["segments"].get(sid), "system_id", None) in conf_systems)
    # Each solution's end points as city and country, which is all a redacted deal shows of them.
    d["end_places"] = [{"a": dict(zip(("city", "country"), _end_place(ref, s.a_end), strict=True)), "z": dict(zip(("city", "country"), _end_place(ref, s.z_end), strict=True))}
                       for s in n.solutions]
    d["city_pairs"], d["country_pairs"], d["subregion_pairs"] = _pairs(n)
    d["pops"] = _pop_ids(n)
    d["route_pops"] = _route_pop_ids(n)
    d["top_systems"] = _top_systems(n)
    d["nda_systems"] = [(sid, w) for sid, w in _top_systems(n, None) if sid in conf_systems]      # all of a redacted deal's NDA cables
    _derived[p.id] = (p, d)
    return d


def _lead_text(p: Project) -> str:
    t = lead.type_of(p.lead_type)
    return f"{t.label} {t.code}".lower() if t else ""


def _family_text(p: Project) -> str:
    f = next((f for f in lead.FAMILIES if f.code == p.lead_family), None)
    return f.label.lower() if f else ""


def _evidence_text(p: Project) -> str:
    e = next((e for e in lead.EVIDENCE if e["code"] == p.evidence), None)
    return f"{e['label']} {e['code']}".lower() if e else ""


# Only manual signals (pre-opportunities) have an idle clock. A CRM deal returns None.
def days_idle(p: Project) -> Optional[int]:
    """Days since a manual signal was last touched, or None for CRM deals."""
    if p.source != "pre_opportunity":
        return None
    when = p.updated_at or p.heard_on or p.created_at
    try:
        return (_date.today() - _date.fromisoformat((when or "")[:10])).days
    except ValueError:
        return None


# Stale means an open signal untouched for `stale_days` or more (setting, default 45, BR-41).
def is_stale(p: Project, stale_days: int) -> bool:
    d = days_idle(p)
    return p.status == "open" and d is not None and d >= stale_days


# A watchlist signal is an open lead we found that is kept out of the forecast totals (BR-36).
def is_watchlist(p: Project) -> bool:
    return p.status == "open" and not p.in_forecast and p.source == "pre_opportunity"


# True for an NDA deal this viewer may not see in full. This is the test that drives every redaction
# below.
def _hidden(p: Project, viewer: Viewer) -> bool:
    return p.nda and not viewer.sees_nda


def _system_badges(top: list[tuple[str, float]], viewer: Viewer, hidden: bool = False) -> list[dict]:
    """The deal's top systems as the list shows them: id, name and the share of the deal's circuits they carry. An InfraDev NDA cable is
    shown to a viewer without InfraDev NDA by its opaque id and its code name (else "NDA cable N"), never by its real id or name; a
    redacted deal shows nothing but its NDA cables."""
    systems = _reference()["systems"]
    cloak = redaction.cloak_for(viewer)
    out = []
    for sys_id, weight in top:
        sy = systems.get(sys_id)
        if sy is not None and sy.confidential:
            out.append({"id": cloak.sys_id(sys_id), "name": cloak.system_name(sys_id) or sy.name, "circuits": round(weight, 2), "nda": True}
                       if cloak.active else {"id": sys_id, "name": sy.code_name or sy.name, "circuits": round(weight, 2), "nda": True})
        elif not hidden:
            out.append({"id": sys_id, "name": sy.name if sy is not None else sys_id, "circuits": round(weight, 2)})
    return out


def _end_label(e: dict) -> str:
    return f"{e['a']['city'] or '?'} – {e['z']['city'] or '?'}"


# Steps:
#   1. `base` holds the fields that are safe for everybody, including a redacted deal: quantities,
#      timing, probability, status, levels. The id is swapped for the opaque one when hidden.
#   2. A hidden deal returns early with city-level ends and NDA cable badges only (decision D1).
#   3. Otherwise add the full detail: names, people, ASV, lead fields and the top cables.
def build_row(p: Project, viewer: Viewer, stale_days: int = 45) -> dict:
    """A slim list row (no circuits, no route snapshots) as this viewer may see it."""
    d = _derive(p)
    hidden = _hidden(p, viewer)
    base = {
        "id": logic._opaque(p.id) if hidden else p.id, "redacted": hidden, "nda": p.nda,
        "source": p.source, "status": p.status, "in_forecast": p.in_forecast, "close_quarter": p.close_quarter,
        "probability": d["prob"], "weighted_gbps": d["gbps"], "weighted_fp": d["fp"],
        "enrichment_status": d["level"], "routing_status": d["routing"], "solution_count": len(d["solutions"]),
        "service_types": d["services"], "commercials": d["commercials"], "protected": d["protected"], "updated_at": p.updated_at,
        "can_edit": logic.can_edit(p, viewer) and not hidden,
        "crm_probability": None if hidden else p.crm_probability,
        "probability_override": None if hidden else p.probability_override,
        "watchlist": is_watchlist(p), "stale": is_stale(p, stale_days),
        "pipe_stage": d["pipe"], "counts_demand": p.not_counted_reason is None, "enrich_status": p.enrich_status,
    }
    if hidden:
        # D1: city-level end points and the NDA cables on the route (by opaque id and code name) — nothing else about where it goes.
        labels = [_end_label(e) for e in d["end_places"]]
        return {**base, "name": "NDA deal",
                "headline": (labels[0] + (f" +{len(labels) - 1} more" if len(labels) > 1 else "")) if labels else "No solutions yet",
                "end_points": d["end_places"], "city_pairs": d["city_pairs"], "country_pairs": d["country_pairs"], "subregion_pairs": d["subregion_pairs"],
                "top_systems": _system_badges(d["nda_systems"], viewer, hidden=True)}
    first = d["solutions"][0] if d["solutions"] else ""
    more = len(d["solutions"]) - 1
    return {
        **base, "name": p.name, "customer": p.customer, "owner": p.owner, "architect": p.solution_architect,
        "stage": p.crm_stage, "commit_status": p.crm_commit_status, "segment": p.segment, "vertical": p.vertical,
        "asv": p.asv, "asv_currency": p.asv_currency, "contract_term_months": p.contract_term_months,
        "not_counted_reason": p.not_counted_reason, "enrich_note": p.enrich_note,
        "code": p.opportunity_id or p.pre_opportunity_id, "pre_opportunity_id": p.pre_opportunity_id,
        "opportunity_id": p.opportunity_id, "linked": bool(p.linked_group_id),
        "lead_family": p.lead_family, "lead_type": p.lead_type, "evidence": p.evidence,
        "decision_date": p.decision_date, "days_idle": days_idle(p),
        "headline": first + (f" +{more} more" if more > 0 else ""),
        "top_systems": _system_badges(d["top_systems"], viewer),
    }


# The text a deal is searched in, one entry per field, all lower-case. A hidden deal is never
# matched against it, see _pred_other.
def _haystack(p: Project, d: dict) -> dict[str, str]:
    return {
        "name": (p.name or "").lower(), "customer": (p.customer or "").lower(),
        "code": " ".join(x for x in (p.opportunity_id, p.pre_opportunity_id, p.id) if x).lower(),
        "owner": (p.owner or "").lower(), "architect": (p.solution_architect or "").lower(),
        "stage": (p.crm_stage or "").lower(), "commit": (p.crm_commit_status or "").lower(),
        "status": p.status, "level": d["level"], "source": p.source,
        "segment": (p.segment or "").lower(), "vertical": (p.vertical or "").lower(),
        "quarter": (p.close_quarter or "").lower(), "solution": (" ".join(d["solutions"]) + " " + d["elements"]["spec"]).lower(),
        "place": d["elements"]["place"], "cable": d["elements"]["cable"], "route": d["elements"]["route"],
        "service": " ".join(d["services"]), "notes": (p.notes or "").lower(),
        "description": (p.description or "").lower(),
        "lead": _lead_text(p), "family": _family_text(p), "evidence": _evidence_text(p),
        "competitors": " ".join(p.competitors).lower(),
    }


# ── Filters ──────────────────────────────────────────────────────────────────

# The filter choices from the browser. List fields are "any of these". Most match a Project field
# directly. The pair, place, pop and cable ones look inside the solutions and routes, through
# _derive.
@dataclass
class Filters:
    q: str = ""
    scope: str = "all"                      # mine | all
    owner: list[str] = field(default_factory=list)
    architect: list[str] = field(default_factory=list)
    stage: list[str] = field(default_factory=list)
    commit: list[str] = field(default_factory=list)
    status: list[str] = field(default_factory=list)
    level: list[str] = field(default_factory=list)
    source: list[str] = field(default_factory=list)
    segment: list[str] = field(default_factory=list)
    vertical: list[str] = field(default_factory=list)
    quarter: list[str] = field(default_factory=list)       # close quarter
    service: list[str] = field(default_factory=list)       # lit | fibre | spectrum
    prob_min: Optional[float] = None                       # percent
    prob_max: Optional[float] = None
    nda: Optional[bool] = None
    linked: Optional[bool] = None
    in_forecast: Optional[bool] = None
    protected: Optional[bool] = None
    lead_family: list[str] = field(default_factory=list)
    lead_type: list[str] = field(default_factory=list)
    evidence: list[str] = field(default_factory=list)
    watchlist: Optional[bool] = None          # open manual signals kept out of the firm forecast
    stale: Optional[bool] = None              # not touched for stale_days
    stale_days: int = 45
    on_segment: list[str] = field(default_factory=list)   # deals with a circuit option over any of these cable segments
    on_system: list[str] = field(default_factory=list)    # ... or over any of these cable systems
    customer: list[str] = field(default_factory=list)     # the deal's customer is one of these
    place: list[str] = field(default_factory=list)        # a deal end point or route node in any of these cities / countries
    city_pair: list[str] = field(default_factory=list)    # a solution runs between this pair of cities, either way round ("Perth ↔ Singapore")
    country_pair: list[str] = field(default_factory=list) # ... or between this pair of countries ("Australia ↔ Singapore")
    subregion_pair: list[str] = field(default_factory=list)  # ... or between this pair of TeleGeography sub-regions ("East Asia ↔ Oceania")
    pop: list[str] = field(default_factory=list)          # a circuit option (or solution end) terminates at any of these PoP / node ids
    pop_route: list[str] = field(default_factory=list)    # ... or uses any of these on its route (primary or protect), end or transit
    pipe: list[str] = field(default_factory=list)         # pipe stage: pre_opportunity | opp_no_feasibility | opp_with_feasibility
    enrich: list[str] = field(default_factory=list)       # auto-enrichment run state: pending | done | skipped | failed ("" = none yet)


# facet dimension → (the Filters attribute, value of a Project)
# For each filter dimension, the value(s) this deal has. These feed both the filter test and the
# facet counts, so the two always agree. An empty list becomes [""], which counts as "blank".
def _dim_values(p: Project, d: dict) -> dict[str, list[str]]:
    return {
        "owner": [p.owner or ""], "architect": [p.solution_architect or ""], "stage": [p.crm_stage or ""],
        "commit": [p.crm_commit_status or ""], "status": [p.status], "level": [d["level"]], "source": [p.source],
        "segment": [p.segment or ""], "vertical": [p.vertical or ""], "quarter": [p.close_quarter or ""],
        "service": d["services"] or [""],
        "lead_family": [p.lead_family or ""], "lead_type": [p.lead_type or ""], "evidence": [p.evidence or ""],
        "customer": [p.customer or ""],
        "city_pair": d["city_pairs"] or [""], "country_pair": d["country_pairs"] or [""], "subregion_pair": d["subregion_pairs"] or [""],
        "pop": d["pops"] or [""], "pop_route": d["route_pops"] or [""], "pipe": [d["pipe"]],
        "enrich": [p.enrich_status or ""],
    }


# The dimensions that get a picker with counts in the browser.
FACET_DIMS = ("segment", "vertical", "owner", "architect", "stage", "commit", "status", "level", "source", "quarter", "service",
              "lead_family", "lead_type", "evidence", "customer", "city_pair", "country_pair", "subregion_pair", "pop", "pop_route", "pipe", "enrich")
# Who a deal is for, and which PoPs it uses, stay restricted for an NDA deal the viewer cannot see; where it goes does not — a redacted deal
# shows its city-level end points (decision D1), so the city and country pairs are open.
_DIM_RESTRICTED = {"owner", "architect", "stage", "commit", "segment", "vertical", "lead_family", "lead_type", "evidence", "customer",
                   "pop", "pop_route"}


# One dimension filter: true when nothing is chosen, or the deal has any of the chosen values (case
# ignored). A hidden deal fails any restricted dimension, so it can never be found by asking for its
# owner or customer.
def _pred_dim(f: Filters, dim: str, p: Project, d: dict, hidden: bool) -> bool:
    wanted = getattr(f, dim)
    if not wanted:
        return True
    if hidden and dim in _DIM_RESTRICTED:
        return False
    vals = {v.lower() for v in _dim_values(p, d)[dim]}
    return any(w.lower() in vals for w in wanted)


# Everything that is not a facet dimension: probability range, flags, place, cable, number tests and
# the search words. Order does not change the result. Each test returns False as soon as it fails.
def _pred_other(f: Filters, q: Query, p: Project, d: dict, hidden: bool) -> bool:
    # Percent in the filter, fraction in the data, hence the x100. The 1e-9 stops 0.1 + 0.2 style
    # rounding from rejecting a deal that sits exactly on the limit.
    if f.prob_min is not None and d["prob"] * 100 < f.prob_min - 1e-9:
        return False
    if f.prob_max is not None and d["prob"] * 100 > f.prob_max + 1e-9:
        return False
    if f.nda is not None and p.nda != f.nda:
        return False
    if f.in_forecast is not None and p.in_forecast != f.in_forecast:
        return False
    if f.protected is not None and d["protected"] != f.protected:
        return False
    if f.watchlist is not None and is_watchlist(p) != f.watchlist:
        return False
    if f.stale is not None and is_stale(p, f.stale_days) != f.stale:
        return False
    # Whether a deal is in a linked group is deal detail, so a hidden deal never matches it either
    # way.
    if f.linked is not None:
        if hidden:
            return False
        if bool(p.linked_group_id) != f.linked:
            return False
    if f.place:
        # Where a deal goes or passes (end points and every node on its routes): a restricted dimension.
        if hidden:
            return False
        where = d["elements"]["place"]
        if not any(w.lower() in where for w in f.place):
            return False
    if f.on_segment or f.on_system:
        # Routes are restricted for an NDA deal the viewer cannot see — except its NDA cables, which its anonymised path shows by opaque
        # id: the filter values reach here already resolved from the opaque id (forecast/redaction.py), and a real hidden id matches nothing.
        segs, systems = (d["nda_segment_ids"], d["nda_system_ids"]) if hidden else (d["segment_ids"], d["system_ids"])
        if f.on_segment and not (segs & set(f.on_segment)):
            return False
        if f.on_system and not (systems & set(f.on_system)):
            return False
    for fld, op, val in q.compares:
        if fld == "asv" and (hidden or p.asv is None):
            return False            # the value of an NDA deal is not for a viewer who cannot see it; a deal with none never matches
        have = {"prob": d["prob"] * 100, "gbps": d["gbps"], "fp": d["fp"], "asv": p.asv or 0.0}[fld]
        if not _cmp(have, op, val):
            return False
    if q.terms:
        hs = _haystack(p, d)
        for t in q.terms:
            # A restricted field on a hidden deal never matches.
            if t.field is not None and t.field in RESTRICTED and hidden:
                hit = False
            # A plain word searches every PLAIN_FIELD, and never a hidden deal.
            elif t.field is None:
                hit = (not hidden) and any(t.value in hs[k] for k in PLAIN_FIELDS)
            else:
                hit = t.value in hs[t.field]
            if hit == t.negate:
                # A positive term that did not match, or a negated one that did.
                # (A hidden deal never matches restricted words, so excluding
                # one keeps it: nothing is revealed either way.)
                return False
    return True


# Steps:
#   1. Parse the search text.
#   2. Keep the deals this viewer may see (merged ones only when asked for), and the "mine" scope.
#      `ignore_visibility` is for the analytics charts, which count every deal whoever owns it.
#      The NDA rules still apply to what a filter may match.
#   3. With facets off (analytics) just return the matches.
#   4. With facets on, judge each deal once and count it into the facets, as explained below.
def run(projects: list[Project], viewer: Viewer, f: Filters, *, facets: bool = True, ignore_visibility: bool = False) -> dict:
    """Visible deals matching the filters, plus facet counts (each dimension
    counted with every OTHER filter applied, so a picker shows what choosing a
    value would give) and totals over the match."""
    q = parse_query(f.q)
    rows: list[tuple[Project, dict, bool]] = []
    for p in projects:
        if p.status == "merged" and "merged" not in f.status:
            continue
        if not ignore_visibility and not logic.can_view(p, viewer):
            continue
        if f.scope == "mine" and not logic.owns(p, viewer):
            continue
        rows.append((p, _derive(p), _hidden(p, viewer)))

    def other_ok(p, d, h):
        return _pred_other(f, q, p, d, h)

    if not facets:
        matched = [(p, d, h) for p, d, h in rows
                   if other_ok(p, d, h) and all(_pred_dim(f, dim, p, d, h) for dim in FACET_DIMS)]
        return {"matched": matched}

    # Each row is judged ONCE: whether it passes the non-dimension filters, and which dimension filters it fails. A row that fails none is a match
    # and counts in every dimension; one that fails exactly one counts only in that dimension (picking another value there would admit it — "what
    # choosing a value would give"); one that fails two or more counts nowhere. (This replaces re-running every filter for every dimension.)
    matched: list[tuple[Project, dict, bool]] = []
    counts: dict[str, dict[str, int]] = {dim: {} for dim in FACET_DIMS}
    for p, d, h in rows:
        if not other_ok(p, d, h):
            continue
        fails = [dim for dim in FACET_DIMS if not _pred_dim(f, dim, p, d, h)]
        if len(fails) > 1:
            continue
        if not fails:
            matched.append((p, d, h))
        values = _dim_values(p, d)
        for dim in fails or FACET_DIMS:
            # A hidden deal adds nothing to a restricted facet, or its values would leak through the
            # counts.
            if h and dim in _DIM_RESTRICTED:
                continue
            c = counts[dim]
            for v in values[dim]:
                c[v] = c.get(v, 0) + 1
    out: dict = {"matched": matched}
    # Most-used values first, ties by name. Blank values are left out here and reported separately
    # as facet_blank.
    out["facets"] = {dim: sorted(({"value": v, "count": n, **({"label": pop_label(v)} if dim in ("pop", "pop_route") else {})}
                                  for v, n in c.items() if v != ""),
                                 key=lambda x: (-x["count"], x["value"]))
                     for dim, c in counts.items()}
    out["facet_blank"] = {dim: counts[dim].get("", 0) for dim in FACET_DIMS}
    return out


SORTS = {
    "name": lambda p, d: (p.name or "").lower(),
    "customer": lambda p, d: (p.customer or "").lower(),
    "owner": lambda p, d: (p.owner or "").lower(),
    "architect": lambda p, d: (p.solution_architect or "").lower(),
    "stage": lambda p, d: (p.crm_stage or "").lower(),
    "segment": lambda p, d: (p.segment or "").lower(),
    "vertical": lambda p, d: (p.vertical or "").lower(),
    "probability": lambda p, d: d["prob"],
    "close": lambda p, d: p.close_quarter or "",
    # A fibre pair is counted as 1,000 Gbps here so lit and fibre deals share one scale (same figure
    # as the queue value, BR-31).
    "demand": lambda p, d: d["gbps"] + d["fp"] * 1000,
    "level": lambda p, d: LEVEL_RANK[d["level"]],
    "updated": lambda p, d: p.updated_at or "",
    "asv": lambda p, d: p.asv or 0.0,
}
# Sorting by these would reveal something about a hidden deal, so those deals go to the end.
_RESTRICTED_SORT = {"name", "customer", "owner", "architect", "stage", "segment", "vertical", "asv"}


# Three groups, in this order: deals with a value, deals with a blank value, then hidden ones. The
# sort direction only reorders the first group.
def sort_matched(matched: list, key: str, descending: bool) -> list:
    """Sort by `key`. Blank values, and values a viewer may not see (an NDA
    deal's seller, say), always sort last whichever direction is chosen."""
    fn = SORTS.get(key, SORTS["updated"])
    restricted = key in _RESTRICTED_SORT
    shown = [x for x in matched if not (x[2] and restricted)]
    hidden = [x for x in matched if x[2] and restricted]
    full = [x for x in shown if fn(x[0], x[1]) not in ("", None)]
    blank = [x for x in shown if fn(x[0], x[1]) in ("", None)]
    full.sort(key=lambda x: fn(x[0], x[1]), reverse=descending)
    return full + blank + hidden


# Totals over the whole match, not just the page. `counted_*` is the part from deals whose level is
# verified or auto_high. `weighted_*` is everything, so the gap is visible (BR-18).
def totals(matched: list) -> dict:
    by_level = {lvl: 0 for lvl in logic.ENRICHMENT_LEVELS}
    gbps = fp = counted_gbps = counted_fp = 0.0
    for _p, d, _ in matched:
        by_level[d["level"]] += 1
        gbps += d["gbps"]
        fp += d["fp"]
        if d["level"] in logic.COUNTED_ENRICHMENT:
            counted_gbps += d["gbps"]
            counted_fp += d["fp"]
    return {"deals": len(matched), "by_level": by_level, "weighted_gbps": gbps, "weighted_fp": fp,
            "counted_gbps": counted_gbps, "counted_fp": counted_fp}
