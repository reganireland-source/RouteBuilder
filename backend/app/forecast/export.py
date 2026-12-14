# ─────────────────────────────────────────────────────────────────────────────
# forecast/export.py — the Master Export workbook (spec §28.19).
#
# One file that answers "show me everything": SUMMARY tabs that aggregate demand
# at several levels (country, country pair, city pair, cable system, cable
# segment, PoP, customer) and RAW tabs that carry every deal, solution, circuit
# option and demand line, so anything the summaries say can be re-cut in a pivot.
#
# Built from the SAME engine as the screens (demand.services / records /
# aggregate), so a tab's totals equal what the Analytics page shows for the
# same settings. Pure functions: the API supplies the viewer, the data and the
# filters; this module turns them into sheets and writes XLSX or CSV (zipped,
# one file per tab).
#
# Who sees what (spec §3, BR-09) — the same rules as the app:
#   summaries  totals include every deal, NDA quantities included; the Customer
#              tab (naming accounts) is for Forecasting and InfraDev NDA only.
#   raw tabs   a deal the viewer may not see at all is left out (a seller sees
#              only their own); an NDA deal the viewer may not see in full
#              appears as quantities only — no name, customer, end points or route.
#
# Cells that start with = + - @ are written as text, so a deal called
# "=HYPERLINK(…)" in the CRM cannot run as a formula in Excel.
# Where it sits: api/forecast_export.py builds an Inputs object, calls build_master(), then
# to_xlsx() or to_csv_zip(). Nothing else uses this file.
# The one idea: every tab is a Sheet made of Blocks (a title, a note, column names and plain
# Python rows). All the "what goes in this tab" code builds those objects. Only the two writers at
# the bottom know about Excel or CSV. That keeps the content easy to test without opening a
# spreadsheet.
# Most summaries carry two bases: RouteWise (circuits counted once, what we sell) and SegmentWise
# (every cable segment the circuit uses, what we build).
# ─────────────────────────────────────────────────────────────────────────────
import csv
import io
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, Iterable, Optional

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from ..models import ForecastSettings, Project
from . import demand, logic, places, redaction, search
from .access import Viewer
from .local_loops import is_fuzzy
from .places import country_name

# Screen names for the internal codes. These are the words people see in column headings, so a
# change here changes the file.
BAND_LABEL = {"firm": "Firm", "likely": "Likely", "speculative": "Speculative", "won": "Won", "watchlist": "Watchlist"}
REASON_LABEL = {
    "serviceable": "Serviceable", "unrouted": "No route yet", "no_presence": "No presence (Target Site)",
    "not_on_system": "Not on our system (Prospective Cable)",
}
LEVEL_LABEL = {"verified": "Verified", "auto_high": "Auto · high confidence", "auto_low": "Auto · low confidence", "unenriched": "Unenriched"}


# ── Sheet model ──────────────────────────────────────────────────────────────

@dataclass
# One table on a tab. Most tabs hold a single block. The Overview and Read me tabs stack several,
# each with its own title. note is a short explanation shown above the column names.
class Block:
    columns: list[str]
    rows: list[list]
    title: Optional[str] = None
    note: Optional[str] = None


@dataclass
# One tab. kind is used for the tab colour and by the Read me (the guide tab is left out of its
# own row counts). Excel will not accept a tab name longer than 31 characters or with the
# characters listed beside the name field, so keep new names short.
class Sheet:
    name: str                # ≤ 31 characters, no : \ / ? * [ ]
    kind: str                # guide | summary | raw | reference
    blocks: list[Block]
    freeze_cols: int = 0     # columns kept in view when scrolling right


@dataclass
# Everything the builders need, handed over by the API layer. The API decides who is asking and
# which deals the filters keep. This module only turns that into sheets. svcs is the list of
# counted demand lines (demand.Service), the same thing the Analytics page works from.
class Inputs:
    viewer: Viewer
    projects: list[Project]
    net: demand.Network
    settings: ForecastSettings
    svcs: list[demand.Service]                     # counted demand lines, after the export's filters
    quarters: list[str]
    bands: list[str]                               # confidence bands shown as columns
    attr_of: Callable                              # (kind, project) → (key, label) for customer grouping
    include_won: bool = False
    include_watchlist: bool = False
    allowed_ids: Optional[set] = None              # deals the filters keep; None = all
    filters_text: str = ""
    stale_days: int = 45
    show_asv: bool = False                         # add the ASV columns: only when this viewer may see ASV (set by the API, see below)
    cloak: Optional[redaction.Cloak] = None        # replaces the ids of NDA cables / landings in the routes of deals the viewer sees in full
    generated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"))


# ── Small helpers ────────────────────────────────────────────────────────────

# The ASV columns, next to RouteWise capacity wherever it is written: heading, then the demand metric that feeds it (prices.py,
# BR-96). They are added only when Inputs.show_asv is on, and never to SegmentWise. With it off the workbook has no trace of ASV.
ASV_COLS = [("Forecast circuit ASV (USD/yr)", "asv"), ("Forecast circuit ASV estimated (USD/yr)", "asv_est"), ("Forecast circuit ASV thin (USD/yr)", "asv_thin"), ("Not priced (Gbps)", "unpriced_gbps")]


def _asv_heads(i: "Inputs") -> list[str]:
    return [h for h, _ in ASV_COLS] if i.show_asv else []


# The four ASV figures of a group at the end of the window, over the bands the export shows. Empty when ASV is off.
def _asv_totals(g: Optional[dict], i: "Inputs") -> list:
    if not i.show_asv:
        return []
    return [_n(_total(g, m, i.bands)) if g else 0.0 for _, m in ASV_COLS]


# Round floats to 3 places. Anything that is not a float (ints, text, None) passes through
# untouched.
def _n(x, places: int = 3):
    return round(x, places) if isinstance(x, float) else x


def _yn(b) -> str:
    return "Yes" if b else "No"


# Stored probabilities are 0 to 1. The file shows percent, one decimal.
def _pct(p) -> Optional[float]:
    return None if p is None else round(p * 100, 1)


_country_name = country_name


def _end_cols(end: Optional[demand.End]) -> list:
    return [end.label, end.city, _country_name(end.country)] if end else ["", "", ""]


def _enum(v) -> str:
    return str(getattr(v, "value", v)) if v is not None else ""


def _chain(ids: Iterable[str]) -> str:
    return " | ".join(ids)


# For a viewer without InfraDev NDA, swaps the ids of NDA cables and landings inside a route for
# opaque ones (redaction.Cloak). Viewers who may see everything get the route back unchanged.
def _cloaked(i: "Inputs", snapshot: Optional[dict]) -> Optional[dict]:
    return i.cloak.snapshot(snapshot) if i.cloak is not None else snapshot


def _snap_segments(snapshot: Optional[dict]) -> list[str]:
    return [s.get("segment_id") for s in (snapshot or {}).get("segments") or [] if s.get("segment_id")]


def _snap_nodes(snapshot: Optional[dict]) -> list[str]:
    return list((snapshot or {}).get("nodes") or [])


# True for an NDA deal this viewer may only see as quantities (BR-09). Not the same as _visible
# below: a hidden deal can still be listed, just with its detail left blank.
def _hidden(p: Project, viewer: Viewer) -> bool:
    return bool(p.nda and not viewer.sees_nda)


def _visible(p: Project, i: Inputs) -> bool:
    """In the raw tabs at all — the viewer may see the deal (maybe redacted) and the export's filters keep it."""
    return logic.can_view(p, i.viewer) and (i.allowed_ids is None or p.id in i.allowed_ids)


# Turns a list of segment ids into the cable systems they belong to, in order, with a repeat
# collapsed into one name. Five segments of the same cable in a row read as one system.
def _systems_chain(segment_ids: list[str], net: demand.Network) -> str:
    names: list[str] = []
    for sid in segment_ids:
        seg = net.segments.get(sid)
        sy = net.systems.get(seg.system_id) if seg else None
        name = sy.name if sy else (seg.system_id if seg else "")
        if name and (not names or names[-1] != name):
            names.append(name)
    return " → ".join(names)


# ── Summary tabs ─────────────────────────────────────────────────────────────

# Demand at the end of the window: the last quarter of the running total, added up over the bands
# the export shows.
def _total(g: dict, metric: str, bands: list[str]) -> float:
    return sum(g["cumulative"][metric][b][-1] for b in bands)


def _sw(g: dict, kind: Optional[str], metric: str) -> float:
    """A group's SegmentWise at the end of the window: all of it, or just its wet / terrestrial part."""
    kinds = demand.SEG_KINDS if kind is None else (kind,)
    return sum(g["segment_split"][k][metric] for k in kinds)


def _summary(name: str, groups: dict, i: Inputs, lead: list[str], lead_fn: Callable[[dict], list], note: str, *,
             after: Optional[tuple[list[str], Callable[[dict], list]]] = None, freeze: int = 2, segmentwise: bool = True) -> Sheet:
    """One aggregation level: a row per group, most demand first. The two bases are always side by side — RouteWise (the
    end-to-end circuit, what we sell) and SegmentWise (every segment it uses, what we build and plan; wet and terrestrial
    shown apart). Band columns and totals are the cumulative demand at the end of the window; the quarter columns are the
    running total at the end of each quarter."""
    bands, qs = i.bands, i.quarters
    # Step 1: rank the groups, biggest first. We sort on capacity-equivalent demand (Gbps eq) and
    # break ties on fibre pairs.
    ranked = sorted(groups.values(), key=lambda g: (_total(g, "eq_gbps", bands), _total(g, "fp", bands)), reverse=True)
    # Step 2: work out the column list. The band columns, the totals and the per-quarter running
    # totals are always RouteWise. The SegmentWise columns are left out for the PoP tab, because a
    # PoP has no segments of its own.
    seg_cols = ["SegmentWise total (Gbps eq)", "SegmentWise wet (Gbps eq)", "SegmentWise terrestrial (Gbps eq)", "SegmentWise total (FP eq)"] if segmentwise else []
    cols = [*lead, "Deals", *[f"{BAND_LABEL[b]} · RouteWise (Gbps eq)" for b in bands], "RouteWise total (Gbps eq)", "RouteWise lit (Gbps)",
            "RouteWise fibre & spectrum (FP)", "RouteWise total (FP eq)", *_asv_heads(i), *seg_cols, *(after[0] if after else []),
            *[f"RouteWise cum. {q}" for q in qs], *([f"SegmentWise cum. {q}" for q in qs] if segmentwise else [])]
    # Step 3: one row per group. The quarter columns are the running total at the end of each
    # quarter (including demand that started before the window), added up over the bands.
    rows = []
    for g in ranked:
        seg_vals = [_n(_sw(g, None, "sw_eq_gbps")), _n(_sw(g, "wet", "sw_eq_gbps")), _n(_sw(g, "terrestrial", "sw_eq_gbps")),
                    _n(_sw(g, None, "sw_eq_fp"))] if segmentwise else []
        rows.append([
            *lead_fn(g), g["deals"], *[_n(g["cumulative"]["eq_gbps"][b][-1]) for b in bands],
            _n(_total(g, "eq_gbps", bands)), _n(_total(g, "gbps", bands)), _n(_total(g, "fp", bands)), _n(_total(g, "eq_fp", bands)),
            *_asv_totals(g, i), *seg_vals, *(after[1](g) if after else []),
            *[_n(sum(g["cumulative"]["eq_gbps"][b][k] for b in bands)) for k in range(len(qs))],
            *([_n(sum(g["cumulative"]["sw_eq_gbps"][b][k] for b in bands)) for k in range(len(qs))] if segmentwise else []),
        ])
    return Sheet(name, "summary", [Block(cols, rows, note=note)], freeze_cols=freeze)


# The country tab counts a service once for each country its ends are in. So a Singapore to Tokyo
# circuit shows up under both SG and JP, and a circuit inside one country counts once. Unknown or
# "?" countries are skipped.
def _country_records(svcs: list[demand.Service], net: demand.Network) -> list[demand.Record]:
    out = []
    for s in svcs:
        seen = []
        for e in (s.a, s.z):
            code = (e.country if e else "") or ""
            code = code.strip().upper() if len(code.strip()) == 2 else code.strip()
            if code and code != "?" and code not in seen:
                seen.append(code)
                out.append(demand.service_record(s, net, code, _country_name(code) or code))
    return out


def _pop_nodes(s: demand.Service) -> tuple[list[str], list[str]]:
    """(every PoP the service's paths touch, the PoPs it terminates at). A routed service terminates where its primary
    route starts and ends; an unrouted one at its end points that are PoPs."""
    circ = next((c for c in s.opp.circuits if c.circuit_id == s.option_id), None)
    primary = _snap_nodes(circ.route_snapshot) if circ else []
    protect = _snap_nodes(circ.protect_route_snapshot) if circ and s.sol.protected else []
    if primary:
        touching = list(dict.fromkeys([*primary, *protect]))
        return touching, list(dict.fromkeys([primary[0], primary[-1]]))
    ends = [e.key[4:] for e in (s.a, s.z) if e is not None and e.key.startswith("pop:")]
    return list(dict.fromkeys(ends)), list(dict.fromkeys(ends))


# Two lists of records for the PoP tab. "touching" has a record for every PoP a service's routes
# pass or end at. "ending" has only the PoPs it terminates at. The tab shows both (Terminating and
# Transited) and the difference between them is the transit part.
def _pop_records(svcs: list[demand.Service], net: demand.Network) -> tuple[list[demand.Record], list[demand.Record]]:
    touching, ending = [], []
    for s in svcs:
        t, e = _pop_nodes(s)
        for nid in t:
            touching.append(demand.Record(nid, nid, s, s.design_t))
        for nid in e:
            ending.append(demand.Record(nid, nid, s, s.design_t))
    return touching, ending


# The Overview tab: the headline numbers, the quarter-by-quarter tables, the "can we serve it
# today" split and the enrichment coverage. Everything is added up from by_reason, so each service
# lands in exactly one group and the groups add up to the grand total.
def _overview(i: Inputs, net: demand.Network, projects: list[Project]) -> Sheet:
    qs, bands = i.quarters, i.bands
    # Grouping by serviceability (serviceable / no route yet / no presence / not on our system)
    # means a service sits in exactly one group. That makes the sum over groups the true total.
    by_reason = demand.aggregate(demand.records(i.svcs, "reason", net), qs)
    head_cols = ["Measure", *[BAND_LABEL[b] for b in bands], "Total"]

    # One headline row: a value per band and a total. Added over every serviceability group.
    def head(label: str, metric: str) -> list:
        vals = [sum(g["cumulative"][metric][b][-1] for g in by_reason.values()) for b in bands]
        return [label, *[_n(v) for v in vals], _n(sum(vals))]

    def head_split(label: str, kind: Optional[str], metric: str) -> list:
        vals = [sum(g["cumulative"][metric][b][-1] for g in by_reason.values()) for b in bands]
        if kind is not None:       # wet / terrestrial are known for the window as a whole, not per band
            return [label, *["" for _ in bands], _n(sum(_sw(g, kind, metric) for g in by_reason.values()))]
        return [label, *[_n(v) for v in vals], _n(sum(vals))]

    # The headline block. Note the RouteWise versus SegmentWise rows: the same demand counted two
    # ways, not two different pieces of demand. They must not be added together.
    headline = Block(head_cols, [
        head("RouteWise · lit capacity (Gbps)", "gbps"), head("RouteWise · dark fibre & spectrum (FP)", "fp"),
        head("RouteWise · everything as capacity (Gbps eq)", "eq_gbps"), head("RouteWise · everything as fibre pairs (FP eq)", "eq_fp"),
        head_split("SegmentWise · everything as capacity (Gbps eq)", None, "sw_eq_gbps"),
        head_split("   of which wet segments (Gbps eq)", "wet", "sw_eq_gbps"),
        head_split("   of which terrestrial segments (Gbps eq)", "terrestrial", "sw_eq_gbps"),
        head_split("SegmentWise · everything as fibre pairs (FP eq)", None, "sw_eq_fp"),
        # ASV rows go last, after the capacity rows they sit next to, and only for a viewer who may see them.
        *([head("RouteWise · " + h, m) for h, m in ASV_COLS] if i.show_asv else []),
    ], title=f"Demand at the end of the window ({qs[-1]})", note="Weighted by probability. Counts verified and auto high-confidence solutions only. "
       "RouteWise = the capacity of the end-to-end circuits (what we sell). SegmentWise = the capacity of every segment those circuits use, summed (what we build and plan): "
       "a 100G circuit over 2 wet and 2 terrestrial hops is 100G RouteWise and 400G SegmentWise (200G wet + 200G terrestrial). Demand with no route yet has RouteWise only.")

    # One quarter row. mode is "cumulative" (running total at the end of that quarter) or "new"
    # (demand whose need-by quarter is that quarter).
    def qrow(k: int, mode: str, metric: str = "eq_gbps") -> list:
        vals = [sum(g[mode][metric][b][k] for g in by_reason.values()) for b in bands]
        return [qs[k], *[_n(v) for v in vals], _n(sum(vals))]

    qcols = ["Quarter", *[BAND_LABEL[b] for b in bands], "Total"]
    cumulative = Block(qcols, [qrow(k, "cumulative") for k in range(len(qs))],
                       title="RouteWise · cumulative demand by quarter (Gbps eq)", note="Running total at the end of each quarter, including demand that started before the window.")
    cumulative_sw = Block(qcols, [qrow(k, "cumulative", "sw_eq_gbps") for k in range(len(qs))],
                          title="SegmentWise · cumulative demand by quarter (Gbps eq)", note="The same demand counted on every segment it uses — the build and planning view.")
    new = Block(qcols, [qrow(k, "new") for k in range(len(qs))],
                title="RouteWise · new demand by quarter (Gbps eq)", note="Demand whose need-by quarter is that quarter.")
    new_sw = Block(qcols, [qrow(k, "new", "sw_eq_gbps") for k in range(len(qs))],
                   title="SegmentWise · new demand by quarter (Gbps eq)", note="The same new demand counted on every segment it uses.")

    # ASV by quarter, only when it is shown: the running total at the end of each quarter, like the capacity block above.
    asv_cumulative = Block(qcols, [qrow(k, "cumulative", "asv") for k in range(len(qs))], title="RouteWise · cumulative forecast circuit ASV by quarter (USD/yr)",
                           note="Annual Sales Value of the demand counted so far, at the end of each quarter. A rough view, not a quote.") if i.show_asv else None

    # Serviceability table. Every reason gets a row even when it is empty, so the table has the
    # same shape each time.
    reason_rows = []
    for key in demand.REASONS:
        g = by_reason.get(key)
        reason_rows.append([REASON_LABEL[key], g["deals"] if g else 0, _n(_total(g, "eq_gbps", bands)) if g else 0.0, _n(_total(g, "eq_fp", bands)) if g else 0.0,
                            *_asv_totals(g, i), _n(_sw(g, None, "sw_eq_gbps")) if g else 0.0])
    reasons = Block(["Serviceability", "Deals", "RouteWise total (Gbps eq)", "RouteWise total (FP eq)", *_asv_heads(i), "SegmentWise total (Gbps eq)"], reason_rows, title="Can we serve it today?",
                    note="Per service: Target Site end → no presence; path over a Prospective Cable → not on our system; no route yet → no route yet.")

    # Coverage (BR-18): how many deals sit at each enrichment level and how much demand is waiting
    # on verification. Only verified and auto high-confidence levels count in the demand numbers,
    # and this table is how a reader sees the rest.
    cov = demand.coverage(projects, include_won=i.include_won)
    coverage = Block(["Enrichment level", "Deals", "RouteWise weighted (Gbps)", "RouteWise weighted (FP)", "Counted in demand?"], [
        [LEVEL_LABEL[k], v["deals"], _n(v["gbps"]), _n(v["fp"]), _yn(k in ("verified", "auto_high"))] for k, v in cov["levels"].items()
    ], title="How much of the pipeline is counted", note="Deals in the forecast, by how far enrichment has got. The aim is 100% verified.")
    return Sheet("Overview", "summary", [headline, cumulative, *([asv_cumulative] if asv_cumulative else []), cumulative_sw, new, new_sw, reasons, coverage])


# ── Raw tabs ─────────────────────────────────────────────────────────────────

# Column order of the Deals tab. _deals builds a dict keyed by these names and reads it back with
# v.get(c, ""), so a column that is not filled in (for a hidden NDA deal, say) is simply blank.
DEAL_COLS = [
    "Deal ID", "Code", "Name", "Source", "Status", "In forecast", "Counted level", "Routing", "NDA", "Customer", "Segment (CRM)",
    "Vertical", "Seller", "Solution architect", "Stage", "Commit status", "Close quarter", "CRM probability %", "Override %",
    "Probability used %", "RouteWise weighted (Gbps)", "RouteWise weighted (FP)", "Solutions", "Circuit options", "Service types", "Commercial", "Protected",
    "Linked group", "Lead family", "Lead type", "Evidence", "Decision date", "Need-by date", "Heard on", "Date basis", "Competitors",
    "Watchlist", "Stale", "Created", "Updated", "Notes",
]


# The Deals tab: one row per deal this viewer may see, every status, counted or not. It reuses
# search.build_row, the same row the Deals page shows, so the numbers match the screen.
# Quantities (weighted demand, level, close quarter) are filled for every row. Names, customer,
# people, notes and lead detail are only filled when the viewer may see the deal in full.
def _deals(i: Inputs) -> Sheet:
    rows = []
    for p in sorted(i.projects, key=lambda x: (x.name or "").lower()):
        if not _visible(p, i):
            continue
        r = search.build_row(p, i.viewer, i.stale_days)
        d = search._derive(p)
        v = {
            "Deal ID": r["id"], "Source": "CRM" if p.source == "crm" else "Pre-opportunity", "Status": p.status, "In forecast": _yn(p.in_forecast),
            "Counted level": LEVEL_LABEL.get(r["enrichment_status"], ""), "Routing": r["routing_status"], "NDA": _yn(p.nda),
            "Close quarter": p.close_quarter or "", "Probability used %": _pct(r["probability"]), "RouteWise weighted (Gbps)": _n(r["weighted_gbps"]),
            "RouteWise weighted (FP)": _n(r["weighted_fp"]), "Solutions": r["solution_count"], "Circuit options": d["options"],
            "Service types": ", ".join(r["service_types"]), "Commercial": " + ".join(c.upper() if c == "iru" else c.title() for c in r["commercials"]), "Protected": _yn(r["protected"]), "Watchlist": _yn(r["watchlist"]),
            "Stale": _yn(r["stale"]), "Updated": r["updated_at"] or "",
        }
        if r["redacted"]:       # an NDA deal this viewer may not see in full: quantities only
            v["Name"] = "NDA deal"
        else:
            v.update({
                "Code": r.get("code") or "", "Name": p.name, "Customer": p.customer or "", "Segment (CRM)": p.segment or "",
                "Vertical": p.vertical or "", "Seller": p.owner or "", "Solution architect": p.solution_architect or "",
                "Stage": p.crm_stage or "", "Commit status": p.crm_commit_status or "", "CRM probability %": _pct(p.crm_probability),
                "Override %": _pct(p.probability_override), "Linked group": _yn(r.get("linked")), "Lead family": p.lead_family or "",
                "Lead type": p.lead_type or "", "Evidence": p.evidence or "", "Decision date": p.decision_date or "",
                "Need-by date": p.need_by_date or "", "Heard on": p.heard_on or "", "Date basis": p.date_basis or "",
                "Competitors": ", ".join(p.competitors), "Created": p.created_at or "", "Notes": p.notes or "",
            })
        rows.append([v.get(c, "") for c in DEAL_COLS])
    return Sheet("Deals", "raw", [Block(DEAL_COLS, rows, note="One row per deal you may see — every status, counted or not. An NDA deal you may not see in full shows quantities only.")], freeze_cols=3)


# Why a solution is in the Solutions tab but not in any demand number. The checks run in the order
# the demand engine drops things, so the first one that applies is the real reason.
def _not_counted_reason(p: Project, sol, i: Inputs) -> str:
    if not p.in_forecast:
        return "Deal not in the forecast (watchlist or not yet added)"
    if p.status not in ("open", "won"):
        return f"Deal is {p.status}"
    if p.status == "won" and not i.include_won:
        return "Won deals not included in this export"
    if sol.enrichment not in logic.COUNTED_ENRICHMENT:
        return "Low-confidence reading — not counted until an architect verifies it"
    return "Outside this export's filters"


def routing_text(r, net: demand.Network) -> str:
    """A solution's routing constraints in words: "via GUM1 Guam; avoid Hong Kong (12 PoPs); avoid Russia; wet diversity"."""
    if r is None:
        return ""
    parts: list[str] = []

    def nodes(ids: list[str], verb: str):
        by_city: dict[str, list[str]] = {}
        for nid in ids:
            n = net.nodes.get(nid)
            by_city.setdefault((n.city if n and n.city else nid) if verb == "avoid" else nid, []).append(nid)
        for key, group in by_city.items():
            n = net.nodes.get(group[0])
            if verb == "avoid" and len(group) > 1:
                parts.append(f"avoid {key} ({len(group)} PoPs)")
            else:
                parts.append(f"{verb} {places.node_label(group[0], n.name) if n else group[0]}")

    nodes(r.must_include_nodes, "via")
    nodes(r.must_avoid_nodes, "avoid")
    for verb, ids in (("via", r.must_include_systems), ("avoid", r.must_avoid_systems)):
        parts += [f"{verb} {net.systems[i].name if i in net.systems else i}" for i in ids]
    for verb, ids in (("via", r.must_include_segments), ("avoid", r.must_avoid_segments)):
        parts += [f"{verb} segment {i}" for i in ids]
    for verb, ids in (("via", r.must_include_countries), ("avoid", r.must_avoid_countries)):
        parts += [f"{verb} {_country_name(i)}" for i in ids]
    if r.diversity and r.diversity.value != "none":
        parts.append(r.diversity.value.replace("_", " ") + " diversity")
    if r.max_wet_hops:
        parts.append(f"max {r.max_wet_hops} wet hops")
    if r.max_terrestrial_hops:
        parts.append(f"max {r.max_terrestrial_hops} terrestrial hops")
    if r.optimise_for:
        parts.append(f"optimise for {r.optimise_for}")
    if r.service_date:
        parts.append(f"in service by {r.service_date}")
    if r.include_target_cables:
        parts.append("Prospective Cables allowed")
    return "; ".join(parts)


# Column order of the Solutions tab.
SOLUTION_COLS = [
    "Deal ID", "Deal", "Customer", "Solution ID", "Solution", "A end", "A city", "A country", "Z end", "Z city", "Z country",
    "Service type", "Bandwidth (Gbps)", "Spectrum fraction", "Quantity", "Protected", "Routing constraints", "Commercial", "RFS quarter", "Solution probability %",
    "Channel", "Channel partner", "Channel share %", "Target price", "Win price", "Price basis", "Enrichment", "Verified by", "Verified at",
    "Circuit options", "Counted", "Why not counted", "RouteWise weighted (Gbps)", "RouteWise weighted (FP)",
]


# The Solutions tab: one row per solution, including ones that are not counted yet (the "Why not
# counted" column says why). counted is the set of (deal, solution) pairs that produced at least
# one demand line under this export's filters.
# An NDA deal the viewer cannot see in full is left out of this tab completely. Everything in a
# solution row is detail (end points, price, routing), so there is nothing left that is
# quantities-only. Its quantities still appear in the Deals and Demand Lines tabs.
def _solutions(i: Inputs, counted: set) -> Sheet:
    rows = []
    for p in sorted(i.projects, key=lambda x: (x.name or "").lower()):
        if not _visible(p, i) or _hidden(p, i.viewer):
            continue
        # normalise + summary give the same per-solution weighted figures the deal screen shows.
        n = logic.normalise(p)
        summ = logic.summary(n)
        for s in n.solutions:
            fig = summ["solutions"][s.solution_id]
            ok = (p.id, s.solution_id) in counted
            rows.append([
                p.id, p.name, p.customer or "", s.solution_id, s.name, *_end_cols(demand.resolve_end(s.a_end, i.net)),
                *_end_cols(demand.resolve_end(s.z_end, i.net)), s.service_type, s.bandwidth_gbps, s.spectrum_fraction, s.quantity,
                _yn(s.protected), routing_text(i.cloak.routing(s.routing) if i.cloak is not None else s.routing, i.net), s.commercial, s.rfs_quarter or "", _pct(s.probability), s.channel, s.channel_partner or "",
                _pct(s.channel_share), s.target_price, s.win_price, s.price_basis, s.enrichment, s.verified_by or "", s.verified_at or "",
                len(logic.options_of(n, s.solution_id)), _yn(ok), "" if ok else _not_counted_reason(p, s, i),
                _n(fig["weighted_gbps"]), _n(fig["weighted_fp"]),
            ])
    return Sheet("Solutions", "raw", [Block(SOLUTION_COLS, rows, note="One row per solution — including ones not yet counted (see 'Why not counted').")], freeze_cols=5)


# Column order of the Circuit Options tab.
CIRCUIT_COLS = [
    "Deal ID", "Deal", "Solution ID", "Solution", "Circuit ID", "Label", "Share %", "RouteWise weighted (Gbps)", "RouteWise weighted (FP)", "Route km",
    "Latency ms", "Segments", "Segment count", "Protect segments", "Protect km", "Cable systems", "PoPs on route", "Uses a Prospective Cable", "Serviceability",
]


# The Circuit Options tab: one row per circuit option, with its routes as segment ids joined by
# "|". reasons maps (deal, circuit) to the serviceability the demand engine gave it. Hidden NDA
# deals are skipped, for the same reason as in the Solutions tab.
# Protect km is only filled when there is a protect route, so a blank means unprotected, not zero.
def _circuits(i: Inputs, reasons: dict) -> Sheet:
    rows = []
    for p in sorted(i.projects, key=lambda x: (x.name or "").lower()):
        if not _visible(p, i) or _hidden(p, i.viewer):
            continue
        n = logic.normalise(p)
        summ = logic.summary(n)
        for s in n.solutions:
            opts = summ["solutions"][s.solution_id]["options"]
            for c in logic.options_of(n, s.solution_id):
                fig = opts.get(c.circuit_id, {})
                snap, psnap = _cloaked(i, c.route_snapshot) or {}, _cloaked(i, c.protect_route_snapshot)
                primary, protect = _snap_segments(snap), _snap_segments(psnap)
                # Does any segment on either path belong to a Prospective Cable (ownership
                # "target", a planned cable we hold no rights on)?
                target = any(_enum(getattr(i.net.segments.get(sid), "ownership", None)) == "target" for sid in [*primary, *protect])
                rows.append([
                    p.id, p.name, s.solution_id, s.name, c.circuit_id, c.label or c.search_label or "", _pct(fig.get("share")),
                    _n(fig.get("weighted_gbps", 0.0)), _n(fig.get("weighted_fp", 0.0)), _n(snap.get("total_length_km")),
                    _n(snap.get("total_latency")), _chain(primary), len(primary), _chain(protect),
                    _n((psnap or {}).get("total_length_km")) if protect else None,
                    _systems_chain([*primary, *protect], i.net), _chain(_snap_nodes(snap)), _yn(target),
                    REASON_LABEL.get(reasons.get((p.id, c.circuit_id), ""), ""),
                ])
    return Sheet("Circuit Options", "raw", [Block(CIRCUIT_COLS, rows, note="One row per circuit option. 'Segments' lists the cable segments end to end, separated by |.")], freeze_cols=5)


# Column order of the Demand Lines tab.
LINE_COLS = [
    "Deal ID", "Deal", "Customer", "Solution ID", "Solution", "Circuit ID", "Quarter", "Band", "Serviceability",
    "A end", "A city", "A country", "Z end", "Z city", "Z country", "City pair", "Country pair",
    "Service type", "Size", "Commercial", "RouteWise weighted (Gbps)", "RouteWise weighted (FP)", "Design capacity per FP (T)", "RouteWise Gbps eq", "RouteWise FP eq",
    "Segments used", "Wet segments", "Terrestrial segments", "SegmentWise Gbps eq", "SegmentWise wet Gbps eq", "SegmentWise terrestrial Gbps eq", "SegmentWise FP eq",
    "Segments", "Protect segments", "Route km", "Cable systems", "Assumed local loops", "Assumed backhaul (no route)", "Auto-enriched (unverified)",
]


# The Demand Lines tab. This is the raw feed behind every summary: one row per demand line (a
# circuit option of a counted solution, or a solution with no route yet at city-pair level). That
# is what lets a reader re-cut the summaries in a pivot.
# For each line we compute the RouteWise figure (the circuit once) and the SegmentWise figure
# (every segment it uses), and how many of those segments are wet or terrestrial.
# A deal the viewer cannot see at all is skipped. An NDA deal they can only see as quantities
# keeps its numbers, but the id is opaque and the name, end points, route and size are left out.
def _lines(i: Inputs) -> Sheet:
    # The ASV columns sit right after RouteWise FP eq, before the SegmentWise ones.
    at = LINE_COLS.index("RouteWise FP eq") + 1
    cols = [*LINE_COLS[:at], *_asv_heads(i), *LINE_COLS[at:]]
    rows = []
    for s in i.svcs:
        p = s.opp
        if not logic.can_view(p, i.viewer):
            continue
        # A record for the whole service with no grouping key, so values() gives the RouteWise
        # numbers and split() the SegmentWise ones.
        whole = demand.service_record(s, i.net)
        eq, sp = whole.values(), whole.split()
        kinds = [demand._kind_of(i.net, sid) for sid in whole.segs]
        v = {
            "Quarter": s.quarter, "Band": BAND_LABEL[s.band], "Serviceability": REASON_LABEL[s.reason], "Service type": s.sol.service_type,
            "RouteWise weighted (Gbps)": _n(s.gbps), "RouteWise weighted (FP)": _n(s.fp), "Design capacity per FP (T)": s.design_t,
            "RouteWise Gbps eq": _n(eq["eq_gbps"]), "RouteWise FP eq": _n(eq["eq_fp"]), "Auto-enriched (unverified)": _yn(s.provisional),
            "Segments used": len(whole.segs), "Wet segments": kinds.count("wet"), "Terrestrial segments": kinds.count("terrestrial"),
            "SegmentWise Gbps eq": _n(eq["sw_eq_gbps"]), "SegmentWise wet Gbps eq": _n(sp["wet"]["sw_eq_gbps"]),
            "SegmentWise terrestrial Gbps eq": _n(sp["terrestrial"]["sw_eq_gbps"]), "SegmentWise FP eq": _n(eq["sw_eq_fp"]),
        }
        # ASV of this one line, from the same values() as the capacity. Not filled at all when ASV is off (the columns are not there).
        if i.show_asv:
            v.update({h: _n(eq[m]) for h, m in ASV_COLS})
        if _hidden(p, i.viewer):    # an NDA deal: quantities only — no name, end points, route or size
            v.update({"Deal ID": logic._opaque(p.id), "Deal": "NDA deal"})
        else:
            circ = next((c for c in p.circuits if c.circuit_id == s.option_id), None)
            primary = _snap_segments(_cloaked(i, circ.route_snapshot)) if circ else []
            protect = _snap_segments(_cloaked(i, circ.protect_route_snapshot)) if circ and s.sol.protected else []
            a_end, z_end = _end_cols(s.a), _end_cols(s.z)
            v.update({
                "Deal ID": p.id, "Deal": p.name, "Customer": p.customer or "", "Solution ID": s.solution_id, "Solution": s.sol.name,
                "Circuit ID": s.option_id or "", "A end": a_end[0], "A city": a_end[1], "A country": a_end[2],
                "Z end": z_end[0], "Z city": z_end[1], "Z country": z_end[2],
                "City pair": demand._pair(s.a.city if s.a else "?", s.z.city if s.z else "?")[1],
                "Country pair": demand._pair(s.a.country if s.a else "?", s.z.country if s.z else "?")[1],
                "Size": demand._quantity_text(s.sol), "Commercial": s.sol.commercial, "Segments": _chain(primary), "Protect segments": _chain(protect),
                "Route km": _n((circ.route_snapshot or {}).get("total_length_km")) if circ else None,
                "Cable systems": _systems_chain([*primary, *protect], i.net),
                "Assumed local loops": ", ".join(s.loops),
                # The legs assumed for a city-level end with no route (BR-97), as "Sydney → SYD2". Empty for a routed solution.
                "Assumed backhaul (no route)": ", ".join(demand.loop_label(sid).removeprefix("Fuzzy backhaul · ") for _, segs in s.paths for sid, _, _ in segs if is_fuzzy(sid)),
            })
        rows.append([v.get(c, "") for c in cols])
    return Sheet("Demand Lines", "raw", [Block(cols, rows, note="The raw feed behind every summary tab: one row per circuit option of each counted solution (a solution with no route yet is one row at city-pair level).")], freeze_cols=2)


# The two reference tabs, so a reader can join the ids in the raw tabs to names. net is the
# viewer's own view of the network, so NDA cables already carry opaque names here. Capacities are
# stored in Tbps and written in Gbps (x 1000), to match the rest of the file.
def _reference(i: Inputs) -> list[Sheet]:
    net = i.net
    segs = []
    for s in sorted(net.segments.values(), key=lambda x: x.id):
        sy = net.systems.get(s.system_id)
        cap = net.capacity.get(s.id)
        segs.append([s.id, s.name, s.system_id, sy.name if sy else "", s.start_node_id, s.end_node_id, _enum(s.type), _enum(s.ownership),
                     _n(s.length_km), net.design_t(s.id),
                     _n(cap.total_capacity_t * 1000) if cap else None, _n(cap.reserved_capacity_t * 1000) if cap else None,
                     _n(cap.available_capacity_t * 1000) if cap else None])
    pops = [[n.id, n.name, _enum(n.type), n.city or "", _country_name(n.country), n.country, n.lat, n.lng, n.owner or ""]
            for n in sorted(net.nodes.values(), key=lambda x: x.id)]
    return [
        Sheet("Ref Segments", "reference", [Block(["Segment ID", "Name", "System ID", "System", "A PoP", "Z PoP", "Type", "Ownership", "Length km",
                                                   "Design capacity per FP (T)", "Total capacity (Gbps)", "Reserved (Gbps)", "Free (Gbps)"], segs,
                                                  note="The network's segments — join to the 'Segments' column in the raw tabs.")], freeze_cols=1),
        Sheet("Ref PoPs", "reference", [Block(["PoP ID", "Name", "Type", "City", "Country", "Country code", "Lat", "Lng", "Owner"], pops,
                                              note="The network's nodes — join to 'PoP ID' on the PoP Demand tab.")], freeze_cols=1),
    ]


# ── The guide ────────────────────────────────────────────────────────────────

# The Read me tab. It says who exported, what access they had, which window and filters apply,
# what each tab is, and how to read RouteWise and SegmentWise. If you add or rename a tab, update
# the per dict below, otherwise its "One row per" cell comes out blank. The wording in the units
# block also names tabs, so check that too.
def _guide(i: Inputs, sheets: list[Sheet]) -> Sheet:
    v = i.viewer
    # Say in plain words what this person's access let them see.
    if v.sees_nda:
        access = "InfraDev NDA — every deal in full, NDA deals included."
    elif v.sees_all:
        access = "Forecasting — every deal in full except NDA deals, which appear as quantities only (no name, customer, end points or route)."
    else:
        access = "Sales — the raw tabs hold only your own deals; the summary tabs cover every deal as totals. There is no Customer tab."
    about = Block(["Item", "Detail"], [
        ["Exported", i.generated_at], ["Exported by", v.display or v.user or "unknown"], ["Your access", access],
        ["Window", f"{i.quarters[0]} to {i.quarters[-1]} ({len(i.quarters)} quarters)"],
        ["Confidence bands", f"Firm ≥ {round(i.settings.band_firm * 100)}% · Likely ≥ {round(i.settings.band_likely * 100)}% · Speculative below that (deal × solution probability)"],
        ["Includes", ", ".join(["verified and auto high-confidence demand", *(["won deals"] if i.include_won else []), *(["watchlist upside"] if i.include_watchlist else [])])],
        ["Filters", i.filters_text or "None — this is the full export"],
        ["Currency", i.settings.currency],
    ], title="About this export")
    units = Block(["Term", "Meaning"], [
        ["RouteWise", "The capacity of the end-to-end circuit, counted once — what we SELL. A 100G circuit over 2 terrestrial and 2 wet hops is 100G RouteWise."],
        ["SegmentWise", "The capacity of every segment the circuit uses, summed — what we BUILD and PLAN. The same circuit is 400G SegmentWise: 200G wet and 200G terrestrial. A protect path adds its own segments. Demand with no route yet has no SegmentWise."],
        ["Two numbers, both valid", "Never quote one without saying which. RouteWise and SegmentWise differ by the number of segments in the route, so SegmentWise ≥ RouteWise for any routed demand."],
        ["Weighted", "Capacity × quantity × probability (opportunity × solution × channel share), split across a solution's circuit options by their shares."],
        ["Gbps eq / FP eq", "Everything as one unit: dark fibre and spectrum converted to capacity with the route's design capacity per fibre pair (or capacity to fibre pairs)."],
        ["Lit capacity (Gbps)", "Lit services only, unconverted. 'Dark fibre & spectrum (FP)' is the fibre-pair services only, unconverted."],
        ["RouteWise cum. 2027-Q1 …", "Cumulative RouteWise demand (Gbps eq) at the end of that quarter, including demand that started before the window. 'SegmentWise cum.' is the same on every segment used."],
        ["Segment, Cable System, PoP tabs", "A service counts on EVERY item it uses (a protect path uses its own). In these tabs the RouteWise column is the circuits that use the item and SegmentWise is the capacity on it. Do not add rows up for a RouteWise total — one circuit crosses many segments."],
        ["City Pair, Country Pair, Sub-region Pair tabs", "A service counts once, on its end-to-end pair: RouteWise is the circuit, SegmentWise is every segment it uses (wet and terrestrial shown apart)."],
        ["Country tab", "A service counts once for each end's country (twice if the ends are in different countries)."],
        ["PoP tab", "'Terminating' = where the primary route starts and ends; 'Transited' = passes through. Unrouted services count only at ends that are PoPs."],
        ["Assumed backhaul", "A solution with no route and a city at an end is assumed to have one terrestrial backhaul leg there, to the city's primary PoP, so its SegmentWise (terrestrial) includes a leg at each city-level end. They are listed on Demand Lines ('Assumed backhaul (no route)') and can be switched off in Settings. RouteWise is not affected."],
        *([["Forecast circuit ASV (USD/yr)", "Our own Annual Sales Value for the forecast circuits, not the CRM's ASV (the two are never mixed; the CRM's figure is not changed here). It is 12 × the TeleGeography monthly price for the country pair and circuit size, for lit leases only (an IRU, dark fibre, spectrum "
            "and circuits inside one country are not priced), weighted by probability like the capacity. A rough view of what the capacity is worth, not a quote. "
            "'Forecast circuit ASV estimated' is the part resting on an older, split or region-average price, 'Forecast circuit ASV thin' the part resting on fewer than 3 quotes, and 'Not priced (Gbps)' "
            "is the lit capacity that could not be priced. SegmentWise has no ASV."]] if i.show_asv else []),
        ["Counted demand", "Solutions that are verified, or read automatically with high confidence. Others appear in the Solutions tab with the reason they are not counted."],
    ], title="How to read the numbers")
    kinds = {"summary": "Summary", "raw": "Raw", "reference": "Reference", "guide": "Guide"}
    # What one row means on each tab. Tabs not listed here get a blank.
    per = {"Overview": "section", "Country Demand": "country", "Country Pair Demand": "country pair", "Sub-region Pair Demand": "sub-region pair", "City Pair Demand": "city pair",
           "Cable System Demand": "cable system", "Terrestrial Demand": "country", "Segment Demand": "cable segment", "PoP Demand": "PoP", "Customer Demand": "customer",
           "Deals": "deal", "Solutions": "solution", "Circuit Options": "circuit option", "Demand Lines": "circuit option of a counted solution",
           "Ref Segments": "segment", "Ref PoPs": "PoP"}
    tabs = Block(["Tab", "Type", "One row per", "Rows"], [
        [s.name, kinds[s.kind], per.get(s.name, ""), sum(len(b.rows) for b in s.blocks) if s.kind != "guide" else ""] for s in sheets if s.kind != "guide"
    ], title="Tabs")
    return Sheet("Read me", "guide", [about, tabs, units])


# ── Build ────────────────────────────────────────────────────────────────────

# Builds every tab, in the order they appear in the file. The Read me goes first but is built
# last, because it lists the other tabs and their row counts.
# Step 1: aggregate demand at each level. Step 2: wrap each aggregate in a summary tab. Step 3:
# add the Customer tab if allowed. Step 4: build the raw and reference tabs. Step 5: build the
# Read me.
def build_master(i: Inputs) -> list[Sheet]:
    net, qs = i.net, i.quarters
    svcs = i.svcs
    sees_people = i.viewer.sees_all

    # Group the demand lines by one key (country pair, system, segment ...) and add up the
    # quarters. Every line counts on every group it belongs to, which is why the segment, system
    # and PoP tabs do not add up to the grand total.
    def agg(group: str, attr_of=None) -> dict:
        return demand.aggregate(demand.records(svcs, group, net, attr_of=attr_of), qs)

    country = demand.aggregate(_country_records(svcs, net), qs)
    pairs_c = agg("country_pair")
    pairs_sub = agg("subregion_pair")
    pairs_city = agg("city_pair")
    systems = agg("system")
    terrestrial = agg("terrestrial_country")
    segments = agg("segment")
    # Adds free capacity and "over free" figures to each segment group, in place. The Segment tab
    # shows them next to the demand.
    demand.segment_extras(segments, net)
    # The PoP tab is built from records made in this file (see _pop_records), which read the PoPs
    # off each circuit's route snapshot, instead of going through demand.records.
    touching_recs, ending_recs = _pop_records(svcs, net)
    pops = demand.aggregate(touching_recs, qs)
    ends = demand.aggregate(ending_recs, qs)

    # Pair groups are keyed "A|B". A group with no "|" gets a blank second half instead of
    # failing.
    def parts(g: dict) -> list[str]:
        return g["key"].split("|") if "|" in g["key"] else [g["key"], ""]

    summaries = [
        _summary("Country Demand", country, i, ["Country code", "Country"], lambda g: [g["key"], g["label"]],
                 "Demand by country: each service counts once for the country of each of its ends."),
        _summary("Country Pair Demand", pairs_c, i, ["Country A", "Country B", "Pair"],
                 lambda g: [_country_name(parts(g)[0]), _country_name(parts(g)[1]), g["label"]],
                 "Demand between pairs of countries: each service counts once, on its end-to-end pair.", freeze=3),
        # Sub-regions are TeleGeography's 13, mapped from the country by forecast/subregions.py.
        # That table is our own best reading of their geography, not their data.
        _summary("Sub-region Pair Demand", pairs_sub, i, ["Sub-region A", "Sub-region B", "Pair"], lambda g: [parts(g)[0], parts(g)[1], g["label"]],
                 "Demand between pairs of TeleGeography sub-regions: each service counts once, on its end-to-end pair.", freeze=3),
        _summary("City Pair Demand", pairs_city, i, ["City A", "City B", "Pair"], lambda g: [parts(g)[0], parts(g)[1], g["label"]],
                 "Demand between pairs of cities: each service counts once, on its end-to-end pair.", freeze=3),
        _summary("Terrestrial Demand", terrestrial, i, ["Country code", "Country"], lambda g: [g["key"], g["label"]],
                 "Terrestrial legs by country: real terrestrial segments, assumed local loops and assumed backhaul. RouteWise is the circuits using terrestrial in the country, "
                 "SegmentWise the capacity on those legs."),
        _summary("Cable System Demand", systems, i, ["System ID", "System", "Design capacity per FP (T)"],
                 lambda g: [g["key"], g["label"], net.system_design_t(g["key"])],
                 "Demand on each cable system: a service counts once for every system its paths cross.", freeze=2),
    ]

    # The leading columns of the Segment tab: id, name, its system, who owns it, end PoPs, length
    # and design capacity per fibre pair.
    def seg_lead(g: dict) -> list:
        s = net.segments.get(g["key"])
        sy = net.systems.get(s.system_id) if s else None
        return [g["key"], g["label"], sy.name if sy else (g.get("system_id") or ""), g.get("ownership") or "",
                s.start_node_id if s else "", s.end_node_id if s else "", _n(s.length_km) if s else None, g.get("design_t")]

    # The columns after the demand on the Segment tab: free capacity, demand as a share of free,
    # and a Yes/No for "demand at the end of the window is more than what is free". Won and
    # watchlist bands are left out of that share.
    def seg_after(g: dict) -> list:
        free = g.get("free_gbps")
        counted = sum(g["cumulative"]["eq_gbps"][b][-1] for b in g["cumulative"]["eq_gbps"] if b not in ("won", "watchlist"))
        return [_n(free) if free is not None else None, _n(counted / free * 100, 1) if free else None,
                _yn(g.get("excess_gbps") and g["excess_gbps"][-1] > 0) if free is not None else ""]

    summaries.append(_summary(
        "Segment Demand", segments, i, ["Segment ID", "Segment", "System", "Ownership", "A PoP", "Z PoP", "Length km", "Design capacity per FP (T)"], seg_lead,
        "Demand on each cable segment (a protect path uses its own segments), against the segment's Free capacity. 'Over Free' means demand at the end of the window exceeds it.",
        after=(["Free capacity (Gbps)", "Demand as % of Free", "Over Free at end of window"], seg_after), freeze=2))

    def pop_lead(g: dict) -> list:
        n = net.nodes.get(g["key"])
        return [g["key"], n.name if n else "", _enum(n.type) if n else "", (n.city or "") if n else "", _country_name(n.country) if n else ""]

    # Terminating demand is what ends at the PoP. Transited is the rest of what touches it (never
    # below zero). This split is the reason there are two record lists for PoPs.
    def pop_after(g: dict) -> list:
        term = ends.get(g["key"])
        t_eq = _total(term, "eq_gbps", i.bands) if term else 0.0
        all_eq = _total(g, "eq_gbps", i.bands)
        return [_n(t_eq), _n(max(0.0, all_eq - t_eq)), term["deals"] if term else 0]

    summaries.append(_summary(
        "PoP Demand", pops, i, ["PoP ID", "PoP", "Type", "City", "Country"], pop_lead,
        "Demand at each PoP (RouteWise only — a PoP has no segments of its own): every service counts once at each PoP its route touches — 'Terminating' where it starts or ends, 'Transited' where it passes through.",
        after=(["Terminating (Gbps eq)", "Transited (Gbps eq)", "Deals terminating"], pop_after), freeze=2, segmentwise=False))

    # The Customer tab names accounts, so only Forecasting and InfraDev get it. Sellers do not.
    # attr_of already files NDA deals under "NDA deals" for anyone without InfraDev NDA.
    if sees_people:
        cust = demand.aggregate(demand.records(svcs, "customer", net, attr_of=i.attr_of), qs)
        summaries.append(_summary("Customer Demand", cust, i, ["Customer"], lambda g: [g["label"]],
                                  "Demand by customer. NDA deals appear as 'NDA deals' unless you hold InfraDev NDA.", freeze=1))

    # The set the Solutions tab uses for its Counted column, and the serviceability per circuit
    # that the Circuit Options tab shows.
    counted = {(s.opp.id, s.solution_id) for s in svcs}
    reasons = {(s.opp.id, s.option_id): s.reason for s in svcs if s.option_id}
    raw = [_deals(i), _solutions(i, counted), _circuits(i, reasons), _lines(i)]
    sheets = [_overview(i, net, i.projects), *summaries, *raw, *_reference(i)]
    return [_guide(i, sheets), *sheets]


# ── Writers ──────────────────────────────────────────────────────────────────

# Tab colours: green for the Read me, blue for summaries, grey for raw data, light grey for
# reference.
_TAB = {"guide": "16A34A", "summary": "3B82F6", "raw": "64748B", "reference": "A8B2C1"}
_HEAD_FILL = PatternFill("solid", fgColor="1F2A44")


# Called on every cell that goes into the file. openpyxl stores a string that starts with = as a
# formula, and Excel runs a CSV cell that starts with = + - or @. A deal called "=HYPERLINK(...)"
# in the CRM would then execute when someone opens the export. A leading quote turns it back into
# plain text (the quote shows in the cell, which is the price of being safe).
def _safe(v):
    """A cell that starts like a formula is written as text (CSV/Excel formula injection)."""
    if isinstance(v, str) and v and v[0] in "=+-@\t\r":
        return "'" + v
    return v


# Writes the sheets into one workbook, in memory, and returns the file bytes.
def to_xlsx(sheets: list[Sheet]) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    for sh in sheets:
        ws = wb.create_sheet(sh.name)
        ws.sheet_properties.tabColor = _TAB[sh.kind]
        # Column widths come from the headers and only the first 400 rows, which keeps big sheets
        # quick. They are capped, so one very long value cannot make a column enormous.
        width: dict[int, int] = {}
        r = 1
        for b in sh.blocks:
            if b.title:
                ws.cell(r, 1, _safe(b.title)).font = Font(bold=True, size=13)
                r += 1
            if b.note:
                c = ws.cell(r, 1, _safe(b.note))
                c.font = Font(italic=True, color="64748B")
                r += 1
            head = r
            for ci, name in enumerate(b.columns, 1):
                c = ws.cell(r, ci, _safe(name))
                c.font, c.fill = Font(bold=True, color="FFFFFF"), _HEAD_FILL
                c.alignment = Alignment(vertical="center", wrap_text=True)
                width[ci] = max(width.get(ci, 0), min(len(str(name)), 28))
            r += 1
            for row in b.rows:
                for ci, v in enumerate(row, 1):
                    if v is None or v == "":
                        continue
                    ws.cell(r, ci, _safe(v))
                    if r - head <= 400:
                        width[ci] = max(width.get(ci, 0), min(len(str(v)), 60))
                r += 1
            # Filter buttons and frozen panes only make sense when the tab is a single table. On
            # tabs with stacked blocks (Overview, Read me) they would cut across the wrong rows.
            # The freeze keeps the header row and the first freeze_cols columns in view.
            if len(sh.blocks) == 1 and b.rows:
                ws.auto_filter.ref = f"A{head}:{get_column_letter(len(b.columns))}{r - 1}"
                ws.freeze_panes = ws.cell(head + 1, sh.freeze_cols + 1)
            r += 1
        for ci, w in width.items():
            ws.column_dimensions[get_column_letter(ci)].width = max(9, w + 2)
        # The Read me is prose, so it gets wide fixed columns and wrapped text instead of auto
        # widths.
        if sh.kind == "guide":
            ws.column_dimensions["A"].width, ws.column_dimensions["B"].width = 30, 120
            for row in ws.iter_rows():
                for c in row:
                    if c.column <= 2 and not c.font.bold:
                        c.alignment = Alignment(wrap_text=True, vertical="top")
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def to_csv_zip(sheets: list[Sheet]) -> bytes:
    """One CSV per tab (UTF-8 with a BOM so Excel reads accents), zipped. A tab with several tables repeats each
    table's title above it, separated by a blank line."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for n, sh in enumerate(sheets, 1):
            buf = io.StringIO()
            w = csv.writer(buf, lineterminator="\r\n")
            for bi, b in enumerate(sh.blocks):
                if bi:
                    w.writerow([])
                if b.title:
                    w.writerow([_safe(b.title)])
                w.writerow([_safe(c) for c in b.columns])
                for row in b.rows:
                    w.writerow([_safe(v) if v is not None else "" for v in row])
            # The tab number in the file name keeps the files in tab order when the zip is opened.
            # The text we write starts with a byte-order mark (an invisible first character), so
            # Excel reads accents correctly.
            z.writestr(f"{n:02d}-{sh.name.replace(' ', '_')}.csv", "﻿" + buf.getvalue())
    return out.getvalue()
