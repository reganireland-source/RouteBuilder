# ─────────────────────────────────────────────────────────────────────────────
# forecast_leads.py — lead classification, conversion analytics and market
# intel (spec §27). Route prefix: /api/forecast.
#
#   GET    /forecast/lead-classes            the families, types, evidence levels, date bases,
#                                            retire reasons — plus what happened to each class
#   GET    /forecast/lead-analytics          open signals by driver, evidence, watchlist, stale,
#                                            untrusted dates, conversion funnel (+ deal filters)
#   GET    /forecast/intel                   market intel, filtered
#   GET    /forecast/intel/related           intel relevant to a customer / places / systems
#   POST   /forecast/intel                   record intel
#   PUT    /forecast/intel/{id}              edit
#   DELETE /forecast/intel/{id}
#   POST   /forecast/intel/{id}/spawn        raise a demand signal from intel
#
# What this file is about: leads that people enter by hand (pre-opportunities, also called
# signals) and market intel. A signal is a lead with a quantity. Intel is knowledge with no
# quantity ("a competitor is building a cable to X"), and it never counts in the forecast on its own.
# This file does three jobs: serve the lead class lists and how each class has done so far, add up
# the open signals for the lead analytics screen, and store intel records.
# The lead taxonomy itself (families, types, evidence levels) lives in forecast/lead_taxonomy.py,
# and the conversion maths in forecast/lead_stats.py. This file only calls them.
# Intel is stored in the generic document table "forecast_intel", not in projects.
# ─────────────────────────────────────────────────────────────────────────────
from datetime import date, datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..data_loader import delete_forecast_doc, load_forecast_docs, load_projects, load_target_sites, upsert_forecast_doc, upsert_project
from ..forecast import lead_stats, search
from ..forecast import lead_taxonomy as lead
from ..forecast.access import Viewer, require_identity, viewer_from_request
from ..models import ForecastEndpoint, MarketIntel
from .forecast import OpportunityCreate, _audit, _find, _out, create_opportunity
from .forecast_analytics import Filters, _filters
from .forecast_crm import get_settings

router = APIRouter(prefix="/forecast", tags=["forecast"])


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ── Classes and their track record ───────────────────────────────────────────

# The lists the lead form needs (families, types, evidence, date bases, retire reasons), plus
# how signals of each class have ended up so far. stats.min_sample is the number of decided cases
# below which the screen must not show a measured win rate (BR-38). The lists are the same for
# everyone, so there is no role check.
@router.get("/lead-classes")
def lead_classes(request: Request):
    viewer_from_request(request)
    types, families = lead_stats.by_class(load_projects())
    out = lead.catalogue()
    out["stats"] = {"types": types, "families": families, "min_sample": lead_stats.MIN_SAMPLE}
    out["stale_days"] = get_settings().stale_days
    return out


# ── Lead analytics ───────────────────────────────────────────────────────────

# Label lookups. A signal with no class shows as "Not classified" instead of blank.
def _family_label(code: Optional[str]) -> str:
    f = next((f for f in lead.FAMILIES if f.code == code), None)
    return f.label if f else "Not classified"


def _type_label(code: Optional[str]) -> str:
    t = lead.type_of(code)
    return t.label if t else "Not classified"


# Open manual signals added up in several ways: by family, by type, by evidence, by date basis,
# watchlist, stale, plus the conversion table. It takes the same deal filters as the other
# analytics screens (through Filters), so you can slice it the same way. Quantities are the
# weighted Gbps and fibre pairs of each deal, from search._derive. NDA deals are counted in the
# numbers, but the stale list below only names deals the viewer may see (BR-09).
@router.get("/lead-analytics")
def lead_analytics(f: Filters = Depends(_filters)):
    projects = load_projects()
    allowed = f.allowed_ids()
    if allowed is not None:
        projects = [p for p in projects if p.id in allowed]
    stale_days = get_settings().stale_days
    viewer = f.viewer
    # Only manual entries that are still open. CRM deals are not signals, and closed ones are
    # history, which the conversion table covers.
    open_signals = [p for p in projects if p.source == "pre_opportunity" and p.status == "open"]

    by_family: dict[str, dict] = {}
    by_type: dict[str, dict] = {}
    # The tables below start with every known code at zero, so the screen always shows the full
    # list of levels in order, even when a level has no deals. "none" catches deals where the
    # person left the field empty.
    by_evidence: dict[str, dict] = {e["code"]: {"code": e["code"], "label": e["label"], "deals": 0, "gbps": 0.0, "fp": 0.0}
                                    for e in lead.EVIDENCE}
    by_evidence["none"] = {"code": "none", "label": "No evidence recorded", "deals": 0, "gbps": 0.0, "fp": 0.0}
    basis: dict[str, dict] = {b["code"]: {"code": b["code"], "label": b["label"], "deals": 0, "gbps": 0.0, "fp": 0.0}
                              for b in lead.DATE_BASIS}
    basis["none"] = {"code": "none", "label": "No date basis recorded", "deals": 0, "gbps": 0.0, "fp": 0.0}
    watch = {"deals": 0, "gbps": 0.0, "fp": 0.0, "by_family": {}}
    stale = []
    unclassified = 0
    # One pass over the signals. Each adds its weighted demand to its family, type, evidence and date
    # basis, and also to the watchlist and stale lists if it belongs there.
    for p in open_signals:
        d = search._derive(p)
        fam = p.lead_family or "none"
        row = by_family.setdefault(fam, {"code": fam, "label": _family_label(p.lead_family), "deals": 0, "gbps": 0.0, "fp": 0.0, "watchlist": 0})
        trow = by_type.setdefault(p.lead_type or "none", {"code": p.lead_type or "none", "family": fam, "label": _type_label(p.lead_type),
                                                          "deals": 0, "gbps": 0.0, "fp": 0.0, "watchlist": 0})
        for r in (row, trow):
            r["deals"] += 1
            r["gbps"] += d["gbps"]
            r["fp"] += d["fp"]
        ev = by_evidence[p.evidence or "none"]
        ev["deals"] += 1
        ev["gbps"] += d["gbps"]
        ev["fp"] += d["fp"]
        bs = basis[p.date_basis or "none"]
        bs["deals"] += 1
        bs["gbps"] += d["gbps"]
        bs["fp"] += d["fp"]
        if not p.lead_type:
            unclassified += 1
        # The watchlist is open signals that are not in the forecast (BR-36). They are still counted in
        # the tables above. This is just the extra "of which on the watchlist" figure.
        if search.is_watchlist(p):
            watch["deals"] += 1
            watch["gbps"] += d["gbps"]
            watch["fp"] += d["fp"]
            row["watchlist"] += 1
            trow["watchlist"] += 1
            watch["by_family"][fam] = watch["by_family"].get(fam, 0) + 1
        if search.is_stale(p, stale_days):
            stale.append(p)
    # Stalest first. The list on screen only shows the first 10 the viewer may see, but the count
    # above it is for all of them.
    stale.sort(key=lambda p: -(search.days_idle(p) or 0))
    stale_rows = []
    for p in stale:
        if search.logic.can_view(p, viewer):
            stale_rows.append(search.build_row(p, viewer, stale_days))
        if len(stale_rows) >= 10:
            break

    types, families = lead_stats.by_class(projects)
    # Dates marked "estimate" or "placeholder" are the ones we do not trust (BR-37).
    untrusted = basis["placeholder"]["deals"] + basis["estimate"]["deals"]
    return {
        "open_signals": len(open_signals), "unclassified": unclassified, "stale_days": stale_days,
        "families": sorted(by_family.values(), key=lambda r: -r["deals"]),
        "types": sorted(by_type.values(), key=lambda r: -r["deals"]),
        "evidence": [by_evidence[c] for c in [*lead.EVIDENCE_CODES, "none"]],
        "date_basis": [basis[c] for c in [*lead.DATE_BASIS_CODES, "none"]],
        "untrusted_dates": {"deals": untrusted, "gbps": basis["placeholder"]["gbps"] + basis["estimate"]["gbps"],
                            "fp": basis["placeholder"]["fp"] + basis["estimate"]["fp"]},
        "watchlist": watch, "stale": {"deals": len(stale), "items": stale_rows},
        "conversion": {"types": types, "families": families, "min_sample": lead_stats.MIN_SAMPLE},
    }


# ── Market intel ─────────────────────────────────────────────────────────────

# All intel records. Stored as generic documents, not as projects.
def _intel() -> list[MarketIntel]:
    return load_forecast_docs("forecast_intel", MarketIntel)


# Intel is shared with everyone, except intel marked NDA, which only InfraDev NDA may see (BR-42).
def _visible(i: MarketIntel, viewer: Viewer) -> bool:
    return (not i.nda) or viewer.sees_nda


# NDA intel can only be changed by InfraDev NDA. Otherwise Forecasting and InfraDev may edit any,
# and anyone else only what they created.
def _can_edit(i: MarketIntel, viewer: Viewer) -> bool:
    if i.nda and not viewer.sees_nda:
        return False
    return viewer.sees_all or (bool(viewer.user) and i.created_by == viewer.user)


# Ids look like INT-2027-0004: the year, then a counter that carries on from the highest one used
# this year. It is the highest number in use plus one, not a count of rows, so a gap left by a
# deleted record is not filled again.
def _next_id(items: list[MarketIntel]) -> str:
    prefix = f"INT-{date.today().year}-"
    used = [int(i.id[len(prefix):]) for i in items if i.id.startswith(prefix) and i.id[len(prefix):].isdigit()]
    return f"{prefix}{(max(used) + 1 if used else 1):04d}"


# Body for creating or editing intel. `type` must be one of the lead types whose kind is intel
# or both. effective_date is when the thing is expected to happen. impact is what it means for
# us (see lead.INTEL_IMPACT_CODES).
class IntelIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    type: str
    summary: Optional[str] = None
    evidence: str = "third_party"
    evidence_source: Optional[str] = None
    heard_on: Optional[str] = None
    effective_date: Optional[str] = None
    date_basis: Optional[str] = None
    impact: str = "neutral"
    competitors: list[str] = []
    customers: list[str] = []
    places: list[ForecastEndpoint] = []
    system_ids: list[str] = []
    status: Literal["open", "actioned", "expired"] = "open"
    nda: bool = False


# Checks an intel body and returns the dict to store. Unlike a deal, intel is refused when the
# fields its type asks for are missing (a customer, competitors, a place or cable system, BR-42).
# The order is: type, evidence, impact, date basis, dates, required fields, target sites, and
# last the NDA flag. The family is not typed, it is taken from the type.
def _validate(body: IntelIn, viewer: Viewer) -> dict:
    t = lead.type_of(body.type)
    if t is None or t.kind not in ("intel", "both"):
        raise HTTPException(status_code=422, detail="Choose an intel type (competitor, market or weak signal).")
    if body.evidence not in lead.EVIDENCE_CODES:
        raise HTTPException(status_code=422, detail="Evidence must be one of: " + ", ".join(lead.EVIDENCE_CODES))
    if body.impact not in lead.INTEL_IMPACT_CODES:
        raise HTTPException(status_code=422, detail="Impact must be one of: " + ", ".join(lead.INTEL_IMPACT_CODES))
    if body.date_basis and body.date_basis not in lead.DATE_BASIS_CODES:
        raise HTTPException(status_code=422, detail="Unknown date basis.")
    for key in ("heard_on", "effective_date"):
        v = (getattr(body, key) or "").strip()
        if v:
            try:
                date.fromisoformat(v)
            except ValueError:
                raise HTTPException(status_code=422, detail=f"{key.replace('_', ' ')} must be a date like 2027-03-14.") from None
    missing = []
    comps = [c.strip() for c in body.competitors if c.strip()]
    custs = [c.strip() for c in body.customers if c.strip()]
    if "competitors" in t.requires and not comps:
        missing.append("competitor(s)")
    if "customer" in t.requires and not custs:
        missing.append("customer")
    if "route_or_site" in t.requires and not (body.places or body.system_ids):
        missing.append("a place, route or cable system")
    if missing:
        raise HTTPException(status_code=422, detail=f"'{t.label}' needs: " + ", ".join(missing) + ".")
    sites = {s.id for s in load_target_sites() if not s.deleted}
    for ep in body.places:
        if ep.level == "target_site" and ep.target_site_id not in sites:
            raise HTTPException(status_code=422, detail=f"Unknown Target Site '{ep.target_site_id}'.")
    if body.nda and not viewer.sees_nda:
        raise HTTPException(status_code=403, detail="Only InfraDev NDA can mark intel as NDA.")
    data = body.model_dump()
    data.update(family=lead.FAMILY_OF[body.type], competitors=comps, customers=custs,
                heard_on=(body.heard_on or "").strip() or None, effective_date=(body.effective_date or "").strip() or None)
    return data


# Searchable intel list. The text search needs every word to appear somewhere in the title,
# summary, names or source (any order). The other filters narrow further. Newest change first,
# and `families` counts the matches per family so the screen can show tabs with numbers.
@router.get("/intel")
def list_intel(request: Request, q: str = Query("", max_length=200), family: list[str] = Query([]), type: list[str] = Query([]),
               impact: list[str] = Query([]), status: list[str] = Query([]), competitor: str = "", customer: str = "",
               offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200)):
    viewer = viewer_from_request(request)
    needle = q.strip().lower()
    rows = []
    for i in _intel():
        if not _visible(i, viewer):
            continue
        hay = " ".join([i.title, i.summary or "", *i.competitors, *i.customers, i.evidence_source or ""]).lower()
        if needle and not all(w in hay for w in needle.split()):
            continue
        if family and i.family not in family or type and i.type not in type or impact and i.impact not in impact:
            continue
        if status and i.status not in status:
            continue
        if competitor and competitor.lower() not in " ".join(i.competitors).lower():
            continue
        if customer and customer.lower() not in " ".join(i.customers).lower():
            continue
        rows.append(i)
    rows.sort(key=lambda i: i.updated_at or i.created_at or "", reverse=True)
    counts: dict[str, int] = {}
    for i in rows:
        counts[i.family] = counts.get(i.family, 0) + 1
    return {"total": len(rows), "offset": offset, "limit": limit, "families": counts,
            "items": [{**i.model_dump(), "can_edit": _can_edit(i, viewer)} for i in rows[offset:offset + limit]]}


# Shown beside a deal. An intel item is a hit for each way it matches (same customer, city,
# Target Site, cable system). Hits are ordered by how many ways match, then by how strong the
# evidence is, then by how recent (BR-42).
@router.get("/intel/related")
def related_intel(request: Request, customer: str = "", cities: str = "", sites: str = "", systems: str = "", limit: int = Query(8, ge=1, le=30)):
    """Open intel that touches a customer, places or systems — shown beside a deal."""
    viewer = viewer_from_request(request)
    cust = customer.strip().lower()
    city_set = {c.strip().lower() for c in cities.split(",") if c.strip()}
    site_set = {s.strip() for s in sites.split(",") if s.strip()}
    sys_set = {s.strip() for s in systems.split(",") if s.strip()}
    rank = {e["code"]: e["rank"] for e in lead.EVIDENCE}
    hits = []
    for i in _intel():
        if i.status != "open" or not _visible(i, viewer):
            continue
        why = []
        if cust and any(cust == c.lower() for c in i.customers):
            why.append("same customer")
        if city_set and any(ep.level == "city" and (ep.city or "").lower() in city_set for ep in i.places):
            why.append("same city")
        if site_set and any(ep.target_site_id in site_set for ep in i.places):
            why.append("same Target Site")
        if sys_set and sys_set & set(i.system_ids):
            why.append("same cable system")
        if why:
            hits.append((len(why), rank.get(i.evidence, 0), i.updated_at or "", i, why))
    hits.sort(key=lambda h: (h[0], h[1], h[2]), reverse=True)
    return [{**h[3].model_dump(), "why": h[4], "can_edit": _can_edit(h[3], viewer)} for h in hits[:limit]]


# heard_on defaults to today, the same as for a deal.
@router.post("/intel", status_code=201)
def create_intel(body: IntelIn, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    data = _validate(body, viewer)
    items = _intel()
    now = _now()
    rec = MarketIntel(id=_next_id(items), created_by=viewer.user, created_at=now, updated_at=now,
                      **{**data, "heard_on": data["heard_on"] or now[:10]})
    upsert_forecast_doc("forecast_intel", rec)
    _audit(viewer, "intel", rec.id, [("created", None, rec.title)])
    return {**rec.model_dump(), "can_edit": True}


# 404 both when the intel does not exist and when it is NDA and you may not see it, so its
# existence is not given away.
def _get(intel_id: str, viewer: Viewer) -> MarketIntel:
    rec = next((i for i in _intel() if i.id == intel_id), None)
    if rec is None or not _visible(rec, viewer):
        raise HTTPException(status_code=404, detail="Intel not found")
    return rec


@router.put("/intel/{intel_id}")
def update_intel(intel_id: str, body: IntelIn, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    old = _get(intel_id, viewer)
    if not _can_edit(old, viewer):
        raise HTTPException(status_code=403, detail="Only its creator or Forecasting Management can edit this intel.")
    data = _validate(body, viewer)
    rec = old.model_copy(update={**data, "updated_at": _now()})
    upsert_forecast_doc("forecast_intel", rec)
    _audit(viewer, "intel", rec.id, [(f, getattr(old, f), getattr(rec, f)) for f in ("status", "impact", "evidence")])
    return {**rec.model_dump(), "can_edit": True}


@router.delete("/intel/{intel_id}", status_code=204)
def delete_intel(intel_id: str, request: Request):
    viewer = viewer_from_request(request)
    require_identity(viewer)
    old = _get(intel_id, viewer)
    if not _can_edit(old, viewer):
        raise HTTPException(status_code=403, detail="Only its creator or Forecasting Management can delete this intel.")
    delete_forecast_doc("forecast_intel", intel_id)
    _audit(viewer, "intel", intel_id, [("deleted", False, True)])


# The few things a person fills in when turning intel into a signal. Everything else comes
# from the intel.
class SpawnIn(BaseModel):
    name: str = Field(min_length=1)
    lead_type: str
    customer: Optional[str] = None
    decision_date: Optional[str] = None
    date_basis: Optional[str] = None
    crm_probability: Optional[float] = Field(default=None, ge=0, le=1)
    notes: Optional[str] = None


@router.post("/intel/{intel_id}/spawn", status_code=201)
def spawn_signal(intel_id: str, body: SpawnIn, request: Request):
    """Raise a demand signal from a piece of intel: it inherits the evidence and
    source, links back to the intel, and marks the intel actioned."""
    viewer = viewer_from_request(request)
    require_identity(viewer)
    intel = _get(intel_id, viewer)
    t = lead.type_of(body.lead_type)
    if t is None or t.kind not in ("demand", "both"):
        raise HTTPException(status_code=422, detail="Choose a demand lead type for the new signal.")
    # Step 1: create the signal by calling create_opportunity directly, so it gets the same checks
    # and defaults as one typed by hand (identity, NDA rule, watchlist default, new PRE-id). From the
    # intel it takes the evidence, source, heard-on date, competitors and NDA flag. The customer and
    # notes are used from the intel if the person left them blank.
    created = create_opportunity(OpportunityCreate(
        name=body.name, customer=body.customer or (intel.customers[0] if intel.customers else None),
        crm_probability=body.crm_probability, notes=body.notes or intel.summary, nda=intel.nda,
        lead_type=body.lead_type, evidence=intel.evidence,
        evidence_source=intel.evidence_source or f"{intel.id} {intel.title}", heard_on=intel.heard_on,
        date_basis=body.date_basis, decision_date=body.decision_date, competitors=intel.competitors), request)
    # Step 2: link it back. OpportunityCreate has no source_intel_id field, so we set it afterwards
    # by loading the new deal and saving it again.
    proj = _find(created["id"], viewer).model_copy(update={"source_intel_id": intel.id})
    upsert_project(proj)
    # Step 3: the intel remembers what it spawned and becomes "actioned".
    upsert_forecast_doc("forecast_intel", intel.model_copy(update={
        "spawned_ids": [*intel.spawned_ids, proj.id], "status": "actioned", "updated_at": _now()}))
    _audit(viewer, "intel", intel.id, [("spawned", None, proj.pre_opportunity_id)])
    return _out(proj, viewer)
