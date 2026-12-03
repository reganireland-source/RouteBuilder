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
#   POST /forecast/wizard/{id}/apply           create the confirmed proposals (verified)
#   POST /forecast/opportunities/{id}/auto-enrich   re-read one deal automatically
#   POST /forecast/auto-enrich                 re-read every deal nobody has verified
#   GET/POST /forecast/alias-rules · DELETE /forecast/alias-rules/{rid}
#
# Import and merge rules: spec BR-01, BR-02, BR-03, BR-17 and §11.
# ─────────────────────────────────────────────────────────────────────────────
import json
import re
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from ..data_loader import (
    delete_forecast_doc, load_forecast_docs, load_nodes, load_projects, load_segments, load_systems,
    append_forecast_audit, load_target_sites, upsert_forecast_doc, upsert_project, upsert_projects,
)
from ..forecast import auto_enrich, crm_import, logic, wizard
from ..forecast.access import FORECASTING, INFRADEV, Viewer, require_identity, require_role, viewer_from_request
from ..models import (
    AliasRule, CrmImportBatch, ForecastAudit, ForecastEndpoint, ForecastSettings, ForecastSolution, Project, ProjectCircuit,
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
    return run_import(viewer, filename, content, confirmed)


def run_import(viewer: Viewer, filename: str, content: bytes, confirmed: dict[str, str], id_prefix: str = "",
               finder: Optional[auto_enrich.RouteFinder] = None) -> dict:
    """Apply one snapshot (shared by the upload endpoint and sample data)."""
    rows, _, _, incoming, errors, plan, projects = _plan_for(filename, content)
    today = _today()
    by_id = {p.id: p for p in projects}
    enricher = _enricher(finder)
    tally = {"auto_high": 0, "auto_low": 0, "unenriched": 0, "kept_verified": 0}

    def enrich(p: Project) -> Project:
        """BR-19: auto-enrich new and changed CRM deals nobody has verified."""
        out = enricher(p)
        if out is None:
            tally["kept_verified"] += 1
            return p
        tally[logic.enrichment_status(out)] += 1
        return out

    batch = CrmImportBatch(id=id_prefix + uuid.uuid4().hex[:12], uploaded_by=viewer.user or "unknown", uploaded_at=_now(),
                           filename=filename, row_count=len(rows), opportunities=len(incoming), errors=errors)
    # One write for the whole snapshot, not one per deal (a real export has thousands).
    pending: dict[str, Project] = {}
    events: list[ForecastAudit] = []

    def save(p: Project) -> None:
        pending[p.id] = p

    def note(entity_id: str, changes: list) -> None:
        events.extend(ForecastAudit(id=uuid.uuid4().hex, at=_now(), user=viewer.user or "unknown", entity="opportunity",
                                    entity_id=entity_id, field=f, before=b, after=a) for f, b, a in changes if b != a)
    for inc in plan.new:
        p = crm_import.new_project(inc, id_prefix + uuid.uuid4().hex[:12], today)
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
                save(merged_pre)
                batch.merged.append(f"{pre.pre_opportunity_id} → {inc.crm_id}")
                note(pre.id, [("merged_into", None, p.id)])
        p = enrich(p)
        save(p)
        batch.added.append(inc.crm_id)
    for p, inc, diffs in plan.changed:
        new = crm_import.apply_incoming(p, inc, today)
        if any(d["field"] in ("crm_lines", "name", "description") for d in diffs):
            new = enrich(logic.normalise(new))
        save(new)
        batch.changed.append(inc.crm_id)
        note(p.id, [(d["field"], d["before"], d["after"]) for d in diffs
                    if d["field"] in ("status", "crm_probability", "nda", "close_quarter")])
    for p, inc in plan.unchanged:
        save(p.model_copy(update={"crm_last_seen": today}))
    for p, inc in plan.reappeared:
        new = enrich(logic.normalise(crm_import.apply_incoming(p, inc, today)))
        save(new)
        batch.reappeared.append(inc.crm_id)
        note(p.id, [("status", "absent", new.status)])
    for p in plan.absent:
        save(p.model_copy(update={"status": "absent", "updated_at": today}))
        batch.absent.append(p.opportunity_id or p.id)
        note(p.id, [("status", p.status, "absent")])
    upsert_projects(list(pending.values()))
    append_forecast_audit(events)
    batch.auto_enriched = tally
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
                            load_forecast_docs("forecast_alias_rules", AliasRule), load_segments())


def _finder() -> auto_enrich.RouteFinder:
    return auto_enrich.RouteFinder(load_nodes(), {s.id: s for s in load_target_sites()}, load_segments(), load_systems())


def _enricher(finder: Optional[auto_enrich.RouteFinder] = None):
    """project → auto-enriched project, or None if an architect owns it."""
    gaz = _gazetteer()
    finder = (finder or _finder()) if get_settings().auto_enrich_routes else None
    today = _today()
    return lambda p: auto_enrich.auto_enrich(p, gaz, finder, today)


@router.post("/wizard/{project_id}")
def wizard_proposals(project_id: str, request: Request, with_routes: bool = True):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    props = wizard.propose(p, _gazetteer(), crm_import.parse_quarter)
    for prop in props:
        prop["level"] = auto_enrich.classify(prop)
    if with_routes:
        finder = _finder()
        for prop in props:
            prop["options"] = finder.options(prop)
    texts = {"crm_lines": len(p.crm_lines or []), "has_crm_fields": bool(p.crm_fields)}
    return {"proposals": props, "inputs": texts}


class SolutionParseIn(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    default_quarter: Optional[str] = None       # the deal's close quarter, used when the text gives no RFS


@router.post("/solution-parse")
def solution_parse(body: SolutionParseIn, request: Request):
    """The Solution Parser: read what someone typed ("Singapore to Tokyo 2 x 100G protected IRU Q3 2027") with the
    same rule-based engine as the CRM import and Enrichment Wizard — no AI or LLM. Each non-empty line (or ; part)
    is read on its own. Nothing is saved: the page shows the reading for the person to check and correct."""
    viewer = viewer_from_request(request)
    require_role(viewer, "sales", FORECASTING, INFRADEV)
    gaz = _gazetteer()
    proposals: list[dict] = []
    unread: list[str] = []
    for line in re.split(r"[\n;]+", body.text):
        line = line.strip()
        if not line:
            continue
        found = wizard.propose_text(line, gaz, body.default_quarter, rfs_from=crm_import.parse_quarter, source="typed text")
        for prop in found:
            prop["level"] = auto_enrich.classify(prop)
            prop["source_line"] = line
        proposals.extend(found)
        if not found:
            unread.append(line)
    return {"proposals": proposals[:10], "unread": unread}


class WizardOption(BaseModel):
    label: Optional[str] = None
    search_label: str = ""
    route_snapshot: dict
    protect_route_snapshot: Optional[dict] = None


class WizardAccepted(SolutionIn):
    options: list[WizardOption] = []


class WizardApplyIn(BaseModel):
    proposals: list[WizardAccepted] = Field(min_length=1)
    # The architect's confirmed reading replaces the earlier automatic one.
    replace_auto: bool = True


@router.post("/wizard/{project_id}/apply")
def wizard_apply(project_id: str, body: WizardApplyIn, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    sols, circuits = list(p.solutions), list(p.circuits)
    if body.replace_auto:
        auto_ids = {s.solution_id for s in sols if s.enrichment != "verified"}
        sols = [s for s in sols if s.solution_id not in auto_ids]
        circuits = [c for c in circuits if c.solution_id not in auto_ids]
    added_from = len(sols)
    for prop in body.proposals:
        _check_endpoints(prop)
        data = prop.model_dump(exclude={"options"})
        try:
            sol = ForecastSolution(solution_id=f"sol-{uuid.uuid4().hex[:8]}", enrichment="verified",
                                   verified_by=viewer.user, verified_at=_now(), **data)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        sols.append(sol)
        for opt in prop.options:
            if sol.protected and opt.protect_route_snapshot is None:
                raise HTTPException(status_code=422, detail=f"'{sol.name}': a protected option needs a protect path.")
            circuits.append(ProjectCircuit(circuit_id=uuid.uuid4().hex[:8], solution_id=sol.solution_id,
                                           order=len(circuits), label=opt.label, search_label=opt.search_label,
                                           route_snapshot=opt.route_snapshot,
                                           protect_route_snapshot=opt.protect_route_snapshot if sol.protected else None))
    saved = _save(p.model_copy(update={"solutions": sols, "circuits": circuits, "in_forecast": True}))
    _audit(viewer, "opportunity", p.id, [("wizard", None, [s.name for s in sols[added_from:]])])
    return _out(saved, viewer)


# ── Automatic enrichment (spec §4a) ──────────────────────────────────────────

@router.post("/opportunities/{project_id}/auto-enrich")
def auto_enrich_one(project_id: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    out = _enricher()(p)
    if out is None:
        raise HTTPException(status_code=409, detail="An architect has verified this deal — use the Enrichment Wizard instead.")
    saved = _save(out)
    _audit(viewer, "opportunity", p.id, [("auto_enrich", logic.enrichment_status(p), logic.enrichment_status(saved))])
    return _out(saved, viewer)


class AutoEnrichIn(BaseModel):
    ids: list[str] = []     # empty = every open deal in the forecast nobody has verified


@router.post("/auto-enrich")
def auto_enrich_many(body: AutoEnrichIn, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    _require_all(viewer)
    enricher = _enricher()
    tally = {"auto_high": 0, "auto_low": 0, "unenriched": 0, "kept_verified": 0}
    changed: list[Project] = []
    for p in load_projects():
        if body.ids and p.id not in body.ids:
            continue
        if p.status != "open" or p.status == "merged" or (p.nda and not viewer.sees_nda):
            continue
        p = logic.normalise(p)
        out = enricher(p)
        if out is None:
            tally["kept_verified"] += 1
            continue
        changed.append(out)
        tally[logic.enrichment_status(out)] += 1
    upsert_projects(changed)
    _audit(viewer, "forecast", "auto_enrich", [("run", None, tally)])
    return tally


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
