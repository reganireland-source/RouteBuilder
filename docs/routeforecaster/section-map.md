# Section map: old spec numbers to where they live now

Code comments, tests and type definitions cite the archived single-file spec by section (`spec §32`), by business rule (`BR-62`) and by algorithm (`ALG-05`). The spec is kept unchanged at [`archive/DEMAND_FORECASTING_SPEC_v1.14.md`](archive/DEMAND_FORECASTING_SPEC_v1.14.md); its numbers must keep resolving. This file resolves **every** `§`, `BR-nn` and `ALG-nn` that appears in `backend/`, `frontend/src` and `frontend/scripts` (checked by grep, §6), every section and sub-section of the archive, and every business rule and algorithm id.

Conventions: `§n` is an archive section; "doc §n.m" is a numbered section of a document in this folder; a heading in quotes is a heading in a document owned by another author (a best-effort pointer: open the file and find the heading). Documents: [`README.md`](README.md), [`business-rules.md`](business-rules.md), [`data-model.md`](data-model.md), [`algorithms.md`](algorithms.md), [`api.md`](api.md), [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) ("deals-ingest"), [`demand-views.md`](demand-views.md), [`cables-and-nda.md`](cables-and-nda.md), [`option-finder-and-parsers.md`](option-finder-and-parsers.md) ("finder"), [`ui-and-pages.md`](ui-and-pages.md) ("ui"), [`rebuild-guide.md`](rebuild-guide.md), [`changelog.md`](changelog.md), [`feasibility-import.md`](feasibility-import.md) ("feasibility", the EPL flat-file importer; not in the archive spec); platform: [`../platform/architecture.md`](../platform/architecture.md), [`../platform/reference-data.md`](../platform/reference-data.md), [`../platform/cable-wizard.md`](../platform/cable-wizard.md), [`../platform/security-and-nda.md`](../platform/security-and-nda.md), [`../platform/core-changes.md`](../platform/core-changes.md).

Ids are stable: BR-01 to BR-63 and ALG-01 to ALG-12 are the spec's own; **BR-64 to BR-79 were assigned later** (in `business-rules.md`) to rules the spec stated without an id. **BR-23 and BR-25 were never defined.**

---

## 1. Archive sections

### Part A and document control

| Old | Title | Now |
|---|---|---|
| §0 | Document control | README "Build status"; changelog.md |
| §0.1 | Build status | README "Build status"; changelog.md "Build phases" |
| §0.2 | Change log | changelog.md (rows 1.14 and below verbatim) |
| §0.3 | How to use with GitHub Copilot | rebuild-guide.md "Build order"; [`../README.md`](../README.md) "Reading order" |
| §1 | Problem and goals | README "Problem and goals"; demand-views §1 |
| §2 | Glossary | README "Glossary" (RouteWise, SegmentWise, Lease / IRU, locked / fungible, cable types included) |
| §3 | Personas and permissions | README "Personas and permissions"; business-rules.md "Persona rules (spec §3, no BR id)"; security-and-nda.md |
| §4 | Business rules (BR-01 to BR-17) | business-rules.md (table in §3 of this file) |
| §5 | User journeys | README "User journeys": 5.1 to journey 1, 5.2 to 2, 5.3 to 3, 5.4 to 4, 5.5 to 5, 5.6 to 7 (journeys 6 and 8 are newer) |
| §5.1 | Shape a pre-opportunity | README journey 1; ui §4.4 |
| §5.2 | Create a Target Site inline | README journey 2; ui §4.2 (Target Sites); algorithms ALG-07, ALG-08 |
| §5.3 | Weekly CRM import | README journey 3; deals-ingest "CRM import file" |
| §5.4 | Enrich an opportunity | README journey 4; deals-ingest "Enrichment levels and the Enrichment Wizard" |
| §5.5 | Link direct and indirect deals | README journey 5; demand-views §4.11 |
| §5.6 | Read the forecast | README journey 7; demand-views §4; ui §4.2 |
| §6 | Reports and views | demand-views §3.4, §4.3 to §4.10; ui §4.2 (Dashboard, Map, Analytics) |

### Part B: IT

| Old | Title | Now |
|---|---|---|
| §7, §7.1, §7.2 | Architecture; POC; enterprise rebuild notes | architecture.md; rebuild-guide.md; demand-views §8 |
| §8 | Data model | data-model.md |
| §8.1 | Opportunity | data-model "Opportunity (extends `Project`)" |
| §8.2 | Solution | data-model "Solution" (+ "RouteConstraints"); finder §3.3 |
| §8.3 | Circuit option | data-model "Circuit option (`ProjectCircuit`)" |
| §8.4 | EndPoint | data-model "End point"; algorithms ALG-06; finder §4.5 (note: `landing_node_id` is not stored) |
| §8.5 | Target Site | data-model "Target Site" |
| §8.6 | Linked Group | data-model "Linked Group"; demand-views §4.11 |
| §8.7 | Ownership tier | data-model "Ownership tiers and the three cable kinds"; cables-and-nda §3.2 |
| §8.8 | Supporting records | data-model "Supporting records" |
| §9 | Algorithms | algorithms.md (ALG table in §4 of this file) |
| §10 | API | api.md; per-feature API sections |
| §11 | CRM import file | deals-ingest "CRM import file" |
| §12 | UI | ui-and-pages.md |
| §13 | Security | security-and-nda.md; business-rules BR-09, BR-15 |
| §14 | Acceptance criteria and tests | rebuild-guide.md "Test plan"; each feature document's "Tests" section |
| §15 | Open questions | rebuild-guide.md "Risks and open questions" |
| §16 | Risks | rebuild-guide.md "Risks and open questions" |
| §17, §17.1 | Phase 1 as built; code map | each feature document's "Code map"; data-model "Storage" |
| §17.2 | Configuration (`FORECAST_GROUP_*`, `FORECAST_DEFAULT_SALES`, `FORECAST_REDACTION_SALT`) | README "Personas and permissions"; rebuild-guide.md "Configuration" |
| §17.3 | POC limitations | rebuild-guide.md "Risks"; security-and-nda.md |

### Part C: phases 2 to 4, units, scale

| Old | Title | Now |
|---|---|---|
| §18, §18.1 | Phase 2; enrichment levels (BR-18 to BR-20) | deals-ingest "Enrichment levels and the Enrichment Wizard"; business-rules theme 3. The code cites this as "§4a" (see §5) |
| §18.2 | CRM import | deals-ingest "CRM import file" |
| §18.3 | Enrichment Wizard (ALG-09) | algorithms ALG-09; deals-ingest; finder §4.8, §4.9 (the engine) |
| §18.4 | API (Phase 2) | api.md §2 |
| §19 | Phase 3: analytics | demand-views.md |
| §19.1 | Demand lines (ALG-02 / ALG-05 as built) | demand-views §3.1, §4.1, §4.2, §4.8; algorithms ALG-02, ALG-05 |
| §19.2 | Endpoints | demand-views §5; api.md §4 |
| §19.3 | Views (frontend) | ui §4.2 (Demand, Unmet, Map, Price); demand-views §4.7 |
| §20 | Phase 4: linked deals | demand-views §4.11; deals-ingest "Linked deals"; api.md §7 |
| §21, §21.1 | Units; service types (BR-21) | demand-views §4.5 (and §3.2) |
| §21.2 | Design capacity per FP and aggregation | demand-views §4.4 |
| §21.3 | Prices and the price curve (BR-22) | demand-views §4.7 |
| §21.4 | Other new fields | data-model "Opportunity", "Solution", "Supporting records" |
| §22 | Simulated demand data | deals-ingest "Simulated sample data"; api.md §10 |
| §23.1 | Code map additions | each feature document's "Code map" |
| §23.2 | Test coverage added | each feature document's "Tests"; rebuild-guide.md "Test plan" |
| §23.3 | Limitations to address | rebuild-guide.md "Risks"; demand-views §8, §9 |
| §24 | Scale | deals-ingest "Scale" |
| §24.1 | Who owns which data (BR-26, BR-27) | deals-ingest "Who owns which data" |
| §24.2 | Customer Segment and Vertical (BR-28) | deals-ingest; demand-views §3.4 (`customer_segment`, `vertical`) |
| §24.3 | Searching and filtering (BR-29) | deals-ingest "Search and filter language"; api.md §3 |
| §24.4 | Slicing analytics | demand-views §4.3 |
| §24.5 | Performance and writes | deals-ingest "Scale" |
| §24.6 | Simulated data at scale | deals-ingest "Simulated sample data" |
| §24.7, §24.8 | Code map and tests; limitations | deals-ingest "Code map", "Tests", "Limitations" |
| §25 to §25.7 | Architect enrichment work queue (BR-30 to BR-32) | deals-ingest "Architect enrichment work queue"; api.md §5; ui §4.2 |
| §26 to §26.4 | Global enrichment pipeline view (BR-33) | deals-ingest "Pipeline view"; api.md §6 |
| §27 | Lead classification | deals-ingest "Lead classification, market intel and the watchlist"; api.md §8; business-rules theme 7 |
| §27.0 | Keep it light | deals-ingest (leads); ui §4.4 ("More about this lead") |
| §27.1 | Two kinds of record | deals-ingest (leads) |
| §27.2 | Taxonomy (BR-34) | deals-ingest (leads); BR-34 |
| §27.3 | Evidence (BR-35) | BR-35 |
| §27.4 | The watchlist (BR-36) | BR-36; demand-views §3.3 (band `watchlist`) |
| §27.5 | Dates (BR-37) | BR-37; demand-views §4.1 (quarter) |
| §27.6 | Probability stays manual (BR-38) | BR-38; ui §4.7 |
| §27.7 | Lifecycle and learning (BR-39 to BR-41) | BR-39, BR-40, BR-41 |
| §27.8 | Market intel (BR-42) | BR-42 |
| §27.9 to §27.13 | Analytics; search and filters; NDA; simulated data; tests and limits | deals-ingest (leads); api.md §8 |

### Part D: the application (§28)

| Old | Title | Now |
|---|---|---|
| §28 | RouteForecaster, the application | ui-and-pages.md §1 |
| §28.1 | Layout | ui §4.1 |
| §28.2 | Pages | ui §4.2 |
| §28.3 | The demand view drives dashboard, analytics and map (BR-44) | ui §4.2; demand-views §4.10 |
| §28.4 | *(no such section: the archive numbering skips from 28.3 to 28.5)* | n/a |
| §28.5 | The deal list, with edit in place (BR-48) | ui §4.3 |
| §28.6 | Opening a deal | ui §4.4 |
| §28.7 | Circuits: hand-off to RouteBuilder (BR-49) | ui §4.8 |
| §28.8 | Opportunity form simplified (BR-45) | ui §4.4 |
| §28.9 | Search reaches into solutions and circuits (BR-46) | ui §4.5; deals-ingest "Search and filter language" |
| §28.10 | Tests and limits (appears after §28.22 in the archive) | ui §7, §9 |
| §28.11 | Constant saving (BR-50) | ui §4.6 |
| §28.12 | Carry a map selection across (BR-51) | ui §4.8 |
| §28.13 | Probability is chosen, not typed (BR-52) | ui §4.7 |
| §28.14 | Quick select and full select (BR-53) | finder §4.1 |
| §28.15 | Smart search picker (BR-54) | ui §4.5 |
| §28.16 | Focusing on one deal on the map (BR-55) | ui §4.9 |
| §28.17 | Usability and visual standards (BR-56) | ui §4.10 |
| §28.18 | The deal's map of solutions (BR-57) | ui §4.4 |
| §28.19 | The Master Export (BR-58); City pair and Country pair filters | demand-views §4.12; ui §4.5 |
| §28.20 | The "How demand works" guide page (BR-59) | ui §4.12 |
| §28.21 | Solution Parser and rule-based reading engine (BR-60) | finder §4.8 to §4.10 |
| §28.22 | TSABuddy, rebuilt without AI (BR-61) | finder §4.11 |
| §28.23 | A city ends at a landing station (BR-62) | finder §4.6 |
| §28.24 | Circuit options differ in their wet segments (BR-63) | finder §4.3 |

### Part E: later sections and addenda

| Old | Title | Now |
|---|---|---|
| §29 to §29.7 | Cables Under Discussion (agreed, never built) | **Superseded** by the cable-type design: cables-and-nda §4.7 maps each §29 decision; business-rules BR-78 records it as [Designed] |
| §30 | RouteWise and SegmentWise (ALG-12) | demand-views §4.6; BR-65; algorithms ALG-12 |
| §31 | Commercial construct: Lease or IRU | demand-views §4.5; BR-64 |
| §32 | Cable types: Available, Prospective, InfraDev NDA | cables-and-nda §3, §4.1 to §4.5; BR-66, BR-67, BR-68, BR-69 |
| §33 | Locked vs fungible demand | cables-and-nda §4.6; BR-70 |
| §34 | One demand signal, four questions | demand-views §1.1; BR-71 |
| Addendum "PoP as a slice dimension and Top PoPs" | after §34 | demand-views §3.4, §4.3; ui §4.2, §4.5; BR-72 |
| Addendum "Option Finder: staged search (§32 addendum)" | after §34 | finder §4.2, §4.5; BR-73 |
| Addendum "Deal list: # Solutions and Top systems" | after §34 | ui §4.3; BR-74 |
| Appendix "InfraDev NDA Cables page" | after §34 | cables-and-nda §4.3; ui §4.2; BR-75 |
| Appendix "Cable Wizard" ("Decisions (interview)", "API contract") | after §34 | cable-wizard.md; BR-76, BR-77; ui §4.2 (page entry) |

---

## 2. Cited in code but not a heading in the archive

These numbers appear in code comments yet the archive has no heading with that number (older drafts of the spec used them). Each resolves as follows.

| Cited | Cited in | Meant | Now |
|---|---|---|---|
| §4a | enrichment-level code, models, guide, import page (10 files) | the enrichment levels section (now §18.1) | deals-ingest "Enrichment levels and the Enrichment Wizard"; BR-18, BR-19, BR-20 |
| §8.2a | `models.py` (`ForecastSolution`) | service types (now §21.1) | demand-views §4.5; BR-21 |
| §8.2b | `models.py` (`ForecastSolution`) | prices (now §21.3) | demand-views §4.7; BR-22 |
| §8.9 | `demand.py`, `models.py`, `forecastUi.ts`, `test_forecast_phase2_4.py` | units and design capacity per FP (now §21.2) | demand-views §4.4; BR-21 |
| §24.4 in `places.py` | country names for search | the comment sits on the search feature, not slicing | ui §4.5 (country names in search); the section itself is demand-views §4.3 |
| `§5` and `§6` in `UserGuide.tsx` line 2200 | the SSO set-up documents | **not spec citations**: they read "docs/okta-setup.md §5 / docs/entra-setup.md §6" | `docs/okta-setup.md`, `docs/entra-setup.md` (unchanged) |

---

## 3. Business rules (BR)

Normative text and enforcement are in [`business-rules.md`](business-rules.md) (theme in brackets); the feature document says how it behaves.

| Id | Rule in a few words | Theme | Feature document |
|---|---|---|---|
| BR-01 | One source per opportunity: `crm` or `pre_opportunity` | 1 | data-model "Opportunity" |
| BR-02 | An import replaces CRM-owned fields only | 1, 4 | deals-ingest "CRM import file" |
| BR-03 | Absent from a snapshot or closed-lost leaves the forecast, history kept | 1, 4 | deals-ingest |
| BR-04 | Probability: override with reason, else CRM, else 100% | 2 | demand-views §4.1; ui §4.3 |
| BR-05 | Solution probability defaults to 100% | 2 | demand-views §4.1 |
| BR-06 | Option shares: even by default, total at most 100% | 2 | demand-views §4.1; finder §4.4 |
| BR-07 | A protected option has two paths, both carry the demand | 2 | demand-views §4.6 |
| BR-08 | Channel shares of one need total at most 100% | 2 | demand-views §4.11 |
| BR-09 | NDA detail removed by the server; quantities still count | 1 | security-and-nda.md; cables-and-nda §4.3; ui §2 |
| BR-10 | Target Sites never in route search | 9 | cables-and-nda §2; finder §4.5 |
| BR-11 | Prospective Cable segments out of search unless included | 9 | cables-and-nda §4.2; finder §4.3 |
| BR-12 | Promotion keeps demand history | 9 | demand-views §4.8; cables-and-nda §4.5 |
| BR-13 | A city end point is valid and complete | 9 | finder §4.5, §4.6 |
| BR-14 | Won deals reported as won; no effect on capacity | 2 | demand-views §4.1, §4.8 |
| BR-15 | Audit of changes | 1 | api.md "audit"; demand-views §5 |
| BR-16 | Unenriched at city-pair level (**superseded by BR-18**) | 2 | demand-views §2, §4.2 (counted but unrouted) |
| BR-17 | Pre-opportunity merged into its CRM opportunity counts once | 3 | deals-ingest "Pre-opportunity ↔ CRM merge" |
| BR-18 | Only verified and auto-high solutions count | 3 | demand-views §4.1; deals-ingest |
| BR-19 | Import auto-enriches unverified deals | 3, 4 | deals-ingest; finder §4.7 |
| BR-20 | Verified only by a person | 3 | deals-ingest |
| BR-21 | Service types and units; design capacity per FP | 2 | demand-views §4.4, §4.5 |
| BR-22 | Prices and the price curve | 2 | demand-views §4.7 |
| BR-23 | *never defined* | | |
| BR-24 | A promoted Target Site's demand resolves to its PoP | 9 | demand-views §4.8 |
| BR-25 | *never defined* | | |
| BR-26 | CRM-owned fields refused on edit (422) | 1 | deals-ingest "Who owns which data"; ui §4.3 |
| BR-27 | The UI states data ownership | 1 | ui §4.3, §4.4 |
| BR-28 | Customer Segment and Vertical are CRM-owned | 1 | deals-ingest; demand-views §3.4 |
| BR-29 | Server-side search, filters, facets, paging | 5 | deals-ingest "Search and filter language", "Scale" |
| BR-30 | What is in an architect's queue | 6 | deals-ingest "Architect enrichment work queue" |
| BR-31 | Queue priority formula | 6 | deals-ingest |
| BR-32 | Bulk verify skips what cannot be confirmed | 6 | deals-ingest |
| BR-33 | Enrichment pipeline view | 6 | deals-ingest "Pipeline view" |
| BR-34 | Lead taxonomy: family and type | 7 | deals-ingest (leads) |
| BR-35 | Evidence levels | 7 | deals-ingest (leads) |
| BR-36 | The watchlist | 7 | deals-ingest; demand-views §3.3 |
| BR-37 | Decision, need-by and date basis | 7 | deals-ingest; demand-views §4.1 |
| BR-38 | Probability stays manual, guidance only | 7 | deals-ingest; ui §4.7 |
| BR-39 | Lifecycle: close-out, reopen | 7 | deals-ingest (leads) |
| BR-40 | Merge carries the classification over; learning | 7 | deals-ingest (leads) |
| BR-41 | Stale signals | 7 | deals-ingest (leads) |
| BR-42 | Market intel | 7 | deals-ingest (leads) |
| BR-43 | The Map draws demand | 8 | ui §4.2 |
| BR-44 | One demand view for Dashboard, Analytics, Map | 8 | demand-views §4.10; ui §4.2 |
| BR-45 | The opportunity form is a handful of boxes | 8 | ui §4.4 |
| BR-46 | Search reaches into solutions and circuits | 5 | ui §4.5 |
| BR-47 | The Dashboard | 8 | ui §4.2 |
| BR-48 | Deal list or one deal; edit in place | 8 | ui §4.3 |
| BR-49 | Hand-off to RouteBuilder and the way back | 8 | ui §4.8 |
| BR-50 | Constant saving | 8 | ui §4.6 |
| BR-51 | Carry a map selection across | 5 | ui §4.8 |
| BR-52 | Probability chosen, not typed | 2 | ui §4.7 |
| BR-53 | Quick select and full select | 9 | finder §4.1 |
| BR-54 | Smart search picker | 5 | ui §4.5 |
| BR-55 | Focus on one deal on the map | 8 | ui §4.9 |
| BR-56 | Usability and visual standards | 8 | ui §4.10 |
| BR-57 | The deal's map of solutions; circuits named by segments | 8 | ui §4.4 |
| BR-58 | The Master Export | 8 | demand-views §4.12 |
| BR-59 | The Demand Logic guide page | 8 | ui §4.12 |
| BR-60 | Solution Parser and reading engine | 9 | finder §4.8 to §4.10 |
| BR-61 | TSABuddy without AI | 9 | finder §4.11 |
| BR-62 | A city ends at a landing station | 9 | finder §4.6 |
| BR-63 | Options differ in wet segments | 9 | finder §4.3 |
| BR-64 | Lease or IRU on every solution (spec §31) | 2, 10 | demand-views §4.5 |
| BR-65 | RouteWise and SegmentWise (spec §30, ALG-12) | 2 | demand-views §4.6 |
| BR-66 | Three cable kinds, derived (spec §32) | 11 | cables-and-nda §4.1 |
| BR-67 | NDA cables hidden and never routed | 11 | cables-and-nda §4.3 |
| BR-68 | "NDA cable N" in forecast views | 11 | cables-and-nda §4.3 |
| BR-69 | Assumed local loops | 11 | cables-and-nda §3.4, §4.4 |
| BR-70 | Locked vs fungible (spec §33) | 12 | cables-and-nda §4.6 |
| BR-71 | One demand signal, four questions (spec §34) | 12 | demand-views §1.1 |
| BR-72 | PoP slice (addendum) | 5 | demand-views §3.4, §4.3 |
| BR-73 | Staged Option Finder search (addendum) | 9 | finder §4.2 |
| BR-74 | Deal row # Solutions and Top systems (addendum) | 5 | ui §4.3 |
| BR-75 | InfraDev NDA Cables page (appendix) | 8 | cables-and-nda §4.3; ui §4.2 |
| BR-76 | Cable Wizard: drafts and one-write publish (appendix) | 11 | cable-wizard.md |
| BR-77 | Cable Review ends in "Mark verified" (appendix) | 11 | cable-wizard.md |
| BR-78 | Cables Under Discussion (spec §29, [Designed]) | 11 | cables-and-nda §4.7 |
| BR-93, BR-94 | Segment use (end to end / one end / through, by pair level) and segment affinity — **not in the archive spec**, new 2026-12-09 | 13 | business-rules.md BR-93, BR-94 |
| BR-92 | The sub-region pair level and TeleGeography market data / our share of the market — **not in the archive spec**, new 2026-12-09 | 13 | business-rules.md BR-92 |
| BR-91 | Markets: demand grouped by a node's market (Greater Tokyo, US West Coast North / South …), not its town — **not in the archive spec**, new 2026-12-08 | 13 | business-rules.md BR-91 |
| BR-90 | The demand map's two modes: Demand and Serviceability — **not in the archive spec**, new 2026-12-08 | 13 | business-rules.md BR-90 |
| BR-89 | The Demand Pyramid (total → country pair → city pair → wet segments + country backhaul; both bases) — **not in the archive spec**, new 2026-12-08 | 13 | business-rules.md BR-89; api.md `/demand/pyramid` |
| BR-88 | The Projection overlay on the Analytics bars (Monte Carlo win / lose and slip) — **not in the archive spec**, new 2026-12-07 | 13 | business-rules.md BR-88; api.md `/demand/projection` |
| BR-80 … BR-87 | Feasibility import (pipe stage, flat import, enrichment run, structured path, path grammar, Unmapped Node Codes, order type, ASV / contract term) — **not in the archive spec**, new 2026-12-07 | 13 | feasibility-import.md; deals-ingest "Feasibility import" |

---

## 4. Algorithms (ALG)

| Id | Title | Now |
|---|---|---|
| ALG-01 | Weighted demand of a circuit option | algorithms.md ALG-01; demand-views §4.1 |
| ALG-02 | Demand line expansion | algorithms.md ALG-02 ("Services, demand lines and aggregation"); demand-views §3.1, §3.4, §4.2 |
| ALG-03 | Option share defaults | algorithms.md ALG-03; demand-views §4.1; finder §4.4 |
| ALG-04 | Channel share constraint | algorithms.md ALG-04; demand-views §4.11 |
| ALG-05 | Serviceability classification | algorithms.md ALG-05; demand-views §4.8 |
| ALG-06 | City end-point resolution | algorithms.md ALG-06; finder §4.5, §4.6 |
| ALG-07 | Target Site code | algorithms.md ALG-07 |
| ALG-08 | Target Site duplicate check | algorithms.md ALG-08 |
| ALG-09 | Enrichment Wizard (rule-based, no AI) | algorithms.md ALG-09; finder §4.8, §4.9; deals-ingest |
| ALG-10 | Project migration | algorithms.md ALG-10 |
| ALG-11 | NDA redaction (server side) | algorithms.md ALG-11; security-and-nda.md; cables-and-nda §4.3 |
| ALG-12 | RouteWise and SegmentWise (spec §30) | algorithms.md ALG-12; demand-views §4.6 |

---

## 5. Citations in the code, resolved

Every distinct citation found by grep in `backend/` (app and tests), `frontend/src` and `frontend/scripts`; "files" is how many files cite it. Anything not listed does not occur.

| Citation | Files | Now |
|---|---|---|
| §3 | 9 | personas and permissions: README; business-rules "Persona rules"; security-and-nda.md |
| §4a | 10 | §18.1: deals-ingest (enrichment levels); BR-18 to BR-20 |
| §5.3 | 2 | CRM import journey: deals-ingest "CRM import file" |
| §5.5 | 2 | linking deals: demand-views §4.11 |
| §6 | 6 (+1 not a spec citation, §2) | reports and views: demand-views §4.3 to §4.10; ui §4.2 |
| §8 | 1 | data-model.md |
| §8.1, §8.2, §8.4, §8.5, §8.6 | 1 to 2 each | data-model: Opportunity, Solution, End point, Target Site, Linked Group |
| §8.2a, §8.2b, §8.9 | 1, 1, 4 | see §2: demand-views §4.5, §4.7, §4.4 |
| §9 | 1 | algorithms.md |
| §11 | 4 | CRM import file: deals-ingest |
| §14 | 2 | acceptance tests: rebuild-guide.md "Test plan" |
| §24, §24.1, §24.4 | 7, 1, 1 | scale and ownership: deals-ingest "Scale", "Who owns which data"; §24.4 demand-views §4.3 (see §2 for `places.py`) |
| §25, §26, §27 | 5, 4, 14 | queue, pipeline, leads: deals-ingest |
| §28 | 1 | ui-and-pages.md |
| §28.3 | 1 | ui §4.8 (`on_segment` / `on_system` carry-over, tested in `test_filter_to_deals_on_a_cable_segment_or_system`) and §4.2 |
| §28.19 | 5 | Master Export: demand-views §4.12 |
| §28.21 | 2 | Solution Parser: finder §4.8 to §4.10 |
| §29 | 1 (`DemandLogicGuide.tsx`, four mentions) | superseded: cables-and-nda §4.7 (the guide should be updated) |
| §30, §31, §32, §33 | 7, 3, 27, 4 | demand-views §4.6; demand-views §4.5; cables-and-nda §3 to §4.5; cables-and-nda §4.6 (`§32–33` once in `forecast_analytics.py`) |
| BR-01, 02, 03, 04, 06, 07, 08, 09, 10, 11, 12, 13, 15, 16, 17, 18, 19 | as cited | §3 of this file (BR-05, BR-14 and BR-20 onward are not cited in code) |
| ALG-01 to ALG-11 | as cited | §4 of this file (ALG-12 is not cited in code) |

**Paths to the old spec in comments.** Code comments and `backend/.env.example` still say `docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md` (files: `backend/app/models.py`, `api/forecast.py`, `forecast/access.py`, `forecast/logic.py`, `cable_wizard.py`, `.env.example`, `frontend/src/types/index.ts`, `components/cablewizard/CableWizard.tsx`, `components/forecast/DemandShell.tsx`, `forecastUi.ts`, `components/DemandLogicGuide.tsx`). The spec is now `docs/routeforecaster/archive/DEMAND_FORECASTING_SPEC_v1.14.md`; this map replaces it for lookups.

**Citations that cannot be mapped to a spec section:** none. The only cited numbers with no archive heading are §4a, §8.2a, §8.2b and §8.9 (resolved in §2) and the two SSO-document references in `UserGuide.tsx` (not spec citations).

## 6. How this was checked

`grep -rhoE '§ ?[0-9]+(\.[0-9]+)?[a-z]?|BR-[0-9]+|ALG-[0-9]+'` over `backend`, `frontend/src` and `frontend/scripts` (`.py .ts .tsx .mjs .css`), 2026-12-05. A rebuild that adds new citations should add them here, or better, cite `BR-nn` / `ALG-nn` and the document and section directly.
