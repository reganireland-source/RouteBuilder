# ─────────────────────────────────────────────────────────────────────────────
# forecast_groups.py — Demand Forecasting Phase 4: Linked Groups (spec §5.5,
# §8.6, BR-08, ALG-04).
#
# A global RFP is often bid directly by us and indirectly through partners:
# four deals, one need. Linking them marks one direct and the rest indirect;
# each indirect solution points at the direct solution it duplicates
# (duplicates_solution) and carries a channel share — 100/0/0 by default —
# so the need counts once. Shares can be moved (e.g. 60/40 when it is unclear
# which channel will win) but never above 100% per need.
#
#   GET    /forecast/linked-groups
#   POST   /forecast/linked-groups                 create (defaults applied)
#   PUT    /forecast/linked-groups/{gid}           rename / change members
#   PUT    /forecast/linked-groups/{gid}/shares    channel shares and mapping
#   DELETE /forecast/linked-groups/{gid}           dissolve (members reset)
# The idea to hold on to: a "need" is one direct solution plus every indirect solution that
# points at it with duplicates_solution ("<deal id>/<solution id>"). The channel shares of one
# need must add up to at most 100%, and each solution's weighted demand is multiplied by its own
# share, so a need bid four ways still counts once. The check itself is logic.channel_errors, and
# logic.match_direct_solution picks the default direct solution for an indirect one (ALG-04).
# Groups are stored as generic documents ("forecast_linked_groups"). The links also live on the
# deals themselves (linked_group_id on the project, channel fields on each solution).
# The demand maths only reads channel_share from the solutions. It never reads the group record.
#
# Forecasting Management and InfraDev NDA only; NDA members need InfraDev NDA.
# ─────────────────────────────────────────────────────────────────────────────
import uuid
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from ..data_loader import delete_forecast_doc, load_forecast_docs, load_projects, upsert_forecast_doc, upsert_project
from ..forecast import logic
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import LinkedGroup, LinkedMember, Project
from .forecast import _audit, _lookups, _now, _today

router = APIRouter(prefix="/forecast", tags=["forecast"])


# Every write needs a name and a Forecasting or InfraDev role. Sales cannot link deals.
def _require(viewer: Viewer) -> None:
    require_identity(viewer)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Linked deals are managed by Forecasting Management and InfraDev NDA.")


# All groups, from the generic document table.
def _groups() -> list[LinkedGroup]:
    return load_forecast_docs("forecast_linked_groups", LinkedGroup)


def _group(gid: str) -> LinkedGroup:
    g = next((x for x in _groups() if x.id == gid), None)
    if g is None:
        raise HTTPException(status_code=404, detail="Linked group not found")
    return g


# Checks the member list of a create or update and returns it. It must have exactly one direct
# deal, no deal twice, every deal must exist, and no deal may already belong to a different
# group. `gid` is the group being edited (None on create), so a deal that is already in this
# very group is fine. An NDA deal can only be linked by someone with NDA access.
def _resolve(members: list[LinkedMember], viewer: Viewer, projects: dict, gid: Optional[str]) -> list[LinkedMember]:
    if sum(1 for m in members if m.role == "direct") != 1:
        raise HTTPException(status_code=422, detail="Mark exactly one deal as the direct deal.")
    if len({m.opportunity_id for m in members}) != len(members):
        raise HTTPException(status_code=422, detail="A deal appears twice.")
    out = []
    for m in members:
        p = projects.get(m.opportunity_id)
        if p is None:
            raise HTTPException(status_code=422, detail=f"Unknown deal '{m.opportunity_id}'.")
        if p.nda and not viewer.sees_nda:
            raise HTTPException(status_code=403, detail="Only InfraDev NDA can link a deal under NDA.")
        if p.linked_group_id and p.linked_group_id != gid:
            raise HTTPException(status_code=409, detail=f"'{p.name}' is already in another linked group.")
        out.append(m)
    return out


# Takes a deal out of any group: every solution goes back to a plain direct solution with 100%
# share, no partner and no duplicate link. Used when a deal leaves a group or the group is
# dissolved.
def _reset(p: Project) -> Project:
    sols = [s.model_copy(update={"channel": "direct", "channel_partner": None, "channel_share": 1.0,
                                 "duplicates_solution": None}) for s in p.solutions]
    return p.model_copy(update={"solutions": sols, "linked_group_id": None, "updated_at": _today()})


# Writes the group onto its member deals and returns the changed copies (it saves nothing).
# `previous` is the set of deals that were already members in the same role. They keep their
# shares, because someone may have set 60/40 by hand and a later edit to the group must not undo
# it. A deal that is new to the group (or has just changed from direct to indirect) gets the
# defaults: direct = 100%, indirect = 0% and a guess at which direct solution it duplicates.
def _apply_defaults(group: LinkedGroup, projects: dict, previous: set[str]) -> list[Project]:
    """New members get the 100/0/0 default; existing members keep their shares."""
    nodes, sites = _lookups()
    direct = projects[next(m.opportunity_id for m in group.members if m.role == "direct")]
    changed = []
    for m in group.members:
        p = logic.normalise(projects[m.opportunity_id])
        is_new = m.opportunity_id not in previous
        sols = []
        for s in p.solutions:
            if m.role == "direct":
                upd = {"channel": "direct", "channel_partner": None, "duplicates_solution": None}
                if is_new:
                    upd["channel_share"] = 1.0
            else:
                upd = {"channel": "indirect", "channel_partner": m.partner}
                if is_new or s.channel == "direct":
                    upd.update(channel_share=0.0,
                               duplicates_solution=logic.match_direct_solution(s, direct, nodes, sites))
            sols.append(s.model_copy(update=upd))
        changed.append(p.model_copy(update={"solutions": sols, "linked_group_id": group.id, "updated_at": _today()}))
    return changed


# The group as one viewer may see it. A member NDA deal without NDA access shows opaque ids,
# no customer, partner, code or real solution name (the name is rebuilt from the end points as
# cities only, like a redacted deal, BR-09). The weighted Gbps are still sent, so the group total
# is right. `errors` lists needs whose shares add up to more than 100%.
def _present(g: LinkedGroup, viewer: Viewer, projects: dict) -> dict:
    nodes, sites = _lookups()
    members = []
    for m in g.members:
        p = projects.get(m.opportunity_id)
        if p is None:
            continue
        p = logic.normalise(p)
        summ = logic.summary(p)
        hidden = p.nda and not viewer.sees_nda
        members.append({
            "opportunity_id": logic._opaque(p.id) if hidden else p.id, "role": m.role,
            "partner": None if hidden else m.partner, "name": "NDA deal" if hidden else p.name,
            "customer": None if hidden else p.customer, "nda": p.nda, "redacted": hidden,
            "status": p.status, "code": None if hidden else (p.pre_opportunity_id or p.opportunity_id),
            "solutions": [{
                "solution_id": s.solution_id if not hidden else logic._opaque(f"{p.id}/{s.solution_id}"),
                "key": None if hidden else logic.solution_key(p.id, s.solution_id),
                "name": (f"{logic._endpoint_label(s.a_end, nodes, sites)} – {logic._endpoint_label(s.z_end, nodes, sites)}"
                         if hidden else s.name),
                "service_type": s.service_type, "channel": s.channel, "channel_share": s.channel_share,
                "duplicates_solution": None if hidden else s.duplicates_solution,
                "weighted_gbps": summ["solutions"][s.solution_id]["weighted_gbps"],
                "weighted_fp": summ["solutions"][s.solution_id]["weighted_fp"],
            } for s in p.solutions],
        })
    # The check runs on the changed copies, before anything is saved.
    errors = logic.channel_errors([projects[m.opportunity_id] for m in g.members if m.opportunity_id in projects])
    total = sum(s["weighted_gbps"] for m in members for s in m["solutions"])
    return {**g.model_dump(exclude={"members"}), "members": members, "errors": errors, "weighted_gbps": total}


# Body for create and update. A group needs at least two deals, one of them marked direct.
class GroupIn(BaseModel):
    name: str = Field(min_length=1)
    notes: Optional[str] = None
    members: list[LinkedMember] = Field(min_length=2)


# A group whose direct deal is NDA is shown to a viewer without NDA access as "Linked NDA
# deals", with no notes, because the group name and notes could give the deal away.
@router.get("/linked-groups")
def list_groups(request: Request):
    viewer = viewer_from_request(request)
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Linked deals are managed by Forecasting Management and InfraDev NDA.")
    projects = {p.id: p for p in load_projects()}
    out = []
    for g in _groups():
        if not viewer.sees_nda and any(projects.get(m.opportunity_id) and projects[m.opportunity_id].nda
                                       and m.role == "direct" for m in g.members):
            out.append({**_present(g, viewer, projects), "name": "Linked NDA deals", "notes": None})
        else:
            out.append(_present(g, viewer, projects))
    return out


@router.post("/linked-groups", status_code=201)
def create_group(body: GroupIn, request: Request):
    viewer = viewer_from_request(request)
    _require(viewer)
    projects = {p.id: p for p in load_projects()}
    group = LinkedGroup(id=uuid.uuid4().hex[:10], name=body.name, notes=body.notes, created_by=viewer.user,
                        created_at=_now(), members=_resolve(body.members, viewer, projects, None))
    for p in _apply_defaults(group, projects, set()):
        upsert_project(p)
        projects[p.id] = p
    upsert_forecast_doc("forecast_linked_groups", group)
    _audit(viewer, "linked_group", group.id, [("members", None, [m.opportunity_id for m in group.members])])
    return _present(group, viewer, projects)


# Rename or change the members. The steps: refuse if an NDA deal is in it and the viewer has no
# NDA access, check the new member list, reset the deals that have left, then apply the defaults
# to the rest (existing members keep their shares), and save.
@router.put("/linked-groups/{gid}")
def update_group(gid: str, body: GroupIn, request: Request):
    viewer = viewer_from_request(request)
    _require(viewer)
    old = _group(gid)
    projects = {p.id: p for p in load_projects()}
    if not viewer.sees_nda and any(projects.get(m.opportunity_id) and projects[m.opportunity_id].nda for m in old.members):
        raise HTTPException(status_code=403, detail="This group includes a deal under NDA.")
    members = _resolve(body.members, viewer, projects, gid)
    group = old.model_copy(update={"name": body.name, "notes": body.notes, "members": members})
    kept = {m.opportunity_id for m in members}
    for m in old.members:
        if m.opportunity_id not in kept and m.opportunity_id in projects:
            projects[m.opportunity_id] = _reset(projects[m.opportunity_id])
            upsert_project(projects[m.opportunity_id])
    # A deal counts as "already there" only if it kept the same role. If a direct deal becomes
    # indirect (or the other way round) it is treated as new, so it gets the defaults for its new role.
    previous_roles = {m.opportunity_id: m.role for m in old.members}
    previous = {k for k, role in previous_roles.items() if any(m.opportunity_id == k and m.role == role for m in members)}
    for p in _apply_defaults(group, projects, previous):
        upsert_project(p)
        projects[p.id] = p
    upsert_forecast_doc("forecast_linked_groups", group)
    _audit(viewer, "linked_group", gid, [("members", [m.opportunity_id for m in old.members], sorted(kept))])
    return _present(group, viewer, projects)


# One solution's new channel share, and which direct solution it duplicates (if any).
class ShareItem(BaseModel):
    opportunity_id: str
    solution_id: str
    channel_share: float = Field(ge=0, le=1)
    duplicates_solution: Optional[str] = None


class SharesIn(BaseModel):
    items: list[ShareItem] = Field(min_length=1)


# Sets channel shares by hand, for example 60/40 when it is not clear which channel will win.
# Every item is checked first. The deal must be in the group, the duplicate target must be a
# solution of a deal in the same group, and a solution cannot duplicate itself. Then all shares are
# changed in memory, and only if every need still adds up to 100% or less (BR-08) do we save
# anything. That way a bad request changes nothing.
@router.put("/linked-groups/{gid}/shares")
def set_shares(gid: str, body: SharesIn, request: Request):
    viewer = viewer_from_request(request)
    _require(viewer)
    group = _group(gid)
    projects = {p.id: logic.normalise(p) for p in load_projects()}
    ids = {m.opportunity_id for m in group.members}
    if not viewer.sees_nda and any(projects[i].nda for i in ids if i in projects):
        raise HTTPException(status_code=403, detail="This group includes a deal under NDA.")
    valid_targets = {logic.solution_key(i, s.solution_id) for i in ids if i in projects for s in projects[i].solutions}
    changes = []
    for item in body.items:
        if item.opportunity_id not in ids:
            raise HTTPException(status_code=422, detail=f"'{item.opportunity_id}' is not in this group.")
        if item.duplicates_solution and item.duplicates_solution not in valid_targets:
            raise HTTPException(status_code=422, detail="A solution can only duplicate a solution in the same group.")
        p = projects[item.opportunity_id]
        sols, hit = [], False
        for s in p.solutions:
            if s.solution_id == item.solution_id:
                hit = True
                if item.duplicates_solution == logic.solution_key(p.id, s.solution_id):
                    raise HTTPException(status_code=422, detail="A solution cannot duplicate itself.")
                changes.append((f"{p.id}/{s.solution_id}", s.channel_share, item.channel_share))
                s = s.model_copy(update={"channel_share": item.channel_share,
                                         "duplicates_solution": item.duplicates_solution})
            sols.append(s)
        if not hit:
            raise HTTPException(status_code=404, detail=f"Solution '{item.solution_id}' not found.")
        projects[p.id] = p.model_copy(update={"solutions": sols, "updated_at": _today()})
    errors = logic.channel_errors([projects[i] for i in ids if i in projects])
    if errors:
        raise HTTPException(status_code=422, detail=errors[0])
    for i in ids:
        if i in projects:
            upsert_project(projects[i])
    for entity, before, after in changes:
        _audit(viewer, "solution", entity, [("channel_share", before, after)])
    return _present(group, viewer, projects)


# Dissolves the group. Members go back to standalone with 100% (see _reset), then the group
# record is deleted.
@router.delete("/linked-groups/{gid}", status_code=204)
def delete_group(gid: str, request: Request):
    viewer = viewer_from_request(request)
    _require(viewer)
    group = _group(gid)
    projects = {p.id: p for p in load_projects()}
    if not viewer.sees_nda and any(projects.get(m.opportunity_id) and projects[m.opportunity_id].nda for m in group.members):
        raise HTTPException(status_code=403, detail="This group includes a deal under NDA.")
    for m in group.members:
        if m.opportunity_id in projects:
            upsert_project(_reset(projects[m.opportunity_id]))
    delete_forecast_doc("forecast_linked_groups", gid)
    _audit(viewer, "linked_group", gid, [("deleted", False, True)])
