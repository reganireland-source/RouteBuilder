# ─────────────────────────────────────────────────────────────────────────────
# forecast/redaction.py — what a viewer WITHOUT InfraDev NDA may see of an InfraDev NDA cable, and of an NDA deal.
#
# Two product decisions (docs/platform/security-and-nda.md §11):
#
#   D1  A redacted NDA deal reveals its quantities, timing, probability, band / status, service type, commercial construct and
#       CITY-LEVEL end points (city + country, never a PoP / landing node id, never a Target Site), plus an ANONYMISED PATH: the
#       route as legs, each leg an opaque id with a generic label; a leg on an NDA cable is labelled by the cable's code name.
#       It never reveals routing constraints, auto-enrichment evidence, the real route snapshots, circuit descriptions, notes or
#       free text, or any node id.
#   D2  A real InfraDev NDA cable / segment / landing id never appears in a response to a viewer without InfraDev NDA. A cable's
#       CODE NAME is meant to be shared, so it is the display name where set ("Project Falcon", "Project Falcon · leg 2");
#       otherwise the cable is "NDA cable N" and its legs "NDA cable N · leg k". Opaque ids replace the real ones.
#
# THE CLOAK is the one place the rules live. For a viewer without InfraDev NDA it holds, for every confidential system, segment
# and landing: its opaque id and its display name; and it can rewrite anything that carries real ids into the same opaque ids —
# the network the demand views are computed over, a deal's route snapshots and solution end points, the filter values a
# client sends back. The demand views are computed over the CLOAKED network and CLOAKED deals, so every key they produce is
# already opaque and round-trips: an opaque key from /forecast/demand works as the key of /forecast/demand/drilldown and
# /forecast/price-curve, an opaque on_system works as a deal filter, and nothing downstream has to remember to redact.
#
# Opaque ids: "nda-" + 12 hex of SHA-256(salt:value). The salt is FORECAST_REDACTION_SALT, else ADMIN_KEY (a deployment secret,
# so ids stay stable across workers and restarts), else a RANDOM salt made once per process at import — never a constant a reader
# of the source could use to recompute an id. Without a configured salt (an SSO deployment with no admin key) ids therefore change
# at every restart and differ between workers: set FORECAST_REDACTION_SALT wherever more than one process serves requests.
# ─────────────────────────────────────────────────────────────────────────────
# Quick map of the file, for a first read. `opaque()` makes the fake ids. `Cloak` is a lookup table of
# real id -> fake id for every confidential cable, segment and landing, plus helpers that rewrite
# networks and deals with it. `cloak_for()` hands you the right cloak for a viewer and caches it.
# Callers: logic.py (redact / present), search.py, export.py, and the analytics, export and search
# endpoints in api/.
# Nothing here decides WHO may see a deal. That is logic.can_view. This file only decides what the
# words and ids look like once someone is allowed to see it in the cut-down form.
import hashlib
import os
import secrets
from typing import Iterable, Optional

from ..data_loader import load_capacity, load_nodes, load_segments, load_systems, load_target_sites
from . import markets
from .access import Viewer

# Last-resort salt. It only matters when no secret is configured, see the header note about workers.
_PROCESS_SALT = secrets.token_hex(16)        # used only when neither FORECAST_REDACTION_SALT nor ADMIN_KEY is set

# Used as a filter value when someone sends a real hidden id. It can never equal a real id (it has a
# NUL byte), so the filter simply finds nothing. See Cloak._resolve for why.
NO_MATCH = "\x00no-such-id"                  # a filter value that matches nothing (a real hidden id sent by a viewer who may not know it)


# Read from the environment on every call, not stored at import time.
def _salt() -> str:
    return os.getenv("FORECAST_REDACTION_SALT") or os.getenv("ADMIN_KEY") or _PROCESS_SALT


# The fake id. Same input and same salt always give the same output, which is the point: a
# Forecasting user can bookmark "nda-3fa9..." and open the same deal tomorrow.
# Only the first 12 hex characters of the hash are kept, which keeps the ids short.
def opaque(value: str) -> str:
    return "nda-" + hashlib.sha256(f"{_salt()}:{value}".encode()).hexdigest()[:12]


# Ids are compared upper-cased and trimmed, because people type "syeq" and the data says "SYEQ".
def _norm(x) -> str:
    return str(x or "").strip().upper()


# Built once per set of network lists (see cloak_for). When `active` is False it does nothing and
# every method hands back what it was given, so InfraDev NDA users take the same code path with no
# special cases at the call sites.
class Cloak:
    """The viewer's view of the confidential part of the network. Inactive (everything passes through) for InfraDev NDA."""

    def __init__(self, systems: Iterable = (), segments: Iterable = (), nodes: Iterable = (), active: bool = False):
        # The four tables below are all keyed by the NORMALISED real id. Each holds what we need to swap in.
        self.active = active
        self._sys: dict[str, tuple] = {}        # normalised real system id → (real id, opaque id, display name)
        self._seg: dict[str, tuple] = {}        # normalised real segment id → (real id, opaque id, display name, normalised system id)
        self._node: dict[str, tuple] = {}       # normalised real node id → (real id, opaque id)
        # This is the reverse table. It never goes to the browser. It lets the server turn an opaque id a
        # client sends back (as a filter) into the real one. See resolve_filters.
        self.back: dict[str, str] = {}          # opaque id → real id (server-side only: resolves filters a viewer sends back)
        # An inactive cloak stays empty. Nothing below needs to run for InfraDev NDA viewers.
        if not active:
            return
        # Sorted by id so "NDA cable 1, 2, 3" are numbered the same way every time the cloak is rebuilt.
        # If the order changed, a cable would be "NDA cable 2" in one request and "NDA cable 3" in the next.
        confidential = sorted((s for s in systems if getattr(s, "confidential", False)), key=lambda s: s.id)
        for i, s in enumerate(confidential, 1):
            op = opaque(f"system:{s.id}")
            # Display name: the cable's code name if someone set one (it is meant to be shared, see D2 above),
            # otherwise a plain "NDA cable N".
            self._sys[_norm(s.id)] = (s.id, op, (getattr(s, "code_name", None) or "").strip() or f"NDA cable {i}")
            self.back[op] = s.id
        # Count the legs of each confidential cable in the order the segments come, so each segment becomes
        # "<cable name> · leg k". Only segments that belong to a confidential system get a cloak entry.
        legs: dict[str, int] = {}
        for sg in segments:
            key = _norm(sg.system_id)
            if key in self._sys:
                legs[key] = legs.get(key, 0) + 1
                op = opaque(f"segment:{sg.id}")
                self._seg[_norm(sg.id)] = (sg.id, op, f"{self._sys[key][2]} · leg {legs[key]}", key)
                self.back[op] = sg.id
        # Confidential landings get an opaque id too. In the network they show up as "NDA landing".
        for n in nodes:
            if getattr(n, "confidential", False):
                op = opaque(f"node:{n.id}")
                self._node[_norm(n.id)] = (n.id, op)
                self.back[op] = n.id

    # ── ids and names ──────────────────────────────────────────────────────────

    # The three id helpers below all work the same way: give me the real id, get back the opaque one,
    # or the same id unchanged if it is not confidential. That makes them safe to call on anything.
    def sys_id(self, real):
        e = self._sys.get(_norm(real))
        return e[1] if e else real

    def seg_id(self, real):
        e = self._seg.get(_norm(real))
        return e[1] if e else real

    def node_id(self, real):
        e = self._node.get(_norm(real))
        return e[1] if e else real

    def system_name(self, real) -> Optional[str]:
        """The shareable name of a confidential system (code name, else "NDA cable N"); None for any other system."""
        e = self._sys.get(_norm(real))
        return e[2] if e else None

    def is_nda_system(self, real) -> bool:
        return _norm(real) in self._sys

    def is_nda_segment(self, seg_id, system_id=None) -> bool:
        return _norm(seg_id) in self._seg or _norm(system_id) in self._sys

    # ── the network, as the demand views read it ───────────────────────────────

    # These methods rewrite the network lists the demand views read. They return copies and never edit
    # the stored objects, because the data loaders cache those lists and share them between requests.
    def systems(self, systems: list) -> list:
        if not self.active:
            return systems
        out = []
        for s in systems:
            e = self._sys.get(_norm(s.id))
            # For a confidential cable the description and consortium owners are blanked as well. The name
            # becomes the code name or "NDA cable N".
            out.append(s.model_copy(update={"id": e[1], "name": e[2], "description": "", "consortium_owners": None}) if e else s)
        return out

    # A confidential segment gets a fake id, name and system, and loses its waypoints (the points that
    # trace its path). A normal segment that merely touches a confidential landing keeps everything
    # except that end's node id.
    def segments(self, segments: list) -> list:
        if not self.active:
            return segments
        out = []
        for sg in segments:
            e = self._seg.get(_norm(sg.id))
            if e is not None:
                sg = sg.model_copy(update={"id": e[1], "name": e[2], "system_id": self._sys[e[3]][1], "waypoints": None,
                                           "start_node_id": self.node_id(sg.start_node_id), "end_node_id": self.node_id(sg.end_node_id)})
            elif _norm(sg.start_node_id) in self._node or _norm(sg.end_node_id) in self._node:
                sg = sg.model_copy(update={"start_node_id": self.node_id(sg.start_node_id), "end_node_id": self.node_id(sg.end_node_id)})
            out.append(sg)
        return out

    # A confidential landing keeps its market, so demand still groups under the right place, but loses
    # its name, address and position (lat/lng go to None).
    def nodes(self, nodes: list) -> list:
        if not self.active:
            return nodes
        return [n.model_copy(update={"id": self._node[_norm(n.id)][1], "name": "NDA landing", "city": markets.effective_market(n) or "NDA",
                                     "market": markets.effective_market(n), "trading_name": None, "description": None,
                                     "street_address": None, "lat": None, "lng": None})
                if _norm(n.id) in self._node else n for n in nodes]

    def capacity(self, capacity: list) -> list:
        if not self.active:
            return capacity
        return [c.model_copy(update={"segment_id": self.seg_id(c.segment_id)}) if _norm(c.segment_id) in self._seg else c for c in capacity]

    def future_builds(self, builds: list) -> list:
        """Scheduled capacity upgrades, with an NDA cable's segment ids made opaque like the capacity records they sit beside."""
        if not self.active:
            return builds
        return [b.model_copy(update={"segment_id": self.seg_id(b.segment_id)}) if _norm(b.segment_id) in self._seg else b for b in builds]

    def sites(self, sites: list) -> list:
        if not self.active:
            return sites
        return [s.model_copy(update={"promoted_to_node_id": self.node_id(s.promoted_to_node_id)})
                if s.promoted_to_node_id and _norm(s.promoted_to_node_id) in self._node else s for s in sites]

    # ── deals ──────────────────────────────────────────────────────────────────

    # A route snapshot is the saved path of a circuit option: a list of nodes and a list of segments.
    # Here we walk it and swap every confidential id for its opaque one.
    def snapshot(self, snap: Optional[dict]) -> Optional[dict]:
        """A route snapshot with every confidential id replaced by its opaque id. The same object comes back when it holds none."""
        if not self.active or not isinstance(snap, dict):
            return snap
        nodes = snap.get("nodes") or []
        new_nodes = [self.node_id(n) for n in nodes]
        # `changed` tracks whether anything was actually rewritten. If nothing was, we return the ORIGINAL
        # object (see the end), and project() uses "is it the same object" to avoid copying the deal.
        segs, changed = [], new_nodes != list(nodes)
        for s in snap.get("segments") or []:
            if not isinstance(s, dict):
                segs.append(s)
                continue
            seg_e, sys_e = self._seg.get(_norm(s.get("segment_id"))), self._sys.get(_norm(s.get("system_id")))
            # The segment id alone is enough to find its cable, even if the snapshot has no system id.
            if sys_e is None and seg_e is not None:
                sys_e = self._sys[seg_e[3]]
            start, end = self.node_id(s.get("start_node_id")), self.node_id(s.get("end_node_id"))
            if seg_e is None and sys_e is None and start == s.get("start_node_id") and end == s.get("end_node_id"):
                segs.append(s)
                continue
            changed = True
            new = {**s, "start_node_id": start, "end_node_id": end}
            if seg_e is not None or sys_e is not None:
                new.update(segment_id=seg_e[1] if seg_e else self.seg_id(s.get("segment_id")), system_id=sys_e[1] if sys_e else s.get("system_id"))
                if "name" in new:
                    new["name"] = seg_e[2] if seg_e else None
            segs.append(new)
        # Hand back the very same dict when nothing was confidential. Identity matters to `project()` below.
        if not changed:
            return snap
        return {**snap, "nodes": new_nodes, "segments": segs}

    # This is the shape a REDACTED deal shows. It is not the real route with ids swapped. It is rebuilt
    # from nothing but the leg order and the type (wet or terrestrial), so there are no node ids at all.
    def anonymous_path(self, snap: Optional[dict]) -> Optional[dict]:
        """A route as a redacted NDA deal shows it (D1): its legs only. A leg on an NDA cable carries the cable's opaque id and its
        code-name label; any other leg an opaque id and a generic "Leg k". No node ids, lengths, ownership or real ids."""
        if not isinstance(snap, dict):
            return None
        legs = []
        for k, s in enumerate(snap.get("segments") or [], 1):
            s = s if isinstance(s, dict) else {}
            seg_e, sys_e = self._seg.get(_norm(s.get("segment_id"))), self._sys.get(_norm(s.get("system_id")))
            if sys_e is None and seg_e is not None:
                sys_e = self._sys[seg_e[3]]
            # A leg on an NDA cable keeps its cable's code name, because that name is allowed to be shared.
            if seg_e is not None or sys_e is not None:
                legs.append({"segment_id": seg_e[1] if seg_e else opaque(f"segment:{s.get('segment_id')}"), "system_id": sys_e[1],
                             "name": seg_e[2] if seg_e else f"{sys_e[2]} · leg {k}", "system_name": sys_e[2], "type": s.get("type")})
            else:
                # Any other leg is just "Leg k", with ids hashed from the real segment and system ids.
                legs.append({"segment_id": opaque(f"segment:{s.get('segment_id')}"), "system_id": opaque(f"system:{s.get('system_id')}"),
                             "name": f"Leg {k}", "system_name": None, "type": s.get("type")})
        return {"anonymised": True, "nodes": [], "segments": legs}

    # Routing constraints are "must include / avoid these nodes, segments, systems". They are only ever
    # shown to someone who can see the deal in full, but they can still name a confidential cable,
    # so those ids get swapped too.
    def routing(self, routing):
        """A solution's routing constraints with confidential ids replaced (it is only shown to a viewer who may see the deal in full)."""
        if not self.active or routing is None:
            return routing
        upd = {}
        for attr, fn in (("must_include_nodes", self.node_id), ("must_avoid_nodes", self.node_id), ("must_include_segments", self.seg_id),
                         ("must_avoid_segments", self.seg_id), ("must_include_systems", self.sys_id), ("must_avoid_systems", self.sys_id)):
            old = getattr(routing, attr, None) or []
            new = [fn(x) for x in old]
            if new != list(old):
                upd[attr] = new
        return routing.model_copy(update=upd) if upd else routing

    def solution(self, sol):
        if not self.active:
            return sol
        upd = {}
        for attr in ("a_end", "z_end"):
            ep = getattr(sol, attr)
            if ep is not None and ep.node_id and self.node_id(ep.node_id) != ep.node_id:
                upd[attr] = ep.model_copy(update={"node_id": self.node_id(ep.node_id)})
        routing = self.routing(sol.routing)
        if routing is not sol.routing:
            upd["routing"] = routing
        return sol.model_copy(update=upd) if upd else sol

    # Only copies the deal if something inside it actually changed. When nothing did, the same object
    # comes back, so callers can tell nothing was hidden.
    def project(self, p):
        """The deal with confidential ids replaced in its route snapshots and solution ends (the same object when it holds none)."""
        if not self.active:
            return p
        circuits = []
        for c in p.circuits:
            rs, ps = self.snapshot(c.route_snapshot), self.snapshot(c.protect_route_snapshot)
            circuits.append(c.model_copy(update={"route_snapshot": rs, "protect_route_snapshot": ps})
                            if rs is not c.route_snapshot or ps is not c.protect_route_snapshot else c)
        solutions = [self.solution(s) for s in p.solutions]
        # Every circuit and solution came back as the same object, so there is nothing to change.
        if all(a is b for a, b in zip(circuits, p.circuits, strict=True)) and all(a is b for a, b in zip(solutions, p.solutions, strict=True)):
            return p
        return p.model_copy(update={"circuits": circuits, "solutions": solutions})

    def projects(self, projects: list) -> list:
        return [self.project(p) for p in projects] if self.active else projects

    # ── filters a client sends back ────────────────────────────────────────────

    def _resolve(self, value: str, table: dict) -> str:
        if value in self.back:
            return self.back[value]
        # A REAL hidden id sent by a viewer who may not know it matches nothing: no oracle for guessing ids.
        return NO_MATCH if _norm(value) in table else value

    # The filter values a client sends back may be opaque ids we handed out earlier. This turns them back
    # into real ones on the server, so clicking a bar in the demand view still lists the right deals.
    # Only the cable, segment and PoP filters can carry a confidential id, so only those are touched.
    def resolve_filters(self, f) -> None:
        """Turn the opaque ids in a deal filter (search.Filters) back into real ones, server-side, so a click-through from an opaque
        demand key lists the deals. Mutates `f`."""
        if not self.active:
            return
        for attr, table in (("on_system", self._sys), ("on_segment", self._seg), ("pop", self._node), ("pop_route", self._node)):
            vals = getattr(f, attr, None)
            if vals:
                setattr(f, attr, [self._resolve(v, table) for v in vals])


# One shared inactive cloak. It holds no data, so every InfraDev NDA request can reuse it.
_INACTIVE = Cloak()
# Holds only the most recent cloak. It is keyed on the identity of the loaded lists plus the salt.
_cache: dict = {"key": None, "cloak": None}


def cloak_for(viewer: Optional[Viewer]) -> Cloak:
    """The cloak for this viewer: inactive for InfraDev NDA, active for everyone else (and for no viewer at all)."""
    if viewer is not None and viewer.sees_nda:
        return _INACTIVE
    systems, segments, nodes = load_systems(), load_segments(), load_nodes()
    # Careful: the key uses list IDENTITY (id()), not contents, like the other caches built on data_loader.
    # When data_loader reloads (an edit, or `_cache.clear()`), the lists are new objects, the key
    # changes, and the cloak is rebuilt. If anything ever copies these lists first, the cache misses
    # every time and the cloak is rebuilt on every request.
    key = (id(systems), id(segments), id(nodes), _salt())
    if _cache["key"] != key:
        _cache.update(key=key, cloak=Cloak(systems, segments, nodes, active=True))
    return _cache["cloak"]


# Convenience for the demand and analytics endpoints. They call this once and compute everything
# over what comes back, so every key they produce is already opaque (see header).
def network_lists(viewer: Optional[Viewer]) -> tuple:
    """(nodes, segments, systems, capacity, sites) as this viewer may see them."""
    c = cloak_for(viewer)
    return (c.nodes(load_nodes()), c.segments(load_segments()), c.systems(load_systems()), c.capacity(load_capacity()),
            c.sites(load_target_sites()))
