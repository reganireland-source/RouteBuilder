# RouteForecaster

**RouteForecaster** turns every customer opportunity — imported from the CRM or shaped by hand — into **weighted bandwidth on real network paths**, so one dataset answers where demand will outgrow the capacity we hold, and where customers want what we cannot sell today.

It is one of the three parts of **RouteSuite** — RouteBuilder (route finding and the network model), RouteForecaster (this), and the Platform they stand on; see [`../README.md`](../README.md) for the map and the reading order. RouteForecaster is a separate application with its own page (`/forecaster.html`, the third card on the suite portal), sharing only infrastructure and reference data with RouteBuilder (sign-in, API client, nodes / segments / systems / capacity, theme, map component).

These documents exist so the whole of it can be **rebuilt on the internal enterprise stack** ([`rebuild-guide.md`](rebuild-guide.md)). The POC code is the reference implementation; the documents say what it must do, why, and where it does it. Conventions (status tags, stable ids, "must" vs "does", code references, one place per fact, no AI in the parsers) are in [`../README.md`](../README.md#conventions-every-document-follows).

## Contents

1. [Problem and goals](#problem-and-goals-built)
2. [Scope](#scope)
3. [Glossary](#glossary)
4. [Personas and permissions](#personas-and-permissions)
5. [User journeys](#user-journeys)
6. [Build status](#build-status)
7. [Where to read next](#where-to-read-next)

---

## Problem and goals [Built]

The business has a firm view of demand for the **current and next quarter only**, and that view is shaped like the sales pipeline (opportunities, probabilities, free-text paths), not like the network. It cannot be summed by segment, system, site, city pair or country pair. Demand we **cannot** serve today — because we are not present at a site, or hold no rights on a cable — is not captured at all.

RouteForecaster turns every opportunity and pre-opportunity into weighted bandwidth on real network paths, so that **one consolidated set of demand signals** answers four questions (BR-71):

| # | Question | Guides | Basis |
|---|---|---|---|
| 1 | Where is our specific demand on our **current network**; where will it exceed Free capacity, and when? | AOP (annual operating plan) investment in capacity we hold — augmentation planning | SegmentWise |
| 2 | Where do we have **pools of similar demand**? | The Offnet Supercell team taking down targeted bulk leases | RouteWise |
| 3 | Where is our **general route demand**; where do customers want what we cannot sell today, and why? | New InfraDev cable acquisitions; pop-out (new site) and buy / lease decisions | RouteWise (locked vs fungible) |
| 4 | What is the **shape and size of the demand trajectory**, and does it match industry aggregates? | A credibility check on the whole signal (not a supply decision) | Both |

Decisions 1–3 are not mutually exclusive: one deal can sit on an owned-but-full segment, in a lease pool and on a Prospective cable option at once. So there is **one demand signal, not a forecast per decision** — otherwise the same demand is counted, and invested against, more than once. A new question is a new cut of the same demand lines.

**Non-goals for the POC:** capacity or inventory management (won deals change nothing, BR-14); revenue forecasting (money is never summed — there is a price *curve*, not revenue); replacing the CRM (RouteBuilder never writes to it).

## Scope

**In scope** [Built]: opportunities (CRM-imported and pre-opportunities), solutions with circuit options on real paths, Target Sites, weekly CRM snapshot import with rule-based enrichment and an architect work queue, demand views (system, segment, city pair, country pair, site, customer… over time, unmet demand, price curve, locked vs fungible, map, Dashboard, Master Export), linked deals, lead classification and market intel with a watchlist, cable types (Available / Prospective / InfraDev NDA) with NDA redaction, the Option Finder, the Solution Parser, and simulated sample data.

**Out of scope or not yet built:** revenue and business cases beyond the price curve; direct Salesforce integration (a flat file is imported); **Cables Under Discussion** [Designed, BR-78]; a dedicated pools-of-demand view and comparison with external industry totals [Designed, BR-71]; automatic promotion of a cable on signing.

---

## Glossary

One exception to "one place per fact" (README convention): the glossary is repeated in each product README.

| Term | Meaning |
|---|---|
| **Opportunity** | A customer deal. Either imported from the CRM, or a pre-opportunity. Stored as a RouteBuilder *Project* with forecasting fields. |
| **Pre-opportunity** | A requirement shaped in RouteBuilder before it exists in the CRM (customer intel, expected RFPs). Has a RouteBuilder id (`PRE-YYYY-NNNN`). Also called a *demand signal* or *manual entry*. |
| **Solution** | The end product a customer buys within an opportunity, e.g. "Singapore–Tokyo Protected 100G". |
| **Circuit option** | One complete offer for a solution. Contains one path, or two (primary + protect) for a protected solution. Options are alternatives; the customer picks one. |
| **Path** | A RouteBuilder route: an ordered list of segments between two end points. |
| **End point** | A solution end, at one of three precision levels: PoP / site, Target Site, or City. A city with no PoP named ends at a **cable landing station (CLS)** (BR-62). |
| **Target Site** | A location where we have no presence but see demand. Has a temporary code `TGT-<CC>-<CITY>-<NNN>` and never takes part in route search. |
| **Prospective cable** | A publicly known cable (built or being built) on which we hold no rights and no agreement; formerly *Target Cable*. Stored ownership value `target`. Off by default in route search; toggled in per solution. |
| **Available cable — contracted / leasable** | A cable we own or lease (*contracted*: owned, IRU, consortium, lit lease, off-net resale) or could readily lease from an existing partner (*leasable*: not contracted, no known Free capacity). Routed by default. |
| **InfraDev NDA cable** | A confidential project known by a code name; always "no rights held"; never routed over for anyone without InfraDev NDA; shown as "NDA cable N" to everyone else. |
| **InfraDev NDA** | The persona that may see and edit NDA deals and cables in full; also the name of the confidentiality regime. |
| **NDA deal** | A deal whose customer and deal detail is restricted to InfraDev NDA users; its quantities still count everywhere (BR-09). |
| **Option share** | Chance that a given circuit option is the one the customer chooses. Shares within a solution total ≤ 100%. |
| **Channel share** | For linked deals, the share of a common need expected to be won through a given deal (direct or a partner). |
| **Linked Group** | A set of deals (one direct, the rest indirect) that represent the same underlying customer need. |
| **Weighted demand** | Bandwidth × quantity × probabilities × shares (ALG-01). |
| **RouteWise** | The capacity of the end-to-end circuit, counted once — what we **sell**. A 100G circuit over two terrestrial and two wet hops is 100G RouteWise (BR-65). |
| **SegmentWise** | The capacity of every segment the circuit uses, summed, wet and terrestrial apart — what we **build and plan**. The same circuit is 400G SegmentWise: 200G wet + 200G terrestrial. |
| **Demand line / service** | One circuit option of one counted solution with its weighted demand, quarter, band and paths (ALG-02). All reporting sums them. |
| **Confidence band** | Firm (≥ 75%) / likely (≥ 40%) / speculative grouping of weighted demand by P(opportunity) × P(solution); plus `won` and `watchlist` when asked for. |
| **Enrichment level** | `unenriched`, `auto_low`, `auto_high`, `verified`; only `verified` and `auto_high` count (BR-18). |
| **Verified** | Entered by a person, confirmed in the Enrichment Wizard, or confirmed with Verify (BR-20). |
| **Unmet demand** | Demand we cannot serve: *no presence* (a Target Site end), *not on system* (a Prospective cable), *unrouted*, or a segment *owned but full*. |
| **Locked / fungible demand** | Demand on a cable is *locked* when no option of the solution avoids it, *fungible* when one does (BR-70). |
| **Lease / IRU** | A solution's commercial construct (BR-64). A **lease** (the default) is paid monthly; an **IRU** — indefeasible right of use — is paid up front, once. |
| **Lit / Dark / Spectrum** | The three service types: lit capacity (Gbps), a dark fibre pair, or a fraction of a fibre pair's spectrum (BR-21). |
| **Free / Reserved / Used** | Segment capacity split (existing RouteBuilder feature): Total = Free + Reserved + Used. Forecasts compare demand with **Free**. |
| **Assumed local loop** | A virtual terrestrial segment from the landing station of a *leased* cable to one of our sites in the same city; never stored, never owned; off by default (BR-69). |
| **Option Finder stage** | A step of the staged circuit search — *Subsea*, *Backhaul*, *Deeper* — each only adding routes over wet cores not yet offered (BR-73). |
| **Wet core** | An option's set of wet segments; two options with the same core differ only in backhaul and are offered once (BR-63). |
| **Draft cable** | A half-built cable in the Cable Wizard, stored outside the network until published in one all-or-nothing write (BR-76). |
| **Watchlist** | Open pre-opportunities kept out of the firm forecast (`in_forecast = false`); upside shown only when asked (BR-36). |
| **Stale signal** | An open signal untouched for `stale_days` (default 45) (BR-41). |
| **Market intel** | Qualitative knowledge with no quantity (a competitor's move, a rule change) that can spawn demand signals (BR-42). |
| **Slice** | A set of deal filters shared by the Deals list, Dashboard, Analytics, Pipeline, Map and export (BR-29). |
| **Alias rule** | Taught wording for the Enrichment Wizard: an end point, a cable system, or "ignore" (ALG-09). |
| **Cable Under Discussion** | A named project for a possible new cable, with fictitious Target-Site landings; **[Designed]**, BR-78. |

---

## Personas and permissions

Roles come from Okta / Entra ID groups (`FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`); an admin-maintained in-app role list (`/api/forecast/roles`) is the fallback until the groups exist. A person may hold several roles; "view as" can only **remove** personas, to check what a lesser persona sees. In the POC's admin-key mode the key holder holds all three and everyone else is Sales with a self-declared name, so ownership is advisory there; **the rebuild must require SSO**. Code: `backend/app/forecast/access.py`, `backend/app/forecast/logic.py` (`owns`, `can_view`, `can_edit`).

"Own" = the user is the opportunity owner (CRM owner or pre-opportunity creator) or its assigned solution architect. Table is **as built**; every check is server-side.

| Action | Sales / Solutions | Forecasting Management | InfraDev NDA |
|---|---|---|---|
| See own normal deals (full detail) | ✔ | ✔ | ✔ |
| See others' normal deals | ✘ | ✔ | ✔ |
| Edit normal deals | own only | ✔ | ✔ |
| See NDA deal detail (customer, names, notes, CRM link, prices, lead class) | ✘ | ✘ | ✔ |
| See NDA deal quantities | in totals only | ✔ (redacted, opaque id) | ✔ |
| Edit NDA deals; create a deal under NDA; change NDA status | ✘ | ✘ | ✔ |
| Reassign a deal's owner | ✘ | ✔ | ✔ |
| Create pre-opportunities; teach alias rules; record intel | ✔ | ✔ | ✔ |
| Create Target Sites | ✔ | ✔ | ✔ |
| Edit / delete a Target Site | its creator | ✔ | ✔ |
| Promote a Target Site to a PoP | ✘ | ✔ | ✔ |
| Promote a Prospective cable to a commercial tier | ✘ | ✔ | ✘ |
| Create or change cables, segments, landings | via Reference Data / Cable Wizard; InfraDev NDA cables and landings InfraDev only (BR-67) | | |
| Run the weekly CRM import | ✘ | ✔ | ✔ |
| Create / edit Linked Groups | ✘ | ✔ | ✔ (NDA members need InfraDev NDA) |
| Forecast charts, maps, exports | aggregate totals; drill-down shows only their own deals | full + drill-down | full + drill-down |
| Slice or group by seller, architect, customer, stage or search text | ✘ (403) | ✔ | ✔ |
| Open another architect's queue / the workload overview | ✘ | ✔ | ✔ |
| Change settings (bands, horizon, currency, CRM columns) | ✘ | ✔ | ✘ (unless an app admin) |
| Manage in-app roles | ✘ | ✔ | ✘ (unless an app admin) |
| Read the change log | ✘ | ✔ | ✔ |
| Load / remove simulated data | ✘ | ✘ | ✔ |

Rules a rebuild must keep: a hidden deal is a **404, not a 403**; NDA redaction happens in the service layer (BR-09); a seller must not read others' pipeline out of totals (BR-29). Field-level ownership between the CRM and RouteBuilder is in [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#who-owns-which-data) and `../platform/security-and-nda.md`.

---

## User journeys

As built. Page behaviour is in [`ui-and-pages.md`](ui-and-pages.md).

### 1. Shape a pre-opportunity (Sales / Solutions)
1. **New pre-opportunity** → name, customer, expected close, probability (a slider, BR-52); *More fields*: segment, vertical, NDA; the optional lead section last.
2. Add solutions: A-end and Z-end (PoP, Target Site or City), service (Lit / Dark / Spectrum), bandwidth × quantity, protected?, Lease / IRU, target RFS quarter. A new solution is *verified* by you.
3. Add circuit options with **+ Add circuit option** (quick select, staged search, or full select in RouteBuilder); set option shares if not even.
4. There is no Save button: every field saves itself 0.7 s after it changes (BR-50). A `PRE-YYYY-NNNN` id is assigned on creation.
*Or:* type the solution in plain words in the **Solution Parser** and press **Create solution and find circuits** (BR-60).

### 2. Create a Target Site inline
1. In the end-point picker, search finds nothing suitable → **Create Target Site**.
2. Name, facility, operator, city, country, coordinates (typed, pasted or picked on the map), intel notes.
3. The system warns of nearby or similarly named sites and offers to reuse one (ALG-08), shows the nearest on-net PoP and distance, and generates the temporary code (ALG-07).

### 3. Weekly CRM import (Forecasting Management)
1. Upload the weekly full snapshot (CSV or XLSX).
2. **Preview**: new, changed (with field-level diffs), disappeared, reappeared, likely pre-opportunity matches.
3. Confirm. New and re-worded deals are auto-enriched; unverified deals appear in their solution architect's queue.

### 4. Enrich an opportunity (Solution architect)
1. Open from the **Enrichment queue** (ordered by value and urgency). The Enrichment Wizard opens with solutions, end points, bandwidth and candidate options read from the CRM text (ALG-09).
2. Confirm or correct each proposal; corrections can be saved as alias rules.
3. **Verify & next**. Adjust confidence: override (with a reason), solution probability, option shares.

### 5. Link direct and indirect deals (Forecasting Management)
1. Select deals → **Link as same need**.
2. Mark one direct, the rest indirect (partner name); map each indirect solution to the direct one it duplicates.
3. Set channel shares (default 100 / 0 / 0); the system enforces BR-08.

### 6. Capture a lead or market intel (anyone)
1. Choose what is driving it, how sure we are, when (optional; nothing blocks a save).
2. Weak or rumour-grade entries land on the **watchlist**; include them on purpose or leave them as upside.
3. Intel attaches to customers, places and cable systems; **Spawn** raises a demand signal from it. Close out signals that die, with a reason, so conversion can be measured (BR-39 … BR-42).

### 7. Read the forecast (all)
1. Start at the **Dashboard**; narrow it with a slice (segment, vertical, seller… or a PoP, city pair, cable).
2. Open **Analytics** for demand over time, unmet demand with what-if, price curves, locked vs fungible cables; every element drills down to contributing deals (NDA deals as "NDA deal · quantities").
3. **Map** for where the network fills first; **Master Export** for everything in one file.

### 8. Build or review a cable (InfraDev / reference-data editors)
1. **Cable Wizard**: Cable → Landings → Segments → Review, saved as a draft outside the network, published in one write (BR-76); or **Cable Review** on a live cable ending in *Mark verified* (BR-77). See [`../platform/cable-wizard.md`](../platform/cable-wizard.md).

---

## Build status

Status tags: **[Built]** (POC does this) · **[Changed in build]** (built behaviour differs from the original design; the built behaviour wins) · **[Designed]** (agreed, not built). Spec version 1.14 (2026-12-04) was the last revision before this documentation set.

| Feature | Status | Rules | Read |
|---|---|---|---|
| Foundations: opportunities, solutions, options, Target Sites, personas, NDA redaction | **[Built]**; the Project-as-opportunity model is **[Changed in build]** (options are the existing circuits) | BR-01 … BR-15 | [`data-model.md`](data-model.md), [`business-rules.md`](business-rules.md) |
| CRM import, enrichment levels, Enrichment Wizard, alias rules, pre-opp ↔ CRM merge | **[Built]** | BR-17 … BR-20, BR-26 … BR-28 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) |
| Demand lines, time series, unmet demand, price curve, what-if, drill-down | **[Built]** | BR-18, BR-22, BR-24 | [`demand-views.md`](demand-views.md) |
| Linked deals (channel shares) | **[Built]** | BR-08 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#linked-deals) |
| Units: lit, dark fibre, spectrum; design capacity per fibre pair | **[Built]** | BR-21 | [`demand-views.md`](demand-views.md) |
| Lease or IRU | **[Built]** | BR-64 | [`data-model.md`](data-model.md) |
| RouteWise and SegmentWise | **[Built]** | BR-65 (ALG-12) | [`demand-views.md`](demand-views.md) |
| Simulated sample data (demo set and 3,000-deal scale set) | **[Built]** | — | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#simulated-sample-data) |
| Scale: server-side search, facets, paging, bulk writes | **[Built]** | BR-29, BR-46 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#scale) |
| Architect work queue; enrichment pipeline view | **[Built]** | BR-30 … BR-33 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) |
| Lead classification, market intel, watchlist, conversion analytics | **[Built]** (simplified in v0.8) | BR-34 … BR-42 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) |
| RouteForecaster application (Dashboard, Map, Deals, Analytics, Settings…) | **[Built]** | BR-43 … BR-59 | [`ui-and-pages.md`](ui-and-pages.md) |
| Master Export | **[Built]** | BR-58 | [`demand-views.md`](demand-views.md) |
| Solution Parser, TSABuddy (no AI), shared reading engine | **[Built]** | BR-60, BR-61 | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) |
| City ends at a landing station; circuit options differ in wet segments | **[Built]** | BR-62, BR-63 | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) |
| Option Finder: quick / full select, staged search | **[Built]** | BR-53, BR-73 | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) |
| Cable types (Available / Prospective / InfraDev NDA), NDA cables page, assumed local loops | **[Built v1]** | BR-66 … BR-69, BR-75 | [`cables-and-nda.md`](cables-and-nda.md) |
| Locked vs fungible demand | **[Built v1]** | BR-70 | [`cables-and-nda.md`](cables-and-nda.md) |
| One demand signal, four questions | **[Built]**; pools view and industry comparison **[Designed]** | BR-71 | this file |
| PoP slice dimensions, Handoff Traffic and Transiting plus Handoff traffic panels, deal-row top systems | **[Built]** | BR-72, BR-74 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) |
| Cable Wizard and Cable Review | **[Built]** | BR-76, BR-77 | [`../platform/cable-wizard.md`](../platform/cable-wizard.md) |
| Demand Logic guide page | **[Built]** | BR-59 | [`ui-and-pages.md`](ui-and-pages.md) |
| Cables Under Discussion | **[Designed]** | BR-78 | [`business-rules.md`](business-rules.md) |
| Revenue and business cases; direct Salesforce integration | Not planned | — | — |
| Materialised demand lines; queued (background) import enrichment | **[Designed]** for the rebuild | — | [`rebuild-guide.md`](rebuild-guide.md) |

Version history: [`changelog.md`](changelog.md). Old spec section numbers and BR / ALG ids → where they now live: [`section-map.md`](section-map.md).

---

## Where to read next

1. **The model underneath:** [`../platform/reference-data.md`](../platform/reference-data.md), [`../platform/security-and-nda.md`](../platform/security-and-nda.md), and [`../platform/core-changes.md`](../platform/core-changes.md) — read the last before touching the internal RouteBuilder, because the forecaster depends on every item in it.
2. **Rules, data, algorithms, API:** [`business-rules.md`](business-rules.md) · [`data-model.md`](data-model.md) · [`algorithms.md`](algorithms.md) · [`api.md`](api.md).
3. **Features:** [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) (import, enrichment, queue, pipeline, leads, scale, sample data) · [`demand-views.md`](demand-views.md) (demand lines, RouteWise / SegmentWise, analytics) · [`cables-and-nda.md`](cables-and-nda.md) · [`option-finder-and-parsers.md`](option-finder-and-parsers.md) · [`../platform/cable-wizard.md`](../platform/cable-wizard.md) · [`ui-and-pages.md`](ui-and-pages.md).
4. **Build it:** [`rebuild-guide.md`](rebuild-guide.md).
5. **History and lookups:** [`changelog.md`](changelog.md) · [`section-map.md`](section-map.md) · the original single-file spec in [`archive/`](archive/) (historical; the code is the truth where they differ).

Companion documents at the repository root: [`../../DEVELOPER_GUIDE.md`](../../DEVELOPER_GUIDE.md), [`../../BACKLOG.md`](../../BACKLOG.md), [`../../PRODUCT.md`](../../PRODUCT.md), [`../../DESIGN.md`](../../DESIGN.md), [`../../SECURITY_REVIEW.md`](../../SECURITY_REVIEW.md). In the app: the guide pages in `frontend/src/components/UserGuide.tsx` and the "How demand works" page `DemandLogicGuide.tsx`.
