# ─────────────────────────────────────────────────────────────────────────────
# forecast_crm.py — Demand Forecasting Phase 2: CRM snapshot import, pre-
# opportunity ↔ CRM merge, Enrichment Wizard, alias rules, settings.
#
# Route prefix: /api/forecast (same persona gate as forecast.py).
#
#   GET  /forecast/settings                    bands, horizon, currency, CRM columns
#   PUT  /forecast/settings                    Forecasting only
#   POST /forecast/import/validate             multipart file → preview (no writes)
#   POST /forecast/import/apply                multipart file (+ merges JSON) → batch
#   GET  /forecast/import/history
#   POST /forecast/opportunities/{id}/merge    pre-opportunity → its CRM opportunity (BR-17)
#   POST /forecast/wizard/{id}                 proposals (ALG-09) with route options
#   POST /forecast/wizard/{id}/apply           create the confirmed proposals
#   GET/POST /forecast/alias-rules · DELETE /forecast/alias-rules/{rid}
#
# Import and merge rules: spec BR-01, BR-02, BR-03, BR-17 and §11.
# ─────────────────────────────────────────────────────────────────────────────
import json
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from ..data_loader import (
    delete_forecast_doc, load_forecast_docs, load_nodes, load_projects, load_segments, load_systems,
    load_target_sites, upsert_forecast_doc, upsert_project,
)
from ..forecast import crm_import, logic, wizard
from ..forecast.access import FORECASTING, INFRADEV, Viewer, require_identity, require_role, viewer_from_request
from ..models import (
    AliasRule, CrmImportBatch, DiversityType, ForecastEndpoint, ForecastSettings, ForecastSolution,
    Project, ProjectCircuit, RouteRequest,
)
from .forecast import SolutionIn, _audit, _check_endpoints, _editable, _now, _out, _save, _today

router = APIRouter(prefix="/forecast", tags=["forecast"])

MAX_IMPORT_BYTES = 10 * 1024 * 1024


def get_settings() -> ForecastSettings:
    docs = load_forecast_docs("forecast_settings", ForecastSettings)
    return next((d for d in docs if d.id == "default"), ForecastSettings())


def _require_all(viewer: Viewer) -> None:
    if not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Only Forecasting Management or InfraDev NDA can do this.")


# ── Settings ─────────────────────────────────────────────────────────────────

@router.get("/settings")
def read_settings(request: Request):
    require_role(viewer_from_request(request), "sales", FORECASTING, INFRADEV)
    return get_settings().model_dump()


@router.put("/settings")
def write_settings(body: ForecastSettings, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    if FORECASTING not in viewer.roles and not viewer.app_admin:
        raise HTTPException(status_code=403, detail="Only Forecasting Management can change forecast settings.")
    old = get_settings()
    new = body.model_copy(update={"id": "default"})
    upsert_forecast_doc("forecast_settings", new)
    _audit(viewer, "settings", "default", [(f, getattr(old, f), getattr(new, f))
                                           for f in ("band_firm", "band_likely", "horizon_quarters", "currency")])
    return new.model_dump()


# ── CRM import ───────────────────────────────────────────────────────────────

async def _read_upload(file: UploadFile) -> tuple[str, bytes]:
    content = await file.read(MAX_IMPORT_BYTES + 1)
    if len(content) > MAX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="The file is larger than 10 MB.")
    if not content:
        raise HTTPException(status_code=422, detail="The file is empty.")
    return file.filename or "upload.csv", content


def _plan_for(filename: str, content: bytes):
    settings = get_settings()
    try:
        header, rows = crm_import.parse_file(filename, content)
        mapping, unmapped = crm_import.map_headers(header, settings)
        incoming, errors = crm_import.read_rows(rows, mapping, settings)
    except crm_import.CrmFileError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    projects = load_projects()
    return rows, mapping, unmapped, incoming, errors, crm_import.plan(incoming, projects), projects


def _existing_label(p: Project, viewer: Viewer) -> dict:
    if p.nda and not viewer.sees_nda:
        return {"id": logic._opaque(p.id), "name": "NDA deal", "nda": True}
    return {"id": p.id, "name": p.name, "customer": p.customer, "nda": p.nda}


@router.post("/import/validate")
async def validate_import(request: Request, file: UploadFile = File(...)):
    viewer = viewer_from_request(request)
    _require_all(viewer)
    filename, content = await _read_upload(file)
    rows, mapping, unmapped, incoming, errors, plan, _ = _plan_for(filename, content)
    hidden = lambda p: p.nda and not viewer.sees_nda  # noqa: E731
    new = []
    for inc in plan.new:
        item = {"crm_id": inc.crm_id, **{k: inc.fields.get(k) for k in ("name", "customer", "crm_stage", "status",
                "crm_probability", "close_quarter", "owner", "crm_commit_status")},
                "nda": inc.nda, "lines": len(inc.lines)}
        m = plan.matches.get(inc.crm_id)
        if m is not None:
            pre, why = m
            item["match"] = {**_existing_label(pre, viewer), "pre_opportunity_id": None if hidden(pre) else pre.pre_opportunity_id,
                             "why": why, "explicit": not why.startswith("similar")}
        new.append(item)
    return {
        "filename": filename, "rows": len(rows), "opportunities": len(incoming),
        "mapping": mapping, "unmapped": unmapped, "errors": errors,
        "counts": {"new": len(plan.new), "changed": len(plan.changed), "unchanged": len(plan.unchanged),
                   "absent": len(plan.absent), "reappeared": len(plan.reappeared), "matches": len(plan.matches)},
        "new": new,
        "changed": [{"crm_id": inc.crm_id, **_existing_label(p, viewer),
                     "diffs": [] if hidden(p) else diffs, "details_hidden": hidden(p)}
                    for p, inc, diffs in plan.changed],
        "absent": [{"crm_id": p.opportunity_id, **_existing_label(p, viewer)} for p in plan.absent],
        "reappeared": [{"crm_id": inc.crm_id, **_existing_label(p, viewer)} for p, inc in plan.reappeared],
    }


@router.post("/import/apply")
async def apply_import(request: Request, file: UploadFile = File(...), merges: str = Form("{}")):
    """Apply a snapshot. `merges` = JSON {crm_id: pre-opportunity project id}
    the user confirmed from the preview's matches."""
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    try:
        confirmed = {str(k): str(v) for k, v in json.loads(merges or "{}").items()}
    except (ValueError, AttributeError) as exc:
        raise HTTPException(status_code=422, detail="merges must be a JSON object") from exc
    filename, content = await _read_upload(file)
    rows, _, _, incoming, errors, plan, projects = _plan_for(filename, content)
    today = _today()
    by_id = {p.id: p for p in projects}
    batch = CrmImportBatch(id=uuid.uuid4().hex[:12], uploaded_by=viewer.user or "unknown", uploaded_at=_now(),
                           filename=filename, row_count=len(rows), opportunities=len(incoming), errors=errors)
    for inc in plan.new:
        p = crm_import.new_project(inc, uuid.uuid4().hex[:12], today)
        pre_id = confirmed.get(inc.crm_id)
        match = plan.matches.get(inc.crm_id)
        if pre_id is None and match is not None and not match[1].startswith("similar"):
            pre_id = match[0].id           # explicit matches merge unless the user unticked them
        if pre_id == "":
            pre_id = None
        pre = by_id.get(pre_id) if pre_id else None
        if pre is not None and pre.source == "pre_opportunity" and pre.status != "merged":
            if pre.nda and not viewer.sees_nda:
                batch.errors.append(f"{inc.crm_id}: matching pre-opportunity is under NDA — ask InfraDev NDA to merge it.")
            else:
                p, merged_pre = crm_import.merge_pre_into(pre, p, today)
                upsert_project(merged_pre)
                batch.merged.append(f"{pre.pre_opportunity_id} → {inc.crm_id}")
                _audit(viewer, "opportunity", pre.id, [("merged_into", None, p.id)])
        upsert_project(p)
        batch.added.append(inc.crm_id)
        _audit(viewer, "opportunity", p.id, [("imported", None, inc.crm_id)])
    for p, inc, diffs in plan.changed:
        new = crm_import.apply_incoming(p, inc, today)
        upsert_project(new)
        batch.changed.append(inc.crm_id)
        _audit(viewer, "opportunity", p.id, [(d["field"], d["before"], d["after"]) for d in diffs
                                             if d["field"] in ("status", "crm_probability", "nda", "close_quarter")])
    for p, inc in plan.unchanged:
        upsert_project(p.model_copy(update={"crm_last_seen": today}))
    for p, inc in plan.reappeared:
        new = crm_import.apply_incoming(p, inc, today)
        upsert_project(new)
        batch.reappeared.append(inc.crm_id)
        _audit(viewer, "opportunity", p.id, [("status", "absent", new.status)])
    for p in plan.absent:
        upsert_project(p.model_copy(update={"status": "absent", "updated_at": today}))
        batch.absent.append(p.opportunity_id or p.id)
        _audit(viewer, "opportunity", p.id, [("status", p.status, "absent")])
    upsert_forecast_doc("forecast_imports", batch)
    return batch.model_dump()


@router.get("/import/history")
def import_history(request: Request):
    _require_all(viewer_from_request(request))
    docs = load_forecast_docs("forecast_imports", CrmImportBatch)
    return sorted((d.model_dump() for d in docs), key=lambda d: d["uploaded_at"], reverse=True)[:50]


# ── Pre-opportunity ↔ CRM merge (BR-17) ──────────────────────────────────────

class MergeIn(BaseModel):
    crm_opportunity: str = Field(min_length=1, description="Project id of the CRM opportunity")


@router.post("/opportunities/{project_id}/merge")
def merge_pre_opportunity(project_id: str, body: MergeIn, request: Request):
    viewer = viewer_from_request(request)
    pre = _editable(project_id, viewer)
    if pre.source != "pre_opportunity" or pre.status == "merged":
        raise HTTPException(status_code=422, detail="Only an unmerged pre-opportunity can be merged.")
    crm = _editable(body.crm_opportunity, viewer)
    if crm.source != "crm":
        raise HTTPException(status_code=422, detail="Merge into a CRM opportunity.")
    merged_crm, merged_pre = crm_import.merge_pre_into(pre, crm, _today())
    if logic.share_error(merged_crm):
        raise HTTPException(status_code=422, detail=logic.share_error(merged_crm))
    upsert_project(merged_pre)
    upsert_project(merged_crm)
    _audit(viewer, "opportunity", pre.id, [("merged_into", None, crm.id)])
    return _out(merged_crm, viewer)


# ── Enrichment Wizard (ALG-09) ───────────────────────────────────────────────

def _gazetteer() -> wizard.Gazetteer:
    return wizard.Gazetteer(load_nodes(), load_target_sites(), load_systems(),
                            load_forecast_docs("forecast_alias_rules", AliasRule))


def _route_options(prop: dict, nodes: list, sites: dict, connected: set, limit: int = 3) -> list[dict]:
    from .routes import search_routes
    a = prop["a_end"]["endpoint"]
    z = prop["z_end"]["endpoint"]
    if not a or not z:
        return []
    starts = wizard.candidate_nodes(ForecastEndpoint(**a), nodes, sites, connected)
    ends = wizard.candidate_nodes(ForecastEndpoint(**z), nodes, sites, connected)
    if not starts or not ends or starts[0].id == ends[0].id:
        return []
    systems = {s.id: s.name for s in load_systems()}
    protected = prop["protected"]

    def run(hint: list[str]) -> list[dict]:
        req = RouteRequest(start_node_id=starts[0].id, end_node_id=ends[0].id, must_include_systems=hint,
                           diversity=DiversityType.full if protected else DiversityType.none)
        try:
            res = search_routes(req)
        except HTTPException:
            return []
        pairs = (list(zip(res.primary_routes, res.diverse_routes)) if protected
                 else [(r, None) for r in res.routes])
        out = []
        for prim, prot in pairs[:limit]:
            names = list(dict.fromkeys(systems.get(s.system_id, s.system_id) for s in prim.segments))
            label = " → ".join(names)
            if prot is not None:
                label += " / protect " + " → ".join(dict.fromkeys(systems.get(s.system_id, s.system_id) for s in prot.segments))
            out.append({"label": label, "search_label": f"{starts[0].id} → {ends[0].id}",
                        "route_snapshot": prim.model_dump(mode="json"),
                        "protect_route_snapshot": prot.model_dump(mode="json") if prot is not None else None,
                        "length_km": round(prim.total_length_km)})
        return out

    found = run(prop.get("systems_hint") or []) if prop.get("systems_hint") else []
    return found or run([])


@router.post("/wizard/{project_id}")
def wizard_proposals(project_id: str, request: Request, with_routes: bool = True):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    props = wizard.propose(p, _gazetteer(), crm_import.parse_quarter)
    if with_routes:
        nodes = load_nodes()
        sites = {s.id: s for s in load_target_sites()}
        connected = {x for s in load_segments() for x in (s.start_node_id, s.end_node_id)}
        for prop in props:
            prop["options"] = _route_options(prop, nodes, sites, connected)
    texts = {"crm_lines": len(p.crm_lines or []), "has_crm_fields": bool(p.crm_fields)}
    return {"proposals": props, "inputs": texts}


class WizardOption(BaseModel):
    label: Optional[str] = None
    search_label: str = ""
    route_snapshot: dict
    protect_route_snapshot: Optional[dict] = None


class WizardAccepted(SolutionIn):
    options: list[WizardOption] = []


class WizardApplyIn(BaseModel):
    proposals: list[WizardAccepted] = Field(min_length=1)


@router.post("/wizard/{project_id}/apply")
def wizard_apply(project_id: str, body: WizardApplyIn, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    sols, circuits = list(p.solutions), list(p.circuits)
    for prop in body.proposals:
        _check_endpoints(prop)
        data = prop.model_dump(exclude={"options"})
        sol = ForecastSolution(solution_id=f"sol-{uuid.uuid4().hex[:8]}", **data)
        sols.append(sol)
        for opt in prop.options:
            if sol.protected and opt.protect_route_snapshot is None:
                raise HTTPException(status_code=422, detail=f"'{sol.name}': a protected option needs a protect path.")
            circuits.append(ProjectCircuit(circuit_id=uuid.uuid4().hex[:8], solution_id=sol.solution_id,
                                           order=len(circuits), label=opt.label, search_label=opt.search_label,
                                           route_snapshot=opt.route_snapshot,
                                           protect_route_snapshot=opt.protect_route_snapshot if sol.protected else None))
    saved = _save(p.model_copy(update={"solutions": sols, "circuits": circuits, "in_forecast": True}))
    _audit(viewer, "opportunity", p.id, [("wizard", None, [s.name for s in sols[len(p.solutions):]])])
    return _out(saved, viewer)


# ── Alias rules ──────────────────────────────────────────────────────────────

class AliasIn(BaseModel):
    pattern: str = Field(min_length=1, max_length=120)
    kind: Literal["endpoint", "system", "ignore"]
    endpoint: Optional[ForecastEndpoint] = None
    system_id: Optional[str] = None


@router.get("/alias-rules")
def list_alias_rules(request: Request):
    require_role(viewer_from_request(request), "sales", FORECASTING, INFRADEV)
    return [r.model_dump() for r in load_forecast_docs("forecast_alias_rules", AliasRule)]


@router.post("/alias-rules", status_code=201)
def create_alias_rule(body: AliasIn, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    require_role(viewer, "sales", FORECASTING, INFRADEV)
    try:
        rule = AliasRule(id=uuid.uuid4().hex[:10], created_by=viewer.user, created_at=_now(), **body.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    pattern_key = tuple(wizard.tokens(rule.pattern))
    if not pattern_key:
        raise HTTPException(status_code=422, detail="The text needs at least one letter or digit.")
    for old in load_forecast_docs("forecast_alias_rules", AliasRule):
        if tuple(wizard.tokens(old.pattern)) == pattern_key:
            delete_forecast_doc("forecast_alias_rules", old.id)     # newest teaching wins
    upsert_forecast_doc("forecast_alias_rules", rule)
    _audit(viewer, "alias_rule", rule.id, [("created", None, f"{rule.pattern} → {rule.kind}")])
    return rule.model_dump()


@router.delete("/alias-rules/{rule_id}", status_code=204)
def delete_alias_rule(rule_id: str, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    rule = next((r for r in load_forecast_docs("forecast_alias_rules", AliasRule) if r.id == rule_id), None)
    if rule is None:
        raise HTTPException(status_code=404, detail="Rule not found")
    if not (viewer.sees_all or rule.created_by == viewer.user):
        raise HTTPException(status_code=403, detail="Only its creator or Forecasting Management can delete this rule.")
    delete_forecast_doc("forecast_alias_rules", rule_id)
    _audit(viewer, "alias_rule", rule_id, [("deleted", False, True)])
