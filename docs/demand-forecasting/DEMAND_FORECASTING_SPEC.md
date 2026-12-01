# RouteBuilder Demand Forecasting — Business & IT Specification

> **Living document.** Updated at the end of every build phase of the RouteBuilder
> proof of concept (POC). It is written to be read by business stakeholders, by IT,
> and by GitHub Copilot when the feature is rebuilt on internal enterprise
> infrastructure after the POC and shakedown.
>
> Companion design: `Demand_Forecasting_Design.pdf` (same folder) — the agreed
> design narrative. Where the two differ, **this file wins** (it is kept current).

---

## 0. Document control

| Item | Value |
|---|---|
| Version | 0.1 |
| Status | Design agreed — **no code built yet** |
| Last updated | 2026-12-01 |
| Owner | RouteBuilder product owner |
| POC codebase | `reganireland-source/RouteBuilder` (FastAPI backend, React + TypeScript frontend) |

### 0.1 Build status

| Phase | Scope | Status |
|---|---|---|
| 1 — Foundations | Data model, manual and pre-opportunity entry, Target Sites, Target Cables, personas, NDA redaction | Not started |
| 2 — Import and wizard | Weekly CRM snapshot import, enrichment queue, Enrichment Wizard, alias rules, pre-opp ↔ CRM linking | Not started |
| 3 — Analytics | Demand lines, time-series views, unmet demand, Top 5 Target Sites, demand map, drill-down | Not started |
| 4 — Linked deals | Linked Groups with channel shares, pop-out and buy-capacity what-if views | Not started |
| Later | Money (price per route × weighted demand), direct Salesforce integration | Not planned yet |

Each section below is tagged **[Designed]**, **[Built]** or **[Changed in build]**. A
rebuild should treat **[Built]** sections as the reference behaviour and the POC code
paths listed under them as the reference implementation.

### 0.2 Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-01 | First version from the agreed design. |

### 0.3 How to use this document with GitHub Copilot

1. Give Copilot this file plus the target stack's conventions (framework, ORM, auth).
2. Build in the phase order of §0.1; each phase's acceptance criteria are in §14.
3. Ask Copilot to implement one numbered section at a time, citing the business rules
   (`BR-xx`) and algorithms (`ALG-xx`) by ID, and to write the §14 tests first.
4. The POC's reference code locations are listed in each **[Built]** section.
5. Business rules are normative ("must"); notes and rationale explain intent.

---

# Part A — Business

## 1. Problem and goals [Designed]

The business has a firm view of demand for the **current and next quarter only**, and
that view is shaped like the sales pipeline (opportunities, probabilities, free-text
paths), not like the network. It cannot be summed by segment, system, site, city pair
or country pair. Demand we **cannot** serve today — because we are not present at a
site, or hold no rights on a cable — is not captured at all.

The Demand Forecasting module turns every opportunity and pre-opportunity into
**weighted bandwidth on real network paths**, so that one dataset answers:

| Question | Used for |
|---|---|
| Where will demand on segments and PoPs we own exceed Free capacity, and when? | Augmentation planning |
| Where do customers want what we cannot sell today, and why? | Pop-out (new site) and buy/lease-capacity decisions |

Non-goals for the POC: capacity or inventory management (won deals change nothing),
revenue forecasting (money comes later), replacing the CRM.

## 2. Glossary [Designed]

| Term | Meaning |
|---|---|
| **Opportunity** | A customer deal. Either imported from the CRM, or a pre-opportunity. Stored as a RouteBuilder *Project* with forecasting fields. |
| **Pre-opportunity** | A requirement shaped in RouteBuilder before it exists in the CRM (customer intel, expected RFPs). Has a RouteBuilder ID (`PRE-YYYY-NNNN`). |
| **Solution** | The end product a customer buys within an opportunity, e.g. "Singapore–Tokyo Protected 100G". |
| **Circuit option** | One complete offer for a solution. Contains one path, or two (primary + protect) for a protected solution. |
| **Path** | A RouteBuilder route: an ordered list of segments between two end points. |
| **End point** | A solution end, at one of three precision levels: PoP/site, Target Site, or City. |
| **Target Site** | A location where we have no presence but see demand. Has a temporary code `TGT-<CC>-<CITY>-<NNN>`. |
| **Target Cable** | A cable system on which we hold no rights (lowest ownership tier, below Offnet Resell). |
| **Option share** | Chance that a given circuit option is the one the customer chooses. Shares within a solution total ≤ 100%. |
| **Channel share** | For linked deals, the share of a common need expected to be won through a given deal (direct or a partner). |
| **Linked Group** | A set of deals (direct and indirect) that represent the same underlying customer need. |
| **Weighted demand** | Bandwidth × quantity × probabilities × shares (ALG-01). |
| **Demand line** | Weighted demand of one circuit option on one segment, with its attributes (ALG-02). All reporting sums demand lines. |
| **Confidence band** | Firm / likely / speculative grouping of weighted demand by overall probability. |
| **Unmet demand** | Demand we cannot serve: *no presence*, *not on that system*, or *owned but full*. |
| **NDA deal** | A deal whose customer and deal detail is restricted to InfraDev NDA users; its quantities still count everywhere. |
| **Free / Reserved / Used** | Segment capacity split (existing RouteBuilder feature): Total = Free + Reserved + Used. Forecasts compare demand with **Free**. |

## 3. Personas and permissions [Designed]

Roles come from Okta / Entra ID groups; an admin-maintained in-app role list is the
fallback until the groups exist. A person may hold several roles.

| Action | Sales / Solutions | Forecasting Management | InfraDev NDA |
|---|---|---|---|
| See own normal deals (full detail) | ✔ | ✔ | ✔ |
| See others' normal deals (full detail) | ✘ | ✔ | ✔ |
| Edit normal deals | Own only | ✔ | ✔ |
| See NDA deal detail (customer, names, notes, CRM link) | ✘ | ✘ | ✔ |
| See NDA deal quantities (bandwidth, path, segments, timing) | In totals only | ✔ (anonymised) | ✔ |
| Edit NDA deals | ✘ | ✘ | ✔ |
| Create pre-opportunities | ✔ | ✔ | ✔ |
| Create / edit Target Sites | ✔ | ✔ | ✔ |
| Create Target Cables | Solution architects | ✔ | ✔ |
| Promote Target Cable to a commercial tier | ✘ | ✔ | ✘ |
| Promote Target Site to a PoP | ✘ | ✔ | ✘ |
| Run the weekly CRM import | ✘ | ✔ | ✘ |
| Create / edit Linked Groups | ✘ | ✔ | ✔ (NDA deals) |
| Forecast charts, maps | Totals only | Full + drill-down | Full + drill-down |
| Change confidence band thresholds | ✘ | ✔ | ✘ |

"Own" = the user is the opportunity owner (CRM owner or pre-opportunity creator) or
its assigned solution architect.

## 4. Business rules [Designed]

| ID | Rule |
|---|---|
| BR-01 | Every opportunity has exactly one source: `crm` or `pre_opportunity`. |
| BR-02 | A CRM import replaces CRM-owned fields only; RouteBuilder enrichment (solutions, options, paths, overrides, notes) is never modified by an import. |
| BR-03 | An opportunity absent from a weekly snapshot, or closed-lost, leaves the forecast but keeps its history and enrichment. It re-enters if it reappears. |
| BR-04 | Opportunity probability = architect override if set (with a mandatory reason), else the CRM probability. Both remain visible. |
| BR-05 | Solution probability defaults to 100%. |
| BR-06 | Option shares within a solution default to an even split and must total ≤ 100%. |
| BR-07 | A protected solution's circuit option has exactly two paths (primary, protect); both carry the option's full weighted demand on their own segments. |
| BR-08 | Within linked deals, channel shares of solutions representing the same need must total ≤ 100%. Default: 100% to the direct deal, 0% to indirect deals. |
| BR-09 | NDA customer and deal detail must be removed **by the server** before data reaches a user without InfraDev NDA. NDA quantities must still be included in all totals. |
| BR-10 | Target Sites never take part in route search. |
| BR-11 | Target Cable segments are excluded from route search unless the user explicitly includes them (demand modelling). |
| BR-12 | Promoting a Target Cable to a commercial tier, or a Target Site to a PoP, preserves all demand history attached to it. |
| BR-13 | A City end point is a valid, complete end point. Its route terminates at a cable landing station in that city; metro tail demand is out of scope and not flagged. |
| BR-14 | Won deals are reported as won. They do not change capacity, Reserved or Used. |
| BR-15 | Changes to probability overrides, shares, paths, NDA status and links are audit-logged (who, when, before, after). |
| BR-16 | Unenriched opportunities still contribute demand at city-pair level where both end points can be recognised. |
| BR-17 | When a pre-opportunity and a CRM opportunity are linked, only one counts in the forecast, and the pre-opportunity's notes and enrichment carry over. |

## 5. User journeys [Designed]

### 5.1 Shape a pre-opportunity (Sales / Solutions)
1. New pre-opportunity → customer (or "NDA"), name, expected close quarter, probability, notes/intel.
2. Add solutions: A-end and Z-end (PoP, Target Site or City), bandwidth × quantity, protected?, lease/IRU, target RFS quarter.
3. For each solution add one or more circuit options (route search, or manual path); set option shares if not even.
4. Save. A `PRE-YYYY-NNNN` ID is assigned.

### 5.2 Create a Target Site inline
1. In the end-point picker, search finds nothing suitable → "Create Target Site".
2. Enter name, facility, operator, city, country, coordinates (typed, pasted or picked on the map), intel notes.
3. The system checks for nearby or similarly named Target Sites and offers to reuse one (ALG-08), shows the nearest on-net PoP and distance, and generates the temporary code (ALG-07).

### 5.3 Weekly CRM import (Forecasting Management)
1. Upload the weekly full snapshot file.
2. Preview: new, changed (with field-level diffs), disappeared, likely duplicates.
3. Confirm. New opportunities enter the enrichment queue of their solution architect.

### 5.4 Enrich an opportunity (Solution architect)
1. Open from the enrichment queue. The Enrichment Wizard pre-fills solutions, end points, bandwidth and candidate options from the free text (ALG-09).
2. Confirm or correct each proposal; corrections can be saved as alias rules.
3. Adjust confidence: opportunity override (with reason), solution probability, option shares.

### 5.5 Link direct and indirect deals (Forecasting Management)
1. Select deals → "Link as same need".
2. Mark one direct, others indirect (partner name). Map each indirect solution to the direct solution it duplicates.
3. Set channel shares (default 100/0/0); the system enforces BR-08.

### 5.6 Read the forecast (all)
Choose a view (§6), filter (quarter range, confidence band, source, lease/IRU, region), click any element to drill down to contributing opportunities.

## 6. Reports and views [Designed]

| View | Content | Key signal |
|---|---|---|
| System over time | Cumulative weighted demand per quarter, stacked by confidence band | Fastest-growing systems |
| Segment over time | Same, plus the segment's Free capacity as a line | Quarter where demand > Free (augmentation trigger) |
| City pair / country pair over time | Same, stacked by confidence band | Firm vs speculative |
| Demand into a site | Demand terminating at a PoP or Target Site + top destinations | Port/backhaul pressure |
| Unmet demand | Weighted demand by reason (no presence / not on system / owned but full) | Which action each gap needs |
| Top 5 Target Sites | Ranked by weighted demand, with deal count and distance to nearest PoP | Pop-out shortlist |
| Demand map | Segment line thickness = weighted demand; colour = headroom vs Free; quarter slider | Where the network fills first |

All time views toggle **cumulative** (default) / **new per quarter**. Every element
drills down to totals and the top 10 contributing opportunities; NDA deals appear as
"NDA deal · 2 × 100G · Q3 2027" to users without InfraDev NDA.

Default confidence bands (configurable): firm ≥ 75%, likely 40–74%, speculative < 40%,
applied to the combined probability P(opportunity) × P(solution).

---

# Part B — IT

## 7. Architecture [Designed]

### 7.1 POC (RouteBuilder)
- **Backend:** Python FastAPI (`backend/app`), Pydantic v2 models (`backend/app/models.py`), data access via `backend/app/data_loader.py` with two modes: PostgreSQL JSONB document tables (production) or JSON files (`backend/data`, local/dev). New tables are registered in `backend/app/db.py` (`_CREATE_SQL`, `_TABLES`) and allowlisted in `data_loader._ALLOWED_IDENTIFIERS`.
- **Frontend:** React + TypeScript (Vite), inline themed styles (`useTheme`), Leaflet map (`frontend/src/components/Map.tsx`), API client `frontend/src/api/client.ts`, shared types `frontend/src/types/index.ts`.
- **Auth:** `AUTH_MODE` = admin key, Okta or Entra ID (`backend/app/auth/`). Writes are guarded centrally in `backend/app/main.py`.
- **Route search:** `backend/app/pathfinder.py` / `graph.py` (NetworkX). Diversity logic exists for primary/protect pairs.
- **Existing features reused:** Projects (`backend/app/api/projects.py`), capacity with Free/Reserved/Used (`backend/app/api/capacity.py`, `frontend/src/utils/capacity.ts`), Cable Import wizard (non-owned cables), Asset Search fuzzy matcher, AI features off-switch (no LLM is used by this module).

### 7.2 Enterprise rebuild notes
- Any relational database works; the POC's JSONB documents map to normal tables (§8 gives fields and keys).
- Redaction (BR-09) must live in the API/service layer, not the UI.
- Demand lines (ALG-02) can be a materialised table rebuilt on change, or a view; the POC recalculates on write.

## 8. Data model [Designed]

Types: `str`, `int`, `float`, `bool`, `date` (ISO `YYYY-MM-DD`), `quarter` (`YYYY-Qn`),
`datetime` (ISO UTC), `enum`. Gbps is the stored bandwidth unit; UI shows T where
compared with capacity.

### 8.1 Opportunity (extends existing `Project`)
Existing Project fields kept: `id`, `name`, `account_manager`, `solution_architect`, `opportunity_id`, `opportunity_name`, `description`, `date_prepared`, `visibility`, `sld_config`, `created_at`, `updated_at`.

| Field | Type | Req | Notes |
|---|---|---|---|
| `source` | enum `crm` \| `pre_opportunity` | ✔ | BR-01 |
| `pre_opportunity_id` | str | for pre-opps | `PRE-YYYY-NNNN`, generated |
| `crm_opportunity_id` | str | for CRM | Stable CRM key; unique |
| `customer` | str | ✔ | Redacted for NDA (BR-09) |
| `owner` | str (user id/email) | ✔ | CRM owner or creator |
| `close_quarter` | quarter | ✔ | |
| `crm_probability` | float 0–1 | CRM only | From import |
| `probability_override` | float 0–1 | | BR-04 |
| `probability_override_reason` | str | if override | |
| `crm_stage` | str | | From import |
| `status` | enum `open` \| `won` \| `lost` \| `absent` | ✔ | `absent` = missing from latest snapshot (BR-03) |
| `nda` | bool | ✔ | Default false |
| `notes` | str | | Redacted for NDA |
| `enrichment_status` | enum `none` \| `partial` \| `complete` | derived | |
| `crm_fields` | object | CRM only | Last imported raw values, for diffing |
| `linked_group_id` | str | | §8.6 |

The existing `circuits` list is superseded by `solutions` (§8.2). Migration: each
existing Project circuit becomes one Solution with one Circuit option (ALG-10).

### 8.2 Solution
| Field | Type | Req | Notes |
|---|---|---|---|
| `solution_id` | str | ✔ | Unique within opportunity |
| `name` | str | ✔ | e.g. "SG–Tokyo Protected 100G" |
| `a_end`, `z_end` | EndPoint (§8.4) | ✔ | |
| `bandwidth_gbps` | float | ✔ | Per circuit |
| `quantity` | int ≥ 1 | ✔ | Default 1 |
| `protected` | bool | ✔ | BR-07 |
| `commercial` | enum `lease` \| `iru` \| `unknown` | ✔ | Tag only |
| `rfs_quarter` | quarter | ✔ | Target RFS |
| `probability` | float 0–1 | ✔ | Default 1.0 (BR-05) |
| `channel` | enum `direct` \| `indirect` | ✔ | Default `direct` |
| `channel_partner` | str | if indirect | |
| `channel_share` | float 0–1 | ✔ | Default 1.0 (BR-08) |
| `duplicates_solution` | ref (opportunity, solution) | indirect | The direct solution this one duplicates |
| `options` | list CircuitOption | | |

### 8.3 Circuit option
| Field | Type | Req | Notes |
|---|---|---|---|
| `option_id` | str | ✔ | |
| `label` | str | | e.g. "via APRICOT" |
| `share` | float 0–1 | ✔ | Default 1/n (BR-06) |
| `share_overridden` | bool | ✔ | False = keep re-splitting evenly as options are added/removed |
| `primary_path` | Path | ✔ | |
| `protect_path` | Path | if protected | BR-07 |
| `uses_target_cable` | bool | derived | |

**Path**: `segments: list[str]` (segment IDs in order), `a_node`, `z_node`, `route_snapshot` (the POC's existing frozen route object), `valid: bool` (false if a segment no longer exists — Risk R2).

### 8.4 EndPoint
| Field | Type | Notes |
|---|---|---|
| `level` | enum `pop` \| `target_site` \| `city` | BR-13 |
| `node_id` | str | for `pop` |
| `target_site_id` | str | for `target_site` |
| `city`, `country` | str | for `city` (also filled for the others) |
| `landing_node_id` | str | for `city`, per option: the CLS chosen (ALG-06) |

### 8.5 Target Site
| Field | Type | Req | Notes |
|---|---|---|---|
| `id` | str | ✔ | Temporary code `TGT-<CC>-<CITY3>-<NNN>` (ALG-07) |
| `name` | str | ✔ | |
| `facility` | str | | e.g. "Equinix SG3" |
| `operator` | str | | |
| `city`, `country` | str | ✔ | ISO-3166 alpha-2 country |
| `lat`, `lng` | float | ✔ | |
| `notes` | str | | Intel |
| `created_by`, `created_at` | str, datetime | ✔ | |
| `promoted_to_node_id` | str | | Set when promoted (BR-12) |

### 8.6 Linked Group
| Field | Type | Notes |
|---|---|---|
| `id` | str | |
| `name` | str | e.g. "Bank X global network" |
| `members` | list of opportunity IDs | One direct, others indirect |
| `nda` | bool | True if any member is NDA |

### 8.7 Ownership tier (existing enum extended)
Existing `Ownership` = `owned`, `iru`, `consortium`, `integrated_lit_lease`, `offnet_resell`. Add **`target`** (no rights; BR-11, BR-12).

### 8.8 Supporting records
| Record | Fields | Purpose |
|---|---|---|
| CrmImportBatch | id, uploaded_by, uploaded_at, filename, row_count, added, changed, absent, errors | Import history |
| AliasRule | id, pattern, kind (`site` \| `system` \| `bandwidth` \| `term`), target, created_by | Wizard learning (ALG-09) |
| AuditEvent | id, at, user, entity, entity_id, field, before, after | BR-15 |
| UserRole | user, roles[] | In-app fallback for personas |
| ForecastSettings | band_firm, band_likely | Confidence band thresholds |

## 9. Algorithms [Designed]

### ALG-01 Weighted demand of a circuit option
```
P_opp     = probability_override ?? crm_probability ?? 1.0
weighted  = bandwidth_gbps × quantity × P_opp × solution.probability
            × option.share × solution.channel_share
```
Only opportunities with `status = open` contribute (`won` reported separately, BR-14).

### ALG-02 Demand line expansion
```
for each open opportunity O, solution S, option C:
    w = ALG-01(O, S, C)
    for path in [C.primary_path] + ([C.protect_path] if S.protected else []):
        for seg in path.segments:
            emit DemandLine(
                segment=seg, system=seg.system, quarter_from=S.rfs_quarter,
                gbps=w, a_end=S.a_end, z_end=S.z_end,
                city_pair=sorted(cityOf(S.a_end), cityOf(S.z_end)),
                country_pair=sorted(...), source=O.source,
                band=bandOf(P_opp × S.probability), commercial=S.commercial,
                nda=O.nda, opportunity=O.id, solution=S.id, option=C.id,
                serviceability=ALG-05(seg, S, quarter))
```
Cumulative view: a line counts in every quarter ≥ `quarter_from`. New-per-quarter view: only in `quarter_from`.
Unenriched solutions (no options) with recognisable end points emit one city-pair-level line with no segment (BR-16).

### ALG-03 Option share defaults
If no option in a solution has `share_overridden`, shares = 1/n. If some are overridden, the remainder (1 − Σ overridden) is split evenly among the rest. Reject saves where Σ shares > 1 + 1e-9.

### ALG-04 Channel share constraint
For each direct solution D: Σ channel_share over D and all solutions with `duplicates_solution = D` ≤ 1 + 1e-9.

### ALG-05 Serviceability classification (per demand line)
1. End point is a Target Site → `unmet: no_presence`.
2. Segment ownership = `target` → `unmet: not_on_system`.
3. Cumulative demand on the segment in the quarter > segment Free capacity → `unmet: owned_but_full` (only the excess portion).
4. Else `serviceable`.

### ALG-06 City end point resolution
Candidate landing nodes = cable landing stations in that city. Per option, the landing node is the one its path starts/ends at; the wizard proposes the CLS on the chosen system. No metro segment is added (BR-13).

### ALG-07 Target Site code
`TGT-` + country (ISO alpha-2) + `-` + first three letters of city (uppercase, ASCII) + `-` + next 3-digit sequence for that prefix. Codes are never reused.

### ALG-08 Target Site duplicate check
Warn when an existing Target Site is within 2 km, **or** its name/facility similarity (normalised, token-sorted) ≥ 0.8 in the same city. Also show the nearest on-net PoP (great-circle distance).

### ALG-09 Enrichment Wizard (rule-based, no LLM)
Pipeline over the CRM free-text fields (path, product, notes):
1. Normalise (case, punctuation, common abbreviations).
2. Apply AliasRules first.
3. Tokenise and match: node codes, node names, cities, aliases (fuzzy, Asset Search matcher); system IDs/names/variants; bandwidth patterns (`(\d+)\s*[xX×]\s*(\d+)\s*(G|GE|Gbps|T)`), product terms (IRU, lease, diverse, protected, 1+1, term years).
4. Propose solutions (one per end-point pair found), bandwidth, protection, commercial.
5. Run route search per solution (with protect path if protected) to propose up to three options.
6. Every proposal carries a confidence (exact / fuzzy / guessed); nothing saves without confirmation. Corrections may be saved as AliasRules.

### ALG-10 Project migration
Each existing Project → Opportunity (`source = pre_opportunity` unless `opportunity_id` is set, then `crm`). Each existing circuit → one Solution (bandwidth parsed from the text field where possible) with one Circuit option holding its route snapshot(s); `protected` = protect route present.

### ALG-11 NDA redaction (server side)
For any response to a user without InfraDev NDA, every NDA opportunity is replaced by:
`{id: <opaque per-response token>, nda: true, label: "NDA deal", solutions: [quantities only]}` —
removing `customer`, `name`, `opportunity_name`, `crm_opportunity_id`, `notes`, `crm_fields`, `account_manager`, partner names. Aggregates include NDA quantities unchanged.

## 10. API (planned) [Designed]

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/forecast/opportunities` | all (filtered, redacted) | List with filters |
| POST | `/api/forecast/opportunities` | all | Create pre-opportunity |
| GET/PUT/DELETE | `/api/forecast/opportunities/{id}` | per §3 | Read/update/delete |
| POST | `/api/forecast/opportunities/{id}/solutions` | per §3 | Add solution |
| PUT/DELETE | `/api/forecast/opportunities/{id}/solutions/{sid}` | per §3 | |
| POST/PUT/DELETE | `.../solutions/{sid}/options[/{oid}]` | per §3 | Circuit options |
| GET/POST/PUT | `/api/forecast/target-sites[/{id}]` | per §3 | Includes duplicate check response |
| POST | `/api/forecast/target-sites/{id}/promote` | Forecasting | BR-12 |
| POST | `/api/forecast/import/validate` | Forecasting | Dry-run diff of a CRM file |
| POST | `/api/forecast/import/apply` | Forecasting | Apply |
| POST | `/api/forecast/wizard/{opportunity_id}` | architects | Proposals (ALG-09) |
| GET/POST/PUT/DELETE | `/api/forecast/alias-rules[/{id}]` | architects | |
| GET/POST/PUT | `/api/forecast/linked-groups[/{id}]` | Forecasting, InfraDev | Phase 4 |
| GET | `/api/forecast/demand?group_by=segment\|system\|city_pair\|country_pair\|site&from=&to=&mode=cumulative\|new&band=` | all (totals) | Aggregations of demand lines |
| GET | `/api/forecast/demand/drilldown?…&limit=10` | Forecasting, InfraDev | Top contributors (redacted) |
| GET | `/api/forecast/unmet?group_by=reason\|target_site\|system` | all (totals) | |
| GET/PUT | `/api/forecast/settings` | Forecasting | Bands |

## 11. CRM import file (provisional) [Designed]

Pending a sample export. Provisional required columns:

| Column | Maps to |
|---|---|
| `Opportunity ID` | `crm_opportunity_id` (match key) |
| `Opportunity Name` | `opportunity_name` |
| `Account Name` | `customer` |
| `Owner` | `owner` |
| `Stage` | `crm_stage` / `status` |
| `Probability (%)` | `crm_probability` |
| `Close Date` | `close_quarter` |
| `Bandwidth`, `A-End`, `Z-End`, `Path / Route`, `Product` | Free text for the wizard |
| `NDA` (optional) | `nda` |

Format: CSV (UTF-8, BOM tolerated) or XLSX; one row per opportunity (or per line item — to confirm from the sample).

## 12. UI (planned) [Designed]

- **Forecast workspace** (new top-level tab): My deals, Enrichment queue, All deals (Forecasting/InfraDev), Target Sites, Linked Groups, Import.
- **Opportunity editor**: header (CRM vs override probability, NDA toggle, status), solutions list, per solution the options with share sliders that enforce ≤ 100%, path picker reusing route search with "include Target Cables" toggle.
- **End-point picker**: PoP / Target Site / City search; inline "Create Target Site" with duplicate warning and nearest-PoP distance.
- **Analytics**: view selector (§6), filters, charts, demand map layer, drill-down panel.
- **Map**: Target Sites in a distinct marker style; Target Cables drawn dashed/faint unless modelling.

## 13. Security [Designed]

- Redaction (ALG-11) enforced in the API for every endpoint returning opportunities, drill-downs or exports.
- Persona checks on every write (§3), server side.
- Audit log for BR-15 fields.
- No LLM or external AI service is called by this module.

## 14. Acceptance criteria and tests [Designed]

### Phase 1
- T1.1 Creating a pre-opportunity assigns a unique `PRE-YYYY-NNNN` ID.
- T1.2 Option shares default to even and reject Σ > 100% (ALG-03).
- T1.3 A protected option requires two paths; demand lines are emitted on both (BR-07).
- T1.4 A user without InfraDev NDA receives no customer/name/notes for NDA deals from any endpoint (ALG-11), while totals include their quantities.
- T1.5 Target Site creation generates a correct code and warns about a site within 2 km (ALG-07, ALG-08).
- T1.6 Route search excludes Target Cable segments by default and includes them when asked (BR-11).
- T1.7 Existing Projects migrate with no loss of circuits or route snapshots (ALG-10).

### Phase 2
- T2.1 Re-importing a snapshot never changes enrichment fields (BR-02).
- T2.2 An opportunity missing from a snapshot becomes `absent` and leaves the forecast; it returns when present again (BR-03).
- T2.3 The wizard proposes correct end points and bandwidth for a set of sample free-text paths; a saved alias rule changes the next proposal.
- T2.4 Linking a pre-opportunity to its CRM opportunity counts it once (BR-17).

### Phase 3
- T3.1 Sum of demand lines per segment equals the sum over contributing options (reconciliation).
- T3.2 Cumulative and new-per-quarter views agree (cumulative = running sum of new).
- T3.3 Drill-down totals equal the clicked element's value; NDA rows anonymised for non-InfraDev users.
- T3.4 Unmet demand reasons classified per ALG-05.

### Phase 4
- T4.1 Channel shares > 100% across a linked need are rejected (ALG-04).
- T4.2 A linked RFP (1 direct + 3 indirect) contributes demand once.

## 15. Open questions [Designed]

| # | Question | Proposed answer |
|---|---|---|
| Q1 | Sample CRM export: columns, ID stability, one row per opportunity or per line item? | To be supplied |
| Q2 | NDA quantities on a segment with a single deal reveal its size to Forecasting | Accept (Forecasting sees quantities by design) |
| Q3 | "20 of 50 realistic" — reduce quantity or probability? | Keep quantity, lower solution probability |
| Q4 | Confidence band thresholds | Firm ≥ 75%, likely 40–74%, speculative < 40% |
| Q5 | Who creates Target Cables | Architects and Forecasting; promotion by Forecasting only |

## 16. Risks [Designed]

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Enrichment backlog leaves the forecast thin | Per-architect queue; wizard pre-fill; city-pair fallback (BR-16) |
| R2 | Network changes break saved paths | Recalculate on change; mark `path.valid = false`; queue for re-enrichment |
| R3 | Unstable CRM IDs cause duplicates | Import preview flags likely duplicates for merge |
| R4 | Weighted totals over-trusted | Confidence bands on every chart; drill-down to deals |
