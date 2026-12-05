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
| Version | 1.1 |
| Status | **Phases 1–4 built** in the POC, now scaled to ~3,000 opportunities (§24); money and direct Salesforce integration remain |
| Last updated | 2026-12-02 |
| Owner | RouteBuilder product owner |
| POC codebase | `reganireland-source/RouteBuilder` (FastAPI backend, React + TypeScript frontend) |

### 0.1 Build status

| Phase | Scope | Status |
|---|---|---|
| 1 — Foundations | Data model, manual and pre-opportunity entry, Target Sites, Prospective Cables, personas, NDA redaction | **Built** (v0.2) — see §17 |
| 2 — Import and wizard | Weekly CRM snapshot import, enrichment levels, Enrichment Wizard, alias rules, pre-opp ↔ CRM merge | **Built** (v0.3) — see §18 |
| 3 — Analytics | Demand lines, time-series views, unmet demand, Top Target Sites, demand map, drill-down, price curve | **Built** (v0.3) — see §19 |
| 4 — Linked deals | Linked Groups with channel shares, what-if (pop out / lease a cable) views | **Built** (v0.3) — see §20 |
| Units | Lit capacity, dark fibre and spectrum as demand; design capacity per fibre pair | **Built** (v0.3) — see §21 |
| Sample data | Simulated customers and deals, loadable and removable in one click | **Built** (v0.3) — see §22 |
| Lead classification | Driver, evidence, dates, watchlist, lifecycle, market intel, conversion analytics for manual entries (optional, simplified in v0.8) | **Built** (v0.7, v0.8) — see §27 |
| RouteForecaster application | A separate RouteSuite application: full-screen dashboard, deals, map, analytics and admin pages | **Built** (v0.9) — see §28 |
| Later | Revenue and business cases (price × demand, beyond the price curve), direct Salesforce integration | Not planned yet |

Each section below is tagged **[Designed]**, **[Built]** or **[Changed in build]**. A
rebuild should treat **[Built]** sections as the reference behaviour and the POC code
paths listed under them as the reference implementation.

### 0.2 Change log

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-01 | First version from the agreed design. |
| 1.14 | 2026-12-04 | **Cable types** — Available (contracted / leasable), Prospective (formerly Target Cable) and InfraDev NDA (§32) — and **locked vs fungible demand** per cable (§33). |
| 1.13 | 2026-12-04 | **Lease or IRU on every solution** (§31): a lease by default, toggled to an IRU (paid up front); service types are named Dark / Spectrum / Lit. |
| 1.12 | 2026-12-04 | **RouteWise and SegmentWise** demand reported side by side everywhere (§30); **a city ends at a CLS**, and a named cable takes each end to its landing station (§28.23); circuit options differ in their **wet segments**, not just backhaul (§28.24); search suggests city / country pairs from several words. |
| 1.11 | 2026-12-04 | **Solution Parser** (live, no AI) with **technical routing constraints** — via / avoid for PoPs, cities, systems, segments and countries, diversity types, hop limits, objective, Prospective Cables, service date — stored on the solution and applied to circuit generation, the CRM wizard and the export (§28.21); **TSABuddy rebuilt** on the same engine, live as you type, no LLM (§28.22). |
| 1.10 | 2026-12-03 | **Renamed RouteDemand → RouteForecaster**, the suite's original name, to match RouteBuilder's nomenclature: product name, page title, header, portal card, guide, export file names. The page moves to `/forecaster.html` (the old `/demand.html` redirects, keeping the `#page`); internal file and identifier names (`DemandShell`, `src/demand/`, `rb.demandState` …) are unchanged. Earlier changelog rows keep the new name for readability. |
| 1.9 | 2026-12-03 | **Guide page 11 "Demand Logic"** (§28.20): diagrams of the pipeline, CRM → enrichment, pre-opportunity types, weighting, aggregation / disaggregation, serviceability, and real / target / future / under-discussion sites and cables; reachable from RouteForecaster. |
| 1.8 | 2026-12-03 | **Cables Under Discussion** requirements agreed in interview (§29) — not yet built. |
| 1.7 | 2026-12-03 | **Master Export** (§28.19): one XLSX / CSV-zip with summary tabs (country, country pair, city pair, cable system, segment, PoP, customer) and raw tabs (deals, solutions, circuit options, demand lines); **City pair / Country pair** filters in the slicing menus. |
| 1.6 | 2026-12-02 | Circuit rows list their segments in a code face (§28.18); the solutions map drops its place labels. |
| 1.5 | 2026-12-02 | **Deal map of solutions** (§28.18): a still map with a colour per solution, a colour-plus-pattern per circuit, and a two-level legend that matches the cards. |
| 1.4 | 2026-12-02 | Slicer suggestions use RouteBuilder's type badges (PoPs added); weighted demand shows its working (§28.15). |
| 1.3 | 2026-12-02 | **Usability review** of RouteForecaster (§28.17): page headings and skip link, an 11 px / 4.5:1 / 24 px floor, shared KPI tile and tabular figures, chart totals, drawn nav icons, labelled analytics controls, names no longer squeezed out of the deal list, compact phone header. |
| 1.2 | 2026-12-02 | **Focus on one deal on the map** (§28.16): fade or hide the other demand and the network, bolder deal drawing, zoom to the deal. Deals page documented as list **or** full edit (§28.5). |
| 1.1 | 2026-12-02 | **Circuit options: quick select and full select** (§28.14): a solution resolved only at city level no longer asks for a PoP — all the city's nodes are searched, ranked by RouteBuilder's weighting, and ticked routes added in one go; "Full select" hands the solution to RouteBuilder to generate routes and add the ticked ones to it. **Smart search picker** (§28.15): the search box resolves typed text into customer, cable system or segment, place, seller, architect, segment, vertical or stage filters. |
| 1.0 | 2026-12-02 | **Probability is always a slider or a dropdown, never typed** (§28.13), after a bug where "50%" typed into a probability box was read as not-a-number and stored as 0; **constant saving** (§28.11): every deal field saves itself shortly after it changes (opportunity, lead detail, solution), with a status line, and the weighted demand, summary and deal list follow at once; **return-to-place** (§28.7): a banner in RouteBuilder takes you back to the exact page, deal and filters you left; **carry a map selection across** (§28.12): a picked cable segment or whole cable system becomes a filter shared by Deals, Dashboard and Analytics; end-point picker fixes. |
| 0.9 | 2026-12-02 | **RouteForecaster is its own application** in the RouteSuite (its own page, `forecaster.html`; the portal's third card), at the same level as RouteBuilder and sharing only infrastructure and reference data — not a mode inside RouteBuilder (§28 rewritten). Full-screen UI with a navigation rail; new **Dashboard**; **master–detail** Deals page; deal list redesigned (two-line rows, table when wide) with **edit in place** (close quarter, probability, architect, include-in-forecast, one-click verify); circuits are viewed by handing off to RouteBuilder. |
| 0.8 | 2026-12-02 | (Superseded by 0.9 for the mode idea) **RouteForecaster is a top-level mode** beside RouteBuilder (new §28): the forecast tool is the left panel and the core map draws demand instead of routes. Lead detail simplified (§27): optional, at the bottom of an opportunity, four fields; what a lead type "needs" is advice, never a reason to refuse a save; secondary opportunity fields behind "More fields"; related market intel collapsed and optional. **Deal search now reaches into solutions and circuits** (§28.7): cities, countries, nodes, cable systems and segments, routes and service spec. |
| 0.7 | 2026-12-02 | Lead classification for manual entries (new §27, BR-34–BR-42): driver family → type, evidence, date basis, decision and need-by dates, the watchlist, lifecycle (close-out with reasons, reopen), market intel, probability guidance from measured history, conversion analytics. Also: the Enrichment Wizard no longer indexes a node's city when the node has no country (a branching unit named for a strait broke the simulation). |
| 0.6 | 2026-12-02 | Global enrichment pipeline view (new §26, BR-33): how many deals are complete and how many are not, by level, by demand, and broken down by segment / vertical / close quarter / stage / source / seller / architect. |
| 0.5 | 2026-12-02 | Architect enrichment work queue (new §25, BR-30–BR-32); wizard no longer proposes the same corridor twice when it is named in both the deal name and description. |
| 0.4 | 2026-12-02 | Scale: server-side search, filters, facets and paging for thousands of opportunities; Customer Segment and Vertical from the CRM; slicing analytics; people groupings; bulk writes; explicit CRM-owned vs RouteBuilder-owned fields enforced by the server; 3,000-deal simulation. New §24; BR-26–BR-29. |
| 0.3 | 2026-12-02 | Phases 2–4 built, plus lit / dark fibre / spectrum units, design capacity per FP, customer target / win price and price curves, enrichment levels (unenriched, auto low, auto high, verified), the commit-status CRM field, simulated demand data. New §18–§23; BR-18–BR-25. Supersedes the provisional CRM file (§11) and the 'unenriched deals count at city-pair level' rule BR-16. |
| 0.2 | 2026-12-02 | Phase 1 built. §3, §8–§10, §12, §14 updated to as-built; ALG-06 and ALG-08 refined during the build; new §17 (as-built notes, code map, POC limitations). |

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
| **Prospective Cable** | A cable system on which we hold no rights (lowest ownership tier, below Offnet Resell). |
| **Option share** | Chance that a given circuit option is the one the customer chooses. Shares within a solution total ≤ 100%. |
| **Channel share** | For linked deals, the share of a common need expected to be won through a given deal (direct or a partner). |
| **Linked Group** | A set of deals (direct and indirect) that represent the same underlying customer need. |
| **Weighted demand** | Bandwidth × quantity × probabilities × shares (ALG-01). This is **RouteWise** (below). |
| **RouteWise** | The capacity of the end-to-end circuit, counted once — what we **sell**. A 100G circuit over 2 terrestrial and 2 wet hops is 100G RouteWise (§30). |
| **SegmentWise** | The capacity of every segment the circuit uses, summed, wet and terrestrial apart — what we **build and plan**. The same circuit is 400G SegmentWise: 200G wet + 200G terrestrial (§30). |
| **Demand line** | Weighted demand of one circuit option on one segment, with its attributes (ALG-02). All reporting sums demand lines. |
| **Confidence band** | Firm / likely / speculative grouping of weighted demand by overall probability. |
| **Unmet demand** | Demand we cannot serve: *no presence*, *not on that system*, or *owned but full*. |
| **NDA deal** | A deal whose customer and deal detail is restricted to InfraDev NDA users; its quantities still count everywhere. |
| **Available / Prospective / InfraDev NDA cable** | The three kinds of cable system (§32). Available: we hold rights or can readily lease (contracted or leasable). Prospective: publicly known, no rights of ours (formerly *Target Cable*). InfraDev NDA: confidential, shown by code name. |
| **Locked / fungible demand** | Demand on a cable is *locked* when no option of the solution avoids it, *fungible* when one does (§33). |
| **Lease / IRU** | A solution's commercial construct (§31). A **lease** (the default) is paid monthly; an **IRU** — indefeasible right of use — is paid up front, once. |
| **Free / Reserved / Used** | Segment capacity split (existing RouteBuilder feature): Total = Free + Reserved + Used. Forecasts compare demand with **Free**. |

## 3. Personas and permissions [Built]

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
| Create Prospective Cables | Solution architects | ✔ | ✔ |
| Promote Prospective Cable to a commercial tier | ✘ | ✔ | ✘ |
| Promote Target Site to a PoP | ✘ | ✔ | ✘ |
| Run the weekly CRM import | ✘ | ✔ | ✘ |
| Create / edit Linked Groups | ✘ | ✔ | ✔ (NDA deals) |
| Forecast charts, maps | Totals only | Full + drill-down | Full + drill-down |
| Change confidence band thresholds | ✘ | ✔ | ✘ |

"Own" = the user is the opportunity owner (CRM owner or pre-opportunity creator) or
its assigned solution architect.

**As built:** a user can hold several personas; "view as" can only remove personas
(for checking what a lesser persona sees). Only InfraDev NDA can create a deal under
NDA or change NDA status. Target Sites can be edited or deleted by their creator or by
Forecasting; a Target Site used as an end point cannot be deleted (409). Deleted
Target Sites are kept as tombstones so codes are never reused. In-app role records
(fallback) can be managed by Forecasting or an app admin via `/api/forecast/roles`
(no screen yet). See §17 for the admin-key (POC) identity model.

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
| BR-11 | Prospective Cable segments are excluded from route search unless the user explicitly includes them (demand modelling). |
| BR-12 | Promoting a Prospective Cable to a commercial tier, or a Target Site to a PoP, preserves all demand history attached to it. |
| BR-13 | A City end point is a valid, complete end point. Its route terminates at a cable landing station in that city; metro tail demand is out of scope and not flagged. |
| BR-14 | Won deals are reported as won. They do not change capacity, Reserved or Used. |
| BR-15 | Changes to probability overrides, shares, paths, NDA status and links are audit-logged (who, when, before, after). |
| BR-16 | ~~Unenriched opportunities still contribute demand at city-pair level.~~ **Superseded by BR-18:** unenriched and low-confidence readings do not count. |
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

## 8. Data model [Built]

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

**[Changed in build]** The existing `circuits` list is *kept*: each Project circuit **is**
a circuit option, linked to its solution by three new circuit fields — `solution_id`,
`share` (null = even split) and `share_overridden`. Its `route_snapshot` is the primary
path and `protect_route_snapshot` the protect path. This keeps the existing Projects
screen, SLD and customer documents working unchanged. Other as-built differences:
- `opportunity_id` (existing field) is the CRM opportunity id; no separate `crm_opportunity_id`.
- `crm_probability` also holds the creator's own estimate for a pre-opportunity (labelled
  "Probability %" in the UI); BR-04 is unchanged.
- New field `in_forecast` (bool): Projects saved before forecasting load as `false`
  ("Not yet in the forecast") until someone includes them.
- `linked_group_id`, `crm_fields` and `enrichment_status` storage are deferred to
  Phases 2/4; `enrichment_status` is derived on read.

Code: `backend/app/models.py` (`Project`, `ProjectCircuit`, `ForecastSolution`,
`ForecastEndpoint`, `TargetSite`, `ForecastRole`, `ForecastAudit`).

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

## 9. Algorithms [Built: ALG-01, 03, 06, 07, 08, 10, 11 — others designed]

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

### ALG-06 City end point resolution [Changed in build]
Candidate start/end nodes for route search, best first (code:
`frontend/src/components/forecast/forecastUi.ts` → `candidateNodes`):
1. Nodes in that city that are on at least one cable — landing stations first.
2. If none in the city is on a cable (e.g. Tokyo: its landing stations are in other
   towns), the nearest connected landing stations in the same country, then other
   connected nodes, by distance from the city's nodes.
3. A Target Site end: its nearest on-net PoP first, then nearby connected nodes.
The architect chooses among the candidates. No metro segment is added (BR-13).

### ALG-07 Target Site code
`TGT-` + country (ISO alpha-2) + `-` + first three letters of city (uppercase, ASCII) + `-` + next 3-digit sequence for that prefix. Codes are never reused.

### ALG-08 Target Site duplicate check
Warn when an existing Target Site is within 2 km, **or** its name/facility similarity (normalised, token-sorted) ≥ 0.8 in the same city. Also show the nearest on-net PoP (great-circle distance).

**[Changed in build]** "On-net" for the nearest-PoP check = any node not marked off-net
(by its `on_net` field or its node type `off_net`): most PoPs leave `on_net` empty, so
requiring an explicit `on_net` value picked PoPs thousands of km away.
Code: `backend/app/forecast/logic.py` (`duplicate_candidates`, `nearest_on_net`).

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
`{id: <opaque token>, nda: true, name: "NDA deal", redacted: true, solutions: [quantities only]}` —
removing `customer`, `name`, `opportunity_name`, `crm_opportunity_id`, `notes`, `crm_fields`, `account_manager`, partner names. Aggregates include NDA quantities unchanged.

**As built** (`backend/app/forecast/logic.py` → `redact`, `present`): the opaque id is a
salted SHA-256 of the real id (stable per deployment, `FORECAST_REDACTION_SALT`, default
ADMIN_KEY), so Forecasting can open the redacted deal; solution and option ids are
opaque too, and the per-option shares and weighted figures are kept under the opaque
ids. Solution names are replaced with "<A city> – <Z city>". Also removed: owner,
solution architect, pre-opportunity id, CRM stage, override reason, SLD config, circuit
labels/descriptions and A/Z access configuration. Redaction also applies to the
existing `GET /api/projects` (NDA projects are left out) and every `/api/projects/{id}`
write (404) for users without InfraDev NDA.

## 10. API [Phase 1 built; rest planned]

**Built in Phase 1** (`backend/app/api/forecast.py`; all under `/api`):

| Method | Path | Notes |
|---|---|---|
| GET | `/forecast/me` | Identity, personas, `needs_name` |
| GET | `/forecast/opportunities?scope=mine\|all` | Redacted per viewer |
| POST | `/forecast/opportunities` | Create pre-opportunity (`PRE-YYYY-NNNN`) |
| GET / PUT / DELETE | `/forecast/opportunities/{id}` | `{id}` may be the opaque NDA id (read only) |
| POST | `/forecast/opportunities/{id}/solutions` | |
| PUT / DELETE | `/forecast/opportunities/{id}/solutions/{sid}` | Delete removes its options |
| POST | `/forecast/opportunities/{id}/solutions/{sid}/options` | Body: route snapshot(s), share |
| PUT / DELETE | `/forecast/opportunities/{id}/solutions/{sid}/options/{cid}` | |
| GET | `/forecast/target-sites` | With nearest on-net PoP |
| POST | `/forecast/target-sites/check` | Duplicates + nearest PoP (ALG-08) |
| POST | `/forecast/target-sites` | Code generated (ALG-07) |
| PUT / DELETE | `/forecast/target-sites/{id}` | Delete = tombstone; 409 if in use |
| GET · PUT / DELETE | `/forecast/roles` · `/forecast/roles/{user}` | In-app persona fallback |
| POST | `/routes` (existing) | New body field `include_target_cables` (default false) |

All writes return the whole updated opportunity. **Planned** for later phases:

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

## 12. UI [Phase 1 built]

**As built (Phase 1):** Controls → **Demand Forecast** (desktop and mobile) opens a
full-screen workspace (`frontend/src/components/forecast/`):
- Identity bar: your name (admin-key mode), persona chips, "View as".
- **Deals** tab: list (mine/all, filter; badges for not in forecast, enrichment,
  status, pre-opp; 🔒 for NDA) and the opportunity editor — summary bar (weighted
  demand, probability used, close, enrichment), header fields with override + reason,
  NDA (InfraDev only), solutions with end-point picker (PoP / Target Site / City,
  inline Target Site creation), bandwidth, quantity, protected, lease/IRU, RFS,
  solution probability; circuit options found with route search (protected =
  diverse primary + protect pair; "Include Prospective Cables" toggle), editable shares
  with reset to even, weighted demand per option. NDA deals seen without InfraDev
  show read-only quantities.
- **Target Sites** tab: list with nearest on-net PoP, create with live duplicate
  warning, delete.
- Prospective Cables are drawn dotted and faint on the map; "Prospective Cable (no rights)" is
  an ownership option everywhere ownership is edited.
- Not yet built: Target Site markers on the map and promotion (Phase 3/4), roles
  screen, Enrichment queue, Linked Groups, Import.

**Planned overall:**
- **Forecast workspace** (new top-level tab): My deals, Enrichment queue, All deals (Forecasting/InfraDev), Target Sites, Linked Groups, Import.
- **Opportunity editor**: header (CRM vs override probability, NDA toggle, status), solutions list, per solution the options with share sliders that enforce ≤ 100%, path picker reusing route search with "include Prospective Cables" toggle.
- **End-point picker**: PoP / Target Site / City search; inline "Create Target Site" with duplicate warning and nearest-PoP distance.
- **Analytics**: view selector (§6), filters, charts, demand map layer, drill-down panel.
- **Map**: Target Sites in a distinct marker style; Prospective Cables drawn dashed/faint unless modelling.

## 13. Security [Designed]

- Redaction (ALG-11) enforced in the API for every endpoint returning opportunities, drill-downs or exports.
- Persona checks on every write (§3), server side.
- Audit log for BR-15 fields.
- No LLM or external AI service is called by this module.

## 14. Acceptance criteria and tests [Designed]

### Phase 1 — passing (`backend/tests/test_forecast_phase1.py`, 13 tests)
- T1.1 Creating a pre-opportunity assigns a unique `PRE-YYYY-NNNN` ID.
- T1.2 Option shares default to even and reject Σ > 100% (ALG-03).
- T1.3 A protected option requires two paths; demand lines are emitted on both (BR-07).
- T1.4 A user without InfraDev NDA receives no customer/name/notes for NDA deals from any endpoint (ALG-11), while totals include their quantities.
- T1.5 Target Site creation generates a correct code and warns about a site within 2 km (ALG-07, ALG-08).
- T1.6 Route search excludes Prospective Cable segments by default and includes them when asked (BR-11).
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
| Q5 | Who creates Prospective Cables | Architects and Forecasting; promotion by Forecasting only |

## 16. Risks [Designed]

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Enrichment backlog leaves the forecast thin | Per-architect queue; wizard pre-fill; city-pair fallback (BR-16) |
| R2 | Network changes break saved paths | Recalculate on change; mark `path.valid = false`; queue for re-enrichment |
| R3 | Unstable CRM IDs cause duplicates | Import preview flags likely duplicates for merge |
| R4 | Weighted totals over-trusted | Confidence bands on every chart; drill-down to deals |

## 17. Phase 1 as built — code map and POC notes [Built]

### 17.1 Code map
| Concern | POC location |
|---|---|
| Personas, identity, "view as" | `backend/app/forecast/access.py` |
| Admin-gate bypass for forecast writes | `backend/app/main.py` → `_persona_gated`, SSO claims kept on `request.state` |
| Rules: migration, shares, weighting, visibility, redaction, codes, duplicates | `backend/app/forecast/logic.py` |
| API | `backend/app/api/forecast.py` |
| NDA protection of the existing Projects API | `backend/app/api/projects.py` → `_nda_hidden`, `_guard`; forecast fields preserved on circuit save |
| Storage (JSONB tables `target_sites`, `forecast_roles` (key `username`), `forecast_audit`) | `backend/app/db.py`, `backend/app/data_loader.py` |
| Prospective Cables excluded from search | `backend/app/graph.py` → `build_graph(include_target_cables=False)` |
| Frontend workspace | `frontend/src/components/forecast/*` |
| Identity headers on every request | `frontend/src/api/client.ts` → `setForecastIdentity` (`X-Forecast-User` URL-encoded, `X-Forecast-View-As`) |
| Tests | `backend/tests/test_forecast_phase1.py` |

### 17.2 Configuration
`FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`
(comma-separated IdP groups/app roles), `FORECAST_DEFAULT_SALES` (default true),
`FORECAST_REDACTION_SALT`. See `backend/.env.example`.

### 17.3 POC limitations (address in the enterprise rebuild)
1. **Admin-key mode has no per-user identity.** The admin-key holder gets all three
   personas; everyone else is Sales identified by a self-declared name, so ownership is
   advisory. NDA detail still only reaches admin-key holders. Use SSO (Okta/Entra) for
   real per-user control; the rebuild should require SSO.
2. **Existing Projects screen visibility is unchanged** for non-NDA projects (anyone can
   list them, as before forecasting). NDA projects are hidden. The rebuild should apply
   the §3 Sales scope to the Projects list as well.
3. **Audit log** is append-only in a JSONB table without a viewing screen.
4. Saving an opportunity rewrites the whole Project document (as the Projects API
   always has); the rebuild should use row-level child tables for solutions/options.

---

# Part C — Phases 2–4, units and sample data (v0.3)

## 18. Phase 2 as built — CRM import, enrichment levels, wizard [Built]

### 18.1 Enrichment levels (new business rules)
The goal is for **every opportunity to be verified by a solution architect**. Until
then it carries one of four levels, and only the last two count in the forecast.

| Level | Meaning | Counts |
|---|---|---|
| `unenriched` | No solutions yet | No |
| `auto_low` | Read automatically from CRM text, but not sure | No |
| `auto_high` | Read automatically, both end points matched exactly (or by a taught alias) and the unit/size was stated | **Yes** |
| `verified` | Entered by a person, confirmed in the Enrichment Wizard, or verified with the Verify button | **Yes** |

An opportunity's level is its weakest solution's level. Stored per solution
(`ForecastSolution.enrichment`, `auto_confidence`, `auto_source`, `verified_by`, `verified_at`).

| ID | Rule |
|---|---|
| BR-18 | Only `verified` and `auto_high` solutions contribute demand to any total, chart or ranking. Coverage (deals and demand per level, verified share) is returned with every demand view so the gap is always visible. |
| BR-19 | CRM import auto-enriches new, reappeared and re-worded (name, description, line items changed) opportunities that have no verified solution. A deal with **any** verified solution is never touched by auto-enrichment. Re-running replaces only that deal's earlier automatic solutions. |
| BR-20 | A solution becomes `verified` only by a person: adding it manually, confirming it in the Enrichment Wizard (which replaces automatic readings), or pressing Verify. Verify is refused (422) while a lit solution has no bandwidth or either end point is missing. Editing an automatic solution does not verify it. |
| BR-17 (extended) | Merging a pre-opportunity into its CRM opportunity: the pre-opportunity's solutions, circuit options, notes, solution architect, override and NDA flag carry over; the pre-opportunity gets `status = merged`, `merged_into`, and no longer lists or counts. |

**High-confidence rule (code: `backend/app/forecast/auto_enrich.py` → `classify`):**
`auto_high` iff A-end and Z-end confidence ∈ {exact, alias} **and** service type
and size confidence are both `exact`. Everything else with at least one solution is `auto_low`.

### 18.2 CRM import
Salesforce-style flat file, CSV (UTF-8 with or without BOM; `,` `;` or tab) or XLSX
(first sheet). A full snapshot keyed by opportunity ID; several rows with the same ID
are line items of one opportunity. Code: `backend/app/forecast/crm_import.py`,
`backend/app/api/forecast_crm.py`.

| Field | Accepted column names (case/punctuation ignored; more can be added in Settings → CRM columns) |
|---|---|
| Opportunity ID (required) | Opportunity ID, Opp ID, Opportunity Number, 18 Digit Opportunity ID, Id, CRM ID |
| Name | Opportunity Name, Opportunity, Name, Deal Name |
| Customer | Account Name, Account, Customer |
| Owner / architect | Opportunity Owner (Email), Owner, Account Manager / Solution Architect, SA, Presales |
| Stage | Stage, Opportunity Stage, Sales Stage |
| Commit status | Forecast Category (Name), Commit Status, Forecast Status |
| Description | Opportunity Description, Description, Summary |
| Probability | Probability, Probability (%), Prob (0–100 or 0–1) |
| Close date | Close Date, Expected Close Date, Close Quarter, Fiscal Period (any common date format or `2027-Q3` / `Q3 2027` / `Q3 FY27`) |
| NDA | NDA, Under NDA, Confidential (Yes/True/1/X) — an import can set NDA, never clear it |
| RouteBuilder ID | RouteBuilder ID, Pre-opportunity ID (explicit merge key) |
| Line items | Product, Bandwidth, Quantity, A-End, Z-End, Path / Route, Term, RFS / Required Date, Target Price |

Unmapped columns are kept in `crm_fields` for reference. Stages containing one of
`won_stages` / `lost_stages` (Settings) become `won` / `lost`.

Flow: **Validate** (no writes) returns column mapping, new / changed (field-level diffs)
/ unchanged / absent / reappeared, and likely pre-opportunity matches; **Apply** then
writes. CRM-owned fields only are updated (BR-02): name, description, customer, owner,
solution architect (never cleared by a blank column), stage, commit status, probability,
close quarter, status, raw columns and line items. Matches: explicit (file carries the
RouteBuilder ID, or the pre-opportunity records the CRM ID) are merged unless unticked;
name/customer similarity ≥ 0.75 is only a suggestion, merged only when ticked.
Absent = status `absent`, history and enrichment kept (BR-03).

### 18.3 Enrichment Wizard (ALG-09 as built)
Rule-based; no LLM or external service. `backend/app/forecast/wizard.py`.
1. Fold case/accents, split into words.
2. **Alias rules first** (kinds: end point, cable system, ignore) — taught from the wizard ("Remember that 'SG3' means this") or Settings.
3. Gazetteer, longest phrase first: node ids and names, Target Site ids/names/facilities, node cities, city abbreviations (SG, HKG, TYO, LAX, SYD …); then fuzzy (difflib ≥ 0.85) city names. Cities outrank a node of the same name.
4. Units: lit (`2 x 100G`, `100GE x 4`, `1T`, `500M`); dark fibre (`dark fibre`, `2 FP`, `fibre pair`); spectrum (`quarter/half/third/three-quarter spectrum`, `1/2`, `N GHz` as a share of 4800 GHz C-band); protection words; IRU / lease; term; RFS date; target price.
5. End points pair in reading order. Sources: CRM line items first (one proposal per line), else name + description + CRM columns + notes.
6. Route search per proposal (protected = diverse pair), up to three options, cached per end-point pair.
7. Each field carries a confidence (alias / exact / fuzzy / guessed / missing). The UI never saves without confirmation (wizard apply = verified).

### 18.4 API (Phase 2) — all under `/api/forecast`
| Method | Path | Who | Purpose |
|---|---|---|---|
| GET/PUT | `/settings` | all read / Forecasting write | Bands, horizon, currency, CRM columns, won/lost stages, auto-enrich routes |
| POST | `/import/validate` · `/import/apply` | Forecasting, InfraDev | Multipart file (+ `merges` JSON on apply) |
| GET | `/import/history` | same | Applied batches |
| POST | `/opportunities/{id}/merge` | editors | Merge a pre-opportunity into a CRM opportunity |
| POST | `/opportunities/{id}/verify` | editors | Verify all or listed solutions |
| POST | `/opportunities/{id}/auto-enrich` · `/auto-enrich` | editors / Forecasting | Re-read one / every unverified deal |
| POST | `/wizard/{id}` · `/wizard/{id}/apply` | editors | Proposals with route options; apply creates **verified** solutions, replacing automatic ones |
| GET/POST/DELETE | `/alias-rules[/{id}]` | all / creator or Forecasting | Taught wording |

## 19. Phase 3 as built — analytics [Built]

Code: `backend/app/forecast/demand.py` (pure functions), `backend/app/api/forecast_analytics.py`;
UI `frontend/src/components/forecast/AnalyticsTab.tsx`, `charts.tsx`, `DemandMap.tsx`.

### 19.1 Demand lines (ALG-02/05 as built)
A **service** is one circuit option of one counted solution (BR-18) with its weighted demand
(ALG-01) in both units, its quarter (`rfs_quarter`, else close quarter, else now), confidence band
(`firm` ≥ 75%, `likely` ≥ 40%, else `speculative`, from P(opportunity) × P(solution); `won` for won deals),
primary path and — for protected solutions — protect path. A solution with no options is one unrouted service.

Groupings: `system` (once per path per system), `segment` (full demand on every segment of every path),
`city_pair`, `country_pair`, `site`, `reason`, `customer` (once per service). Series are cumulative
(running sum, with demand that started before the window carried in) and new-per-quarter; verified:
cumulative = running sum of new.

**Reason (serviceability), per service:** an end at an unpromoted Target Site → `no_presence`;
a path over a Prospective Cable segment → `not_on_system`; no options → `unrouted`; else `serviceable`.
Separately, per segment and quarter, cumulative demand (as capacity, excluding won) above the segment's
Free capacity is "owned but full" (`excess_gbps`; `first_full` quarter).
**What-if:** `assume_sites` treats those Target Sites as popped out, `assume_cables` (system or segment ids)
treats those Prospective Cables as leased; the response also returns the baseline for comparison.

### 19.2 Endpoints
| Method | Path | Notes |
|---|---|---|
| GET | `/demand` | `group_by`, `from`, `to`, `bands`, `include_won`, `service_type`, `commercial`, `source`, `assume_*`; returns groups with series, totals, coverage, overall |
| GET | `/demand/drilldown` | Top contributing opportunities for one group and quarter; NDA deals shown as "NDA deal · quantities"; deals the viewer may not see roll into `others` |
| GET | `/unmet` | By-reason series; Target Site and Prospective Cable rankings; owned-but-full segments; what-if |
| GET | `/price-curve` | See §21.3 |
| POST | `/target-sites/{id}/promote` | Site → existing PoP (Forecasting/InfraDev). Demand at the site resolves to the PoP from then on (BR-24) |
| POST | `/target-cables/promote` | Prospective Cable segments → a commercial tier (Forecasting). Saved paths keep their segment ids, so history follows |
| GET | `/audit` | Change history (BR-15); NDA deals' events hidden without InfraDev NDA |

Totals include NDA quantities for everyone (BR-09). `customer` grouping and the audit log are Forecasting/InfraDev only.

### 19.3 Views (frontend)
**Demand** (ranked list + stacked-by-confidence quarters chart; click a quarter for the top 10 deals; segment free-capacity
line and FULL flag), **Unmet demand** (reason cards and chart, Top Target Sites and Prospective Cables with what-if tickboxes,
owned-but-full list), **Map** (segment thickness = demand, colour = headroom against Free, Target Site circles, quarter
slider; lines follow segment ocean waypoints and unwrap at the antimeridian), **Price** (§21.3). Every chart has a hover
tooltip and "Show as table". Filters: units, cumulative / new, quarter range, service type, lease / IRU, bands, include won.
Chart colours follow the validated data-viz palette (ordinal blue for confidence bands; first four categorical slots for reasons).

## 20. Phase 4 as built — linked deals [Built]
Code: `backend/app/api/forecast_groups.py`, `frontend/.../LinkedTab.tsx`. Forecasting / InfraDev only; NDA members need InfraDev NDA.
- `LinkedGroup{id, name, members[{opportunity_id, role direct|indirect, partner}]}`; a deal is in at most one group (`Project.linked_group_id`).
- Linking: exactly one direct deal. Indirect solutions default to `channel_share = 0` and `duplicates_solution = "<deal id>/<solution id>"` of the direct solution with the same city pair and service type (or the direct deal's only solution) — **100/0/0**. Shares can be changed (e.g. 60/40).
- **ALG-04 / BR-08 as built:** for each need — the direct solution, plus every solution whose `duplicates_solution` points at it — `Σ channel_share ≤ 1 + 1e-9`; saves that break it return 422. Weighted demand multiplies `channel_share` (ALG-01), so a linked RFP bid four ways counts once. Dissolving a group resets every member to standalone at 100%.

## 21. Units, design capacity per FP, prices [Built]

### 21.1 Service types (BR-21)
`ForecastSolution.service_type`: **`lit`** (capacity: `bandwidth_gbps` per circuit), **`fibre`** (a dark fibre pair per circuit),
**`spectrum`** (`spectrum_fraction` of a fibre pair per circuit — ⅛, ¼, ⅓, ½, ¾, 1). `quantity` multiplies each.
Weighted demand is held in two units, **lit Gbps** and **fibre pairs (FP)**; a solution has one of them (the other is 0):
`weighted = unit × quantity × P_opp × P_sol × option share × channel share`. Spectrum without a fraction is rejected.

### 21.2 Design capacity per FP and aggregation (BR-21)
`CableSystem.design_capacity_per_fp_t` (Tbps one fibre pair is designed to carry), overridden per segment by
`CableSegment.design_capacity_per_fp_t`; edited in Reference Data (API fields on systems and segments).
Every view can show demand three ways: **separate** (`1.5 FP + 2 T lit`), **all as capacity** (`eq_gbps = Gbps + FP × design × 1000`), or
**all as fibre pairs** (`eq_fp = FP + Gbps ÷ (design × 1000)`). A system or segment group uses its own design capacity; a city/country pair
or site uses the lowest design capacity along the option's primary path. Demand that cannot convert (no design capacity) is returned as
`unconv_gbps` / `unconv_fp` and shown with `*`.

### 21.3 Prices and the price curve (BR-22)
Per solution: `target_price` (what the customer wants to pay), `win_price` (agreed once won), `price_basis` (`monthly` for leases/MRC or `one_off` for IRUs/NRC),
per circuit, in `ForecastSettings.currency`. **NDA deals' prices are deal detail** (removed for viewers without InfraDev NDA).
`GET /price-curve?group_by&key&unit&basis&quarter`: one point per **solution** on the route (its options' weighted quantities add up), price per unit
(per Gbps or per FP; lit and fibre prices convert through design capacity), sorted highest price first with a running total — the demand curve.
`supply` is the Free capacity in the same unit: a segment's own, a system's tightest segment, or for pairs the best routed option's bottleneck.
The UI draws the staircase against a dashed Free-capacity line and says at which price the Free capacity is used up. The axis is cut at 4× Free capacity when one deal dwarfs the rest.
Revenue/business cases beyond this remain future work.

### 21.4 Other new fields
`Project.crm_commit_status` (Salesforce forecast category: Commit / Best Case / Pipeline / Omitted — shown, not used in the maths), `Project.description`,
`crm_fields`, `crm_lines`, `crm_last_seen`, `merged_into`, `linked_group_id`, status `merged`. New documents: `ForecastSettings`, `AliasRule`, `CrmImportBatch`, `LinkedGroup`
(tables `forecast_settings`, `forecast_alias_rules`, `forecast_imports`, `forecast_linked_groups`). Customer slicing: `group_by=customer` (§19.2).

## 22. Simulated demand data [Built]
Code: `backend/app/forecast/sample_data.py`, `backend/app/api/forecast_sample.py`, Settings → "Simulated demand" (InfraDev NDA only).
Everything is fictional (invented customers for BFSI, manufacturing, technology, carrier, OTT, hyperscaler and multinational sectors).
`POST /forecast/sample-data` starts a **background job** (about 90 s: a route search per corridor) and the page polls `GET /forecast/sample-data`.
It creates: 6 Target Sites (`created_by = sample-data`); a planned Prospective Cable (`SIM-TGT-JAVA`, Jakarta–Perth); design capacity per FP on systems with none; alias rules;
~53 CRM opportunities imported **through the real import** from a generated week-1 snapshot (including won, lost, NDA, line-item RFP, dark fibre, spectrum, text-only, vague);
13 manual pre-opportunities with routed options (simplex, protected, dark fibre, spectrum, Target Site and Prospective Cable demand, override with reason, NDA, a merge candidate);
a linked RFP group (direct + two partner bids); simulated architects have verified about a third.
`GET /forecast/sample-data/crm-snapshot?week=2` downloads next week's file (changed probabilities, won/lost, 3 dropped, 3 new, 1 explicit merge) to try the import diff.
`DELETE` removes everything tagged (`sim-` ids, opportunity ids `0068s…SIM`, `SIM-` segments/systems, the sample Target Sites) and resets design capacities it set.
Not for production: remove it before real data is loaded.

## 23. As-built notes and POC limitations (v0.3)

### 23.1 Code map (additions to §17.1)
| Concern | POC location |
|---|---|
| Enrichment levels, auto-enrichment, route cache | `backend/app/forecast/auto_enrich.py` |
| CRM parsing, mapping, diff, merge | `backend/app/forecast/crm_import.py` |
| Enrichment Wizard rules | `backend/app/forecast/wizard.py` |
| Demand lines and aggregation | `backend/app/forecast/demand.py` |
| Linked-deal rules (ALG-04) | `backend/app/forecast/logic.py` (`channel_errors`, `match_direct_solution`) |
| APIs | `backend/app/api/forecast_crm.py`, `forecast_analytics.py`, `forecast_groups.py`, `forecast_sample.py` |
| UI | `frontend/src/components/forecast/` — `ForecastWorkspace`, `AnalyticsTab`, `charts`, `DemandMap`, `ImportTab`, `LinkedTab`, `SettingsTab`, `EnrichmentWizard` |
| Tests | `backend/tests/test_forecast_phase1.py` (13), `test_forecast_phase2_4.py` (26), `test_forecast_sample_data.py` (1) |

### 23.2 Test coverage added (spec §14)
T2.1 re-import never changes enrichment · T2.2 absent / reappeared · T2.3 wizard readings, taught aliases · T2.4 pre-opportunity and CRM count once ·
enrichment levels (only verified + high count; low and unenriched excluded; verify needs completion; never overwrite verified) ·
T3.1 reconciliation · T3.2 cumulative = running sum of new · T3.3 drill-down totals, NDA redaction · T3.4 unmet reasons ·
owned-but-full · Prospective Cable and Target Site promotion · customer view restricted · price curve ordering and supply ·
T4.1 channel shares over 100% rejected · T4.2 linked RFP counts once · fibre/spectrum weighting and design-capacity conversion ·
sample data load, week-2 import, clean removal.

### 23.3 Limitations to address in the rebuild
1. Admin-key identity is self-declared (see §17.3). The rebuild should use SSO groups for the three personas.
2. **Auto-enrichment runs route searches inside the import request** (1–3 s per distinct end-point pair, cached within one import). A large first import can take minutes; the enterprise rebuild should queue it. Sample-data loading is the same, run as an in-process thread whose status lives in memory (per process).
3. Demand is recalculated on every read from the stored opportunities (no materialised demand-line table) — fine for hundreds of deals; materialise for thousands.
4. Price curves use each deal's target price as stated; there is no currency conversion, discounting or term normalisation beyond monthly vs one-off.
5. The demand map draws segments straight or via ocean waypoints, not the KML cable geometry.
6. Open: the real CRM export's column names (the sample file is a stand-in — send an anonymised export and the aliases in §18.2 / Settings → CRM columns will be aligned).

---

## 24. Scale (~3,000 opportunities, ~100 sellers, ~50 architects) [Built]

### 24.1 Who owns which data (BR-26, BR-27) — the rule behind the whole feature
| | **From the CRM** | **RouteBuilder (enrichment)** |
|---|---|---|
| Nature | Read-only in RouteBuilder | Entered and edited by people |
| Lifetime | **Replaced by every weekly import** | **Kept permanently**; an import never changes, replaces or removes it |
| Fields | Opportunity name, customer, seller (owner), solution architect (when the CRM supplies one), **customer segment, vertical (industry)**, stage, commit status, probability, close date, open / won / lost, CRM opportunity ID, description, line items, every other column | Solutions and circuit options, enrichment level and verification, probability override and reason, notes and intel, NDA flag, in-forecast flag, prices, Target Sites, linked groups, merged pre-opportunities, alias rules |
| Pre-opportunities | n/a — entered in RouteBuilder, so every field is editable | all of it; carries over to the CRM opportunity on merge (BR-17) |

| ID | Rule |
|---|---|
| BR-26 | On a CRM opportunity the server **refuses** (422) any change to a CRM-owned field (`name, customer, close_quarter, crm_probability, status, opportunity_id, segment, vertical, owner, account_manager`); re-sending the current value is not an edit. The solution architect is the CRM's value when supplied; it can be set in RouteBuilder only while blank. |
| BR-27 | The UI states ownership everywhere: a "🔒 From the CRM · read-only — replaced by every weekly import" panel and a "✎ RouteBuilder · kept permanently" panel in the deal editor; `CRM` / `RB` tags on list columns and filters; an explanation on the CRM import screen. A re-import is shown to change CRM fields only. |

### 24.2 Customer Segment and Vertical (BR-28)
`Project.segment` and `Project.vertical` are CRM-owned (import columns `Segment` / `Customer Segment` / `Account Segment` …, `Industry` / `Vertical` / `Sector` …;
more names in Settings → CRM columns). They are free text as the CRM states them. They are **filters** (Deals list and Analytics), **search fields**
(`segment:enterprise`, `vertical:bfsi`) and **groupings** of demand (`group_by=customer_segment`, `group_by=vertical`). "Segment" in the old
`group_by=segment` means a *cable* segment; the UI labels them "Cable segment" and "Customer segment". An NDA deal's segment and vertical are
deal detail: they are removed from redacted rows, and its quantities fall in an "NDA deals" bucket unless the viewer is InfraDev NDA.

### 24.3 Searching and filtering (BR-29)
`GET /api/forecast/deals` (code: `backend/app/forecast/search.py`, `backend/app/api/forecast_search.py`) returns one **page** of slim rows (no circuits or route
snapshots), the **totals** over the whole match, and **facet counts**; the browser never loads the book. Parameters: `q`, `scope=mine|all`, multi-value
`owner, architect, stage, commit, status, level, source, segment, vertical, close, service`, `prob_min, prob_max, nda, linked, in_forecast, protected`,
`sort` (name, customer, owner, architect, stage, segment, vertical, probability, close, demand, level, updated), `dir`, `offset`, `limit` (≤ 200), `facets`.

**Query language** (one box): `tokyo bank` (all words), `"global rfp"` (phrase), `owner:priya` (a field: id, name, customer, owner/seller, sa/architect, stage, commit,
status, level, source, segment, vertical/industry, quarter/close, solution, service, notes, description), `-lost` / `-stage:closed` (exclude), `prob>=50`,
`gbps>=400`, `fp>=1`. Plain words search name, customer, IDs, seller, architect, stage, commit status, segment, vertical, **solution names (so a city finds deals)**,
description and notes.

**Facets** are counted with every *other* filter applied (a picker shows what choosing a value would return); selected values stay listed so they can be removed.
**Persona and NDA are server-side:** sellers see only their own deals; Forecasting sees all, NDA deals as quantities only; a redacted NDA deal never matches a word or a
field term and fails any filter on a restricted dimension (seller, architect, stage, commit, segment, vertical, linked), but matches open ones (status, level, source,
close quarter, probability, service) so totals stay honest. Blank and hidden values always sort last.

### 24.4 Slicing analytics
Every analytics endpoint (`/demand`, `/demand/drilldown`, `/unmet`, `/price-curve`) accepts the **same deal filters** as `/deals`, so a slice is exactly a list you can open
("Show these deals"). Aggregate charts cover every deal regardless of the viewer's own deals (§3); slicing by seller, architect, stage, commit status or search text, and the
groupings `customer`, `owner` and `architect`, are for Forecasting / InfraDev only (403 otherwise), so a seller cannot read others' pipeline out of totals.
New groupings: `customer_segment`, `vertical`, `owner` (seller), `architect` (solution architect workload).

### 24.5 Performance and writes
- Bulk writes: `upsert_projects`, `delete_projects`, bulk audit append; a CRM import writes once, not per deal. Saving one deal updates the in-memory list in place instead of reloading every project.
- Measured on 3,200 deals (58 MB of data), POC file mode: deal page + facets 0.03–0.3 s; one deal 0.02 s; demand views 0.1–0.4 s warm (≈1 s cold); a 3,000-row import is a background-quality job (route search per distinct corridor).
- Demand services are cached against the identity of the loaded data and the settings, so dragging a slider or switching a tab does not recompute them.
- Import preview shows the first 150 rows of each list and says how many more.
- The import no longer writes one audit event per new deal (the batch record lists them); changes to status, probability, NDA and close quarter are still audited.

### 24.6 Simulated data at scale
Settings → "Load at scale (3,000 deals)": ~3,000 CRM opportunities through the real import (100 sellers, 50 architects, ~670 customers, 11 verticals, 6 segments,
every enrichment state, RFPs of 2–8 lines, dark fibre and spectrum for hyperscale accounts, won / lost, ~1.5% NDA), ~213 pre-opportunities, the demo extras, and about 40% of
high-confidence deals verified. About six minutes (a route search per distinct corridor; cached for repeat loads). The week-2 snapshot download changes ~20% of probabilities,
drops 48 deals and adds 43, at scale.

### 24.7 Code map and tests
Search `backend/app/forecast/search.py`, `backend/app/api/forecast_search.py`; analytics filters `backend/app/api/forecast_analytics.py`; bulk writes `backend/app/data_loader.py`;
UI `frontend/src/components/forecast/` — `DealsTab`, `FilterBar`, `FacetPicker`, `DealPicker`, `OwnershipNote`, `OpportunityEditor` (CRM / RouteBuilder panels), `AnalyticsTab` (slice).
Tests: `backend/tests/test_forecast_search.py` (query language, filters and facets, sorting and paging, personas and NDA, segment / vertical groupings and slicing, CRM read-only and
enrichment persistence across imports, bulk writes, 3,000-deal responsiveness).

### 24.8 Limitations
Facet counts are recomputed per request (≈11 passes over the book): fine at thousands, index or materialise for tens of thousands. The deal list holds one page at a time, so
Previous / Next in a deal moves within the current page. Segment and Vertical are free text (no controlled vocabulary or hierarchy between them).

---

## 25. Architect enrichment work queue [Built]

The goal (§18.1) is every opportunity **verified** by a solution architect. The queue is each architect's list of what is left, ordered so the most valuable work comes first, with the reason each deal is not yet counted.
Code: `backend/app/forecast/queue.py`, `backend/app/api/forecast_queue.py`; UI `frontend/src/components/forecast/QueueTab.tsx` (tab **Enrichment queue (N)**, N = deals waiting on you).

### 25.1 What is queued and whose it is (BR-30)
A deal is in an architect's queue when **its solution architect is that person** (the CRM's value, or one set in RouteBuilder while the CRM leaves it blank — §24.1), it is **open**, **in the forecast**, not merged, **not yet verified**,
and the viewer may edit it (an NDA deal needs InfraDev NDA). Deals with no architect form the **unassigned** bucket.

| State | Level | Meaning | Counts in the forecast |
|---|---|---|---|
| Not started | `unenriched` | nothing recognisable in the CRM text | No |
| Needs completing | `auto_low` | read automatically but unsure | No |
| Ready to verify | `auto_high` | exact matches; waiting for the architect to confirm | Yes |

### 25.2 Ordering (BR-31)
`priority = demand × urgency × (0.5 + probability)`; demand is weighted demand (lit Gbps + 1,000 per fibre pair), at least 20 so a deal with nothing read yet is not buried; urgency is 3 if it closes this quarter or is late, 2.5 next quarter, 1.8 the quarter after, else 1.
Also sortable by close quarter, largest demand, and ready-first. Each item carries plain-words **reasons** ("A-end matched approximately", "no size stated", "service type guessed", "No route options yet" for a ready deal, "Nothing recognisable in the CRM text").

### 25.3 Working the queue
Open a deal beside the list; the **Enrichment Wizard opens by itself** (and scrolls into view) for deals not yet ready; **Verify & next** confirms every reading and opens the next; **Skip** moves on; **Open in Deals** goes to the full list.
**Ready to verify** deals can be confirmed with an inline **✓ Verify**, or all together with **Verify all N ready…** after an explicit confirmation ("you are confirming that the automatic readings are correct"). A deal can be verified only as it stands: every
unverified solution needs both end points, and lit solutions a bandwidth (BR-20); bulk verify skips and reports any that cannot (BR-32). Verified readings are RouteBuilder's own data and a weekly CRM import never overwrites them (§24.1).
**Unassigned** deals show an "Assign an architect…" box (with the known architects suggested); it works only while the CRM leaves the architect blank (BR-26).
Progress is shown as "8 of 24 open deals verified (33%) · 8 in the last 7 days" and the demand still waiting on verification.

### 25.4 Forecasting view
**Everyone's workload** (Forecasting / InfraDev): per architect — verified of open deals with a bar, ready / needs completing / not started, waiting demand, urgent deals (closing this quarter or next), earliest close, verified in the last 7 days — plus the unassigned row. Click a row to open that architect's queue. An architect cannot open anyone else's queue or the overview (403).

### 25.5 API
| Method | Path | Notes |
|---|---|---|
| GET | `/forecast/queue?architect=me\|<name>\|unassigned&state=&sort=&offset=&limit=` | a page of items, `counts`, `progress`, `pending`, `ready_ids` |
| GET | `/forecast/queue/architects` | workload per architect and totals (Forecasting / InfraDev) |
| POST | `/forecast/queue/verify` `{ids}` (≤ 200) | bulk confirm; returns `verified` and `skipped` with reasons |

### 25.6 Performance and tests
3,000 deals across 50 architects: a queue page and the whole workload overview together in well under 4 seconds (tested). Tests: `backend/tests/test_forecast_queue.py` (states and reasons, priority and sorts, who may open whose queue incl. NDA, progress after verify,
bulk verify skipping what cannot be confirmed, assigning an architect, workload overview, scale).

### 25.7 Limitations
Priority is a transparent heuristic, not a forecast of effort; a deal's reasons come from the stored automatic reading, so a deal never read (unenriched) can only say so. A verified deal is not re-queued when a later CRM import changes its text (a "re-check" signal is a possible next step).

---

## 26. Global enrichment pipeline view [Built]

"How far through enrichment are we, and where is the gap?" — for every **open deal in the forecast**. Code: `backend/app/api/forecast_pipeline.py`; UI `frontend/src/components/forecast/PipelineTab.tsx` (tab **Enrichment pipeline**), with the shared `SliceBar` and `useFetch`.

### 26.1 What it shows (BR-33)
**Complete = verified** (§18.1); **not complete** = everything else, split into *ready to verify* (`auto_high`), *needs completing* (`auto_low`) and *not started* (`unenriched`). The view has:
1. **Headline cards** — open deals, complete (count and %), not complete (with the three-way split and a "Show these deals" link), and **demand waiting on verification** against demand counted now, plus how many incomplete deals close this quarter or next.
2. **The pipeline bar** — the four levels side by side (verified first), each a button that opens exactly those deals in the Deals tab.
3. **Breakdown** — the same bar per group, with deals, % verified, **not complete**, waiting demand and closing-soon, for any of: customer segment, vertical, close quarter, CRM stage, source (CRM / pre-opportunity), seller, solution architect. Sortable; **click a row to see that group's incomplete deals** in the Deals tab.
4. **Deals verified each week** (last 12 weeks, from each deal's latest verification date) and the **biggest incomplete deals** with their reasons (same ordering as the architect queue, §25.2).

### 26.2 Slicing and who sees what
Takes the same deal filters as `/deals` and the analytics (§24.4), so any view can be limited to, say, "Enterprise · BFSI · closing this quarter". Counts cover every deal regardless of whose it is (aggregates, §3);
**breakdown by seller or architect, and slicing by seller / architect / stage / text, are Forecasting / InfraDev only (403 otherwise)**. A deal under NDA is counted, falls in an "NDA deals" bucket for any restricted breakdown unless the viewer is InfraDev NDA, and shows only as "NDA deal" with no reasons in the biggest-deals list.
Ownership is stated on the screen: enrichment level is RouteBuilder's (kept permanently); segment, vertical, stage and seller are read-only CRM values replaced weekly (§24.1).

### 26.3 API
`GET /forecast/pipeline?group_by=segment|vertical|close|stage|source|owner|architect&weeks=12` + deal filters → `{totals{deals, by_level, verified_share, not_complete, waiting_gbps/fp, counted_gbps/fp, urgent_incomplete}, groups[{key, label, value, deals, by_level, verified_share, not_complete, waiting_*, urgent_incomplete, earliest_close}], weekly[{week, verified}], top_incomplete[…], as_of}`. `value` is the filter value for click-through (`null` for blank or NDA buckets, which cannot be clicked through).

### 26.4 Tests and limits
`backend/tests/test_forecast_pipeline.py`: totals by level, verifying moves deals to complete and into the weekly trend, breakdowns and biggest-incomplete ordering, slicing equals the deal list, people breakdowns / NDA / permissions, 3,000 deals across 50 architects in well under 4 s.
Limits: the weekly trend counts deals *currently* verified by their latest verification date (it does not reconstruct history of deals since closed or removed); the pipeline is a current snapshot, not a stored history of past weeks' completeness (snapshotting it each import is a possible next step).

---

## 27. Lead classification for manual entries [Built]

A B2B infrastructure sale runs 12–36 months, and most demand is visible long before it is a CRM opportunity. A manual entry therefore says **what is driving it**, **how sure we are it is real**, and **when**, along independent dimensions — not one status. Probability and dates stay **hard, manually-entered fields**; the system only offers guidance. Code: `backend/app/forecast/lead_taxonomy.py` (the lists), `lead_stats.py` (history), `backend/app/api/forecast_leads.py` (endpoints), the classification fields in `forecast.py`; UI `LeadFields.tsx`, `LeadsTab.tsx`, `IntelPanel.tsx`, `leadCatalogue.ts`. Everything here is RouteBuilder's own data, kept permanently; the CRM is never changed by it.

### 27.1 Two kinds of record
- **Demand signal** — a pre-opportunity with a route and quantity (what §8 already models), now classified.
- **Market intel** — qualitative knowledge with no quantity: a competitor's move, a cable consortium forming, a rule change. It attaches to customers, places (city / Target Site / PoP) and cable systems, appears beside related deals, and can **spawn** demand signals. Intel is never part of the forecast on its own.

### 27.0 Keep it light (v0.8)
The sales force is busy and the forecast depends first on the core mechanics — probability, solutions and the cables they use — so the classification must never get in the way:
- **Optional, at the bottom.** On an opportunity it is a single collapsed line, *More about this lead (optional)*, below the solutions, with four fields: what is behind it, how sure we are, decision expected, who told us. Date basis, need-by date, heard-on and competitors stay on the record and in the API but are not on the form (saving the lead section sends only the four, so it never disturbs them).
- **Nothing blocks a save**, and a lead with no classification at all behaves exactly as before.
- **One quiet line of guidance** next to the probability once a type is chosen ("Usually 40–70% for this kind of lead", plus how past leads turned out when there is enough history). It never fills the probability in.
- **Related market intel** is one collapsed, optional line ("2 related market notes") that expands on request. The *Signals & intel* tab is last-but-two in the tab bar and is for people who want the analysis.
- The rest of the opportunity form follows the same rule (§28.5).

### 27.2 Taxonomy: family → type (BR-34)
Seven families, 31 types (the lists are code, in `lead_taxonomy.py`; the API serves them at `GET /forecast/lead-classes`, so a rebuild changes them in one place). Each type has a plain description, a `kind` (`demand`, `intel` or `both`), a **typical probability range** (guidance), the fields it **requires**, and whether it **defaults to the watchlist**.

| Family | Types |
|---|---|
| Customer procurement | RFP/RFI pre-alert · RFP in preparation · budgetary quote request · customer-stated requirement · shared capacity plan · technical workshop or trial |
| Existing-account lifecycle | contract/IRU expiry or renewal · growth on existing circuits · migration or consolidation · win-back · upsell/cross-sell · our own capacity-exhaustion trigger |
| Customer project | data-centre campus or cloud-region launch · new plant, office or customer M&A |
| Market and ecosystem | new cable or consortium forming · data-centre opening near a Target Site · landing/licence/sovereignty rule change · government or sovereign programme · outage-driven diversity demand |
| Competitor | competitor win/loss at a customer · incumbent contract expiring · price move or new product · capacity shortage or outage · exit or divestment |
| Channel and referral | partner/reseller referral · carrier capacity-swap interest · public tender notice |
| Weak or speculative | rumour · conference/market chatter · press, hiring or job-ad signal · account-team hunch / white-space target |

`requires` keys: `customer`, `decision_date`, `evidence_source`, `competitors`, `route_or_site`. **From v0.8 these are advice only** — the catalogue still lists what each type would ideally have, but the server never refuses a save for a missing one (a busy salesperson must be able to jot a lead down with only a name). A wrong *value* (an unknown type or evidence code, a malformed date) is still a 422.

### 27.3 Evidence — how sure we are it is real (BR-35)
Five levels, separate from probability: *confirmed in writing*, *confirmed verbally by the customer*, *reliable third party*, *our own inference*, *rumour* — plus a free-text **source** (who or what) and a **heard on** date (defaults to today on create). Evidence does not change probability or demand arithmetic; it drives the watchlist default (§27.4), a badge in lists, and the evidence breakdown in §27.9.

### 27.4 The watchlist (BR-36)
A **watchlist** signal is an open pre-opportunity with `in_forecast = false`. It is visible everywhere, **excluded from the firm totals**, and gets its own demand band `watchlist` (§9). Default for a new entry: `in_forecast = false` if the type is in the Weak/speculative family **or** the evidence is *rumour*; otherwise true. The creator can override either way ("Include in the forecast" — explicit choice is stored). Analytics add the band only when asked (`include_watchlist=true`; UI: **Include watchlist (upside)**), and it is excluded from the "full capacity" totals so it never inflates what we say we can serve. Moving a signal on or off the watchlist is audit-logged like any `in_forecast` change.

### 27.5 Dates (BR-37)
Three separate fields: **decision date** (when the customer decides), **need-by date** (when they want service), and a **date basis** saying how much to trust them: *hard*, *customer-stated quarter*, *our estimate*, *placeholder*. Timing for demand is `solution RFS quarter → need-by quarter → close quarter → current quarter` (first that exists). For a pre-opportunity the close quarter is **derived from the decision date**; for a CRM deal the CRM's close quarter is never overwritten. Estimate and placeholder dates are counted as **untrusted** in §27.9.

### 27.6 Probability stays manual — guidance only (BR-38)
The probability box is never auto-filled. Beside it the screen shows (a) the type's **typical range** and (b) once the class has **≥ 5 decided signals**, what actually happened: the share that were won and the share that reached the CRM. Below that threshold it says there is not enough history yet and shows no measured figure.

### 27.7 Lifecycle and learning (BR-39, BR-40)
A signal moves: **open → shaped → in the CRM (merged) → won / lost**, or is **closed out** without becoming a deal.
- `POST /opportunities/{id}/close-out {outcome: lost|retired, reason, note}` — pre-opportunities only; the reason is one of: went to a competitor · cancelled by the customer · timing slipped · no longer relevant · duplicate · other (`absorbed_into_crm` is reserved for merges). The signal stays on record with `retired_reason` / `retired_on`, stops counting, and a line is appended to its notes. `POST /opportunities/{id}/reopen` reverses it.
- **Merge (BR-17) carries the classification over**: the CRM deal receives driver, evidence, source, heard-on, date basis, need-by date, source intel and competitors **if it has none of its own**; the merged signal is marked `retired_reason = absorbed_into_crm`. This is what lets the system say how long signals of each kind take to reach the CRM and how often they win.
- **Stale** (BR-41): an open signal untouched for `stale_days` (setting, default 45, 7–365) is flagged and listed so someone confirms, re-dates or closes it. Searchable as the *Stale signals* quick view and `stale` filter.

### 27.8 Market intel (BR-42)
Fields: headline, type (any family), detail, evidence + source + heard on, an optional **effective date** with its basis, **impact** (more demand · less demand · price pressure · threat · opportunity to displace · context only), competitors, customers, places (city / Target Site / PoP), cable systems, status (open · actioned · expired), NDA flag. IDs `INT-YYYY-NNNN`.
- **Visibility:** intel is shared knowledge — everyone sees it, except NDA intel which only InfraDev NDA sees. Edit/delete by its creator or Forecasting.
- **Related intel:** `GET /forecast/intel/related?customer=&cities=&sites=&systems=` returns open intel for the same customer, city, Target Site or system, ranked by how many ways it matches, then evidence, then recency; a deal's editor shows it with the reason ("same customer", "same city" …).
- **Spawn:** `POST /forecast/intel/{id}/spawn` raises a demand signal that inherits the intel's evidence and source, records `source_intel_id`, applies the type's watchlist default, and marks the intel *actioned*. The probability is still the person's to set.

### 27.9 Analytics (the **Leads & intel** tab)
`GET /forecast/lead-analytics` (takes the shared deal filters) → open signals by **driver family and type**, **evidence**, **date basis**, `untrusted_dates` (placeholder + estimate), `watchlist` (deals, demand, by family), `stale` (count + the ten most idle), `unclassified`, and `conversion`.
**Conversion** per type and family, over *signals with a lead type*: states are open / retired / lost / won / converted (a converted signal's outcome is its CRM deal's: in progress, won or lost). `resolved` counts decided signals; `conversion_rate` = decided signals that reached the CRM ÷ resolved; `win_rate` = wins ÷ (wins + losses); `avg_days_to_convert`; top reasons. `MIN_SAMPLE = 5` decided signals before a rate is offered as guidance — the table still shows smaller classes, marked "few". CRM deals still in progress are excluded from both sides of conversion so an unresolved deal cannot flatter or depress a rate.
`GET /forecast/lead-classes` returns the lists plus per-class stats; `GET /forecast/intel` lists/searches intel (q, family, type, impact, status, competitor, customer, paging).

### 27.10 Search and filters
`/deals` and every analytics endpoint accept `lead_family`, `lead_type`, `evidence` (repeatable), `watchlist=yes|no`, `stale=yes|no`; facet dimensions `lead_family`, `lead_type`, `evidence` give live counts (restricted for NDA like other facets). Query terms: `lead:`/`type:`, `family:`, `evidence:`, `competitor:`. Quick views: **Watchlist**, **Stale signals**. Each deal row carries `watchlist`, `stale`, `lead_family`, `lead_type`, `evidence`, `decision_date`, `days_idle`.

### 27.11 NDA
Classification fields (type, evidence, source, dates, competitors, intel link, retire reason) are in the NDA redaction set: a user without InfraDev NDA sees a redacted deal with none of them. Their quantities and timing still count (BR-09).

### 27.12 Simulated data
The simulation (§22) now classifies every manual entry (a type mix weighted by how common each is, with evidence and date basis), seeds **earlier signals** with outcomes — 40 in the demo set, 420 at scale — that converted (won, or lost, via a CRM stub), were retired or lost with reasons, so the conversion table and probability guidance have something to show, and **market intel** (14 / 70 records). At least two entries are on the watchlist. All are tagged and removed with the rest. History CRM stubs are always decided (won or lost): an open stub would appear as "absent" in the week-2 import preview.

### 27.13 Tests and limits
`backend/tests/test_forecast_leads.py` (17 tests): taxonomy lists and defaults, validation and required fields, watchlist band and its exclusion from totals, close-out / reopen, merge carry-over, filters and facets, conversion arithmetic (including in-progress exclusion) and the sample-size threshold, lead analytics, intel CRUD / visibility / NDA / related / spawn, the wizard skipping a country-less waypoint. `test_forecast_sample_data.py` covers the seeded classes, history and intel.
Limits: guidance uses all history, not weighted by recency or segment; there is no review-by date and no RFP milestone tracker (neither was selected); related intel does not yet match by cable system from a deal's routes (it matches customer, city, Target Site); conversion is by signal count, not demand volume.

---

## 28. RouteForecaster — the application [Built]

RouteForecaster is **a separate application in the RouteSuite**, at the same level as RouteBuilder (and RouteVitaliser). It has its own page (`/forecaster.html`, the third card on the suite portal `/suite.html`), its own full-screen UI and its own navigation. It **shares infrastructure and reference data** with RouteBuilder — the sign-in (AuthProvider/AuthGate), the API client, the nodes/segments/systems/capacity data, the theme and the map component — and **nothing of RouteBuilder's route-design screens**: none of RouteBuilder's tabs, route search or circuit tools appear in it. To look at a circuit it **hands off to RouteBuilder** (§28.7).
Code: `frontend/forecaster.html`, `src/demand/main.tsx` and `DemandApp.tsx` (entry, theme, reference data), `components/forecast/DemandShell.tsx` (the shell and page routing), pages `DashboardTab.tsx`, `MapPage.tsx`, `DealsTab.tsx` + `DealList.tsx`, `AnalyticsTab.tsx`, `QueueTab.tsx`, `PipelineTab.tsx`, `LinkedTab.tsx`, `LeadsTab.tsx` (Signals & intel), `SitesTab.tsx`, `ImportTab.tsx`, `SettingsTab.tsx`; map drawing `components/DemandMapLayer.tsx`, `forecast/useDemandMapLayer.ts`, `DemandMapControls.tsx`; shared demand view `forecast/demandView.ts`. The build has two pages (Vite multi-page: `index.html`, `forecaster.html`); global CSS shared by both lives in `public/rb-global.css`.

### 28.1 Layout
- **Header:** the app name, links to the **RouteSuite** portal and to **RouteBuilder**, who you are (name in admin-key deployments, persona chips, *View as*), and the theme toggle (the choice is shared with the suite through `localStorage` `rb.theme`).
- **Navigation rail** (on a phone: a scrolling tab row), grouped — **Overview:** Dashboard · Map · Analytics. **Work:** Deals · Enrichment queue (with the architect's count) · Pipeline · Linked deals (Forecasting/InfraDev) · Signals & intel. **Reference:** Target Sites. **Admin:** CRM import (Forecasting/InfraDev) · Settings. The current page is kept in the URL hash (`#deals`), so a reload or a link lands where you were.
- Every page uses the full width. Pages choose their own layout from the room they actually have (a measured width, not the window), so the same component is right on a wide screen and on a phone.
- The **demand view** (§28.3) and the deal you last opened are kept as you move between pages.

### 28.2 Pages
1. **Dashboard** (BR-47) — the forecast at a glance, narrowed by the same slice (segment, vertical, seller…) as Analytics: headline tiles (counted demand, firm, likely, speculative — cumulative to the end of the horizon, all on one measure — verified %, unmet demand, watchlist upside); a *Needs attention* strip (ready to verify, not counted yet, incomplete and closing soon, stale leads — each opens the matching deals); cumulative demand over time by confidence band; pipeline health (the four enrichment levels, demand waiting on verification); top cables, city pairs and customers; unmet demand by reason. Every figure is the server's arithmetic, the same as Analytics, and respects who is looking. Tiles and rows click through.
2. **Map** (BR-43) — RouteBuilder's own map component drawing **demand instead of routes**: each cable segment that carries demand, thicker with more demand and coloured by headroom against its Free capacity (blue within Free, orange over half, red over, grey unknown/Prospective Cable, dashed for a Prospective Cable); unmet demand at Target Sites as green circles; and the deal last opened, with its end points, dashed A–Z legs and routed options (a deal under NDA the viewer cannot see is not drawn). A control card on the map carries the quarter slider, unit, bands and a watchlist toggle. Click a cable for the deals behind it.
3. **Analytics** — demand over time, unmet demand with what-if, price curves (§19); the Map sub-tab is absent here because the Map is a page of its own.
4. **Deals** — §28.5 and §28.6. 5. **Enrichment queue**, **Pipeline**, **Linked deals**, **Signals & intel**, **Target Sites**, **CRM import**, **Settings** — as in §18–§27.

### 28.3 The demand view drives the dashboard, analytics and map (BR-44)
One **demand view** — unit (capacity or fibre pairs), bands (firm / likely / speculative, plus optional won and watchlist), from/to, service type, lease/IRU and the deal slice — is held by the shell and shared by the Dashboard, Analytics and the Map; changing it in one changes the others.

### 28.5 The deal list, with edit in place (BR-48)
The Deals page shows **either the list or one deal, never both squeezed**. The list takes the whole width and is edited in place; opening a deal replaces it with the full editor (two columns when wide) under a sticky bar — **← Back to deals (N)**, Previous/Next through the page — and Back returns to the full-width list with filters, sort and place kept.
The list itself is **two layouts chosen by its own width**: dense **two-line rows** (name, level, demand; customer · seller and the controls) and, at ≥ 1200 px, a **table** (deal, customer with segment · vertical, seller and architect, stage, close, probability, demand, enrichment, include). The header is compact: quick views, one search box with a **Filters** button (pickers open on request), a one-line ownership note, and a summary line with a **Sort** control.
**Edit in place** — change a key field without opening the deal; the row updates at once and the page is re-read so demand, level and filter counts are the server's figures; a refusal is shown and undone. What may be changed follows the ownership rules (§24.1), and anything that may not is plain text, not a control:
- **Close quarter** — a pre-opportunity (open) only; a CRM deal's close quarter is the CRM's.
- **Probability** — a pre-opportunity (with no override): a dropdown of steps. A CRM deal (or one with an override): a small form asking for the new figure **and a reason** (BR-04), with *Use the CRM figure* to remove it.
- **Solution architect** — a dropdown of the architects in the book; for a CRM deal only while the CRM has not named one.
- **Include in the forecast** — a checkbox (this is also the watchlist switch).
- **Verify** — one click on a deal that is *auto · high confidence* (the same as the queue's bulk verify).
Only open deals are editable in place, only by those who may edit them; NDA deals the viewer cannot see have no controls. The list rows carry `crm_probability` and `probability_override` to make this possible (never for a hidden NDA deal).

### 28.6 Opening a deal
The open deal shows its CRM panel (read-only) and RouteBuilder enrichment as in §18, with **🗺 Show on map** (draws it on the Map page) and, on every circuit option, **View in RouteBuilder ↗**.

### 28.7 Circuits: hand-off to RouteBuilder and the way back (BR-49)
RouteForecaster does not draw or edit circuits. *View in RouteBuilder* does three things: it saves **where you are** (page, the open deal, the Deals list's filters, the demand view) to `sessionStorage` (`rb.demandState`); it writes the route to `sessionStorage` (`rb.showRoute`, with a label and the return address); and it opens RouteBuilder (`/`), which on start shows the route exactly as if it had just been found by a search and forgets that note.
**The way back:** while that circuit is on screen RouteBuilder shows a banner — *Viewing a circuit from RouteForecaster — <circuit> · ← Back to RouteForecaster ·  ×* — kept in `sessionStorage` (`rb.demandReturn`) so it survives a reload, and gone when you go back or dismiss it. *Back to RouteForecaster* loads `/forecaster.html#<page>`; the shell reads `rb.demandState` once and **restores the page, reopens the deal (and, on the Map page, redraws it) and brings back the filters and demand view**. The browser's Back button also returns to RouteForecaster. There is no RouteBuilder state in RouteForecaster and no RouteForecaster state in RouteBuilder: the coupling is these notes and the header links.

### 28.8 Opportunity form simplified (BR-45)
The opportunity form opens as a handful of boxes: **name, customer, close quarter, probability, notes**. Everything else is behind **More fields** — segment, vertical, status, solution architect, CRM opportunity ID, probability override (with its mandatory reason), *Include in the forecast* and NDA (for a CRM deal: override, include, NDA; the architect box stays up front only when the CRM has not named one). The New pre-opportunity form is name, customer, expected close, probability, with segment, vertical and NDA under **More fields** and the optional lead section (§27.0) last. A CRM deal's CRM-owned panel is unchanged (read-only, replaced weekly).

### 28.9 Search reaches into solutions and circuits (BR-46)
The deal search box matches not only the deal's own details but **everything about its solutions and circuits**: each solution's name and service (lit / dark fibre / spectrum, bandwidth such as `400g`, protected, lease/IRU, channel partner), **every end point** (city, country, PoP, Target Site) and **every node a circuit passes through** (id, name, city, country), **the cable systems and segments** each circuit uses (ids and names), and the circuit labels. Countries match by ISO code and by name ("australia", "au", "uk", "usa"; names in `forecast/places.py`). Plain words search all of it; fields narrow it: `place:` (also `city:`, `country:`, `node:`, `pop:`, `site:`), `cable:` (also `system:`), `route:` (also `circuit:`, `option:`, `path:`), `solution:` (now including the service spec). All are *restricted* dimensions: a deal under NDA never matches them for a viewer without InfraDev NDA (BR-09). The text is computed once per deal and cached until the deal or the network reference data changes. Tests: `test_forecast_search.py` (places, cables, routes, service, exclusion, NDA).

### 28.11 Constant saving (BR-50)
There is no Save button on a deal. Every form saves itself a moment (0.7 s) after a field changes, so what is on screen is what is stored, and the **weighted demand, the summary bar and the deal list refresh straight after** (the response carries the recalculated summary and the list page is re-read).
- **Where:** the opportunity form (name, customer, close quarter, probability, notes, and everything under *More fields*), the *More about this lead* section, and editing an existing solution (including its probability, quantity, bandwidth, prices, end points). The edit-in-place controls on list rows (§28.5) save immediately. Creating something new (a pre-opportunity, a new solution, a circuit option) still waits for its explicit *Create / Add*. Settings keep their own *Save settings*.
- **Status line** beside each form: *Unsaved changes — saving in a moment…* · *Saving…* · *✓ All changes saved* · *⚠ Not saved: <reason> · Retry*.
- **Held back while incomplete, never lost:** an override with no reason yet, or a pre-opportunity with no name, is not sent; the line says what is missing and it saves as soon as it is supplied.
- **Safe:** saves are queued one at a time (a slow save can never overwrite a newer one); a failed save is not retried in a loop (the next change, or *Retry*, tries again); opening another deal first stores any change still waiting; a save that finishes after you have moved to another deal never puts the old deal back on screen; if the record changes elsewhere (a list edit, a verify) the open form shows it unless you have unsaved typing.
Code: `forecast/useAutosave.tsx` (the hook and `SaveStatus`); used by `OpportunityEditor.tsx` and `SolutionCard.tsx`. The server API is unchanged (the same partial updates).

### 28.12 Carry a map selection across (BR-51)
Clicking a cable on the Map page opens its panel (the deals behind it). It offers **Open these deals →** (the Deals page, filtered to open deals that run over it) and **Slice dashboard →** (the Dashboard, Analytics and the map itself narrowed to those deals), for **the segment** or, ticking *The whole cable*, **its whole cable system**. The selection is an ordinary deal filter — `on_segment` / `on_system` on `/deals` and every analytics endpoint: *deals with a circuit option (primary or protect route) over any of these segments / systems* — so it appears as a removable chip (*On cable segment: …*) in every filter bar and as *Map filtered — …* on the map, and combines with any other filter. A deal under NDA the viewer cannot see never matches it (routes are a restricted dimension). Tests: `test_filter_to_deals_on_a_cable_segment_or_system`.

### 28.13 Probability is chosen, not typed (BR-52)
A probability is entered with a **slider** (steps of 5%): the value is shown large beside it, with the **confidence band** it would land in (Firm / Likely / Speculative — the slider takes that band's colour), and quick-pick chips (10 · 25 · 50 · 75 · 90 %, plus *Clear* where a probability is optional). It works by drag, tap, arrow keys and Home/End. Where: the opportunity probability and the probability override, the New pre-opportunity form, a solution's probability, the override form on a list row, and the probability on a signal raised from intel. In the list, a pre-opportunity's probability is a **dropdown** of steps, and the probability range filter is two dropdowns. So a stored probability is always a clean 0–100 in steps of 5.
Any other place a percentage is still typed (option shares, channel shares, band thresholds in Settings) understands what people actually type — `50`, `50%`, ` 7.5 % `, `12,5` — through one parser (`parsePercent`), clamps it to 0–100, and **refuses to guess**: text that is not a number is not saved (the form says so) rather than becoming 0.
Code: `forecast/ProbabilitySlider.tsx` (and its styles in `public/rb-global.css`), `parsePercent` / `percentOk` in `forecast/forecastUi.ts`.

### 28.14 Adding circuit options: quick select and full select (BR-53)
**Quick select (the default).** *+ Add circuit option* never asks for a PoP. The solution's two ends say where it starts and ends: a PoP is itself; a **city** (or a Target Site) stands for **all the nodes there** — the finder takes the nearest few at each end (landing stations first, up to three per end), runs RouteBuilder's own route search for every pairing (a protected solution searches with diversity, so each result is a primary + protect pair), **merges** the answers, drops duplicates (same route from the same ends) and **ranks them by the weighted cost RouteBuilder sorts by — its default weighting — best first** (up to 8). Results appear **as each pairing answers** (the best so far straight away), each showing the cable systems, length, latency and which node pair it came from. **Tick** any number and *Add n selected routes*, or *Add option* on one; Prospective Cables stay out unless included (BR-11). *Search again* reruns it. *Choose the PoPs myself* is the old one-pair way, kept behind a link.
**Full select** — for a long list or fine control. *Full select in RouteBuilder ↗* saves where you are, writes the solution to `sessionStorage` (`rb.addToSolution`: deal, solution, whether it is protected, the two ends, the way back) and opens RouteBuilder with the **search form prefilled with the solution's two ends**. A bar at the bottom says *Adding circuits to <solution> (<deal>)* and counts the routes **ticked** in the results (the ordinary tick on each result); **Add n selected to solution** stores each as a circuit option on that solution through the same API (`POST …/solutions/{id}/options`), then returns to RouteForecaster with the page, the open deal and its filters restored (§28.7). **← Back to RouteForecaster** cancels. A protected solution accepts only primary routes of a diverse search (each carries its matched protect path); the bar says so when nothing qualifies. RouteBuilder needs no other knowledge of forecasting: the bar and the note are the whole coupling.
Code: `forecast/OptionFinder.tsx`, `components/AddToSolutionBar.tsx`, `utils/demandHandoff.ts`; the note is written by `demand/DemandApp.tsx` and read at start-up by `App.tsx`.

### 28.15 Smart search picker (BR-54)
The search box on the Deals list, Dashboard and Analytics still searches every field as you type (§28.9), and now shows a **picker**: *Searching everything for “…” — or pick what it is*, grouped — **Customer** (with deal counts), **Cable system**, **Cable segment**, **Place** (a city or country in the network), **Seller**, **Architect**, **Segment**, **Vertical**, **Stage**. Picking one **turns the typed text into a filter chip** (and clears the box for the next); pick as many as you like and they combine with each other and with every other filter, and each chip is removable. Arrow keys, Enter and Esc work; a query-language term (`owner:priya`) is left alone. Suggestions respect the filters already applied (the counts are what picking would give). Server: `customer` and `place` are real filters (`/deals` and every analytics endpoint) and `customer` has a facet; both are restricted for hidden NDA deals, and slicing the aggregates by customer is for Forecasting only (like seller and architect). Code: `forecast/SmartSearch.tsx`, `forecast/searchRefs.ts`.

Suggestions are drawn as RouteBuilder's asset search draws them — the name on the first line, a quiet detail line, and a **type badge** on the right in RouteBuilder's own words and colours (SYSTEM, SEGMENT, POP / CLS, CITY, COUNTRY) plus CUSTOMER, SELLER, ARCHITECT, MARKET (the CRM segment), VERTICAL and STAGE. PoPs and landing stations can be picked by name (they filter on place). There are no group headings: the badge says what each row is.

**Weighted demand shows its working** (§28.6): the deal header and each solution show the sum — e.g. "2 × 100 G × 35% probability = 70 G" — so a "100G" deal with quantity 2 does not look like a mistake.

### 28.16 Focusing on one deal on the map (BR-55)
When a deal is drawn on the Map page, a card (top left) offers: **Other demand — Show · Fade · Hide** (default **Fade**: the other cables' demand lines and circles stay as a faint backdrop at ~20% opacity; Hide removes them), **Network — Show · Hide** (Hide removes the background cables and nodes, leaving only the deal), and **⤢ Zoom to this deal** (frames its end points and routes; a newly shown deal is framed automatically). The deal itself is drawn bolder in every mode — a wide white halo, thicker legs (dashed for the end-to-end line, solid for routed options) and larger end-point markers — so it reads clearly even with everything shown. The settings apply only while a deal is shown; without one the map is unchanged.

### 28.17 Usability and visual standards (BR-56)
A review against Nielsen's ten heuristics, WCAG 2.2 AA (contrast 4.5:1, target size 24 px, headings, skip link, labels) and data-visualisation practice produced these standing rules for every RouteForecaster page:

- **One heading per page** (`h1`), a skip-to-content link, and a labelled control for every input; Map and Deals keep their heading for screen readers only so they keep every pixel.
- **Nothing under 11 px**, and small text must reach 4.5:1 on its surface — red/orange/blue status text is lifted per theme (`readable()` in `utils/contrast.ts`; also applied to `iconBtn`). Pointer targets are at least 24 px tall, including the inline-edit controls in the deal table.
- **Figures look like figures**: tabular numerals throughout, units set smaller and quieter than the number, record ids in monospace, one shared `Kpi` tile (a colour key square, not a side stripe) with equal heights, stack totals printed above each chart bar.
- **Drawn icons** in the navigation rail (one stroke weight) instead of emoji or symbols; role chips read as tags, not buttons.
- **Names first**: a deal's name is never squeezed out by badges — lead-type badges sit on the second line (their own line on a phone), the CRM/RB provenance markers stay in the column headers.
- **Analytics controls carry visible labels** (Measure, Mode, From quarter, To quarter, Service, Commercial); the Slice bar is one short line with the CRM-values explanation as a tooltip; an empty Enrichment queue offers the next step ("See everyone's workload").
- **Phone**: the header is two compact rows (the app and its way out; who you are).

### 28.18 The deal's map of solutions (BR-57)
The deal page (right column, above the solutions) shows a small **still map** of the deal — it does not pan, zoom or click; "View in RouteBuilder" on a circuit is the way in. Each **solution has a colour** (a fixed set of eight that stay apart on the map tiles); each **circuit option takes its solution's colour plus a line pattern** — solid, dashed, dotted, dash-dot — and is drawn in its own side-by-side lane, so options that follow the same cables do not hide each other; a protect path is the same pattern, lighter. A solution with no routed option yet shows a thin dotted end-to-end line. End points are dots in the solution colour, labelled by place.

The **legend has two levels**: the solution (colour square, name, size) and, beneath it, each of its circuits (a sample of its line in the solution colour and pattern, the route, the pattern name — so the pattern is never colour-only). The same colour square sits beside each solution's name in the cards below, and the same line sample beside each circuit row, so a card and the map can be matched at a glance. With more than eight solutions the colours repeat; the pattern and the labelled end points still tell them apart.

**Circuits are named by their segments.** Because demand is mapped to segments, a circuit option's row lists the segments it runs over, end to end — `SEG | SEG | SEG` — in a monospace face at 11 px (wrapping onto further lines for long routes; hover a code for the segment's full name), not the cable systems it passes through. A protected circuit adds a second `protect:` line for its protect path. The same chain names each route in the quick-select results when adding a circuit option (the node pair and km / ms stay beneath it). The deal map carries no place labels: it shows the solutions themselves.

### 28.19 The Master Export (BR-58)
**Master export** (Reference → Master export; `GET /api/forecast/export/master?format=xlsx|csv`) is one download with everything the caller may see: an Excel workbook, or a zip with one CSV per tab. Quarter window (from / to) and "also include won deals / watchlist upside" are the options; the endpoint also accepts the standard deal filters, so a filtered export is a query away.

**Summary tabs** (blue) aggregate demand with the same engine as Analytics — a tab's totals equal the Analytics page for the same settings: *Overview* (headline by band, cumulative and new demand by quarter, can-we-serve-it split, enrichment coverage), *Country Demand* (a service counts once for each end's country), *Country Pair*, *City Pair*, *Cable System*, *Segment* (against Free capacity, with an "over Free" flag), *PoP* (terminating vs transited) and *Customer* (Forecasting and InfraDev NDA only). Each carries band columns, totals as capacity and as fibre pairs, and cumulative demand per quarter. **Raw tabs** (grey) carry every row: *Deals* (every status, counted or not), *Solutions* (with why a solution is not counted), *Circuit Options* (segments end to end, protect path, km, serviceability) and *Demand Lines* (the feed behind every summary: one row per circuit option of each counted solution), plus *Ref Segments* and *Ref PoPs* to join against. A *Read me* tab states who exported, the access level, the window, the counting rules and a tab guide.

**Access follows the app's rules**: summaries include every deal's quantities; raw tabs omit deals the viewer may not see (a seller sees their own), and an NDA deal a viewer may not see in full is quantities only (no name, customer, end points, route or solution rows). The Customer tab is withheld from sellers. Every export is written to the audit log. Cells that begin = + - @ are written as text so CRM data cannot run as an Excel formula.

**City Pair and Country Pair filters.** The slicing menus (Deals, Dashboard, Analytics, Pipeline, Signals) gain **City pair** and **Country pair** pickers (and smart-search suggestions with CITY PAIR / COUNTRY PAIR badges): a deal matches when one of its solutions runs between that pair, either way round ("Perth ↔ Singapore", "Australia ↔ Singapore"). The pickers show counts like every other facet, an NDA deal the viewer cannot see never matches one, and the demand views slice by them too (a pair names no person, so sellers may).

### 28.20 The "How demand works" guide page (BR-59)
The in-app guide gains **page 11, "Demand Logic"** (`DemandLogicGuide.tsx`), a diagram-first explanation of the logic: the whole pipeline from source to screen; CRM → enrichment (what an import owns, the weekly cycle, the enrichment ladder); pre-opportunity types (the seven families, evidence, date certainty, watchlist, how a signal ends); from a deal to weighted demand (the probability chain, option shares, bands, units); aggregation (one service counted at every level, and by quarter); disaggregation (drilling from a total to the segments, and the shared slice); "can we serve it today?"; and **real, target, future and under-discussion sites and cables** — with the two independent questions (do we hold rights; is it built yet) and a comparison table. It is static SVG/HTML so it prints with the rest of the guide, takes its colours from the theme, and reaches RouteForecaster users from a **How it works** button in the header (opens the guide on this page).

### 28.21 The Solution Parser and the rule-based reading engine (BR-60)
**Solution parser** (✎ in the deal's Solutions header): type a solution in plain words — *"Singapore to Tokyo 2 x 100G protected IRU Q3 2027 via Guam avoiding Hong Kong, no Russia, lowest latency"* — and the **solution is built as you type**: it is read in the browser on every keystroke (no request), and a live card shows what was read (each thing with how sure the reading was: ✓ read / ≈ check / assumed / not stated / needed), the routing constraints as chips, what is still missing, and **Create solution and find circuits** once both ends and a size are known. Create makes the solution *verified by you*; the standard circuit generation (§28.14 quick select) then opens on it with the routing constraints applied. *Edit details first* snapshots the reading into the full solution form. One solution per line (or `;`); several lines become tabs.

**What it reads** — the engine is the CRM import's (`wizard.py`, ALG-09), extended: *places* at every level (PoP id or name, city, common abbreviations, Target Sites, user-taught aliases; a country only as a constraint — "Singapore to Japan" asks you to name a city); *cable systems and segments*; and **technical constraints** with cues — `via / through / over / using / including` include, `avoid / without / excluding / not via / no <place>` avoid, applying to a list ("avoid China and Russia") — for PoPs, cities (a *via* city means its best-connected landing station; an *avoided* city means every node in it), systems, segments and countries; **diversity** types (wet, node, terrestrial at origin / destination / both, or plain "protected"); **hop limits** ("max 2 wet hops"); **objective** (lowest latency, shortest, fewest hops, most capacity, most on-net); **Prospective Cables allowed**; **RFS quarter** (which also sets "in service by" for route search); price; IRU / lease; term; "no protection" means unprotected.

**Stored and applied.** The constraints are stored on the solution as `routing` (`RouteConstraints`: the same fields RouteBuilder's route search takes) and applied wherever circuit options are generated for it — quick select, the Enrichment Wizard and automatic enrichment alike — shown as chips on the card, the form and the finder, removable one by one, and exported (Solutions tab, "Routing constraints"). An edit from a form that does not carry routing leaves it unchanged. The **CRM import and Enrichment Wizard read the same constraints** from line items, deal text and the path column.

**One engine, two homes.** The engine runs on the server (CRM import, `/forecast/solution-parse`) and in the browser (`frontend/src/utils/solutionText.ts`, live typing). Their word lists are one source — `forecast/lexicon.py` generates `textLexicon.ts` — and both engines are held to one shared list of phrases and expected readings (`tests/fixtures/solution_text_cases.json`, checked by `pytest` and by `npm run test:parser`).

### 28.22 TSABuddy, rebuilt without AI (BR-61)
**TSABuddy** (the natural-language bar above the route search in RouteBuilder) no longer calls an LLM or any service. It uses the same reading engine, in the browser, on every keystroke (`utils/tsaBuddy.ts`): it shows what it understands as you type — **from, to, via / avoid** for PoPs, cities, cable systems, segments and countries, diversity, hop limits, optimise-for and the **result sort** ("sort by margin", "push outages down", "most reliable"; "avoid outages" optimises for outages) — and **fills the route search form live**; Enter (or *Find routes*) runs the search and applies the sort. A city with several nodes resolves to its best-connected landing station and says so ("name another to choose it"). It is always on (the `VITE_ENABLE_NLP` flag and the LLM keys are retired; the old `/api/nlp/parse` endpoint is unused). Words taught to the CRM wizard (alias rules) work here too.

### 28.10 Tests and limits
Verified in a browser (demo data): the application page and its rail, the dashboard, the master–detail Deals page, the wide table, in-place edits persisting on the server, the Map page with the open deal drawn, the phone layout (no horizontal overflow), the portal card linking to `/forecaster.html`; and the production build emits both `index.html` and `forecaster.html`. Backend: `test_forecast_search.py` (search reach, NDA, the row fields in-place editing needs), `test_forecast_leads.py` (a lead saves with missing "needed" fields).
Limits: the map is a planning view (straight/waypoint lines, not surveyed routes); clicking a Target Site circle shows only a tooltip (no deal drill-down); an old link to the Controls-menu popup no longer exists (RouteBuilder links to the app from its header, and the phone menu opens it); the dashboard does not yet offer saved views or export; "RouteForecaster" on the portal was a future-scope placeholder and the card is now RouteForecaster — a later, broader capacity/investment-case application would need its own card.


### 28.23 A city ends at a landing station; a named cable says which one (BR-62)
Both reading engines (Python `wizard.py` and the browser's `solutionText.ts`, held together by the shared golden file) and route search from a solution follow one rule:

- **A city with no PoP named always terminates at a cable landing station (CLS).** At route time its own connected landing stations come first and are the only ones offered when it has any; when it has none (Tokyo's are outside Tokyo) the nearest connected ones in the same country are used, with the city's own PoPs only as a fallback. TSABuddy and the Option Finder's quick select use the same rule, and a route search tries the next landing-station pairing when the first has no route.
- **Naming a cable system picks its landing station.** "Singapore to Los Angeles using BiFrost" ends at BiFrost's CLS in each city (TUAS and LAX1): the city end becomes that PoP, shown as a chip ("Singapore ends at TUAS (BiFrost landing station)"). If the cable lands at several stations in the place, the best connected is used and the chip says so ("name one to choose"). If the named cable does not land in the city the end stays a city and is routed to a landing station as above.
- **A country can be an end when a cable is named.** "Singapore to USA using BiFrost" ends at BiFrost's CLS in the United States. Without a named cable a country is still not an end ("pick a city or PoP", as before) — which of its landing stations would be a guess.
- Solution names use the place ("Singapore–Los Angeles"), not the station's own name. The end's confidence is that of the place that was read (a country resolved this way is *exact*).

### 28.24 Circuit options differ in their wet segments (BR-63)
Circuit options are alternatives the customer chooses between, so two that run over the **same wet segments** and differ only in the terrestrial backhaul wound around them are the same solution and are offered once. The **core** of an option is its set of wet segments (primary and protect together; an all-terrestrial route has no wet segments, so its whole path is its core). The route finder in the CRM wizard and sample data, and the Option Finder's quick select, keep the best-ranked route of each distinct core. When a search returns few different cores the finder asks again keeping off the wet segments already found, so a genuinely different wet route can surface. The Option Finder says so under its results.

## 29. Cables Under Discussion [Agreed 2026-12-03 — not yet built]

Captured in an interview with the product owner. The purpose is to **capture potential demand for cables that are being discussed but are not yet real**, so that demand can be weighed before a build decision.

### 29.1 What it is
A **Cable Under Discussion** (CUD) is a *named project* for a possible new cable. It is a different thing from a **future cable** (a named cable that is under construction but not yet RFS — those stay in the network model as cable systems with an RFS date) and from a **Prospective Cable** (a real cable we hold no rights on). A CUD has no RFS-grade facts: its landing positions are not known exactly, so they are **fictitious Target Sites** (the existing Target Site mechanism), and it may be flagged **InfraDev NDA**.

### 29.2 The cable record (decided)
- **Identity**: project name, short code, status **Active / Dropped** (simple on-off), optional target RFS quarter, notes.
- **Model: route skeleton.** Landing points (fictitious Target Sites) and **legs** between them, each leg with its fibre-pair count and design capacity per FP — so the cable draws on the map and demand lands on its legs, as a real cable's segments do. Total **# FPs** for the cable.
- **Partners: name + FP allocation.** Each partner (our own share included) and the fibre pairs it holds; the allocations are checked against the cable's total # FPs (a shortfall or excess is shown, not blocked).
- **InfraDev NDA flag**: only InfraDev NDA can set it.
- **Permissions**: only **InfraDev NDA** can create and edit cables, partners and legs. Everyone else can pick a (non-NDA) cable when adding demand to their own deals.
- **Lifecycle**: Active or Dropped. There is no automatic promotion — if a CUD becomes a real cable it is created in the network model and its demand lines are re-pointed by hand. A Dropped cable keeps its demand for history and stops counting.

### 29.3 Demand against a cable (decided)
Demand is captured as **cable-demand lines on a deal** (a CRM opportunity or pre-opportunity) — *not* as solutions, and with no circuit options or routes. A line says: **which cable**, **what is wanted** (lit capacity in Gbps × quantity, whole fibre pairs, or a spectrum slice), **between which landing points** (an A and a Z landing point, or the cable as a whole), the **probability** and a **need-by date**. The deal keeps its customer, probability, NDA flag and forecast bands, so the forecast, search, filters and export keep working unchanged. A deal can carry both solutions and cable-demand lines.

**A demand signal with no specific cable** is simply a solution at the **city-pair level**, exactly as today (§8.4 / BR-13, BR-16).

### 29.4 Reporting (decided)
Cable demand is counted in the Firm / Likely / Speculative bands by probability, as other demand is, but in **its own bucket**: a new serviceability reason **"On a cable under discussion"**, shown separately from unmet demand on today's network. A **Cables Under Discussion** view shows, per cable, the demand and fibre pairs wanted against the fibre pairs on offer (its total and each partner's allocation), by quarter and by leg. A cable-demand line's A–Z pair also feeds the City Pair and Country Pair views through its landing points' cities and countries.

### 29.5 NDA behaviour (decided)
For anyone **without InfraDev NDA**, an NDA cable appears as an **anonymous placeholder** ("NDA cable 3") with its FP count and status, so it is known to exist and to hold demand; its name, partners, landing points and legs are hidden. Its demand counts in totals.

### 29.6 Points proposed while writing this up — to confirm before building
1. **Attaching to an NDA cable.** Because only InfraDev NDA can see the cable's name, only InfraDev NDA can add a line against an NDA cable, and a deal that carries one is treated as NDA (it follows the existing NDA-deal rules). Others see the placeholder only.
2. **Where a line's demand lands.** On the legs along the shortest path between its A and Z landing points (or on every leg for a whole-cable line), counted once per leg like a segment; a spectrum or FP line converts with the leg's design capacity as today.
3. **Enrichment.** Cable-demand lines are entered by a person, so they count as *verified*; there is no automatic reading of CRM text for them.
4. **Export and filters.** The Master Export gains a *Cables Under Discussion* summary tab and a *Cable Demand Lines* raw tab; the slicing menus gain a *Cable under discussion* picker.

### 29.7 Build outline
(a) Data model, API and a Cables Under Discussion page (cables, landing points, legs, partners, NDA placeholder rules); (b) cable-demand lines on the deal page and in the demand engine (the new serviceability reason, leg-level demand, weighted figures); (c) the map (dashed "under discussion" legs), the cables view, export tabs and filters; tests at each step.

## 30. RouteWise and SegmentWise demand [Built]

You **sell RouteWise**, but you **build and plan SegmentWise**. They are two different, equally valid numbers for the same demand, and every
demand forecast reports both and names them — one is never quoted, summed or ranked as if it were the other.

| | RouteWise | SegmentWise |
|---|---|---|
| Meaning | the capacity of the end-to-end circuit, counted once | the capacity of every segment the circuit uses, summed |
| For a 100G circuit over 2 terrestrial + 2 wet hops | **100G** | **400G** = 200G wet + 200G terrestrial |
| Answers | what are we selling, to whom, between where, at what price | how loaded is each segment and system, what must we build, lease or augment |
| Metrics (§19) | `gbps`, `fp`, `eq_gbps`, `eq_fp` (`unconv_*`) | `sw_gbps`, `sw_fp`, `sw_eq_gbps`, `sw_eq_fp` |

**Rules (ALG-12).**
- SegmentWise of a service = Σ over every segment on its paths of the service's weighted demand, each **converted with that segment's own design
  capacity per FP** (§21), and split by the segment's medium (wet / terrestrial).
- A **protect path adds its own segments** to SegmentWise (it consumes capacity there, BR-07) but never changes RouteWise. A segment used by both the
  primary and the protect path counts twice.
- A service with **no route yet** has RouteWise but **no SegmentWise** until it is routed. The totals report that demand as "not routed yet" so the gap is
  visible, not hidden.
- SegmentWise ≥ RouteWise for any routed demand (it is RouteWise × the number of segments, converted).
- Scope of a group's SegmentWise: a **segment** row is that segment alone (there RouteWise and SegmentWise are the same figure — which is why the rows of a
  segment list add up to SegmentWise, never to RouteWise); a **cable system** row is that system's segments on the paths (RouteWise is the circuits that use
  the system, once each); **city pair, country pair, site, customer, vertical, seller, architect, reason** rows use the service's whole footprint. A
  **Prospective Cable** shows what is needed *on that cable*. The **PoP** summary is RouteWise only (a PoP has no segments of its own).

**Where it shows.**
- **API** — `GET /forecast/demand` returns every metric in both bases per group, `segment_split` (wet / terrestrial SegmentWise) per group, and
  `overall`, `overall_split`, `unrouted` for the whole forecast; `basis=route|segment` chooses which basis ranks the groups. The drill-down, unmet view and
  its Target Site / Prospective Cable rankings carry both.
- **Dashboard** — separate RouteWise and SegmentWise tiles (with the wet / terrestrial split), band tiles that show both, and one chart per basis.
- **Analytics** — a headline pair above the list, a **Rank by RouteWise / SegmentWise** switch, both numbers on every row and in the drill-down, and a chart
  per basis (a single chart for a segment, where they coincide). The map's line thickness is labelled SegmentWise; deal and solution figures are labelled
  RouteWise.
- **Master Export** — every summary tab has `RouteWise …` columns and `SegmentWise total / wet / terrestrial` columns and a cumulative-by-quarter set for
  each; Overview has both headline blocks and both quarter tables; Demand Lines has segments used, wet / terrestrial counts and the SegmentWise figures;
  the Read me defines both terms.
- **Guide** — the Demand Logic page, section 6, with a diagram of the 100G example.

## 31. Commercial construct: Lease or IRU [Built]

Every **solution** carries a commercial construct: a **Lease** (the default) or an **IRU** — an indefeasible right of use. A lease is paid monthly; an IRU is paid **up front**, once. It is at the solution level, not the deal's: a deal can hold both, although most hold only one kind (the deal list marks a deal that holds an IRU, or both).

- **Two values only.** There is no "not known": a solution read or saved with no word on it is a lease (the Enrichment Wizard and Solution Parser say "Lease (the default — not stated)"), and an older solution that was priced one-off is an IRU. The CRM reading still recognises "IRU" and "lease" in text.
- **The price basis follows it.** An IRU's prices (target, win) are one-off; a lease's are monthly per circuit. The solution form shows the basis rather than asking for it, and the price curve (Analytics → Price) keeps the two apart (monthly prices for leases, one-off for IRUs).
- **Reporting.** The Analytics and Dashboard "IRU / Lease" filter, the demand lines, the Solutions and Demand Lines export tabs (and a Commercial column on the Deals tab) and the deal search (words: iru, indefeasible, lease, monthly) all use the solution's construct.
- **Service types are named Dark / Spectrum / Lit** everywhere they are shown (stored values are unchanged).

## 32. Cable types: Available, Prospective, InfraDev NDA [Built v1]

Agreed with the product owner (2026-12-04). Every cable system is exactly one of three kinds:

| Kind | Meaning | In solutions | Demand attaches by |
|---|---|---|---|
| **Available** | We own or lease it, or can readily lease it from an existing partner. Two states: **contracted** (owned, IRU, consortium, lit lease, off-net resale) and **leasable** (likely available if required; not contracted, no known Free capacity) | Routed by default | Routed solutions |
| **Prospective** | A publicly known project, built or being built, on which we hold no capacity and have no agreement. Landings are known (Target Sites) or at least the city. Formerly *Target Cable* | **Off by default; toggled in** per solution, and the option is badged Prospective | Routed solutions once toggled in |
| **InfraDev NDA** | A confidential project known by a code name, usually with city-only landings. Always "no rights held" | **Never** appears in a solution's routes for anyone without InfraDev NDA | Options added by InfraDev NDA; everyone else sees an anonymous "NDA cable N" |

**Rules.**
- **Derived from segments.** Rights are held per segment (ownership tier: owned / IRU / consortium / lit lease / off-net resale → contracted; **leasable**; **target** → prospective). A system's kind is derived: InfraDev NDA if the system is flagged *confidential*; else Available if any segment is Available (contracted if any is contracted, else leasable), with its Prospective segments flagged **mixed**; else Prospective. (`forecast/cable_types.py`.)
- **Build status is a separate axis.** RFS and end-of-life never change the kind: a built, in-service cable on which we hold nothing is Prospective.
- **NDA is "no rights held".** When we sign for a confidential cable it becomes Available (its demand is re-pointed); it does not stay NDA.
- **One cable record.** The three kinds share the cable-system record (`confidential` flag and `code_name` for NDA cables; the *leasable* and *target* ownership tiers on segments), so demand, segments and SegmentWise logic are shared; only visibility and default routing differ.
- **Naming.** "Target Cable" is now **Prospective Cable** everywhere on screen and in exports (stored value `target` unchanged; typed "target cables" is still understood). **Target Site** keeps its name.
- **InfraDev NDA cables, as built.** A cable system flagged `confidential` (with a `code_name`), its segments and the landings flagged `confidential` that exist only for it are left out of the public network lists (`/api/systems`, `/segments`, `/nodes`, `/capacity`) for anyone without InfraDev NDA, and are never in the routing graph — a route search honours `include_nda_cables` only for a viewer who holds InfraDev NDA. Only InfraDev NDA can create, change or code-name one. Only InfraDev NDA can add an option on one (the Option Finder offers it), and that deal becomes an NDA deal. In every forecast view the cable keeps its place and its demand still counts, but anyone without InfraDev NDA sees "NDA cable N" (its legs "NDA cable N · leg k", its landings "NDA landing"); InfraDev NDA sees the code name. The Ref Data system form carries the flag and code name; the main map's **Cable Type** filter covers all three kinds.
- **Assumed local loops, as built.** A cable we *lease* (lit lease, off-net resale, or leasable) lands at the partner's CLS, and we would not own the backhaul into it. For each such landing that is not ours, route search (`include_assumed_loops`, used by the route finder and the Option Finder; **off by default** so the main RouteBuilder search is unchanged) adds a **virtual terrestrial segment** `LOOP:<landing>><our site>` to each of **our CLS, primary and secondary PoPs in the same city**. A loop is never stored and never counted as owned (ownership *off-net resale*, system *Assumed local loops*), is counted as a terrestrial hop in SegmentWise, is shown as "loop A→B" with an *ASSUMED LOOP* badge and "assumes a local loop" on the option, and is exported (Demand Lines: *Assumed local loops*). With **no site of ours in that city there is no loop**, and the demand stays "no presence". A real backhaul always beats an assumed loop: options that need fewer loops rank first. "Ours" is the `our_owners` setting (`PUT /api/config`, default *Telstra*): a node whose owner starts with one of the names; a node with no owner is ours unless flagged off-net. (`forecast/local_loops.py`.)
- **Not built in v1 (next iterations):** removing NDA cables from every admin bulk tool (KML import, CSV export, cable import wizard — the public lists and forecast views are covered); contracted / leasable splits in the demand reports; automatic promotion on signing.

## 33. Locked vs fungible demand [Built v1]

A solution's circuit options are alternatives; the customer picks one (shares total at most 100%). For a cable X, a solution's demand that runs over X is **exposed** to X:

- **Locked** — no option with demand avoids X. If X is not built, or not ours, the demand has nowhere to go.
- **Only one option modelled** — locked too, but the solution has a single option; shown apart because alternatives may never have been entered.
- **Fungible** — an option that avoids X exists; the exposed share would move to it (shares give the expected split).
- **Fungible, late** — the only fallbacks run over a Prospective cable that is not ready (RFS) by the solution's quarter. They still count as fallbacks but are flagged.

Zero-demand options are not fallbacks. Each solution is judged on its own options. Every figure is in both bases (RouteWise: the circuits once; SegmentWise: only the segments on that cable). For a Prospective or InfraDev NDA cable the headline is **disappears if this is not built** = locked + only-one-option.

**Where.** `GET /forecast/cable-exposure` (per cable: kind, state, mixed, RFS, deals, solutions, exposed / locked / locked_single / fungible / fungible_late / at_risk); the **Cables** tab of Analytics (kind cards, a filter by kind, a split bar per cable); a Dashboard tile *Locked to a cable we don't have*; the guide's Demand Logic page, section 10.

## 34. One demand signal, four questions [Built]

Agreed with the product owner (2026-12-04). There is **one** consolidated set of demand signals — every deal's weighted demand, with its probability, landed on real cables (§28, §30). It is used to answer four questions; **1–3 guide supply-side decisions**:

| # | Question | Guides | Basis | Served today by |
|---|---|---|---|---|
| 1 | Where is our specific demand on our **current network**? | AOP (annual operating plan) investment in the capacity we hold | SegmentWise | Analytics segment / system views; Unmet demand → Owned but full; augmentation list |
| 2 | Where do we have **pools of similar demand**? | The Offnet Supercell team taking down targeted bulk leases | RouteWise | Analytics city-pair / country-pair slices. **Planned:** a dedicated pools view |
| 3 | Where is our **general route demand**? | New InfraDev cable acquisitions | RouteWise | Analytics → Cables (locked vs fungible, "disappears if this is not built", §33); Unmet demand → Prospective Cables wanted; demand on Prospective and InfraDev NDA cables |
| 4 | What is the **shape and size of the demand trajectory**, and does it match industry aggregates? | A credibility check on the whole signal (not a supply decision) | Both | Dashboard; Analytics trend by confidence band. **Planned:** comparison with external industry totals |

**The interlinking principle.** Decisions 1–3 are not mutually exclusive. Buying a new cable (3) changes the demand that still needs our current assets (1); taking down a bulk lease (2) serves demand that could have been served by existing capacity (1) or by a new cable (3); one deal can sit on an owned-but-full segment, in a lease pool and on a Prospective cable option at once. Supply and demand are interlinked, so there must be **one consolidated view of demand and its probability, not a separate forecast per decision** — otherwise the same demand is counted, and invested against, more than once. Every view, slice and export therefore reads the same demand lines; a new question is a new cut of that signal, never a new forecast.

**Guide.** The Demand Logic page, section 2 (a flow diagram of the four questions and a Venn diagram of the three overlapping supply decisions inside the question-4 frame).

### PoP as a slice dimension and Top PoPs [Built]

**PoP filter and facet.** Deals can be sliced by the PoP (any network node) their circuits **terminate** at — single-ended, not a PoP pair. Per deal the set is: the first and last node of each circuit option's primary route, plus any solution end that is a PoP end point (or a Target Site already promoted to a PoP, BR-12, as the demand views follow it). A city-level end resolves to nothing, and a node a route merely passes through does not count. The filter is `pop` (a list of node ids, any-of, case-insensitive) on `GET /forecast/deals` and on every analytics view that shares the slice (`_filters`, so `Filters.sliced` treats it as a slice and the exports list it); the facet `pop` returns `{value: node id, label: "ID · name", count}` per PoP, counted like the other facets (every other filter applied). It is a restricted dimension: an NDA deal the viewer may not see in full never matches a PoP filter and is not counted in the picker.

**Slice bar and search.** The slice bar has a **PoP** chip (tag RB) beside City pair and Country pair, and its filter chips read "PoP: SGCH · Singapore Changi". In the smart search the **POP** and **CLS** suggestions (matched by name or node id, ranked after places as before, with the deal count where known) now apply this `pop` filter instead of a free-text place, so picking one becomes a PoP chip.

**Top PoPs (Dashboard).** The bottom row of the Dashboard gains a **Top PoPs** panel beside Top cables, Top city pairs and Top customers. It uses the `site` grouping (each service counted once at each of its two ends) and keeps only `pop:` keys, so Target Sites and city ends are set aside; it asks for more than eight groups so that eight PoPs remain. Each row shows "ID · name", RouteWise demand and SegmentWise in the sub-line, like the other lists. Clicking a row adds that PoP to the Dashboard slice (a PoP chip), narrowing the whole page. Analytics already offers the same ranking as the group-by *Into a site / PoP*; no separate PoP-only grouping was added.

### Option Finder: staged search (§32 addendum)

A city pair is a question about subsea cable, so the Option Finder does not search every node at each end. It searches in stages, cheapest first, for all three tabs at once (one background job; switching tabs never restarts it), and each stage only *adds* routes over wet cores not yet offered, at the end of the list, so the list never reshuffles:

1. **Subsea** — landing station to landing station, no terrestrial at all (`subsea_only` on `POST /api/routes`; assumed loops are left out too). A city with no landing station of its own uses those within 150 km (Tokyo → the landings around Tokyo Bay), else the nearest few in the country; up to 4 per end.
2. **Backhaul** — adds the city's primary on-net PoP (primary, then secondary, then extension) at each end, so routes that need a terrestrial backhaul to it are found.
3. **Deeper** (on request, "Search deeper") — up to 4 candidate nodes per end.

A PoP or Target Site end has no landing station to start from: its search is stage 2 directly. "Choose the PoPs myself" is one full search of that pair. Stages 2–3 use `candidate_pool=400` (the default of 1,000 enumerated paths is mostly backhaul variants of the same wet core); stage 1 uses the full pool because it is cheap. Progress is one bar across every stage and tab and never goes backwards.

### Deal list: # Solutions and Top systems

Each deal row carries `solution_count` and `top_systems` (up to three `{id, name, circuits}`), shown as the **# Sol.** and **Top systems** columns (and on the compact row). A system's weight is the circuits that go over it: each solution's quantity split over its options by their shares, counted once per option whether it is on the primary or the protect path. Only wet systems count (backhaul is on nearly every route and says nothing); an all-terrestrial deal falls back to its terrestrial systems; the assumed local loop never counts. A badge shows the system's name when short, else its code (SXNEXT for Southern Cross NEXT); the tooltip has the full name and the circuit count. An InfraDev NDA cable is named only to a viewer who may see it, and an NDA deal's row is redacted as before (no systems).

### InfraDev NDA Cables page

Reference → **InfraDev NDA Cables** (shown only to InfraDev NDA viewers; the server already leaves these cables, their segments and their landings out of everything anyone else reads). Like Target Sites, it lists the confidential cables and lets InfraDev NDA create, edit and delete them: code name, real name, description, ready-for-service and end-of-life status with quarters, fibre pairs, design capacity per pair (Tbps) and consortium. Each cable expands to its segments and its landings; each landing has a checkbox to flag the node confidential (so it is hidden with the cable), with a warning where the landing also serves other, public cables — flagging hides it from everyone else for those cables too. Segments are attached to the cable in Reference Data by giving them this system.

## Cable Wizard (new cable from scratch, and Cable Review)

Reference Data and the Network Editor are too low level to create a cable: a cable is a system, its landings and the segments along it, each with the properties the forecast depends on. The **Cable Wizard** walks that sequence — **1 Cable → 2 Landings → 3 Segments → 4 Review** — and saves it as a **draft cable** (stored server-side, not in the network, so a half-built cable is never routed over or counted) until it is published in one all-or-nothing write. The same steps, prefilled from the network, are the **Cable Review**: a checklist of gaps and a final "mark verified". The Network Editor stays for geographic and minor edits.

### Decisions (interview)
- **Where / who:** one component, launched from Reference Data, the Network Editor and the RouteForecaster Reference menu. Anyone who can edit reference data builds a public cable; the InfraDev NDA path (confidential cable and landings) needs InfraDev NDA, and an NDA draft is invisible to everyone else.
- **Rights:** the cable type picked on step 1 — Available · contracted, Available · leasable, Prospective, InfraDev NDA — sets a default ownership for every segment (contracted additionally picks which contracted right: owned / iru / consortium / integrated_lit_lease / offnet_resell); each segment can override it. Leasable → `leasable`; Prospective and NDA → `target` (no rights held).
- **Numbers:** length = great-circle distance × 1.2 (wet) or × 1.3 (terrestrial), latency = length × 0.005 ms, cost_weight 1, reliability 0.9999 (wet) / 0.999 (terrestrial); all editable, shown as *estimated* until edited or confirmed. Waypoints optional (pasted `lat,lng` lines).
- **Reuse:** landings are picked from existing nodes (search by id, name, city; likely duplicates warned) and only the missing ones are created (name, type, city, country, coordinates); a chain of segments joins the picked nodes in order along the cable; a branching unit may be a node.
- **Checks:** *errors block* publishing (missing id / name / code name for NDA; bad or missing quarter; duplicate cable id; a segment with an unknown or identical end; a segment id clash; a cable with no segments; a disconnected chain; NDA path without InfraDev NDA); *warnings* do not (estimated lengths; no design capacity or fibre pairs; a landing that is not ours but on an Available·contracted cable; NDA cable with a landing left visible; no landing in a country we have nothing in).
- **Review mode:** prefilled from the live system, its segments and their end nodes; extra checks (no RFS quarter on a planned part, segments with no rights, design capacity missing, `draft` verification status, confidential cable with visible landings); "Mark verified" sets `verification_status=verified` and `last_verified_date=today` on the cable's nodes and segments it touched. Review may edit and add; deleting stays in Reference Data.

### API contract (`backend/app/api/cable_wizard.py`, prefix `/api/cable-wizard`)
A wizard **document** (`WizardDoc`, used for drafts, checks and publishing):
```
{
 "mode": "new" | "review",
 "system": { "id": str, "name": str, "code_name": str|null, "description": str,
             "cable_type": "contracted" | "leasable" | "prospective" | "nda",
             "default_ownership": "owned"|"iru"|"consortium"|"integrated_lit_lease"|"offnet_resell"|"leasable"|"target",
             "rfs_status": "in_service"|"planned", "rfs_quarter": str|null, "eol_status": "active"|"eol", "eol_quarter": str|null,
             "fiber_pair_count": int|null, "design_capacity_per_fp_t": float|null, "consortium_owners": [str], "margin": float|null },
 "nodes": [ { "ref": str,            // an existing node id, or a temporary id for a new one
              "existing": bool,
              "id": str,             // final id (for a new node; = ref for an existing one)
              "name": str, "type": NodeType, "country": str, "city": str|null, "lat": float, "lng": float,
              "owner": str, "on_net": "on_net"|"off_net"|null, "confidential": bool, "description": str|null } ],
 "segments": [ { "id": str, "name": str, "start": nodeRef, "end": nodeRef, "type": "wet"|"terrestrial",
                 "ownership": Ownership|null,        // null = the cable's default_ownership
                 "length_km": float, "latency": float|null, "cost_weight": float, "reliability": float, "waypoints": [[lat,lng]]|null,
                 "rfs_status": ..., "rfs_quarter": ..., "eol_status": ..., "eol_quarter": ..., "design_capacity_per_fp_t": float|null,
                 "estimated": bool } ],
 "verify": bool                                       // publish also marks the touched nodes/segments verified
}
```
- `POST /check` body `WizardDoc` → `{ "errors": [Issue], "warnings": [Issue] }`, `Issue = { "step": "cable"|"landings"|"segments"|"review", "field": str|null, "ref": str|null, "message": str }`. Never writes.
- `GET /drafts` → `[DraftSummary]` visible to the viewer (an NDA draft only to InfraDev NDA): `{ id, title, mode, cable_type, system_id, author, updated_at, step, errors, warnings }`.
- `POST /drafts` body `{ doc: WizardDoc, step: str }` → `Draft` (`DraftSummary` + `doc`); `GET /drafts/{id}` → `Draft`; `PUT /drafts/{id}` body `{ doc, step }`; `DELETE /drafts/{id}`.
- `POST /drafts/{id}/publish` → runs the checks again; any error → HTTP 422 with `{ "errors": [Issue], "warnings": [Issue] }` and nothing is written; otherwise writes the system, the new nodes and the segments in one go (new mode: ids must not exist; review mode: existing records updated, new ones added), deletes the draft, returns `{ "system": CableSystem, "created_nodes": [id], "updated_nodes": [id], "created_segments": [id], "updated_segments": [id], "warnings": [Issue] }`.
- `GET /from-system/{system_id}` → a `WizardDoc` (mode `review`) built from the live cable (404 for a confidential cable the viewer may not see); `POST /review/{system_id}` body `{ doc, step }` → `Draft` (start or reopen the review draft for that cable).
- Defaults helpers (so the numbers are the same everywhere): `POST /estimate` body `{ start: {lat,lng}, end: {lat,lng}, type }` → `{ length_km, latency, cost_weight, reliability }`.
