# Deals, ingest and scale

How deals get into RouteForecaster and how the book is worked at ~3,000 opportunities: the weekly **CRM import**, **enrichment levels** and the rule-based **Enrichment Wizard**, **alias rules**, **pre-opportunity ↔ CRM merge**, the architect **work queue**, the global **pipeline** view, **lead classification, market intel and the watchlist**, **linked deals**, the **search** language, **scale**, and the **simulated sample data**.

Related: [`business-rules.md`](business-rules.md) · [`data-model.md`](data-model.md) · [`algorithms.md`](algorithms.md) (ALG-09 the wizard) · [`api.md`](api.md) · [`option-finder-and-parsers.md`](option-finder-and-parsers.md) (the reading engine) · [`demand-views.md`](demand-views.md) · [`ui-and-pages.md`](ui-and-pages.md) · [`rebuild-guide.md`](rebuild-guide.md) · [`../platform/security-and-nda.md`](../platform/security-and-nda.md).

Status: **[Built]** throughout unless marked. The POC code is the reference implementation.

---

## Purpose

The business has a firm view of demand for the current and next quarter only, shaped like the sales pipeline, not like the network. This document covers the pipeline *into* the forecast: how every opportunity — from the CRM or entered by hand — becomes **verified weighted demand on real network paths**, who owns which data, how people are guided to finish the job, and how the whole thing stays usable with thousands of deals and ~100 sellers / ~50 architects.

The goal is that **every opportunity is verified by a solution architect**. Until then it carries an enrichment level and only the last two levels count in the forecast (BR-18). The CRM stays the system of record for its own fields; RouteBuilder never writes to the CRM.

## Rules

| Area | Rules |
|---|---|
| Ownership of data | BR-01, BR-02, BR-03, BR-26, BR-27, BR-28 |
| Enrichment and merge | BR-17, BR-18, BR-19, BR-20 |
| Queue and pipeline | BR-30, BR-31, BR-32, BR-33 |
| Leads and intel | BR-34 … BR-42 |
| Linked deals | BR-08 |
| Search and scale | BR-09, BR-29, BR-46, BR-51, BR-54, BR-72, BR-74 |

The statements are in [`business-rules.md`](business-rules.md); this document cites them by id and specifies the behaviour around them.

### Who owns which data

The rule behind the whole feature (BR-26, BR-27).

| | **From the CRM** | **RouteBuilder (enrichment)** |
|---|---|---|
| Nature | Read-only in RouteBuilder | Entered and edited by people |
| Lifetime | **Replaced by every weekly import** | **Kept permanently**; an import never changes, replaces or removes it |
| Fields | Opportunity name, customer, seller (owner), solution architect (when the CRM supplies one), customer segment, vertical, stage, commit status, probability, close date, open / won / lost, CRM opportunity id, description, line items, every other column | Solutions and circuit options, enrichment level and verification, probability override and reason, notes and intel, NDA flag, in-forecast flag, prices, Target Sites, linked groups, merged pre-opportunities, alias rules |
| Pre-opportunities | n/a — entered in RouteBuilder, so every field is editable | all of it; carries over to the CRM opportunity on merge (BR-17) |

---

## Data

Records are in [`data-model.md`](data-model.md): Opportunity (`Project`), Solution, circuit option, `ForecastSettings` (`crm_columns`, `won_stages`, `lost_stages`, `stale_days`, `auto_enrich_routes`), `AliasRule`, `CrmImportBatch`, `LinkedGroup`, `MarketIntel`, `ForecastAudit`. The shapes specific to this document (import file mapping, queue item, pipeline response) are given where they are used.

---

## Behaviour

### CRM import file

**[Built]** — `backend/app/forecast/crm_import.py`, `backend/app/api/forecast_crm.py`. Who: Forecasting or InfraDev NDA.

**Format.** A Salesforce-style **full snapshot**, one file per week, keyed by opportunity id. CSV (UTF-8 with or without BOM, falling back to cp1252 then latin-1; delimiter `,` `;` or tab, sniffed; blank rows ignored) or XLSX / XLSM (first sheet only; `.xls` is refused with "save as .xlsx or CSV"). Maximum 10 MB (`413`). Several rows with the same opportunity id are **line items of one opportunity** (the first row supplies the opportunity fields).

**Column mapping.** Header text is normalised (lower-case letters and digits only), so case and punctuation do not matter. Extra names per field can be added in Settings → CRM columns (`ForecastSettings.crm_columns`); configured names win over built-ins, earlier aliases win within a list, and one column feeds one field.

| Field | Accepted column names (built in) |
|---|---|
| **Opportunity ID** (required) | Opportunity ID, OpportunityId, Opp ID, Opportunity Number, 18 Digit Opportunity ID, Id, CRM ID |
| Name | Opportunity Name, Opportunity, Name, Deal Name |
| Customer | Account Name, Account, Customer, Customer Name, End Customer |
| Owner (seller) | Owner Email, Opportunity Owner Email, Opportunity Owner, Owner, Owner Name, Account Manager |
| Solution architect | Solution Architect (Email), Solutions Architect, SA, Presales, Pre Sales, Sales Engineer |
| Stage | Stage, Opportunity Stage, Sales Stage |
| Commit status | Forecast Category (Name), Commit Status, Commit, Forecast Status, Commit Category |
| Description | Opportunity Description, Description, Deal Description, Summary |
| Segment | Segment, Customer / Market / Account / Business / Sales Segment |
| Vertical | Vertical, Industry, Account Industry, Industry Vertical, Sector, Customer Vertical |
| Probability | Probability, Probability %, Probability (%), Prob, Win Probability |
| Close date | Close Date, Expected Close Date, Close, Close Quarter, Fiscal Period |
| NDA | NDA, Under NDA, Confidential, NDA Deal |
| RouteBuilder ID (explicit merge key) | RouteBuilder ID, Pre-opportunity ID, RB ID, RouteBuilder Pre Opportunity |
| *Line items* — Product | Product, Product Name, Product Family, Service, Service Type, Line Item |
| Bandwidth / Quantity | Bandwidth, Speed, Capacity, Circuit Size / Quantity, Qty, Number of Circuits, Circuits |
| A-End / Z-End | A End, A-End, Site A, From, Origin … / Z End, Z-End, B End, Site B, To, Destination … |
| Path | RouteBuilder Path, Path, Route, Path / Route, Line Description, Requirement, Solution Description |
| Target price | Target Price, Customer Target Price, Sales Price, Unit Price, Price, MRC, Monthly Price … |
| Term / RFS | Term, Contract Term, Term (months) … / RFS Date, RFS, Service Date, Required Date, Required By |

The complete alias lists are `OPP_FIELDS` and `LINE_FIELDS` in `crm_import.py`. Every column of the first row is kept verbatim in `crm_fields` (so unmapped columns stay available to the wizard and for later mapping).

**Value rules.**
- Owner and architect are lower-cased. A blank owner / architect column **never clears** a person.
- Probability: `%` stripped; a value above 1 is divided by 100 (so `60` and `0.6` are both 60%; a bare `1` reads as 100%); clamped to 0–1; unreadable → blank with an error row ("probability '…' is not a number — left blank").
- Close date: a date (datetime, `2027-03-15`, `15/08/2027`, `15-Mar-2027`, `Mar 2027` …) or a quarter (`2027-Q3`, `Q3 2027`, `Q3 FY27`) → `YYYY-Qn`; unreadable → blank with an error row.
- NDA: `yes, y, true, 1, nda, x` set it; **an import can set NDA, never clear it** (BR-02).
- Stage → status: a stage containing one of `lost_stages` becomes `lost` (checked first), one of `won_stages` becomes `won`, else `open`. Matching is on the normalised words, by substring.
- A row with no opportunity id is skipped with "Row n: no opportunity ID — skipped." (the header is row 1).

**Flow.**
1. **Validate** (no writes): returns the column mapping, columns nothing uses, row errors, counts, and the lists — **new**, **changed** (field-level diffs of the CRM-owned fields, plus a `crm_lines` count change), **unchanged**, **absent** (open CRM deals not in the file), **reappeared** (deals marked `absent` that are back) — and for each new deal its likely pre-opportunity match. For NDA deals the viewer may not see, the diffs are withheld and the name is "NDA deal". The page shows the first 150 rows of each list and says how many more.
2. **Apply** (writes once, in bulk): for each new deal create a CRM opportunity (`in_forecast = true`), merge a pre-opportunity if matched and confirmed, then auto-enrich (BR-19); for each changed deal write CRM-owned fields only (BR-02) and re-enrich if `name`, `description` or line items changed; for each unchanged deal touch `crm_last_seen`; for reappeared deals write and re-enrich; for each absent deal set `status = absent` (BR-03: history and enrichment kept; it re-enters if it reappears). The batch record lists everything and is kept (last 50 shown).
3. **Audit:** status, probability, NDA and close-quarter changes are audited; there is **no per-new-deal audit event** (the batch lists them); merges are audited.

CRM-owned fields an import writes: name, opportunity name, customer, owner, solution architect, stage, probability, close quarter, status, commit status, description, segment, vertical, raw columns, line items (`CRM_OWNED` in `crm_import.py`). It never touches solutions, options, paths, override, notes, prices or the in-forecast flag.

**Pre-opportunity matches.** *Explicit* — the file carries the RouteBuilder ID, or the pre-opportunity already records the CRM id — merge unless the user unticks them. *Likely* — name / customer similarity ≥ 0.75 (`difflib` ratio on the name, averaged with the customer's when both exist; the two must share at least one significant word; a pre-opportunity already linked to a CRM id is skipped) — is only a suggestion and merges only when ticked. A pre-opportunity under NDA is merged only by InfraDev NDA (otherwise the batch records an error).

**Worked example.** `006B` appears on two rows (a 400G line Sydney → LAX and a quarter-spectrum line SG → HKG) → one opportunity with two line items → two proposals in the wizard. `006A` has no line items, only a description "Singapore to Hong Kong 2 x 100G protected IRU" → the wizard reads the description (ALG-09).

### Feasibility import (the EPL flat file)

**[Built 2026-12-07]** — one row per Engineering feasibility, a second import profile selected by a `Feasibility Number` header. Everything about it — the three-stage pipe (BR-80), the **flat** import that only marks deals for reading (BR-81), the resumable auto-enrichment run (BR-82), the structured path, the cable path grammar and the chained routes (BR-83, BR-84), the Unmapped Node Codes list (BR-85), order types (BR-86), ASV and contract term (BR-87) — is in [`feasibility-import.md`](feasibility-import.md); the queue's ASV priority is BR-31 above. In short: applying the file takes about a second and creates no solutions; **Auto-enrichment** then reads the pending deals in the same priority order as the architect queue, in committed batches, pausable and resumable. The older CRM format (above) is unchanged.

### Enrichment levels and the Enrichment Wizard

**[Built]** — `backend/app/forecast/auto_enrich.py`, `wizard.py`, `backend/app/api/forecast_crm.py`.

| Level | Meaning | Counts |
|---|---|---|
| `unenriched` | no solutions yet | No |
| `auto_low` | read automatically from CRM text, but not sure | No |
| `auto_high` | read automatically; both end points matched exactly (or by a taught alias) and the service type and size were stated | **Yes** |
| `verified` | entered by a person, confirmed in the wizard, or verified with Verify | **Yes** |

Stored per solution (`enrichment`, `auto_confidence`, `auto_source`, `verified_by`, `verified_at`); a deal's level is its weakest solution's (BR-18). Coverage — deals and demand per level and the verified share — is returned with every demand view so the gap is always visible.

**Automatic enrichment** (BR-19) runs on import for new, reappeared and re-worded deals with no verified solution, and on request (`POST …/auto-enrich` for one deal, `POST /forecast/auto-enrich` for every unverified open deal). It runs the wizard's rules with no person; an `auto_high` reading also gets route options (`auto_enrich_routes` setting) so it counts on segments and systems, not just city pairs. A deal with any verified solution is never touched.

**The wizard** (ALG-09, rule-based, **no AI**) proposes solutions from a deal's CRM line items or, failing those, from the name, description, raw CRM text and notes. Every field carries a confidence (`alias`, `exact`, `fuzzy`, `guessed`, `missing`); the UI never saves without confirmation. Confirming (`POST …/wizard/{id}/apply`) creates **verified** solutions and options, replaces the earlier automatic ones and puts the deal in the forecast (BR-20). **Verify** (`POST …/verify`) confirms the automatic readings as they stand; it is refused (422) while a lit solution has no bandwidth or an end point is missing. Editing an automatic solution does not verify it.

**Alias rules** teach the wizard. Kinds: **end point** (this wording means this PoP / Target Site / city), **cable system**, **ignore**. They are taught from the wizard ("Remember that 'SG3' means this") or from Settings; any role may teach; the newest rule for the same tokens replaces the older; delete by creator or Forecasting. They apply first (confidence `alias`) and are honoured by the Solution Parser and TSABuddy too.

### Pre-opportunity ↔ CRM merge

A pre-opportunity (`PRE-<year>-<NNNN>`) is a requirement shaped in RouteBuilder before it exists in the CRM. When its CRM opportunity arrives, **only one counts** (BR-17):

| Carried onto the CRM deal | On the pre-opportunity |
|---|---|
| its solutions and circuit options (by id, no duplicates), its notes ("From PRE-…: …"), its solution architect (if the CRM has none), its override and reason (if the CRM has none), its NDA flag, its `pre_opportunity_id`, and — if the CRM deal has none of its own — the lead class, evidence, source, heard-on, date basis, need-by date, source intel and competitors | `status = merged`, `merged_into`, `in_forecast = false`, `retired_reason = absorbed_into_crm`; it no longer lists or counts |

Merge happens at import (explicit match, or ticked suggestion) or by hand (`POST …/opportunities/{id}/merge`). The classification carry-over is what lets the system say how long signals of each kind take to reach the CRM and how often they win (BR-40).

### Architect enrichment work queue

**[Built]** — `backend/app/forecast/queue.py`, `backend/app/api/forecast_queue.py`; UI `frontend/src/components/forecast/QueueTab.tsx` (tab **Enrichment queue (N)**, N = deals waiting on you).

**What is queued and whose it is** (BR-30). A deal is in an architect's queue when **its solution architect is that person** (the CRM's value, or one set in RouteBuilder while the CRM leaves it blank), it is `open`, in the forecast, not merged, **not yet verified**, and the viewer may edit it. Deals with no architect form the **unassigned** bucket.

| State | Level | Meaning | Counts now |
|---|---|---|---|
| Not started | `unenriched` | nothing recognisable in the CRM text | No |
| Needs completing | `auto_low` | read automatically but unsure | No |
| Ready to verify | `auto_high` | exact matches; waiting for the architect to confirm | Yes |

**Ordering** (BR-31): `priority = value × urgency × (0.5 + probability)`; value = the deal's ASV in thousands of currency units when it has one (a feasibility-profile file or an `ASV` / `Annual Sales Value` column), else demand = weighted lit Gbps + 1,000 per fibre pair; at least 20 either way so a deal with nothing read yet is not buried; urgency 3 if it closes this quarter or is late, 2.5 next quarter, 1.8 the quarter after, else 1 (no close date = 1). Also sortable by close quarter, largest demand, ready-first and largest ASV. Each item carries up to five plain-words **reasons** (the first is "ASV 600k" when the deal has an ASV; "Waiting for auto-enrichment" while a flat-imported deal is pending) ("A-end matched approximately", "no size stated", "service type guessed", "No route options yet" for a ready deal, "Nothing recognisable in the CRM text", "The CRM gave no description or line items").

**Working the queue.** Opening a deal beside the list opens the Enrichment Wizard by itself for deals not yet ready; **Verify & next** confirms every reading and opens the next; **Skip** moves on; **Open in Deals** goes to the full list. Ready deals can be confirmed with an inline **Verify**, or all together with **Verify all N ready…** after an explicit confirmation ("you are confirming that the automatic readings are correct"). A deal can be verified only as it stands (BR-20); bulk verify (≤ 200) skips and reports any that cannot (BR-32). **Unassigned** deals show an "Assign an architect…" box that works only while the CRM leaves the architect blank (BR-26). Progress reads "8 of 24 open deals verified (33%) · 8 in the last 7 days" with the demand still waiting.

**Forecasting view — everyone's workload** (`GET /forecast/queue/architects`): per architect, verified of open deals with a bar, ready / needs completing / not started, waiting demand, urgent deals (urgency ≥ 2.5: this or next quarter), earliest close, verified in the last 7 days — plus the unassigned row. An architect cannot open anyone else's queue or the overview (403).

### Pipeline view

**[Built]** — `backend/app/api/forecast_pipeline.py`; UI `PipelineTab.tsx`. "How far through enrichment are we, and where is the gap?" for every **open deal in the forecast** (BR-33).

1. **Headline cards:** open deals; complete (count and %); not complete (the three-way split, with a "Show these deals" link); **demand waiting on verification** against demand counted now; incomplete deals closing this quarter or next.
2. **The pipeline bar:** the four levels side by side (verified first), each a button that opens exactly those deals in the Deals tab.
3. **Breakdown** by customer segment, vertical, close quarter, CRM stage, source, seller or architect: the same bar per group with deals, % verified, not complete, waiting demand and closing-soon; sortable; a row opens that group's incomplete deals.
4. **Deals verified each week** (last 12 weeks, by each deal's latest `verified_at`) and the **biggest incomplete deals** (same ordering as the queue, with reasons).

It takes the same deal filters as `/deals` and the analytics (BR-29), so any view can be limited to "Enterprise · BFSI · closing this quarter". Counts cover every deal regardless of whose; breakdown by seller or architect, and slicing by seller / architect / stage / text, are Forecasting-only (403). An NDA deal is counted, falls into an "NDA deals" bucket for any restricted breakdown, and appears as "NDA deal" with no reasons in the biggest-deals list. Ownership is stated on screen: enrichment level is RouteBuilder's (kept); segment, vertical, stage and seller are the CRM's (replaced weekly).

### Lead classification, market intel and the watchlist

**[Built]** — `backend/app/forecast/lead_taxonomy.py` (the lists), `lead_stats.py` (history), `backend/app/api/forecast_leads.py`, the classification fields in `forecast.py`; UI `LeadFields.tsx`, `LeadsTab.tsx`, `IntelPanel.tsx`, `leadCatalogue.ts`.

A B2B infrastructure sale runs 12–36 months and most demand is visible long before it is a CRM opportunity. A manual entry therefore says **what is driving it**, **how sure we are it is real** and **when**, along independent dimensions — not one status. **Probability and dates stay hard, manually entered fields;** the system only offers guidance. Everything here is RouteBuilder's own data, kept permanently; the CRM is never changed by it.

**Two kinds of record.** A **demand signal** is a pre-opportunity with a route and a quantity, now classified. **Market intel** is qualitative knowledge with no quantity — a competitor's move, a cable consortium forming, a rule change; it attaches to customers, places and cable systems, appears beside related deals, can spawn demand signals, and is never part of the forecast on its own.

**Keep it light.** Classification is optional, at the bottom of an opportunity as one collapsed line (*More about this lead*) with four fields — what is behind it, how sure we are, decision expected, who told us. Nothing blocks a save; a lead with no classification behaves exactly as before; one quiet line of guidance appears beside the probability once a type is chosen ("Usually 40–70% for this kind of lead", plus how past leads turned out when there is enough history) and never fills it in; related intel is one collapsed line. Date basis, need-by date, heard-on and competitors stay on the record and in the API but are not on the form (saving the lead section sends only the four).

**Taxonomy** (BR-34): 7 families, 31 types; `kind` demand / intel / both; typical probability range (guidance); `requires` (advice only for deals); `watchlist` = defaults out of the firm forecast.

| Family | Types (code — range %, kind) |
|---|---|
| Customer procurement | `rfp_prealert` RFP/RFI pre-alert 10–25 · `rfp_in_prep` RFP in preparation 20–40 · `budgetary_quote` 25–45 · `stated_requirement` 20–50 · `capacity_plan` 30–60 · `workshop_trial` 25–50 (all demand) |
| Existing-account lifecycle | `contract_expiry` 40–75 · `growth` 40–70 · `migration` 30–60 · `winback` 10–30 · `cross_sell` 15–40 · `own_capacity` 30–60 (all demand) |
| Customer project | `dc_region_launch` 15–40 · `new_site` 10–35 (demand) |
| Market and ecosystem | `new_cable` (intel) · `dc_opening` 10–35 (both) · `regulatory` (intel) · `gov_programme` 10–35 (both) · `outage_diversity` 20–50 (demand) |
| Competitor | `comp_win_loss` (intel) · `comp_contract_expiry` 10–35 (both) · `comp_pricing` (intel) · `comp_capacity` 15–40 (both) · `comp_exit` (intel) |
| Channel and referral | `partner_referral` 10–30 · `carrier_swap` 20–40 · `public_tender` 10–25 (demand) |
| Weak or speculative (watchlist) | `rumour` 0–15 · `conference_chatter` 0–15 · `press_hiring` 0–20 · `whitespace` 0–15 (both) |

`requires` keys: `customer`, `decision_date`, `evidence_source`, `competitors`, `route_or_site`. For a **deal** these are advice — the server never refuses a save for a missing one; a wrong *value* (unknown type or evidence code, malformed date) is a 422. For **intel** the type's required fields *are* enforced (422).

**Evidence** (BR-35): confirmed in writing (5) · confirmed verbally by the customer (4) · reliable third party (3) · our own inference (2) · rumour (1) — plus a source and a heard-on date. Evidence does not change the demand arithmetic.

**Watchlist** (BR-36): an open pre-opportunity with `in_forecast = false`; visible everywhere, excluded from the firm totals, its own band; defaults on for the Weak family and rumour evidence; analytics include it only with `include_watchlist=true` (UI: *Include watchlist (upside)*); never in "full capacity" totals.

**Dates** (BR-37): decision date, need-by date, and a basis — *hard*, *customer-stated quarter*, *our estimate*, *placeholder*; timing for demand is `solution RFS quarter → need-by quarter → close quarter → current quarter`; for a pre-opportunity the close quarter is derived from the decision date; estimate and placeholder dates count as *untrusted* in analytics.

**Probability guidance** (BR-38): the type's typical range always; once the class has ≥ 5 decided signals (wins + losses) the measured win share; below that "not enough history yet".

**Lifecycle and learning** (BR-39, BR-40): open → shaped → in the CRM (merged) → won / lost, or **closed out** (`POST …/close-out`, reasons: went to a competitor · cancelled by the customer · timing slipped · no longer relevant · duplicate · other; `absorbed_into_crm` is reserved for merges) and `reopen`. **Stale** (BR-41): an open signal untouched for `stale_days` (default 45, 7–365) is flagged; quick view *Stale signals*, filter `stale`.

**Market intel** (BR-42): headline, type, detail, evidence + source + heard-on, optional effective date with its basis, **impact** (more demand · less demand · price pressure · threat · opportunity to displace · context only), competitors, customers, places (city / Target Site / PoP), cable systems, status (open · actioned · expired), NDA flag; ids `INT-YYYY-NNNN`. Everyone sees intel except NDA intel; edit / delete by creator or Forecasting. *Related intel* ranks open intel for the same customer / city / Target Site / cable system by number of matches, then evidence, then recency, with the reason shown. *Spawn* raises a demand signal that inherits the intel's evidence and source, links back, applies the type's watchlist default and marks the intel actioned.

**Analytics** (`GET /forecast/lead-analytics`): open signals by family and type, evidence, date basis, `untrusted_dates`, `watchlist` (deals, demand, by family), `stale` (count + the ten most idle), `unclassified`, and **conversion** per type and family — states open / retired / lost / won / converted (a converted signal's outcome is its CRM deal's: in progress, won or lost). `resolved` = decided signals; `conversion_rate` = decided signals that reached the CRM ÷ resolved; `win_rate` = wins ÷ (wins + losses); `avg_days_to_convert`; top reasons. `MIN_SAMPLE = 5` before a rate is offered as guidance (smaller classes are shown, marked "few"). CRM deals still in progress are excluded from both sides so an unresolved deal cannot flatter or depress a rate.

**Search and filters:** `/deals` and the analytics accept `lead_family`, `lead_type`, `evidence`, `watchlist`, `stale`; facets `lead_family`, `lead_type`, `evidence`; query terms `lead:` / `type:`, `family:`, `evidence:`, `competitor:`; quick views **Watchlist** and **Stale signals**. **NDA:** classification fields are in the redaction set (BR-09).

### Linked deals

**[Built]** — `backend/app/api/forecast_groups.py`; UI `LinkedTab.tsx`. A global RFP is often bid directly and indirectly through partners: four deals, one need. Forecasting / InfraDev NDA link them (**Link as same need**): exactly one **direct** deal, the rest **indirect** (partner name); a deal is in at most one group. Indirect solutions default to `channel_share = 0` and `duplicates_solution` = the direct solution with the same city pair and service type (or the direct deal's only solution) — **100 / 0 / 0**; shares can be changed (e.g. 60 / 40) but never above 100% per need (BR-08, ALG-04, 422). Weighted demand multiplies `channel_share`, so a linked RFP counts once. Dissolving a group resets every member to standalone 100%.

### Search and filter language

**[Built]** — `backend/app/forecast/search.py`, `backend/app/api/forecast_search.py`. One box, predictable rules (BR-29, BR-46).

| Syntax | Meaning |
|---|---|
| `tokyo bank` | every word must match somewhere (AND) |
| `"global rfp"` | a phrase |
| `owner:priya` | one field, substring, case-insensitive; `customer:"meridian"` quoted value |
| `-lost`, `-stage:prop` | exclude a word or a field |
| `prob>=50`, `prob<30`, `gbps>=400`, `fp>=1` | probability in percent; weighted demand in lit Gbps / fibre pairs (`>`, `>=`, `<`, `<=`, `=`) |
| `foo:bar` (unknown field) | plain text |

Plain words look in name, customer, ids (CRM, pre-opportunity, internal), seller, architect, stage, commit status, segment, vertical, **solution names and service spec** (so a city finds deals), description, notes, lead type, competitors — **and everything about solutions and circuits**: end points, every node a circuit passes through, cable systems and segments, circuit labels (countries by ISO code and by name, `backend/app/forecast/places.py`).

Fields: `id`/`code`, `name`, `customer`/`account`, `owner`/`seller`, `sa`/`architect`, `stage`, `commit`, `status`, `level`/`enrichment`, `source`, `segment`, `vertical`/`industry`, `quarter`/`close`, `solution`, `service`, `notes`, `description`/`desc`, `lead`/`type`, `family`, `evidence`, `competitor`, `place` (also `city`, `country`, `node`, `pop`, `site`, `location`), `cable` (`system`), `route` (`circuit`, `option`, `path`).

**Facets** are counted with every *other* filter applied (a picker shows what choosing a value would return); selected values stay listed so they can be removed. **Persona and NDA are server-side:** sellers see only their own deals; Forecasting sees all, NDA deals as quantities only; a redacted NDA deal never matches a word or a field term and fails any filter on a restricted dimension (seller, architect, stage, commit, segment, vertical, linked, lead fields, place, cable, route, customer, city / country pair, handoff PoP, handoff or transit PoP) but matches open ones (status, level, source, close quarter, probability, service) so totals stay honest. Blank and hidden values always sort last. A merged deal is excluded unless `status=merged` is asked for.

**Smart search picker** (BR-54) turns typed text into removable filter chips (customer, cable system, segment, place, seller, architect, market segment, vertical, stage, city pair, country pair, handoff PoP — the picker row *Handoff or transit PoP* is the second PoP filter); **slicing** analytics by deal filters means a slice is exactly a list you can open ("Show these deals").

### Scale

**[Built]** — design target ~3,000 opportunities, ~100 sellers, ~50 architects.

- **Server-side everything** (BR-29): paging (50 default, ≤ 200), sorting, filtering, faceting and totals; the browser never loads the book. The deal list is slim; open one deal with `GET /forecast/opportunities/{id}`.
- **Bulk writes:** `upsert_projects`, `delete_projects`, and a bulk audit append; a CRM import writes once, not per deal; saving one deal updates the in-memory list in place instead of reloading every project.
- **Caching:** per-deal derived figures and searchable text are cached against the deal object and the reference data (so an edit recomputes only that deal); demand services are cached against the identity of the loaded data and the settings, so dragging a slider or switching a tab does not recompute them.
- **Import preview** shows the first 150 rows of each list.
- **Measured in the POC** on 3,200 deals (58 MB), file mode: deal page + facets 0.03–0.3 s; one deal 0.02 s; demand views 0.1–0.4 s warm (≈ 1 s cold); a 3,000-row import is a background-quality job (a route search per distinct corridor); a queue page plus the whole workload overview, and the pipeline, well under 4 s with 50 architects.
- **Slicing analytics:** every analytics endpoint accepts the same deal filters as `/deals`; slicing by seller, architect, stage, commit status or search text, and the groupings `customer`, `owner`, `architect`, are Forecasting-only (403) so a seller cannot read others' pipeline out of totals (BR-29).

### Simulated sample data

**[Built]** — `backend/app/forecast/sample_data.py`, `backend/app/api/forecast_sample.py`; Settings → "Simulated demand" (InfraDev NDA only, because it includes NDA deals). **Everything is fictional**; not for production — remove it before real data is loaded.

- `POST /forecast/sample-data` starts a **background job** (about 90 s: a route search per corridor, cached for repeat loads) and the page polls `GET /forecast/sample-data`. `?scale=true` ("Load at scale") loads ~3,000 CRM deals (100 sellers, 50 architects, ~670 customers, 11 verticals, 6 segments, every enrichment state, RFPs of 2–8 lines, dark fibre and spectrum for hyperscale accounts, won / lost, ~1.5% NDA), ~213 pre-opportunities, about 40% of high-confidence deals verified; about six minutes.
- **Created** (all tagged): 6 Target Sites (`created_by = sample-data`); a planned Prospective Cable (`SIM-TGT-JAVA`, Jakarta–Perth); design capacity per fibre pair on systems with none; alias rules; 53 CRM opportunities imported **through the real import** from a generated week-1 snapshot (won, lost, NDA, line-item RFP, dark fibre, spectrum, text-only, vague); manual pre-opportunities with routed options (simplex, protected, dark fibre, spectrum, Target Site and Prospective Cable demand, override with reason, NDA, a merge candidate); a linked RFP group (direct + two partner bids); some deals verified by simulated architects; **every manual entry classified**, earlier signals with outcomes (40 in the demo set, 420 at scale) so the conversion table and probability guidance have something to show, and market intel (14 / 70) with at least two entries on the watchlist. Synthetic history CRM stubs are always decided (won or lost): an open stub would appear as "absent" in the week-2 preview.
- `GET /forecast/sample-data/crm-snapshot?week=2` downloads next week's file (changed probabilities, won / lost, 3 dropped, 3 new, 1 explicit merge; at scale ~20% of probabilities changed, 48 dropped, 43 added) to try the import diff.
- `DELETE` removes everything tagged — `sim-` ids, opportunity ids `0068s…SIM`, `SIM-` segments and systems, the sample Target Sites, alias rules, groups, imports and intel with the prefix — and resets the design capacities it set. A failed load clears itself.

---

## API

All endpoints are in [`api.md`](api.md): import — §2; Unmapped Node Codes and the auto-enrichment run — §11; wizard and alias rules — §2; deal list — §3; queue — §5; pipeline — §6; linked groups — §7; leads and intel — §8; sample data — §10.

## Code map

| Concern | Backend | Frontend (`frontend/src/components/forecast/`) |
|---|---|---|
| CRM parsing, mapping, diff, merge | `backend/app/forecast/crm_import.py` | `ImportTab.tsx` |
| Import / merge / wizard / alias API | `backend/app/api/forecast_crm.py` | `EnrichmentWizard.tsx`, `SettingsTab.tsx` |
| Enrichment levels, route finder | `backend/app/forecast/auto_enrich.py` | |
| Reading engine | `backend/app/forecast/wizard.py` (+ `lexicon.py`, `places.py`) | `frontend/src/utils/solutionText.ts` |
| Queue | `backend/app/forecast/queue.py`, `api/forecast_queue.py` | `QueueTab.tsx` |
| Feasibility import, enrichment run, Unmapped Node Codes | `backend/app/forecast/feasibility.py`, `enrichment.py`, `api/forecast_feasibility.py` | `ImportTab.tsx`, `EnrichmentStatusTab.tsx`, `UnmappedCodesTab.tsx` |
| Pipeline | `backend/app/api/forecast_pipeline.py` | `PipelineTab.tsx`, `SliceBar.tsx`, `useFetch.ts` |
| Leads and intel | `backend/app/forecast/lead_taxonomy.py`, `lead_stats.py`, `api/forecast_leads.py` | `LeadFields.tsx`, `LeadsTab.tsx`, `IntelPanel.tsx`, `leadCatalogue.ts` |
| Linked deals | `backend/app/api/forecast_groups.py`, `forecast/logic.py` (`channel_errors`) | `LinkedTab.tsx` |
| Search, facets, paging | `backend/app/forecast/search.py`, `api/forecast_search.py` | `DealsTab.tsx`, `DealList.tsx`, `FilterBar.tsx`, `FacetPicker.tsx`, `SmartSearch.tsx`, `searchRefs.ts`, `DealPicker.tsx`, `OwnershipNote.tsx` |
| Bulk writes | `backend/app/data_loader.py` | |
| Sample data | `backend/app/forecast/sample_data.py`, `api/forecast_sample.py` | `SettingsTab.tsx` |

## Tests

All under `backend/tests/`.

| Area | Tests |
|---|---|
| Import, absent / reappeared, enrichment never overwritten | `test_forecast_phase2_4.py` (`test_import_preview_maps_columns_and_groups_line_items`, `test_t2_1_reimport_never_changes_enrichment`, `test_t2_2_missing_opportunity_goes_absent_and_returns`, `test_import_needs_forecasting_and_reports_bad_files`, `test_import_reads_xlsx`); `test_forecast_search.py` (`test_crm_fields_are_read_only_but_enrichment_persists_across_imports`) |
| Wizard, aliases, levels | `test_forecast_phase2_4.py` (`test_t2_3_…`, `test_wizard_apply_creates_solutions_with_route_options`, `test_only_verified_and_high_confidence_demand_counts`, `test_unenriched_deals_do_not_count`, `test_auto_enrich_on_request_respects_verified`) |
| Merge | `test_forecast_phase2_4.py` (`test_t2_4_…`, `test_manual_merge_and_likely_match`); `test_forecast_leads.py` (`test_merging_a_signal_carries_its_class_to_the_crm_deal`) |
| Queue | `test_forecast_queue.py` (all 8, including `test_queue_stays_fast_with_thousands_of_deals`) |
| Pipeline | `test_forecast_pipeline.py` (all 6) |
| Leads and intel | `test_forecast_leads.py` (all 17) |
| Linked deals | `test_forecast_phase2_4.py` (`test_t4_1_…`, `test_t4_2_…`, `test_linked_groups_need_forecasting`) |
| Search, scale | `test_forecast_search.py` (all 20, including bulk upsert / delete and `test_search_stays_fast_with_thousands_of_deals`) |
| Sample data | `test_forecast_sample_data.py` (load, week-2 import, clean removal) |

## Rebuild notes

- **Queue the import.** The POC runs route searches *inside the import request* (1–3 s per distinct end-point pair, cached within one import); a large first import takes minutes. The rebuild must run auto-enrichment as a background job and report progress. The sample-data loader is the same, run as an in-process thread whose status lives in memory — use a durable job table.
- **Real CRM columns.** The built-in column names are a stand-in (original open question Q1). Send an anonymised export and align the aliases (or just add them in Settings → CRM columns); confirm whether the export is one row per opportunity or per line item (the importer handles both) and that ids are stable.
- **Materialise for tens of thousands:** facet counts are recomputed per request (one pass per facet dimension, 18 of them); index or materialise them, and materialise demand lines.
- **Row-level storage** for solutions and options (the POC rewrites the whole Project document on each save).
- **SSO** for the three personas; ownership is advisory in admin-key mode.
- Keep the rule-based reading engine: **no language model** in the wizard, parser or TSABuddy.

## Limitations

- Auto-enrichment inside the import request (above); sample-data job status is per process.
- Facet counts are recomputed per request; the deal list holds one page at a time, so Previous / Next in a deal moves within the current page. Segment and Vertical are free text (no controlled vocabulary or hierarchy).
- Queue priority is a transparent heuristic, not an effort forecast; a deal's reasons come from the stored automatic reading, so a deal never read can only say so. A verified deal is not re-queued when a later import changes its text (a "re-check" signal is a possible next step).
- The pipeline is a current snapshot, not a stored history of past weeks' completeness; the weekly trend counts deals *currently* verified by their latest verification date.
- Probability guidance uses all history, not weighted by recency or segment; there is no review-by date and no RFP milestone tracker; related intel does not yet match by cable system from a deal's routes (it matches customer, city, Target Site); conversion is by signal count, not demand volume.
- Prices use each deal's target price as stated; no currency conversion or term normalisation.

## Spec drift

- Spec §24.8 says facets cost ≈ 11 passes; the code has 19 facet dimensions (PoP, PoP on route, city pair, country pair, customer and lead dimensions were added).
- Spec §27.2 says a lead type's required fields never refuse a save; true for deals, **not for market intel** (`_validate` returns 422).
- Spec §27.6 describes the guidance as "share won and share that reached the CRM" at ≥ 5 decided signals; the code's threshold (`enough_for_guidance`) is wins + losses ≥ 5, and `conversion_rate` is returned for every class.
- Spec §18.2's column table groups "Account Manager / Solution Architect" together; the code maps *Account Manager* to the **seller** (`owner`) and Solution Architect to its own field.
- Spec §22 says the manual set has "13" entries; the code counts whatever `_manual_specs` builds (the test asserts ≥ 12).
