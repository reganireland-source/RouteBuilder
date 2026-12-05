# Rebuild guide — RouteForecaster, the Cable Wizard and their platform changes

How to rebuild what this repository's POC does on the internal enterprise stack. Read [`../README.md`](../README.md) first for the map. This document is the **order of work, the exit test for each step, and the decisions that must be made before building**; it does not restate the rules, data or algorithms — it points at them.

**The reference implementation is the POC** (`backend/app`, `frontend/src`). Where this set and the POC differ, the POC's behaviour is the truth and the difference is a bug in the documents — please report it (see *Spec drift* in [`changelog.md`](changelog.md)).

---

## 1. What you are rebuilding

| Layer | What | Read |
|---|---|---|
| **A. Shared core changes** | New fields and enum values on nodes, segments and systems; new route-search options; NDA visibility; new tables; the editors; rule-based outage reader | [`../platform/core-changes.md`](../platform/core-changes.md) (apply its §13 checklist in order), [`../platform/reference-data.md`](../platform/reference-data.md) |
| **B. RouteForecaster** | Deals → solutions → circuit options → demand lines → views; CRM import, enrichment, queue, pipeline, leads; cable types, locked vs fungible; Option Finder; parsers; Master Export | this folder |
| **C. Cable Wizard** | New cable from scratch and Cable Review, with server-side drafts and atomic publish | [`../platform/cable-wizard.md`](../platform/cable-wizard.md) |
| **D. Security** | Personas, InfraDev NDA visibility and redaction, admin guard | [`../platform/security-and-nda.md`](../platform/security-and-nda.md) |

Non-negotiables carried through the whole build: **no language model in any parser or in the Enrichment Wizard** (decision, BR-60/61); **NDA records never reach a viewer without InfraDev NDA** in any response, cache or export; **ids in the data model are never renumbered** (BR/ALG ids are cited by tests).

---

## 2. Before you start

### 2.1 Facts about your internal RouteBuilder to establish first
Answer these in writing; each changes how a step below is done.

| Question | Why it matters |
|---|---|
| Does your network model already have `Node`, `CableSegment`, `CableSystem` with RFS/EOL, ownership tiers and verification status? Which fields in [`../platform/reference-data.md`](../platform/reference-data.md) are missing? | Layer A is a field-by-field diff, not a rewrite. |
| How is the route search implemented (k-shortest-paths? what weights?) and can it take: avoid-set of systems/nodes, include Prospective cables, include NDA cables, include assumed loops, subsea-only, a candidate-pool size? | The Option Finder and cable types depend on all five ([`../platform/core-changes.md`](../platform/core-changes.md) §3, BR-11). |
| What identity does the internal platform provide (groups/roles, per-request user)? Can it express *Sales*, *Forecasting Management*, *InfraDev NDA* separately from *admin*? | The POC lets the admin key imply NDA; do not copy that (decision D5). |
| Storage: relational tables or documents? | The POC stores each forecast record as a JSON document keyed by id (file mode) or one table per record type (DB mode). Either works; the **cache invalidation** pattern matters ([`../platform/architecture.md`](../platform/architecture.md)). |
| Where will weekly CRM snapshots come from, and in what columns? | The import file is provisional ([`deals-ingest-and-scale.md`](deals-ingest-and-scale.md)); map your export onto it. |

### 2.2 Decisions (product owner, 2026-12-05 — all made)
| # | Question | **Decision** | Consequence for the build |
|---|---|---|---|
| D1 | What may a **redacted NDA deal** reveal to Forecasting viewers? | **Quantities, timing, probability, service type and commercial construct, city-level end points (city and country only) and an anonymised path.** Never routing constraints, auto-confidence, circuit descriptions, notes, real-id route snapshots, or any PoP / landing / Target Site id | ALG-11 / BR-09 redaction; POC implements it (`test_nda_redaction.py`) |
| D2 | May a **real NDA cable id** appear in a response to a non-NDA viewer? | **Only code names, never real ids.** A cable's code name may be shown (it exists to be shared) and is the display name where set; system, segment and landing ids are replaced by opaque ids everywhere (group keys, `system_id`, snapshots, filters) and opaque ids round-trip into drill-down and filters | every demand view; crawler test; redaction salt must not have a constant fallback |
| D3 | Who may use the **Cable Wizard** and bulk tools? | **A scoped "network editor" permission for PUBLIC cables** (not full admin); NDA cables still need InfraDev NDA | the POC gates the wizard and bulk writes behind the admin guard; the rebuild must add the scoped permission to its identity model |
| D4 | Endpoints left unfiltered for non-NDA viewers | **Filter the data lists** (city pairs, outages, solution notes, interconnect rules, and any other list that returns cable, segment or landing data) and **make health checks and KML admin-only** | one shared visibility helper; matrix test over every endpoint |
| D5 | Does the admin key imply InfraDev NDA? | **Yes, admin implies NDA** (as the POC) | accept the audit risk: any admin can see every confidential project; log NDA reads by admins |
| D6 | Are wizard drafts per author? | **Shared by everyone with wizard access** (public drafts); NDA drafts only to InfraDev NDA | the list is titled "Drafts", not "Your drafts" |
| D7 | Which sites are "ours" for assumed local loops? | **Derived from node ownership flags** (`on_net` is `on_net`, or unset and the node is not `off_net`); no separate owner list | the `our_owners` config key is no longer read |
| — | An NDA route saved into a non-NDA project | **Auto-flag the project as NDA** (keep) | `nda.snapshots_use_nda_cable` and the Projects guards |
| — | Making an existing cable confidential while its segments still carry rights | **Refuse (422) until its segments are `target`** (PUT systems, bulk systems, the wizard in review mode) | the segment-side rule already exists |

**Settled in the POC (2026-12-05) — no decision needed, keep the behaviour:** `DELETE` of a confidential cable or landing and every capacity write on a confidential cable's segment answer **404** (the answer for an unknown id) to a viewer without InfraDev NDA; a **Project** circuit (add, update, or create-project-with-circuits) whose primary or protect route runs over a confidential cable — matched by `system_id` *or* by `segment_id` against the stored segments — is **403** without InfraDev NDA, and when InfraDev NDA saves one into a project that is not NDA the project is flagged `nda` (as for a forecast option); every segment of a confidential cable carries ownership `target` (BR-79). Still open: making an existing cable confidential while it has non-`target` segments, and the capacity-create existence oracle ([`../platform/security-and-nda.md`](../platform/security-and-nda.md#known-gaps) G14, G9).

---

## 3. Build order

Each step lists what to build, the documents that specify it, and **the test that must pass before the next step starts**. Port the POC test named in the last column (they are the executable specification) and add the checks in the right-hand column of §4.

| Step | Build | Specified in | Exit test |
|---|---|---|---|
| **0. Core changes** | Apply [`../platform/core-changes.md`](../platform/core-changes.md) §13 in order: models, storage, graph flags, id rules, `nda.py` visibility, route-search options, outage reader, bulk columns | core-changes, reference-data | existing RouteBuilder suite still green; `test_route_subsea_only.py`, `test_nda_hardening.py` (core parts), `test_nda_write_guards.py` |
| **1. Identity and visibility** | Personas, `sees_nda`, `require_nda_to_set`, admin guard, redaction helper | security-and-nda, BR-02…09 | `test_forecast_phase1.py` (personas, NDA, redaction) |
| **2. Forecast data model** | Opportunity (project extension), Solution, Circuit option, EndPoint, Target Site, Linked Group, lazy migration `normalise` | data-model, ALG-10 | `test_forecast_phase1.py` (CRUD, shares, migration) |
| **3. Demand engine** | Records/services in memory, demand lines, timing (rfs → need-by → close → now), serviceability and reasons, weighting, option shares, channel shares; **RouteWise and SegmentWise** metric families; units Dark/Spectrum/Lit, design capacity per FP, price curve | algorithms (ALG-01…05), demand-views, BR-64/65 | `test_forecast_routewise.py`, `test_forecast_phase2_4.py` (analytics parts) |
| **4. Deals at scale** | Server-side search/filter/facets/paging, slicing, bulk writes, CRM import and merge, enrichment levels, work queue, pipeline, leads/intel, sample data | deals-ingest-and-scale, BR-26…42 | `test_forecast_search.py`, `test_forecast_queue.py`, `test_forecast_pipeline.py`, `test_forecast_leads.py`, `test_forecast_sample_data.py` |
| **5. Cables** | Cable-type derivation, locked/fungible exposure (+ late fallback, single-option flag), assumed local loops, NDA cables page, cable filter on maps and lists | cables-and-nda, BR-66…72 | `test_forecast_cables.py` |
| **6. Text engines and parsers** | The rule engine **twice** — server and browser — held together by the golden fixture; Solution Parser (live), Enrichment Wizard, TSABuddy on the same engine; the rule-based Outage Parser | option-finder-and-parsers, ALG-09, BR-60/61 | `test_forecast_text_engines.py`, `test_forecast_solution_parser.py`, `npm run test:parser`, `test_outage_reader.py` |
| **7. Option Finder** | Three tabs searched in one background job; staged search (subsea CLS→CLS, then primary PoP and backhaul, then deeper); merge by wet core; progress bar; percentage tray; hand-off to RouteBuilder and the way back | option-finder-and-parsers, BR-53/62/63/73 | browser test (§4.3) + `test_route_subsea_only.py` |
| **8. Master Export** | Summary and raw tabs, XLSX and CSV-zip | demand-views, BR-58 | `test_forecast_export.py` |
| **9. Cable Wizard** | Draft store, `check`, `estimate`, atomic `publish` with snapshot/restore, review from a live cable; the four-step UI; the three launch points; NDA bulk hardening | cable-wizard | `test_cable_wizard.py`, `test_nda_hardening.py`, `test_nda_write_guards.py` (wizard and bulk `target` rule), `npm run test:wizard`, browser flow (§4.3) |
| **10. Application** | Shell, pages, search with badges, constant saving, return-to-place, usability floor, in-app guides | ui-and-pages, BR-43…59 | accessibility pass (§4.3) |
| **11. Hardening** | Close the gaps in [`../platform/security-and-nda.md`](../platform/security-and-nda.md) §10–11 per decisions D1–D6 | security-and-nda | a new test per gap (§4.2) |

Steps 3–5 can be built in parallel by different people once step 2 exists; step 6 is independent of 3–5; step 9 needs step 0 only (plus 1 for NDA).

---

## 4. Test plan

### 4.1 Port the POC suites (the executable specification)
| POC file | Proves |
|---|---|
| `backend/tests/test_forecast_phase1.py` | personas, NDA redaction, CRUD, shares, Target Sites, migration |
| `test_forecast_phase2_4.py` | CRM import, enrichment levels, wizard, alias rules, demand lines, unmet, linked groups, what-if |
| `test_forecast_routewise.py` | RouteWise vs SegmentWise per group, wet/terrestrial split, protected circuits double SegmentWise |
| `test_forecast_search.py` | search language, filters, facets, paging, PoP and PoP-on-route facets, the two PoP groupings, scale |
| `test_forecast_queue.py`, `test_forecast_pipeline.py`, `test_forecast_leads.py` | queue ordering, pipeline slices, leads/intel/lifecycle |
| `test_forecast_cables.py` | cable types, exposure, loops, NDA cable visibility and nodes |
| `test_forecast_text_engines.py` + `backend/tests/fixtures/solution_text_cases.json` + `frontend/scripts/test-solution-text.mjs` | the two text engines read every golden case identically |
| `test_forecast_solution_parser.py` | parse → routing constraints → circuit generation |
| `test_forecast_export.py`, `test_forecast_sample_data.py` | Master Export tabs; simulated data |
| `test_outage_reader.py` | column mapping, segment matching, header false positives, day-first dates |
| `test_route_subsea_only.py` | `subsea_only` leaves no terrestrial segment |
| `test_cable_wizard.py` (42), `test_nda_hardening.py` (11) | wizard checks/estimate/drafts/publish/review; bulk and segment NDA hardening |
| `test_nda_write_guards.py` (14) | 404 deletes and capacity writes on hidden records, the route-over-NDA-cable guard on Projects (403 / project becomes NDA), `PUT` re-validation, the `target` rule for a confidential cable's segments (API, wizard, bulk), the ownership ranking score, city pairs leave out Prospective cables |
| `frontend/scripts/test-cable-wizard.mjs` | wizard pure helpers (estimate, chain, local pre-check) |

### 4.2 New tests the POC does not have (write these in the rebuild)
- **No NDA id in any non-NDA response**: a crawler test that creates an NDA cable and deal, calls every GET as a Forecasting viewer and asserts the real id, name and code name appear nowhere (decision D2).
- **Every endpoint family × persona** matrix generated from the route table, so a new endpoint cannot skip the NDA decision.
- **Redacted deal shape** per decision D1.
- **Wizard publish is atomic** under an injected failure on each of the three writes.
- **Seed id case**: a review of a cable whose ids are mixed-case updates, never duplicates (known POC drift).
- **Ownership ranking (fixed in the POC; keep it as a regression test)**: the pathfinder's ownership score must use the enum value — the POC bug was `str(enum)` giving `Ownership.owned`, scoring every tier 0. Port `test_ownership_score_reads_the_enum_value_and_orders_every_tier` and `test_optimising_for_ownership_prefers_the_owned_route_over_the_shorter_off_net_one` from `test_nda_write_guards.py`: every tier is in the table, and `optimise_for=ownership` picks the owned route over a shorter off-net one.
- **NDA write guards on Projects**: save a route over a confidential cable (primary, protect; by `system_id`, by `segment_id` alone) as Forecasting → 403, nothing stored; as InfraDev NDA → 201 and the project is `nda`. Add the same case to the endpoint-family × persona matrix above.
- **Performance**: route-search budget per stage on the enterprise network — the POC figures (≈2.2 s per full pair; `candidate_pool=400` and a subsea-only first stage ≈ 5–9× faster) are recorded measurements from the POC network, not guarantees. Re-measure.

### 4.3 Browser checks (do these on the finished UI)
1. **Option Finder**: open a deal with a city-to-city solution; the Available tab has options within a few seconds; switch tabs mid-search — no request is restarted and the progress bar never goes backwards; a Tokyo-end solution finds landings around Tokyo Bay.
2. **Cable Wizard**: create a Prospective cable (existing landing + a new landing), publish, confirm it appears in Reference Data, on the map filter and in a route search with Prospective cables included; resume a saved draft; run a Cable Review on a public cable and mark verified; confirm a non-NDA user cannot see an NDA draft.
3. **Usability floor**: 11 px minimum text, 4.5:1 contrast, 24 px targets, keyboard path through the wizard, phone width (BR-56).
4. **Deals list**: `# Sol.` and `Top systems` badges, compact row on a narrow panel.

---

## 5. Configuration and environment

Everything the POC reads, and whether the rebuild needs it. Full detail in [`../platform/architecture.md`](../platform/architecture.md).

| Setting | POC meaning | Rebuild |
|---|---|---|
| `DATABASE_URL`, `DB_SSLMODE` | relational storage (absent ⇒ JSON files) | replace with the platform store |
| `ADMIN_KEY`, `ALLOW_OPEN_WRITES`, `AUTH_MODE`, `OKTA_*`, `ENTRA_*` | admin guard and SSO | replace with the platform identity; **separate NDA from admin (D5)** |
| `FORECAST_DEFAULT_SALES`, `FORECAST_REDACTION_SALT` | default persona; salt for opaque NDA ids | persona from identity; **no constant fallback for the salt (known gap)** |
| `config.json` `our_owners`, `on_net_ownership` | which owners count as ours (assumed loops); which ownerships are on-net | reference-data settings (D7) |
| `NLP_ENABLED`, `NLP_TIMEOUT_SECONDS`, `ANTHROPIC_API_KEY`, `AZURE_OPENAI_*` | the retired LLM chat endpoint | **do not port** |
| `CABLE_IMPORT_RESEARCH_ENABLED` | the Cable Import Wizard's optional LLM "Research" button | **do not port** (keep the import, drop the button) |
| `HAZARDS_*`, `MARITIME_*`, `BUSHFIRE_*` | live overlays | unrelated to the forecaster |

Forecast settings kept in the data store (not env): currency, stale-days threshold, price-curve parameters, role records — see [`api.md`](api.md) (`/forecast/settings`, `/forecast/roles`).

---

## 6. Retire, do not port

- `backend/app/nlp/*` and `POST /api/nlp/parse` (LLM-backed; still mounted when `NLP_ENABLED=true` and listed in the guard's exempt paths).
- The Cable Import Wizard's LLM "Research" pre-fill.
- Any copy of the pre-2026-12 spec's *Cables Under Discussion* design (§29): superseded by cable types and NDA cables ([`cables-and-nda.md`](cables-and-nda.md) §4.7).
- The "admin key implies InfraDev NDA" shortcut (D5).

## 7. Known risks

| Risk | Mitigation |
|---|---|
| The two text engines drift apart | the golden fixture is run in both languages in CI; add every new reading rule as a fixture case first |
| A new endpoint skips NDA handling | the §4.2 matrix test; code review checklist item |
| Route search too slow on the full network | stages and `candidate_pool`; measure early (§4.2); the subsea-only stage is the main lever |
| Demand cache serves stale reference data | caches are keyed on the identity of the loaded data and on `sees_nda`; any rebuild must invalidate on every reference-data write, including the wizard's publish |
| Rule ids renumbered | never; [`section-map.md`](section-map.md) resolves the old numbers cited in comments |
| Drift between these documents and the code | each document names its code map; update the document in the same change as the code |

## 8. Definition of done

- [ ] Every POC suite in §4.1 ported and green; the §4.2 tests written and green.
- [ ] Decisions D1–D7 recorded and implemented.
- [ ] No language-model call anywhere in the product (grep the build).
- [ ] A Forecasting-only viewer cannot learn that an NDA cable exists (crawler test).
- [ ] §4.3 browser checks signed off at desktop and phone width.
- [ ] In-app guides (`UserGuide`, `DemandLogicGuide`, `CablesGuide`) describe the rebuilt product.
- [ ] [`changelog.md`](changelog.md) has a row for the rebuild and the documents' *Spec drift* items are closed.
