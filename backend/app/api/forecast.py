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
# The one idea to hold on to: every handler loads the caller as a Viewer first, then asks
# "may this person see it?" and "may this person change it?" before it does anything. The browser is
# never trusted to hide things. NDA deals come back as a cut-down copy (logic.redact) for anyone
# who does not hold the InfraDev NDA role, but their quantities still count in the totals.
#
# Most write handlers follow the same pattern: _editable() finds and permission-checks the deal,
# the handler builds a changed copy, _save() checks the share rules and stores it, _audit() logs
# what changed, and _out() returns the deal as this viewer may see it.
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


# Full UTC timestamp. Used for audit rows and for "verified at".
def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# Just the date. This is what created_at / updated_at / heard_on store.
def _today() -> str:
    return date.today().isoformat()


# Nodes and target sites keyed by id. logic.present() needs them to turn an end point into a
# place name, and building the dicts once per request is cheaper than searching a list each time.
def _lookups() -> tuple[dict, dict]:
    nodes = {n.id: n for n in load_nodes()}
    sites = {s.id: s for s in load_target_sites()}
    return nodes, sites


# Writes one audit row per field that really changed (BR-15). `changes` is a list of
# (field, before, after). Rows where before == after are dropped on purpose, so a handler can pass
# its whole list of watched fields and only the real edits get logged. If we do not know who the
# caller is, the user is stored as "unknown" rather than failing the save.
def _audit(viewer: Viewer, entity: str, entity_id: str, changes: list[tuple[str, object, object]]) -> None:
    append_forecast_audit([
        ForecastAudit(id=uuid.uuid4().hex, at=_now(), user=viewer.user or "unknown",
                      entity=entity, entity_id=entity_id, field=f, before=b, after=a)
        for f, b, a in changes if b != a
    ])


# Every handler that touches one deal goes through here. normalise() gives old circuits
# that had no solution a solution on the way out (ALG-10), so the rest of the code can assume
# every circuit has one. The opaque-id match is there because a redacted view only ever showed
# the opaque id, so that is what the browser sends back.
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


# _find plus the "may you change it" checks. require_identity() comes first so a caller in
# admin-key mode has to give a name before any write. A 403 here means you can see the deal but
# not change it. (If you cannot even see it, _find has already said 404.)
def _editable(project_id: str, viewer: Viewer) -> Project:
    require_identity(viewer)
    p = _find(project_id, viewer)
    if not logic.can_edit(p, viewer):
        raise HTTPException(status_code=403, detail="You cannot edit this opportunity.")
    return p


# The only place a changed deal is stored. It refuses (422) if the option shares inside any
# solution add up to more than 100% (BR-06), and stamps updated_at. Callers pass in a copy and
# use what comes back, because the stored copy has the new updated_at.
def _save(p: Project) -> dict:
    err = logic.share_error(p)
    if err:
        raise HTTPException(status_code=422, detail=err)
    p = p.model_copy(update={"updated_at": _today()})
    upsert_project(p)
    return p


# What every handler returns: the deal as this viewer is allowed to see it (redacted or full).
def _out(p: Project, viewer: Viewer) -> dict:
    nodes, sites = _lookups()
    return logic.present(p, viewer, nodes, sites)


# ── Who am I ─────────────────────────────────────────────────────────────────

# Tells the browser who it is talking as. needs_name is true in admin-key mode when nobody has
# typed a name yet. Writes are refused without one, so the UI uses this flag to ask for it.
@router.get("/me")
def me(request: Request):
    viewer = viewer_from_request(request)
    return {**viewer.as_dict(), "needs_name": viewer.mode == "admin_key" and not viewer.user}


# ── Opportunities ────────────────────────────────────────────────────────────

# Body for creating a pre-opportunity (a lead entered by hand, not from the CRM). Only
# the fields a person can sensibly type are here. Source, ids and dates are set by the server.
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
    # The fields from lead_type down to competitors say what kind of lead this is, how sure we are
    # it is real and where we heard it. They are checked in _clean_classification.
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


# Body for editing a deal. Everything is optional because the form sends only what changed
# (the handler uses model_dump(exclude_unset=True) to tell "not sent" from "set to empty").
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


# Plain YYYY-MM-DD only. The date fields are stored as text and compared as text.
_ISO_DATE = __import__("re").compile(r"^\d{4}-\d{2}-\d{2}$")


# Checks and tidies the lead classification fields of a create or update body. Returns a
# new dict, and may add lead_family (taken from the type, never typed) and close_quarter.
# Only the keys that were passed in are touched, so an update that leaves a field out keeps it.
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
    # If the person gave a decision date, the close quarter follows it, so the two cannot disagree.
    if out.get("decision_date"):
        d = out["decision_date"]
        out["close_quarter"] = f"{d[:4]}-Q{(int(d[5:7]) - 1) // 3 + 1}"       # the quarter follows the manual date
    for key in ("evidence_source", "evidence", "date_basis", "lead_type"):
        if key in out and isinstance(out[key], str):
            out[key] = out[key].strip() or None
    if "competitors" in out and out["competitors"] is not None:
        out["competitors"] = [c.strip() for c in out["competitors"] if c and c.strip()]
    return out


# BR-26 lists these. The point is that an import would overwrite any edit to them, so we
# refuse the edit and say where to change it, instead of accepting it and losing it later.
# Fields the weekly CRM snapshot owns on a CRM opportunity: read-only in RouteBuilder
# and replaced at every import (spec §24). Everything else — solutions, paths,
# enrichment level, probability override, notes, NDA, in-forecast — is
# RouteBuilder's own and is never changed by an import.
CRM_OWNED_FIELDS = ("name", "customer", "close_quarter", "crm_probability", "status", "opportunity_id", "segment",
                    "vertical", "owner", "account_manager")


# 422 if the body tries to change a CRM-owned field on a CRM deal. Sending the same value
# again is fine, because the browser often posts the whole form back. Empty and None are treated
# as the same thing for that comparison.
def _reject_crm_edits(p: Project, changes: dict) -> None:
    for field in CRM_OWNED_FIELDS:
        if field in changes and (changes[field] or None) != (getattr(p, field) or None):
            raise HTTPException(status_code=422, detail=(
                f"'{field.replace('_', ' ')}' comes from the CRM: it is read-only here and replaced by every weekly "
                "import. Change it in the CRM. (Enrichment — solutions, override, notes — is yours and is kept.)"))
    # Solution architect is the odd one. It is not in the list above because it may be set
    # here while it is blank. Once the CRM has supplied one, it is the CRM's.
    # The architect is the CRM's value when it supplies one; set here only while blank.
    if "solution_architect" in changes and p.solution_architect and (changes["solution_architect"] or None) != p.solution_architect:
        raise HTTPException(status_code=422, detail="The solution architect comes from the CRM. Change it in the CRM.")


# The deal-header fields that get an audit row when they change on update (BR-15).
_AUDITED = ("probability_override", "probability_override_reason", "crm_probability", "nda",
            "status", "in_forecast", "owner", "close_quarter", "segment", "vertical", "lead_type", "evidence",
            "date_basis", "decision_date", "need_by_date")


# The deal list. scope=mine means deals you own or are the architect on; all means
# everything you are allowed to see. present() returns None for deals you may not see at all,
# and a redacted copy for NDA deals if you lack the NDA role, so no one is leaked here.
# Newest-updated first. This is the plain, unpaged list. The paged and filtered one that the
# Deals page uses is GET /forecast/deals in forecast_search.py (BR-29).
@router.get("/opportunities")
def list_opportunities(request: Request, scope: Literal["mine", "all"] = Query("mine")):
    viewer = viewer_from_request(request)
    nodes, sites = _lookups()
    out = []
    for p in load_projects():
        p = logic.normalise(p)
        # A merged pre-opportunity is hidden. Its CRM twin carries the demand now, and showing
        # both would count the same need twice.
        if p.status == "merged":
            continue                       # folded into its CRM opportunity (BR-17)
        if scope == "mine" and not logic.owns(p, viewer):
            continue
        doc = logic.present(p, viewer, nodes, sites)
        if doc is not None:
            out.append(doc)
    out.sort(key=lambda d: (d.get("updated_at") or ""), reverse=True)
    return out


# Creates a pre-opportunity. These always start as source=pre_opportunity and
# visibility=confidential, and the owner is whoever is logged in.
@router.post("/opportunities", status_code=201)
def create_opportunity(body: OpportunityCreate, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    # Only the NDA role may create an NDA deal. Otherwise someone could use the flag to put
    # a deal where they themselves would no longer be able to see its detail.
    if body.nda and not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can create a deal under NDA.")
    projects = load_projects()
    now = _today()
    cls = _clean_classification({k: getattr(body, k) for k in (
        "lead_type", "evidence", "evidence_source", "heard_on", "date_basis", "decision_date", "need_by_date", "competitors")})
    if cls.get("lead_type") and not cls.get("heard_on"):
        cls["heard_on"] = now                                   # learned of it today unless told otherwise
    # _clean_classification can set close_quarter when a decision date was given. If it did, that
    # wins over the one in the body.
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


# Edits the header of a deal. The checks run in this order on purpose: CRM-owned fields
# first (BR-26), then who may change NDA status or the owner, then the lead classification, and
# last the probability override, which needs a written reason (BR-04).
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
    # People are stored lower-case so that "owns this deal" is a plain string comparison.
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
    # Build the changed copy and check it, then save. Clearing the override also clears its reason,
    # so an old reason never hangs around next to no override.
    merged = p.model_copy(update=changes)
    if merged.probability_override is not None and not (merged.probability_override_reason or "").strip():
        raise HTTPException(status_code=422, detail="Give a reason for overriding the probability.")
    if merged.probability_override is None:
        merged = merged.model_copy(update={"probability_override_reason": None})
    saved = _save(merged)
    # Compare the old and new value of each audited field. _audit drops the ones that did not change.
    _audit(viewer, "opportunity", p.id, [(f, getattr(p, f), getattr(saved, f)) for f in _AUDITED])
    return _out(saved, viewer)


# outcome says how it ended (lost or retired). reason must be one of the lead_taxonomy retire codes.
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
    # Only manual entries can be closed out. A CRM deal's outcome comes from the weekly import (BR-39).
    if p.source != "pre_opportunity":
        raise HTTPException(status_code=422, detail="A CRM opportunity's outcome comes from the CRM.")
    if p.status != "open":
        raise HTTPException(status_code=422, detail="This entry is already closed out.")
    # absorbed_into_crm is reserved for the merge flow, so it is not a choice here.
    if body.reason not in lead.RETIRE_CODES or body.reason == "absorbed_into_crm":
        raise HTTPException(status_code=422, detail="Choose a reason: " + ", ".join(r["label"] for r in lead.RETIRE_REASONS if r["code"] != "absorbed_into_crm"))
    label = next(r["label"] for r in lead.RETIRE_REASONS if r["code"] == body.reason)
    # The reason is also written into the notes, so anyone reading the deal sees why it ended.
    line = f"Closed out ({body.outcome}): {label}" + (f" — {body.note.strip()}" if body.note and body.note.strip() else "")
    saved = _save(p.model_copy(update={"status": body.outcome, "retired_reason": body.reason, "retired_on": _today(),
                                       "notes": (p.notes + "\n" if p.notes else "") + line}))
    _audit(viewer, "opportunity", p.id, [("status", "open", body.outcome), ("retired_reason", None, body.reason)])
    return _out(saved, viewer)


# Undoes a close-out (BR-39). Only a manual entry that was closed as lost or retired can come back.
# A CRM deal's status is the CRM's, so it can never be reopened from here.
@router.post("/opportunities/{project_id}/reopen")
def reopen(project_id: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    if p.source != "pre_opportunity" or p.status not in ("lost", "retired"):
        raise HTTPException(status_code=422, detail="Only a closed-out manual entry can be reopened.")
    saved = _save(p.model_copy(update={"status": "open", "retired_reason": None, "retired_on": None}))
    _audit(viewer, "opportunity", p.id, [("status", p.status, "open")])
    return _out(saved, viewer)


# Hard delete. The audit row is written after, and keeps the id, so there is still a trace.
@router.delete("/opportunities/{project_id}", status_code=204)
def delete_opportunity(project_id: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    delete_project_row(p.id)
    _audit(viewer, "opportunity", p.id, [("deleted", False, True)])


# ── Solutions ────────────────────────────────────────────────────────────────

# A solution is one product the customer wants, for example "10G lit A to Z, protected".
# It is what we sell. The routes that could carry it are its circuit options, below.
# Units: bandwidth_gbps is per circuit and spectrum_fraction is a share of one fibre pair.
# Which of the two is used depends on service_type (BR-21).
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
    # Solution probability. Defaults to 100% because most solutions are the whole deal (BR-05).
    # It multiplies with the deal's own probability to give the weighted demand.
    probability: float = Field(default=1.0, ge=0, le=1)
    routing: RouteConstraints = RouteConstraints()    # technical constraints for circuit generation (omitted = unchanged on edit)
    # Direct or sold through a channel partner. channel_share is how much of the same need this
    # solution takes, so a direct deal and a partner deal for the same circuit can add up to 100% (BR-08).
    channel: Literal["direct", "indirect"] = "direct"
    channel_partner: Optional[str] = None
    channel_share: float = Field(default=1.0, ge=0, le=1)
    target_price: Optional[float] = Field(default=None, ge=0)
    win_price: Optional[float] = Field(default=None, ge=0)
    price_basis: Literal["monthly", "one_off"] = "monthly"


# Checks that the PoP or target site an end point names really exists. City end points are
# free text so there is nothing to look up. A deleted target site counts as unknown.
def _check_endpoints(body: SolutionIn) -> None:
    nodes, sites = _lookups()
    for ep in (body.a_end, body.z_end):
        if ep is None:
            continue
        if ep.level == "pop" and ep.node_id not in nodes:
            raise HTTPException(status_code=422, detail=f"Unknown PoP '{ep.node_id}'.")
        if ep.level == "target_site" and (ep.target_site_id not in sites or sites[ep.target_site_id].deleted):
            raise HTTPException(status_code=422, detail=f"Unknown Target Site '{ep.target_site_id}'.")


# Finds one solution of a deal by id, or 404.
def _solution(p: Project, sid: str) -> ForecastSolution:
    for s in p.solutions:
        if s.solution_id == sid:
            return s
    raise HTTPException(status_code=404, detail="Solution not found")


@router.post("/opportunities/{project_id}/solutions", status_code=201)
# New solutions are saved as verified straight away, because a person typed them in (BR-20).
# Automatic readings, like the CRM auto-enrich, start at a lower level and need a person to verify them.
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
# Replaces a solution with the form's version. Fields that the form does not carry are kept
# from the old copy, and so are the routing constraints if the form did not send them.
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
    # BR-07: a protected solution needs two paths on every option. So you cannot switch a solution
    # to protected while any of its existing options has no protect path.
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
    # Step 1: work out which solutions to verify. An empty list means all of them.
    wanted = set(body.solution_ids) or {s.solution_id for s in p.solutions}
    unknown = wanted - {s.solution_id for s in p.solutions}
    if unknown:
        raise HTTPException(status_code=404, detail="Solution not found")
    # Step 2: go through the solutions. A solution that is not verified yet must be complete enough
    # to count: a lit one needs a bandwidth and any needs both ends. If one is not, we stop and
    # refuse the whole request, so you never get a half-verified deal.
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


# Deleting a solution also deletes its options, because an option cannot exist without one.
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

# A circuit option is one route that could carry a solution. route_snapshot is the main path and
# protect_route_snapshot is the second path for protected solutions (BR-07). Both are copies of the
# route taken at the time, not links, so they survive later changes to the network.
# share is only used when share_overridden is true. Otherwise the options split evenly (BR-06).
class OptionIn(BaseModel):
    label: Optional[str] = None
    search_label: str = ""
    route_snapshot: dict
    protect_route_snapshot: Optional[dict] = None
    share: Optional[float] = Field(default=None, ge=0, le=1)
    share_overridden: bool = False


# The list of segment ids in a saved route. Used to check a path is not empty, and for the audit trail.
def _segments(snapshot: Optional[dict]) -> list[str]:
    return [s.get("segment_id") for s in (snapshot or {}).get("segments") or []]


def _uses_nda_cable(data: dict) -> bool:
    """Does the option's path (or its protect path) run over an InfraDev NDA cable?"""
    from .. import nda
    return nda.snapshots_use_nda_cable((data.get("route_snapshot"), data.get("protect_route_snapshot")))


# Returns True if the option runs over an InfraDev NDA cable, so the caller can mark the whole
# deal NDA (spec §32). Raises 403 if the person adding it cannot see NDA cables, because
# they could not have chosen it honestly.
def _nda_option_guard(data: dict, viewer: Viewer) -> bool:
    """An option on an InfraDev NDA cable can only be added by InfraDev NDA, and its deal is then an NDA deal (spec §32)."""
    if not _uses_nda_cable(data):
        return False
    if not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can add an option on an InfraDev NDA cable.")
    return True


# Checks the option body against its solution and returns the dict to store. The order is:
# protect path rules, then non-empty route, then share rules. When the share is not overridden
# we store None so the even split is worked out fresh each time (see logic.effective_shares).
# An unprotected solution never keeps a protect path.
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
# Adds a circuit option. If it runs over an NDA cable the deal becomes an NDA deal as well.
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
# Replaces one option's paths and share. Same NDA rule as adding one. The audit row records the
# segment ids before and after, which is what people usually want to know.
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
# Removes one option. The solution stays. If it is verified (or auto_high) it still counts,
# as one unrouted service with RouteWise demand but no SegmentWise (BR-16).
def delete_option(project_id: str, sid: str, cid: str, request: Request):
    viewer = viewer_from_request(request)
    p = _editable(project_id, viewer)
    if not any(c.circuit_id == cid and c.solution_id == sid for c in p.circuits):
        raise HTTPException(status_code=404, detail="Option not found")
    saved = _save(p.model_copy(update={"circuits": [c for c in p.circuits if c.circuit_id != cid]}))
    _audit(viewer, "option", f"{p.id}/{cid}", [("deleted", False, True)])
    return _out(saved, viewer)


# ── Target Sites ─────────────────────────────────────────────────────────────

# A target site is a place a customer wants service that is not on our network yet (a data
# centre, for example). It never takes part in route search itself. It is resolved to the
# nearest PoP instead (BR-10). country is the two-letter code. lat and lng are degrees.
class TargetSiteIn(BaseModel):
    name: str = Field(min_length=1)
    facility: Optional[str] = None
    operator: Optional[str] = None
    city: str = Field(min_length=1)
    country: str = Field(min_length=2, max_length=2)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    notes: Optional[str] = None


# Two helpful warnings shown before a site is saved: sites that look like duplicates (close by
# or with a similar name), and the nearest PoP we already have. Neither blocks the save.
def _site_checks(body: TargetSiteIn, exclude_id: Optional[str] = None) -> dict:
    return {
        "duplicates": logic.duplicate_candidates(load_target_sites(), name=body.name, facility=body.facility,
                                                 city=body.city, lat=body.lat, lng=body.lng, exclude_id=exclude_id),
        "nearest_on_net": logic.nearest_on_net(load_nodes(), body.lat, body.lng),
    }


@router.get("/target-sites")
# Sales, Forecasting and InfraDev may all see the list. Each site comes with its nearest PoP.
def list_target_sites(request: Request):
    viewer = viewer_from_request(request)
    require_role(viewer, "sales", FORECASTING, INFRADEV)
    nodes = load_nodes()
    return [{**s.model_dump(), "nearest_on_net": logic.nearest_on_net(nodes, s.lat, s.lng)}
            for s in load_target_sites() if not s.deleted]


# Dry run for the form. It runs the same checks as create but stores nothing.
@router.post("/target-sites/check")
def check_target_site(body: TargetSiteIn, request: Request):
    require_role(viewer_from_request(request), "sales", FORECASTING, INFRADEV)
    return _site_checks(body)


# The site code is made by the server (logic.next_target_site_code) from the country and city,
# so people do not have to invent one.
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


# Finds a live (not tombstoned) target site by id, or 404.
def _site(site_id: str) -> TargetSite:
    for s in load_target_sites():
        if s.id == site_id and not s.deleted:
            return s
    raise HTTPException(status_code=404, detail="Target Site not found")


@router.put("/target-sites/{site_id}")
# Only the creator or Forecasting Management may edit. (InfraDev counts too, via sees_all.)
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
    # Do not delete a site that a deal still uses as an end point. That would leave the deal
    # pointing at nothing. Deleting just sets a flag (a tombstone), the row stays.
    in_use = [p.id for p in load_projects()
              for s in p.solutions for ep in (s.a_end, s.z_end)
              if ep is not None and ep.target_site_id == site_id]
    if in_use:
        raise HTTPException(status_code=409, detail="This Target Site is an end point of an opportunity.")
    upsert_target_site(old.model_copy(update={"deleted": True}))
    _audit(viewer, "target_site", site_id, [("deleted", False, True)])


# ── In-app personas (fallback until identity groups exist) ───────────────────

# Role management is limited to Forecasting Management and app admins. Sales and InfraDev
# cannot give themselves or anyone else a role.
def _require_role_admin(viewer: Viewer) -> None:
    if not (viewer.app_admin or FORECASTING in viewer.roles):
        raise HTTPException(status_code=403, detail="Only Forecasting Management or an admin can manage roles.")


@router.get("/roles")
def list_roles(request: Request):
    _require_role_admin(viewer_from_request(request))
    return [r.model_dump() for r in load_forecast_roles()]


# Saves the in-app role list for one user. Roles are de-duplicated and sorted so the audit
# before / after comparison is stable. In SSO mode these are added on top of the roles that come
# from the identity provider's groups (see forecast/access.py).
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
