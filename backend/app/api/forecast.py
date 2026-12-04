# ─────────────────────────────────────────────────────────────────────────────
# forecast.py — Demand Forecasting API (Phase 1: foundations).
#
# Route prefix: /api/forecast. Spec: docs/demand-forecasting/
# DEMAND_FORECASTING_SPEC.md (§3 personas, §8 data model, §9 algorithms).
#
# An opportunity IS a Project (merged by design), so opportunities live in the
# projects table; this router adds the forecasting view of them with persona
# rules and NDA redaction applied on the SERVER (BR-09) — nothing restricted
# is ever sent to a browser that may not see it.
#
# Writes here are not behind main.py's admin-only gate (see _persona_gated);
# every handler checks the caller's personas itself (forecast/access.py).
#
# Endpoints:
#   GET    /forecast/me                                   who am I, which personas
#   GET    /forecast/opportunities?scope=mine|all         list (redacted as needed)
#   POST   /forecast/opportunities                        create a pre-opportunity
#   GET    /forecast/opportunities/{id}                   one opportunity
#   PUT    /forecast/opportunities/{id}                   update header fields
#   DELETE /forecast/opportunities/{id}
#   POST   /forecast/opportunities/{id}/solutions         add a solution
#   PUT    /forecast/opportunities/{id}/solutions/{sid}   replace a solution
#   DELETE /forecast/opportunities/{id}/solutions/{sid}   (and its options)
#   POST   /forecast/opportunities/{id}/solutions/{sid}/options
#   PUT    /forecast/opportunities/{id}/solutions/{sid}/options/{cid}
#   DELETE /forecast/opportunities/{id}/solutions/{sid}/options/{cid}
#   GET    /forecast/target-sites
#   POST   /forecast/target-sites/check                   duplicates + nearest PoP
#   POST   /forecast/target-sites                         create (code generated)
#   PUT    /forecast/target-sites/{id}
#   DELETE /forecast/target-sites/{id}                    tombstone
#   GET    /forecast/roles · PUT/DELETE /forecast/roles/{user}   in-app personas
# ─────────────────────────────────────────────────────────────────────────────
import uuid
from datetime import date, datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

from ..data_loader import (
    append_forecast_audit, delete_forecast_role_row, delete_project_row, load_forecast_roles,
    load_nodes, load_projects, load_target_sites, upsert_forecast_role, upsert_project,
    upsert_target_site,
)
from ..forecast import lead_taxonomy as lead, logic
from ..forecast.access import (
    FORECASTING, INFRADEV, Viewer, require_identity, require_role, viewer_from_request,
)
from ..models import (
    ForecastAudit, ForecastEndpoint, ForecastRole, ForecastSolution, Project, ProjectCircuit,
    RouteConstraints, TargetSite, _check_quarter,
)

router = APIRouter(prefix="/forecast", tags=["forecast"])


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _today() -> str:
    return date.today().isoformat()


def _lookups() -> tuple[dict, dict]:
    nodes = {n.id: n for n in load_nodes()}
    sites = {s.id: s for s in load_target_sites()}
    return nodes, sites


def _audit(viewer: Viewer, entity: str, entity_id: str, changes: list[tuple[str, object, object]]) -> None:
    append_forecast_audit([
        ForecastAudit(id=uuid.uuid4().hex, at=_now(), user=viewer.user or "unknown",
                      entity=entity, entity_id=entity_id, field=f, before=b, after=a)
        for f, b, a in changes if b != a
    ])


def _find(project_id: str, viewer: Viewer) -> Project:
    """The opportunity by its real id, or by the opaque id a redacted view
    showed. 404 — not 403 — when the viewer may not see it, so existence
    is not revealed."""
    for p in load_projects():
        if p.id == project_id or (p.nda and logic._opaque(p.id) == project_id):
            if logic.can_view(p, viewer):
                return logic.normalise(p)
            break
    raise HTTPException(status_code=404, detail="Opportunity not found")


def _editable(project_id: str, viewer: Viewer) -> Project:
    require_identity(viewer)
    p = _find(project_id, viewer)
    if not logic.can_edit(p, viewer):
        raise HTTPException(status_code=403, detail="You cannot edit this opportunity.")
    return p


def _save(p: Project) -> dict:
    err = logic.share_error(p)
    if err:
        raise HTTPException(status_code=422, detail=err)
    p = p.model_copy(update={"updated_at": _today()})
    upsert_project(p)
    return p


def _out(p: Project, viewer: Viewer) -> dict:
    nodes, sites = _lookups()
    return logic.present(p, viewer, nodes, sites)


# ── Who am I ─────────────────────────────────────────────────────────────────

@router.get("/me")
def me(request: Request):
    viewer = viewer_from_request(request)
    return {**viewer.as_dict(), "needs_name": viewer.mode == "admin_key" and not viewer.user}


# ── Opportunities ────────────────────────────────────────────────────────────

class OpportunityCreate(BaseModel):
    name: str = Field(min_length=1)
    customer: Optional[str] = None
    close_quarter: Optional[str] = None
    crm_probability: Optional[float] = Field(default=None, ge=0, le=1)
    notes: Optional[str] = None
    nda: bool = False
    account_manager: Optional[str] = None
    solution_architect: Optional[str] = None
    opportunity_id: Optional[str] = None
    segment: Optional[str] = None
    vertical: Optional[str] = None
    # Lead classification (spec §27). in_forecast None = the class's default (weak or rumour → watchlist).
    lead_type: Optional[str] = None
    evidence: Optional[str] = None
    evidence_source: Optional[str] = None
    heard_on: Optional[str] = None
    date_basis: Optional[str] = None
    decision_date: Optional[str] = None
    need_by_date: Optional[str] = None
    competitors: list[str] = []
    in_forecast: Optional[bool] = None

    _q = field_validator("close_quarter")(classmethod(lambda cls, v: _check_quarter(v)))


class OpportunityUpdate(BaseModel):
    name: Optional[str] = None
    customer: Optional[str] = None
    close_quarter: Optional[str] = None
    crm_probability: Optional[float] = Field(default=None, ge=0, le=1)
    probability_override: Optional[float] = Field(default=None, ge=0, le=1)
    probability_override_reason: Optional[str] = None
    notes: Optional[str] = None
    nda: Optional[bool] = None
    status: Optional[Literal["open", "won", "lost", "absent"]] = None
    in_forecast: Optional[bool] = None
    account_manager: Optional[str] = None
    solution_architect: Optional[str] = None
    opportunity_id: Optional[str] = None
    owner: Optional[str] = None
    segment: Optional[str] = None
    vertical: Optional[str] = None
    lead_type: Optional[str] = None
    evidence: Optional[str] = None
    evidence_source: Optional[str] = None
    heard_on: Optional[str] = None
    date_basis: Optional[str] = None
    decision_date: Optional[str] = None
    need_by_date: Optional[str] = None
    competitors: Optional[list[str]] = None

    _q = field_validator("close_quarter")(classmethod(lambda cls, v: _check_quarter(v)))


_ISO_DATE = __import__("re").compile(r"^\d{4}-\d{2}-\d{2}$")


def _clean_classification(fields: dict) -> dict:
    """Validate and normalise the classification part of a create/update body.
    Raises 422 for an unknown class, evidence, date basis or malformed date."""
    out = dict(fields)
    t = out.get("lead_type")
    if t:
        if lead.type_of(t) is None:
            raise HTTPException(status_code=422, detail=f"Unknown lead type '{t}'.")
        out["lead_family"] = lead.FAMILY_OF[t]
    elif "lead_type" in out:
        out["lead_family"] = None
    if out.get("evidence") and out["evidence"] not in lead.EVIDENCE_CODES:
        raise HTTPException(status_code=422, detail="Evidence must be one of: " + ", ".join(lead.EVIDENCE_CODES))
    if out.get("date_basis") and out["date_basis"] not in lead.DATE_BASIS_CODES:
        raise HTTPException(status_code=422, detail="Date basis must be one of: " + ", ".join(lead.DATE_BASIS_CODES))
    for key in ("heard_on", "decision_date", "need_by_date"):
        v = (out.get(key) or "").strip()
        if v and not _ISO_DATE.match(v):
            raise HTTPException(status_code=422, detail=f"{key.replace('_', ' ')} must be a date like 2027-03-14.")
        if key in out:
            out[key] = v or None
    if out.get("decision_date"):
        d = out["decision_date"]
        out["close_quarter"] = f"{d[:4]}-Q{(int(d[5:7]) - 1) // 3 + 1}"       # the quarter follows the manual date
    for key in ("evidence_source", "evidence", "date_basis", "lead_type"):
        if key in out and isinstance(out[key], str):
            out[key] = out[key].strip() or None
    if "competitors" in out and out["competitors"] is not None:
        out["competitors"] = [c.strip() for c in out["competitors"] if c and c.strip()]
    return out


# Fields the weekly CRM snapshot owns on a CRM opportunity: read-only in RouteBuilder
# and replaced at every import (spec §24). Everything else — solutions, paths,
# enrichment level, probability override, notes, NDA, in-forecast — is
# RouteBuilder's own and is never changed by an import.
CRM_OWNED_FIELDS = ("name", "customer", "close_quarter", "crm_probability", "status", "opportunity_id", "segment",
                    "vertical", "owner", "account_manager")


def _reject_crm_edits(p: Project, changes: dict) -> None:
    for field in CRM_OWNED_FIELDS:
        if field in changes and (changes[field] or None) != (getattr(p, field) or None):
            raise HTTPException(status_code=422, detail=(
                f"'{field.replace('_', ' ')}' comes from the CRM: it is read-only here and replaced by every weekly "
                "import. Change it in the CRM. (Enrichment — solutions, override, notes — is yours and is kept.)"))
    # The architect is the CRM's value when it supplies one; set here only while blank.
    if "solution_architect" in changes and p.solution_architect and (changes["solution_architect"] or None) != p.solution_architect:
        raise HTTPException(status_code=422, detail="The solution architect comes from the CRM. Change it in the CRM.")


_AUDITED = ("probability_override", "probability_override_reason", "crm_probability", "nda",
            "status", "in_forecast", "owner", "close_quarter", "segment", "vertical", "lead_type", "evidence",
            "date_basis", "decision_date", "need_by_date")


@router.get("/opportunities")
def list_opportunities(request: Request, scope: Literal["mine", "all"] = Query("mine")):
    viewer = viewer_from_request(request)
    nodes, sites = _lookups()
    out = []
    for p in load_projects():
        p = logic.normalise(p)
        if p.status == "merged":
            continue                       # folded into its CRM opportunity (BR-17)
        if scope == "mine" and not logic.owns(p, viewer):
            continue
        doc = logic.present(p, viewer, nodes, sites)
        if doc is not None:
            out.append(doc)
    out.sort(key=lambda d: (d.get("updated_at") or ""), reverse=True)
    return out


@router.post("/opportunities", status_code=201)
def create_opportunity(body: OpportunityCreate, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    if body.nda and not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can create a deal under NDA.")
    projects = load_projects()
    now = _today()
    cls = _clean_classification({k: getattr(body, k) for k in (
        "lead_type", "evidence", "evidence_source", "heard_on", "date_basis", "decision_date", "need_by_date", "competitors")})
    if cls.get("lead_type") and not cls.get("heard_on"):
        cls["heard_on"] = now                                   # learned of it today unless told otherwise
    close_quarter = cls.pop("close_quarter", None) or body.close_quarter
    # The class decides where it starts: weak or rumour-grade entries go to the watchlist
    # (kept visible, out of the firm forecast) unless the seller includes them on purpose.
    in_forecast = body.in_forecast if body.in_forecast is not None else lead.default_in_forecast(cls.get("lead_type"), cls.get("evidence"))
    p = Project(
        id=uuid.uuid4().hex[:12], name=body.name, customer=body.customer,
        close_quarter=close_quarter, crm_probability=body.crm_probability, notes=body.notes,
        nda=body.nda, account_manager=body.account_manager,
        solution_architect=(body.solution_architect or "").strip().lower() or None,
        opportunity_id=body.opportunity_id, owner=viewer.user, in_forecast=in_forecast,
        segment=(body.segment or "").strip() or None, vertical=(body.vertical or "").strip() or None,
        source="pre_opportunity", pre_opportunity_id=logic.next_pre_opportunity_id(projects),
        visibility="confidential", created_at=now, updated_at=now, **cls,
    )
    upsert_project(p)
    _audit(viewer, "opportunity", p.id, [("created", None, p.pre_opportunity_id), ("nda", None, p.nda)])
    return _out(p, viewer)


@router.get("/opportunities/{project_id}")
def get_opportunity(project_id: str, request: Request):
    viewer = viewer_from_request(request)
    return _out(_find(project_id, viewer), viewer)


@router.put("/opportunities/{project_id}")
def update_opportunity(project_id: str, body: OpportunityUpdate, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    changes = body.model_dump(exclude_unset=True)
    if p.source == "crm":
        _reject_crm_edits(p, changes)
    if "nda" in changes and changes["nda"] != p.nda and not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can change NDA status.")
    if "owner" in changes and not viewer.sees_all:
        raise HTTPException(status_code=403, detail="Only Forecasting Management can reassign an opportunity.")
    for key in ("owner", "solution_architect"):
        if changes.get(key):
            changes[key] = changes[key].strip().lower()
    cls_keys = ("lead_type", "evidence", "evidence_source", "heard_on", "date_basis", "decision_date", "need_by_date", "competitors")
    touched = {k: changes[k] for k in cls_keys if k in changes}
    if touched:
        cls = _clean_classification(touched)
        if p.source == "crm":
            cls.pop("close_quarter", None)                      # a CRM deal's close quarter is the CRM's
        changes.update(cls)
    merged = p.model_copy(update=changes)
    if merged.probability_override is not None and not (merged.probability_override_reason or "").strip():
        raise HTTPException(status_code=422, detail="Give a reason for overriding the probability.")
    if merged.probability_override is None:
        merged = merged.model_copy(update={"probability_override_reason": None})
    saved = _save(merged)
    _audit(viewer, "opportunity", p.id, [(f, getattr(p, f), getattr(saved, f)) for f in _AUDITED])
    return _out(saved, viewer)


class CloseOutIn(BaseModel):
    outcome: Literal["lost", "retired"]
    reason: str
    note: Optional[str] = None


@router.post("/opportunities/{project_id}/close-out")
def close_out(project_id: str, body: CloseOutIn, request: Request):
    """End a manually-entered signal that will not become a won deal, and say why
    (spec §27) — the reasons feed the per-class conversion analytics. A CRM
    opportunity's outcome comes from the CRM, never from here."""
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    if p.source != "pre_opportunity":
        raise HTTPException(status_code=422, detail="A CRM opportunity's outcome comes from the CRM.")
    if p.status != "open":
        raise HTTPException(status_code=422, detail="This entry is already closed out.")
    if body.reason not in lead.RETIRE_CODES or body.reason == "absorbed_into_crm":
        raise HTTPException(status_code=422, detail="Choose a reason: " + ", ".join(r["label"] for r in lead.RETIRE_REASONS if r["code"] != "absorbed_into_crm"))
    label = next(r["label"] for r in lead.RETIRE_REASONS if r["code"] == body.reason)
    line = f"Closed out ({body.outcome}): {label}" + (f" — {body.note.strip()}" if body.note and body.note.strip() else "")
    saved = _save(p.model_copy(update={"status": body.outcome, "retired_reason": body.reason, "retired_on": _today(),
                                       "notes": (p.notes + "\n" if p.notes else "") + line}))
    _audit(viewer, "opportunity", p.id, [("status", "open", body.outcome), ("retired_reason", None, body.reason)])
    return _out(saved, viewer)


@router.post("/opportunities/{project_id}/reopen")
def reopen(project_id: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    if p.source != "pre_opportunity" or p.status not in ("lost", "retired"):
        raise HTTPException(status_code=422, detail="Only a closed-out manual entry can be reopened.")
    saved = _save(p.model_copy(update={"status": "open", "retired_reason": None, "retired_on": None}))
    _audit(viewer, "opportunity", p.id, [("status", p.status, "open")])
    return _out(saved, viewer)


@router.delete("/opportunities/{project_id}", status_code=204)
def delete_opportunity(project_id: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    delete_project_row(p.id)
    _audit(viewer, "opportunity", p.id, [("deleted", False, True)])


# ── Solutions ────────────────────────────────────────────────────────────────

class SolutionIn(BaseModel):
    name: str = Field(min_length=1)
    a_end: Optional[ForecastEndpoint] = None
    z_end: Optional[ForecastEndpoint] = None
    service_type: Literal["lit", "fibre", "spectrum"] = "lit"
    bandwidth_gbps: Optional[float] = Field(default=None, gt=0)
    spectrum_fraction: Optional[float] = Field(default=None, gt=0, le=1)
    quantity: int = Field(default=1, ge=1)
    protected: bool = False
    commercial: Literal["lease", "iru"] = "lease"      # a lease (monthly, the default) or an IRU (indefeasible right of use, paid up front)
    _commercial = field_validator("commercial", mode="before")(classmethod(lambda cls, v: "lease" if v in (None, "unknown") else v))
    rfs_quarter: Optional[str] = None
    probability: float = Field(default=1.0, ge=0, le=1)
    routing: RouteConstraints = RouteConstraints()    # technical constraints for circuit generation (omitted = unchanged on edit)
    channel: Literal["direct", "indirect"] = "direct"
    channel_partner: Optional[str] = None
    channel_share: float = Field(default=1.0, ge=0, le=1)
    target_price: Optional[float] = Field(default=None, ge=0)
    win_price: Optional[float] = Field(default=None, ge=0)
    price_basis: Literal["monthly", "one_off"] = "monthly"


def _check_endpoints(body: SolutionIn) -> None:
    nodes, sites = _lookups()
    for ep in (body.a_end, body.z_end):
        if ep is None:
            continue
        if ep.level == "pop" and ep.node_id not in nodes:
            raise HTTPException(status_code=422, detail=f"Unknown PoP '{ep.node_id}'.")
        if ep.level == "target_site" and (ep.target_site_id not in sites or sites[ep.target_site_id].deleted):
            raise HTTPException(status_code=422, detail=f"Unknown Target Site '{ep.target_site_id}'.")


def _solution(p: Project, sid: str) -> ForecastSolution:
    for s in p.solutions:
        if s.solution_id == sid:
            return s
    raise HTTPException(status_code=404, detail="Solution not found")


@router.post("/opportunities/{project_id}/solutions", status_code=201)
def add_solution(project_id: str, body: SolutionIn, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    _check_endpoints(body)
    try:
        # A person entered it, so it is verified (spec §4a).
        sol = ForecastSolution(solution_id=f"sol-{uuid.uuid4().hex[:8]}", enrichment="verified",
                               verified_by=viewer.user, verified_at=_now(), **body.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    saved = _save(p.model_copy(update={"solutions": [*p.solutions, sol]}))
    _audit(viewer, "solution", f"{p.id}/{sol.solution_id}", [("created", None, sol.name)])
    return _out(saved, viewer)


@router.put("/opportunities/{project_id}/solutions/{sid}")
def update_solution(project_id: str, sid: str, body: SolutionIn, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    old = _solution(p, sid)
    _check_endpoints(body)
    # Fields the form does not carry (duplicates_solution, set by Linked
    # Groups) survive the edit.
    data = body.model_dump()
    if "routing" not in body.model_fields_set:      # a form that does not carry routing leaves it as it was
        data.pop("routing")
    try:
        new = ForecastSolution(**{**old.model_dump(), **data, "solution_id": sid})
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if new.protected and any(c.protect_route_snapshot is None for c in logic.options_of(p, sid)):
        raise HTTPException(status_code=422, detail="Every option of a protected solution needs a protect path.")
    saved = _save(p.model_copy(update={"solutions": [new if s.solution_id == sid else s for s in p.solutions]}))
    _audit(viewer, "solution", f"{p.id}/{sid}", [(f, getattr(old, f), getattr(new, f))
                                                 for f in ("probability", "channel_share", "protected", "quantity",
                                                           "bandwidth_gbps", "service_type", "spectrum_fraction",
                                                           "target_price", "win_price", "routing", "commercial")])
    return _out(saved, viewer)


class VerifyIn(BaseModel):
    solution_ids: list[str] = []      # empty = every solution of the deal


@router.post("/opportunities/{project_id}/verify")
def verify_solutions(project_id: str, body: VerifyIn, request: Request):
    """The architect confirms automatic readings (auto_high / auto_low) as
    right: they become verified and count from now on (spec §4a)."""
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    wanted = set(body.solution_ids) or {s.solution_id for s in p.solutions}
    unknown = wanted - {s.solution_id for s in p.solutions}
    if unknown:
        raise HTTPException(status_code=404, detail="Solution not found")
    changes, sols = [], []
    for s in p.solutions:
        if s.solution_id in wanted and s.enrichment != "verified":
            if s.service_type == "lit" and not s.bandwidth_gbps:
                raise HTTPException(status_code=422, detail=f"Set the bandwidth of '{s.name}' before verifying it.")
            if s.a_end is None or s.z_end is None:
                raise HTTPException(status_code=422, detail=f"Set both end points of '{s.name}' before verifying it.")
            changes.append((s.solution_id, s.enrichment))
            s = s.model_copy(update={"enrichment": "verified", "verified_by": viewer.user, "verified_at": _now()})
        sols.append(s)
    saved = _save(p.model_copy(update={"solutions": sols}))
    _audit(viewer, "solution", p.id, [(f"{sid}.enrichment", before, "verified") for sid, before in changes])
    return _out(saved, viewer)


@router.delete("/opportunities/{project_id}/solutions/{sid}")
def delete_solution(project_id: str, sid: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    _solution(p, sid)
    saved = _save(p.model_copy(update={
        "solutions": [s for s in p.solutions if s.solution_id != sid],
        "circuits": [c for c in p.circuits if c.solution_id != sid],
    }))
    _audit(viewer, "solution", f"{p.id}/{sid}", [("deleted", False, True)])
    return _out(saved, viewer)


# ── Circuit options ──────────────────────────────────────────────────────────

class OptionIn(BaseModel):
    label: Optional[str] = None
    search_label: str = ""
    route_snapshot: dict
    protect_route_snapshot: Optional[dict] = None
    share: Optional[float] = Field(default=None, ge=0, le=1)
    share_overridden: bool = False


def _segments(snapshot: Optional[dict]) -> list[str]:
    return [s.get("segment_id") for s in (snapshot or {}).get("segments") or []]


def _uses_nda_cable(data: dict) -> bool:
    """Does the option's path (or its protect path) run over an InfraDev NDA cable?"""
    from ..data_loader import load_systems
    conf = {s.id for s in load_systems() if s.confidential}
    return bool(conf) and any(seg.get("system_id") in conf
                              for snap in (data.get("route_snapshot"), data.get("protect_route_snapshot")) if snap
                              for seg in (snap.get("segments") or []))


def _nda_option_guard(data: dict, viewer: Viewer) -> bool:
    """An option on an InfraDev NDA cable can only be added by InfraDev NDA, and its deal is then an NDA deal (spec §32)."""
    if not _uses_nda_cable(data):
        return False
    if not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can add an option on an InfraDev NDA cable.")
    return True


def _option_payload(sol: ForecastSolution, body: OptionIn) -> dict:
    if sol.protected and body.protect_route_snapshot is None:
        raise HTTPException(status_code=422, detail="A protected solution's option needs a protect path (BR-07).")
    if not _segments(body.route_snapshot):
        raise HTTPException(status_code=422, detail="The option's path has no segments.")
    data = body.model_dump()
    if not body.share_overridden:
        data["share"] = None
    elif body.share is None:
        raise HTTPException(status_code=422, detail="Give a share when overriding it.")
    if not sol.protected:
        data["protect_route_snapshot"] = None
    return data


@router.post("/opportunities/{project_id}/solutions/{sid}/options", status_code=201)
def add_option(project_id: str, sid: str, body: OptionIn, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    sol = _solution(p, sid)
    payload = _option_payload(sol, body)
    makes_nda = _nda_option_guard(payload, viewer)
    circuit = ProjectCircuit(circuit_id=uuid.uuid4().hex[:8], solution_id=sid, order=len(p.circuits), **payload)
    saved = _save(p.model_copy(update={"circuits": [*p.circuits, circuit], **({"nda": True} if makes_nda else {})}))
    _audit(viewer, "option", f"{p.id}/{circuit.circuit_id}",
           [("path", None, _segments(circuit.route_snapshot)), ("share", None, circuit.share)])
    return _out(saved, viewer)


@router.put("/opportunities/{project_id}/solutions/{sid}/options/{cid}")
def update_option(project_id: str, sid: str, cid: str, body: OptionIn, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    sol = _solution(p, sid)
    old = next((c for c in p.circuits if c.circuit_id == cid and c.solution_id == sid), None)
    if old is None:
        raise HTTPException(status_code=404, detail="Option not found")
    payload = _option_payload(sol, body)
    makes_nda = _nda_option_guard(payload, viewer)
    new = old.model_copy(update=payload)
    saved = _save(p.model_copy(update={"circuits": [new if c.circuit_id == cid else c for c in p.circuits], **({"nda": True} if makes_nda else {})}))
    _audit(viewer, "option", f"{p.id}/{cid}", [
        ("path", _segments(old.route_snapshot), _segments(new.route_snapshot)),
        ("protect_path", _segments(old.protect_route_snapshot), _segments(new.protect_route_snapshot)),
        ("share", old.share, new.share)])
    return _out(saved, viewer)


@router.delete("/opportunities/{project_id}/solutions/{sid}/options/{cid}")
def delete_option(project_id: str, sid: str, cid: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    if not any(c.circuit_id == cid and c.solution_id == sid for c in p.circuits):
        raise HTTPException(status_code=404, detail="Option not found")
    saved = _save(p.model_copy(update={"circuits": [c for c in p.circuits if c.circuit_id != cid]}))
    _audit(viewer, "option", f"{p.id}/{cid}", [("deleted", False, True)])
    return _out(saved, viewer)


# ── Target Sites ─────────────────────────────────────────────────────────────

class TargetSiteIn(BaseModel):
    name: str = Field(min_length=1)
    facility: Optional[str] = None
    operator: Optional[str] = None
    city: str = Field(min_length=1)
    country: str = Field(min_length=2, max_length=2)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    notes: Optional[str] = None


def _site_checks(body: TargetSiteIn, exclude_id: Optional[str] = None) -> dict:
    return {
        "duplicates": logic.duplicate_candidates(load_target_sites(), name=body.name, facility=body.facility,
                                                 city=body.city, lat=body.lat, lng=body.lng, exclude_id=exclude_id),
        "nearest_on_net": logic.nearest_on_net(load_nodes(), body.lat, body.lng),
    }


@router.get("/target-sites")
def list_target_sites(request: Request):
    viewer = viewer_from_request(request)
    require_role(viewer, "sales", FORECASTING, INFRADEV)
    nodes = load_nodes()
    return [{**s.model_dump(), "nearest_on_net": logic.nearest_on_net(nodes, s.lat, s.lng)}
            for s in load_target_sites() if not s.deleted]


@router.post("/target-sites/check")
def check_target_site(body: TargetSiteIn, request: Request):
    require_role(viewer_from_request(request), "sales", FORECASTING, INFRADEV)
    return _site_checks(body)


@router.post("/target-sites", status_code=201)
def create_target_site(body: TargetSiteIn, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    sites = load_target_sites()
    site = TargetSite(id=logic.next_target_site_code(sites, body.country, body.city),
                      created_by=viewer.user, created_at=_now(),
                      **{**body.model_dump(), "country": body.country.upper()})
    upsert_target_site(site)
    _audit(viewer, "target_site", site.id, [("created", None, site.name)])
    return {**site.model_dump(), **_site_checks(body, exclude_id=site.id)}


def _site(site_id: str) -> TargetSite:
    for s in load_target_sites():
        if s.id == site_id and not s.deleted:
            return s
    raise HTTPException(status_code=404, detail="Target Site not found")


@router.put("/target-sites/{site_id}")
def update_target_site(site_id: str, body: TargetSiteIn, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    old = _site(site_id)
    if not (viewer.sees_all or old.created_by == viewer.user):
        raise HTTPException(status_code=403, detail="Only its creator or Forecasting Management can edit this site.")
    site = old.model_copy(update={**body.model_dump(), "country": body.country.upper()})
    upsert_target_site(site)
    _audit(viewer, "target_site", site.id, [(f, getattr(old, f), getattr(site, f))
                                            for f in ("name", "lat", "lng", "operator", "facility")])
    return site.model_dump()


@router.delete("/target-sites/{site_id}", status_code=204)
def delete_target_site(site_id: str, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    old = _site(site_id)
    if not (viewer.sees_all or old.created_by == viewer.user):
        raise HTTPException(status_code=403, detail="Only its creator or Forecasting Management can delete this site.")
    in_use = [p.id for p in load_projects()
              for s in p.solutions for ep in (s.a_end, s.z_end)
              if ep is not None and ep.target_site_id == site_id]
    if in_use:
        raise HTTPException(status_code=409, detail="This Target Site is an end point of an opportunity.")
    upsert_target_site(old.model_copy(update={"deleted": True}))
    _audit(viewer, "target_site", site_id, [("deleted", False, True)])


# ── In-app personas (fallback until identity groups exist) ───────────────────

def _require_role_admin(viewer: Viewer) -> None:
    if not (viewer.app_admin or FORECASTING in viewer.roles):
        raise HTTPException(status_code=403, detail="Only Forecasting Management or an admin can manage roles.")


@router.get("/roles")
def list_roles(request: Request):
    _require_role_admin(viewer_from_request(request))
    return [r.model_dump() for r in load_forecast_roles()]


@router.put("/roles/{user}")
def set_roles(user: str, body: ForecastRole, request: Request):
    viewer = viewer_from_request(request)
    _require_role_admin(viewer)
    key = user.strip().lower()
    old = next((r for r in load_forecast_roles() if r.user == key), None)
    record = ForecastRole(user=key, roles=sorted(set(body.roles)))
    upsert_forecast_role(record)
    _audit(viewer, "role", key, [("roles", old.roles if old else [], record.roles)])
    return record.model_dump()


@router.delete("/roles/{user}", status_code=204)
def delete_roles(user: str, request: Request):
    viewer = viewer_from_request(request)
    _require_role_admin(viewer)
    if not delete_forecast_role_row(user.strip().lower()):
        raise HTTPException(status_code=404, detail="No roles recorded for that user")
    _audit(viewer, "role", user.strip().lower(), [("deleted", False, True)])
