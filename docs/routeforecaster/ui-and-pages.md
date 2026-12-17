# UI and pages

RouteForecaster as an application: its layout and navigation, every page, the deal editor and its solution cards, search and filters, constant saving, the probability slider rule, the hand-off with RouteBuilder, the standards every page follows, and the in-app guides. Behaviour that belongs to an engine (demand arithmetic, finder search, parsers, cable types, CRM import) is described in its own document and only referenced here.

Status tags: **[Built]**, **[Changed in build]**, **[Designed]**. Rules by id ([`business-rules.md`](business-rules.md)); spec sections resolve through [`section-map.md`](section-map.md). Related: [`demand-views.md`](demand-views.md), [`cables-and-nda.md`](cables-and-nda.md), [`option-finder-and-parsers.md`](option-finder-and-parsers.md), [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md), [`api.md`](api.md), [`../platform/security-and-nda.md`](../platform/security-and-nda.md), [`../platform/cable-wizard.md`](../platform/cable-wizard.md).

---

## 1. Purpose

RouteForecaster is **a separate application in the RouteSuite**, at the same level as RouteBuilder (and RouteVitaliser): its own page (`/forecaster.html`, the third card on the suite portal `/suite.html`), its own full-screen UI and its own navigation. It **shares infrastructure and reference data** with RouteBuilder — sign-in (AuthProvider / AuthGate), the API client, the nodes / segments / systems / capacity data, the theme, the map component — and **nothing of RouteBuilder's route-design screens**: none of RouteBuilder's tabs, route search or circuit tools appear in it. To look at a circuit it **hands off to RouteBuilder** (§4.8). The old `/demand.html` redirects to `/forecaster.html`, keeping the `#page`; internal identifiers keep the earlier name (`DemandShell`, `src/demand/`, `rb.demandState`).

The build has two pages (Vite multi-page: `index.html`, `forecaster.html`); global CSS shared by both lives in `frontend/public/rb-global.css`.

## 2. Rules

| Id | Rule (normative) | Section |
|---|---|---|
| BR-27 | The UI states data ownership everywhere: a "From the CRM · read-only — replaced by every weekly import" panel and a "RouteBuilder · kept permanently" panel in the deal editor; `CRM` / `RB` tags on list columns and filters; an explanation on the CRM import screen | §4.4, §4.3 |
| BR-43 | The Map page draws demand instead of routes | §4.2 |
| BR-44 | One demand view drives Dashboard, Analytics and Map | §4.2 ([`demand-views.md`](demand-views.md) §4.10) |
| BR-45 | The opportunity form opens as a handful of boxes; the rest is behind **More fields** | §4.4 |
| BR-46 | Deal search reaches into solutions and circuits | §4.5 |
| BR-47 | The Dashboard is the forecast at a glance, narrowed by the same slice as Analytics, with the server's arithmetic | §4.2 |
| BR-48 | The Deals page shows **either the list or one deal**, never both squeezed; the list is edited in place | §4.3 |
| BR-49 | Circuits are viewed by handing off to RouteBuilder, with a way back to the exact place | §4.8 |
| BR-50 | No Save button on a deal: every field saves itself 0.7 s after it changes | §4.6 |
| BR-51 | A cable picked on the map becomes an ordinary deal filter shared by Deals, Dashboard and Analytics | §4.8 |
| BR-52 | A probability is chosen with a slider or dropdown, never typed | §4.7 |
| BR-53 | Circuit options: quick select and full select | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) §4.1 |
| BR-54 | Smart search picker: typed text resolves into filter chips | §4.5 |
| BR-55 | Focus on one deal on the map | §4.9 |
| BR-56 | Usability and visual standards | §4.10 |
| BR-57 | The deal's still map of solutions and the segment-code naming of circuits | §4.4 |
| BR-58 | The Master Export | §4.2 ([`demand-views.md`](demand-views.md) §4.12) |
| BR-59 | The "How demand works" guide page | §4.12 |
| BR-60, BR-61 | Solution Parser, TSABuddy | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) |
| BR-72 | A PoP is a slice dimension in two ways: a *Handoff PoP* chip (`pop`; POP / CLS suggestions in the smart search apply it) and a *Handoff or transit PoP* chip (`pop_route`); the Dashboard has two panels, **Handoff Traffic** (first, the customer demand signal) and **Transiting plus Handoff traffic** | §4.2, §4.5 |
| BR-74 | Each deal row carries `# Sol.` and **Top systems** badges | §4.3 |
| BR-75 | Reference → **InfraDev NDA Cables** is shown only to InfraDev NDA viewers | §4.2 |
| BR-09 | The UI hides nothing the server has not already removed: a redacted NDA deal arrives stripped and is shown read-only, as quantities only; no control is rendered for what a viewer may not change | §4.3, §4.4 |

## 3. Data (client state and storage)

| Key / state | Kind | Meaning |
|---|---|---|
| URL hash `#<page>` | page id | `dashboard`, `map`, `analytics`, `deals`, `queue`, `enrichment`, `pipeline`, `linked`, `leads`, `sites`, `nda`, `cables`, `export`, `import`, `codes`, `alias`, `settings`; a reload or a link lands on the page |
| `DemandViewFilters` (shell state) | the demand view | unit, mode, from / to, bands, include won / watchlist, service type, commercial, what-if, deal slice ([`demand-views.md`](demand-views.md) §4.10) |
| `DealFilters` | the Deals list's filters | the slice's filter keys, including `place`, `cityPair`, `countryPair`, `pop`, `popRoute`, `onSegment`, `onSystem` |
| `localStorage` `rb.theme` | theme | shared with the suite |
| `localStorage` `rb.forecastUser` | name | admin-key deployments only: the name typed once |
| `sessionStorage` `rb.demandState` | note | RouteForecaster's "where you were" (page, open deal, Deals filters, demand view) saved before jumping to RouteBuilder; read once and removed |
| `sessionStorage` `rb.showRoute` | note | RouteForecaster → RouteBuilder: "show this circuit" (route, label, return address) |
| `sessionStorage` `rb.demandReturn` | note | kept in RouteBuilder: the way back |
| `sessionStorage` `rb.addToSolution` | note | RouteForecaster → RouteBuilder: "pick routes for this solution" (Full select) |

All storage reads and writes are wrapped (private mode, blocked storage); the page works without it.

---

## 4. Behaviour

### 4.1 Layout and navigation **[Built]**

* **Header.** App name ("RouteForecaster · Demand forecasting · RouteSuite"), links to the **RouteSuite** portal and to **RouteBuilder**, a **How it works** button (opens the in-app guide on the Demand Logic page, §4.12), who you are (in admin-key deployments a name box "needed to save"; persona chips Sales / Forecasting / InfraDev NDA; **View as** — only when you hold several roles — a menu that can only *remove* roles) and the theme toggle. On a phone the header is two compact rows (the app and its way out; who you are).
* **Navigation rail** (on a phone a scrolling tab row), grouped:

| Group | Page (id) | Shown to |
|---|---|---|
| Overview | Dashboard (`dashboard`), Map (`map`), Analytics (`analytics`) | everyone |
| Work | Deals (`deals`) | everyone |
| | Enrichment queue (`queue`) with the architect's count | everyone |
| | Auto-enrichment (`enrichment`) with the count of pending opportunities | Forecasting / InfraDev NDA |
| | Pipeline (`pipeline`) | everyone |
| | Linked deals (`linked`) | Forecasting / InfraDev NDA |
| | Signals & intel (`leads`) | everyone |
| Reference | Target Sites (`sites`) with a count of unpromoted sites | everyone |
| | InfraDev NDA Cables (`nda`) | InfraDev NDA only |
| | Cable wizard (`cables`) | Forecasting / InfraDev NDA |
| | Master export (`export`) | everyone |
| | Ref data (its **Future builds** tab holds the scheduled capacity upgrades, BR-100; not a page: opens the standard Reference Data manager over the current page, as RouteBuilder's Controls → Ref Data does; viewing is open, editing is admin only) | everyone |
| Admin | CRM import (`import`) | Forecasting / InfraDev NDA |
| | Unmapped Node Codes (`codes`) with the count of open codes | Forecasting / InfraDev NDA |
| | Alias rules (`alias`) | everyone with a role (delete: the rule's creator, Forecasting, InfraDev NDA) |
| | Settings (`settings`) | everyone (edit rights follow the role) |

**Spec drift:** the archive's navigation lists only Target Sites under Reference; InfraDev NDA Cables, Cable wizard and Master export were added later.

* Every page uses the full width and chooses its own layout from the room it **actually has** (a measured width, not the window), so the same component is right on a wide screen and on a phone (`useBoxWidth`, `ResizeObserver`).
* The **demand view** and the deal you last opened are kept as you move between pages.
* Each page has one `h1` (§4.10); the Dashboard draws its own beside its controls; the Map and Deals pages keep theirs for screen readers only so they keep every pixel.

### 4.2 The pages **[Built]**

1. **Dashboard (BR-47)** — the forecast at a glance, narrowed by a **Slice** bar (segment, vertical, seller … exactly as in Analytics; "n deals in this slice", **Show these deals**). Toolbar: Capacity / Fibre pairs, "+ watchlist". **Tiles:** RouteWise · what we sell; SegmentWise · what we build (each with the wet/terrestrial split); Firm, Likely, Speculative (RouteWise, with SegmentWise in the sub-line); Verified (% and "n deals not complete"); Unmet · RouteWise; **Locked to a cable we don't have** ([`cables-and-nda.md`](cables-and-nda.md) §4.6); Watchlist upside (only when there is any). **Needs attention** strip: *ready to verify*, *not counted yet*, *incomplete and closing soon*, *stale leads* (each opens the matching deals or page; a zero is greyed). **Cumulative demand over time** by confidence band, one chart per basis, with the 100G example caption. **Pipeline health**: the four enrichment levels (click to open those deals) and "demand waiting on verification vs counted now". Then the ranked lists, in four sections, each with a small icon and a heading: **PoP & facility demand** — two panels side by side (stacked on a narrow screen): **Handoff Traffic** (the `pop` grouping — the PoP where the circuit is handed off to the customer, the customer demand signal; larger, first) and **Transiting plus Handoff traffic** (the `pop_route` grouping — every PoP circuits end at or pass through: floor space, total traffic, capacity and operations); clicking a row adds that PoP to the slice as a *Handoff PoP* or *Handoff or transit PoP* chip respectively. **Network demand** — **Top cables** (system), **Top segments** and **Unmet demand by reason**. **Aggregate demand** — **Top sub-region pairs**, **Top country pairs** and **Top city pairs**. **Customers** (Forecasting / InfraDev NDA only) — **Top customers**, **Top customer segments** and **Top verticals**. Each list has eight rows, with deals and "RouteWise; SegmentWise" in the sub-line, "More in Analytics". Every figure is the server's arithmetic, the same as Analytics, and respects who is looking; tiles and rows click through.
2. **Map (BR-43)** — RouteBuilder's own map component drawing **demand instead of routes**: each cable segment that carries demand is a line **thicker with more demand (SegmentWise)** and **coloured by headroom against its Free capacity** (blue within Free, orange over half of Free, red over Free, grey when there is no capacity record or it is a Prospective cable; a Prospective cable is dashed); unmet demand at Target Sites as green circles; and the deal last opened. A control card on the map has the quarter slider ("Cumulative to <quarter>"), unit, bands, a watchlist toggle and the colour key. **Click a cable** for the deals behind it (§4.8). A deal under NDA the viewer cannot see is not drawn. Lines follow segment waypoints and unwrap at the antimeridian. **The map has the slicer's search** (top left, beside the zoom buttons; Forecasting and InfraDev NDA viewers): the smart search box and the chips of what is picked, a cut-down `FilterBar` (`searchOnly`) in `forecast/MapSliceSearch.tsx`. It edits the same slice as the Dashboard and Analytics, so the map, the charts and the Deals list always cover the same deals; the pickers stay on those pages. Picking a cable on the map and "Slice dashboard" feed the same chips.
3. **Analytics** — five views (the Map view is absent because the Map is its own page): **Demand** (group-by list, ranked, with **Rank by RouteWise / SegmentWise**; stacked-by-band quarter charts; click a quarter for the top 10 deals; free-capacity line and a FULL flag on a segment), **Unmet demand** (reason cards and chart; Top Target Sites and Prospective Cables with what-if tickboxes "Assume we are present at …" / "Assume we lease …" and **Clear what-if**; owned-but-full list), **Cables** ([`cables-and-nda.md`](cables-and-nda.md) §4.6), **Price** (the price curve), and the coverage banner ("n of m deals counted", "x not counted yet"). Toolbar with **visible labels**: Measure, Mode (Cumulative / New each quarter), From quarter, To quarter, Service (Dark + Spectrum + Lit), Commercial (IRU + Lease), band tickboxes, Include won, Include watchlist (upside). Group-by options: Cable system, Cable segment, City pair, Country pair, Into a site / PoP, Reason, Customer (CRM), Customer segment (CRM), Vertical (CRM), Seller (CRM), Solution architect. Every chart has a hover tooltip and "Show as table". **Network value** (Forecasting / InfraDev NDA, BR-101): the best way to consume our on-net capacity against the demand we have. Headline (Perfectly optimal, Demand profile, the gap), then *Country pairs* (Perfect and Demand-profile Gbps and USD a year, the weighted pipeline and the gap, biggest gap first: where to drive demand; click a pair to open the optimal routes it would use in each case, with their cable systems and ordered segments), *Segments* (used, stranded, shadow value) *Is stranding better?* (most valuable against least stranded, per case) and *Left out* (the pipeline that could not be priced or carried, ranked by country pair with the reason). The Map has a matching **Network value** mode (segments by fill, stranded capacity or shadow value; pink gap arcs between country pairs). Levers in Settings → Network value.
4. **Deals** — §4.3 and §4.4.
5. **Enrichment queue** (`QueueTab`), **Pipeline** (`PipelineTab`), **Signals & intel** (`LeadsTab`: Signals, Market intel, Classes), **CRM import** (`ImportTab`), **Settings** (`SettingsTab`: Forecast, ASV switch, Projection, CRM stages, CRM columns, Roles, Simulated demand), **Alias rules** (`AliasRulesTab`, its own page in the Admin group) — rules and behaviour in [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md).
6. **Linked deals** (`LinkedTab`) — link deals as one need; one direct, others indirect with a partner; shares default 100/0/0; moved by hand; the server rejects more than 100% per need ([`demand-views.md`](demand-views.md) §4.11).
7. **Target Sites** (`SitesTab`) — places where we are not present but customers want service; create with live duplicate warning and nearest on-net PoP, delete (creator or Forecasting; a site in use cannot be deleted — 409), promote to a PoP (Forecasting / InfraDev NDA).
8. **InfraDev NDA Cables** (`NdaCablesTab`) — InfraDev NDA only; list, delete and flag landings of confidential cables; create and edit them in the Cable Wizard ([`cables-and-nda.md`](cables-and-nda.md) §4.3).
9. **Cable wizard** (`cables`, `components/cablewizard/CableWizard.tsx` with `variant="page"`) — build a new cable from scratch, or review one: 1 Cable → 2 Nodes → 3 Segments → 4 Review, saved as a draft until published in one write; the same component is launched as a dialog from Reference Data and the Network Editor. Specified in [`../platform/cable-wizard.md`](../platform/cable-wizard.md). After a publish the shell re-reads the network (`onNetworkChanged`).
10. **CRM import — the feasibility file** (`ImportTab`, `FeasibilityPreview.tsx`) — when the preview says `profile: "feasibility"` (the header has *Feasibility Number*; contract in [`feasibility-import.md`](feasibility-import.md)) a **Pipe** summary is added above the usual columns-read and new / changed lists: three tiles (**Pre-opportunity**, **Opportunity — no feasibility**, **Opportunity — with feasibility**) with the incoming counts and a one-line "how it is read" each (text path vs structured path); cards for **Feasibility rows** (rows, with a cable path, with both PoPs, empty), **Cable paths** (plain / sequence / alternates / node-level; resolved / unresolved), **Node codes** (distinct, mapped, unmapped, the ten most used unmapped codes with their uses, and **Review unmapped codes**), **Bandwidth** (readable / unknown — an opportunity with no readable bandwidth imports with no solution and is not counted until one is added), **Status** (open / won / lost; lost are imported for history and never counted) and **Order types** (counted as new demand / imported but not counted: renewal, reconfiguration, commercial change, relocation). A note at the top says what the import will and will not do: **"Imports the CRM data as it is — no solutions are created yet; auto-enrichment reads them afterwards."** The **apply is flat and quick** ([`feasibility-import.md`](feasibility-import.md) §9) and ends in a result card: new / changed / unchanged / absent counts, **"N opportunities are waiting for auto-enrichment"** (and, when present, what was skipped and why, e.g. closed lost 12), and the buttons **Start auto-enrichment** (starts a run on the pending ones, then opens the Auto-enrichment page), **Open Auto-enrichment** and **Review unmapped codes**. If a server still answers with a background job, its progress bar is polled every 1.5 s and the same result card is shown at the end. The old CRM-format preview is unchanged.
11. **Unmapped Node Codes** (`codes`, `UnmappedCodesTab.tsx`) — Forecasting / InfraDev NDA. The PoP codes from feasibilities that are none of our nodes. **Open · Resolved · All** with counts, and a search box (the code). Each code is a card (a list on a wide screen, stacked on a phone): the code in the code face, its uses, the number of opportunities and up to five of them (each opens that deal), first and last seen. Per open code, an inline panel (not a modal; Esc closes it): **Target Site** (pick an existing site, or *Create from this code* — the Target Site form, name prefilled — and the code is linked to it; the demand then counts there as unmet demand), **Map to a node** (a searchable picker over every node by id, name, city: "a bad or alternate code for a node we have — remembered for the next import") and **Error** ("this code is wrong — it stays unresolved; the opportunity keeps counting at the city pair if it can be read from the text"); each takes an optional note. A resolved code shows its resolution (who, when, note) and **Reopen**. After an action the page says "N opportunities queued for re-enrichment" (nothing is re-read on the spot) with **Run auto-enrichment now**, which starts a run on the pending ones and opens the Auto-enrichment page. The navigation badge is the open count.
12. **Auto-enrichment** (`enrichment`, `EnrichmentStatusTab.tsx`, `useEnrichmentStatus.ts`) — Forecasting / InfraDev NDA; the separate, long-running step after a flat import ([`feasibility-import.md`](feasibility-import.md) §9). Top to bottom: a two-line explanation (the import brings the CRM data in as it is; auto-enrichment reads each opportunity, assigns solutions and confidence levels, most valuable first — ASV × urgency × probability; it saves as it goes and can be paused or stopped); five tiles **Pending · Done · Skipped · Failed · Verified** (`counts`); a stacked bar per pipe stage (pending vs done, from `by_stage`); then, **while a run is running, paused or interrupted**, the run panel — a progress bar (done of total, %), the deal being read, outcome counts so far (auto high · auto low · unenriched · kept verified · skipped · failed), elapsed time, a rough time left (from the pace so far; shown after a few are done) and **Pause / Resume / Stop** (Stop asks first; an interrupted run — a restart — is resumed or stopped) — **or, when nothing is running**, the **Start** form: *Read* (Pending · Failed · All unverified), optional *Only the top N by ASV* and *Minimum ASV*, a note of how many opportunities it would read, and a large **Start** button. Below: **Problems** in the run (capped list: deal name or id and the message; each opens the deal) and **Last runs** (state, started, who, scope, done of total, outcomes). The page asks for `/enrichment/status` every ~2 s only while a run is running; the navigation badge is the pending count. Phone: tiles and rows wrap, no horizontal scroll.
13. **Master export** (`ExportTab`) — one download: Excel workbook or a zip of CSV files; options: quarter window, include won, include watchlist upside; lists the summary and raw tabs and what the caller will get ([`demand-views.md`](demand-views.md) §4.12).

### 4.3 The deal list, with edit in place (BR-48, BR-27) **[Built]**

The Deals page shows **either the list or one deal, never both squeezed.** The list takes the whole width. Opening a deal replaces it with the full editor (two columns when wide) under a sticky bar — **← Back to deals (N)**, **‹ Previous** / **Next ›** through the current page — and Back returns to the full-width list with filters, sort and place kept. The list shows **one page** (default 50) of slim rows fetched with the search, filters, sort and page; facet counts and totals come with it ("2,413 deals · 31% verified" is true of the whole match); the browser never holds the book.

Header: **quick views** (All deals, Needs an architect, Not counted yet, Ready to verify, Closing this quarter, Watchlist, Stale signals, My deals), one **search box** with a **Filters** button (pickers open on request), a one-line **ownership note**, a summary line with a **Sort** control, **+ New pre-opportunity**.

The list is **two layouts chosen by its own width** (`TABLE_MIN` = 1200 px):

| Layout | Content |
|---|---|
| Compact (< 1200 px) | dense two-line rows: name, enrichment level, demand; then customer · seller, **ASV** and the controls; solution count and Top systems badges; lead-type badges sit on the second line (their own line on a phone) |
| Table (≥ 1200 px) | columns: *(select)*, **Deal** (CRM), **Customer** (CRM, with segment · vertical), **Seller · architect** (CRM), **Stage** (CRM), **Close** (CRM), **Prob.** (CRM), **# Sol.** (RB), **Top systems** (RB), **Demand** (RB), **Enrichment** (RB), **In** (RB). The `CRM` / `RB` provenance tags are in the column headers; names are never squeezed out by badges. Sortable headers: name, customer, owner, stage, close, probability, demand, level |

**Queued marker.** A deal waiting for auto-enrichment (`enrich_status` *pending*) shows a small muted **queued** in the flags (tooltip "Waiting for auto-enrichment"); one the run could not read (*failed*) shows **failed** in orange.

**Pipe stage badge, ASV and "not counted".** Every row carries `pipe_stage`, shown as a small badge in the flags beside the deal's code (table: second line; compact: the flags): **Signal** (pre-opportunity), **Opp** (no feasibility) and **Opp + feasibility**, each in a token colour, with the full name and how it is read in the tooltip. **Pipe stage** is a filter (tag RB, facet labels *Pre-opportunity*, *Opportunity — no feasibility*, *Opportunity — with feasibility*), carried in the query as `pipe`, so the Dashboard, Analytics and Map slice follow it automatically. `asv` (Annual Sales Value, used to prioritise enrichment) is shown compactly (`fmtAsv`: 600k, 1.2M; the exact amount and currency in the tooltip) under the customer in the table and on the customer line of the compact row; the Sort control has **ASV (largest first)**, and the Enrichment queue shows it on every card and orders by it by default (Priority when no deal carries an ASV). A deal with a `not_counted_reason` (a renewal, say) shows it as a muted note under the demand figure (table) or a tooltip marker (compact).

**# Sol. and Top systems.** Each row carries `solution_count` and `top_systems` (up to three `{id, name, circuits}`). A system's weight is the circuits that go over it: each solution's quantity split over its options by their shares, counted **once per option** whether on the primary or the protect path. Only **wet** systems count (backhaul is on nearly every route and says nothing); an all-terrestrial deal falls back to its terrestrial systems; the assumed local loop never counts; an InfraDev NDA cable is named only to a viewer who may see it, and an NDA deal's row is redacted as before (no systems). The badge shows the system's name when it is at most 10 characters, else its id with underscores as hyphens (`SXNEXT` for Southern Cross NEXT); the tooltip has the full name and the circuit count. Code: `search.py` (`_top_systems`, `TOP_SYSTEMS = 3`), `SystemBadges.tsx`.

**Edit in place** — change a key field without opening the deal; the row updates at once and the page is re-read so demand, level and filter counts are the server's figures; a refusal is shown and undone. What may be changed follows ownership (BR-26, `editRules`), and anything that may not is **plain text, not a control**:

| Field | Who / when |
|---|---|
| Close quarter | a pre-opportunity that is open; a CRM deal's close quarter is the CRM's |
| Probability | a pre-opportunity with no override: a **dropdown** of steps (0, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 95, 100). A CRM deal, or one with an override: a small form asking for the new figure **and a reason** (BR-04), with *Use the CRM figure* to remove it |
| Solution architect | a dropdown of the architects in the book; for a CRM deal only while the CRM has not named one |
| Include in the forecast | a checkbox (also the watchlist switch) |
| Verify | one click on a deal that is *auto · high confidence* (the same as the queue's bulk verify) |

Only **open** deals are editable in place, only by those who may edit them; NDA deals the viewer cannot see have no controls. Rows carry `crm_probability` and `probability_override` for this (never for a hidden NDA deal).

### 4.4 Opening a deal: the editor and its solution cards **[Built]**

**Header form** (BR-45): the handful of boxes — **name, customer, close quarter, probability, notes**. Everything else is behind **More fields**: segment, vertical, status, solution architect, CRM opportunity id, probability override with its mandatory reason, *Include in the forecast*, NDA (InfraDev NDA only can set it). For a CRM deal the **From the CRM · read-only** panel shows the CRM-owned values and the **RouteBuilder · kept permanently** panel the rest; the architect box stays up front only when the CRM has not named one. New pre-opportunity: name, customer, expected close, probability, with segment, vertical and NDA under More fields and the optional lead section last. **More about this lead (optional)** is one collapsed line with four fields (what is behind it, how sure we are, decision expected, who told us) and one quiet line of guidance, never blocking a save; related market intel is one collapsed line. A pre-opportunity also shows **Merge into a CRM opportunity**, **Close out / Reopen**, and Forecasting / InfraDev NDA see the **History** (audit) of the deal. **🗺 Show on map** draws the deal on the Map page.

**Solutions and circuit options.** The header of the area says "RouteBuilder · kept permanently". Above the cards: **🧭 Enrichment Wizard**, **Verify all N** when more than one is unverified, and the **still map of solutions** (BR-57, below). Adding a solution: the **Solution Parser** is open by default ("✎ Describe a solution in plain words"), with "or add a solution with the form instead" ([`option-finder-and-parsers.md`](option-finder-and-parsers.md) §4.10). Each **solution card** has a colour square, name and size, service type (Dark / Spectrum / Lit), lease or IRU, RFS, probability, prices ("target £x/month", "won at …"), enrichment level and **✓ Verify**, routing chips (removable), and its **circuit options**: each option row lists its segments end to end as `SEG ⏐ SEG ⏐ SEG` in the code face at 11 px (wrapping; hover a code for the segment's full name, terrestrial backhaul shown without the `TERRESTRIAL_` prefix), the km and ms, **"uses a Prospective Cable"**, **"assumes a local loop"**, the share (editable percentage, "(even)" until set; *reset to even*), a second `protect:` line for a protect path, and **View in RouteBuilder ↗**; **+ Add circuit option** opens the Option Finder. The **weighted demand shows its working** in the deal header and on each solution ("2 × 100 G × 35% probability = 70 G") so a "100G" deal with quantity 2 does not look like a mistake. Each circuit option (in the finder's results and once added) carries RouteBuilder's two route badges after its distance: **ON-NET / OFF-NET / MIXED n%** and **MARGIN n.n**, green when good, orange in the middle, red when poor (`RouteBadges.tsx`, shared with RouteBuilder).

**The deal's still map of solutions (BR-57).** A small map (it does not pan, zoom or click; "View in RouteBuilder" is the way in). Each **solution has a colour** from a fixed set of eight that stay apart on the tiles (dark: `#338ced #e76624 #00a888 #d9a21b #a584f0 #e0508f #5cc8f0 #8fcf4a`; light: `#257de0 #d9581a #00987a #b87f00 #7552d4 #c7336f #0e8ab8 #5d9a1c`); each **circuit option takes its solution's colour plus a line pattern** — solid, dashed (`11 7`), dotted (`1 7`), dash-dot — and is drawn in its **own side-by-side lane**, so options over the same cables do not hide each other; a protect path is the same pattern, lighter. A solution with no routed option shows a thin dotted end-to-end line. End points are dots in the solution colour labelled by place; **no other place labels**. The **legend has two levels** — the solution (colour square, name, size) and, beneath it, each circuit (a sample of its line, the route, the pattern name, so a pattern is never colour-only) — and the same colour square and line sample sit beside the card rows. With more than eight solutions the colours repeat; pattern and labelled ends still tell them apart.

### 4.5 Search, the smart picker and the slice **[Built]**

**Search reaches into solutions and circuits (BR-46).** The deal search matches the deal's own details **and everything about its solutions and circuits**: each solution's name and service (lit / dark / spectrum, bandwidth such as `400g`, protected, lease/IRU, channel partner), every end point (city, country, PoP, Target Site) and every node a circuit passes through (id, name, city, country), the cable systems and segments each circuit uses (ids and names) and the circuit labels. Countries match by ISO code and by name (`forecast/places.py`: "australia", "au", "uk", "usa"). Fields narrow it: `place:` (`city:`, `country:`, `node:`, `pop:`, `site:`), `cable:` (`system:`), `route:` (`circuit:`, `option:`, `path:`), `solution:` (including the service spec); all are *restricted* dimensions — a deal under NDA never matches them for a viewer without InfraDev NDA (BR-09). The searchable text is computed once per deal and cached until the deal or the network reference data changes. The query language itself is in [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md).

**Smart search picker (BR-54).** The search box on the Deals list, Dashboard and Analytics still searches every field as you type and shows a picker, "Searching everything for '…' — or pick what it is". Each suggestion has the name on the first line, a quiet detail line and a **type badge** on the right in RouteBuilder's own words and colours — **SYSTEM, SEGMENT, POP, CLS, CITY, COUNTRY**, plus **CITY PAIR**, **COUNTRY PAIR**, **CUSTOMER, SELLER, ARCHITECT, MARKET** (the CRM segment), **VERTICAL, STAGE**; there are no group headings, the badge says what each row is. Picking one **turns the typed text into a removable filter chip** and clears the box; chips combine with each other and with every other filter. A PoP or CLS pick applies the `pop` filter (a "Handoff PoP: SGCH · Singapore Changi" chip), not a free-text place. Several words in any order ("Singapore Tokyo", "sg-tokyo", "singapore us") match City pair and Country pair, with the pair badge first. Arrow keys, Enter and Esc work; a query-language term (`owner:priya`) is left alone. Suggestions respect the filters already applied (the counts are what picking would give). Server: `customer` and `place` are real filters (with a `customer` facet), restricted for hidden NDA deals; slicing the aggregates by customer is Forecasting-only like seller and architect.

**The slice bar** (Dashboard, Analytics, Pipeline, Signals) carries the same filters as the Deals list as pickers with counts: seller, architect, stage, segment, vertical, **City pair**, **Country pair**, **PoP** (tag RB), level, etc.; the explanation that segment, vertical, seller and stage are read-only CRM values and enrichment level is RouteBuilder's own is a tooltip, so the bar is one short line. The City pair / Country pair pickers match a deal when one of its solutions runs between the pair, either way round ("Perth ↔ Singapore").

### 4.6 Constant saving (BR-50) **[Built]**

There is no Save button on a deal. Every form saves itself **0.7 s** after a field changes (`useAutosave`, `delay = 700`), so what is on screen is what is stored, and the weighted demand, the summary bar and the deal list refresh straight after (the response carries the recalculated summary and the list page is re-read).

* **Where:** the opportunity form (everything under More fields included), *More about this lead*, and editing an existing solution (probability, quantity, bandwidth, prices, end points). Edit-in-place controls on list rows save immediately. Creating something new (a pre-opportunity, a solution, a circuit option) still waits for its explicit *Create / Add*. Settings keep their own *Save settings*.
* **Status line** beside each form: *Unsaved changes — saving in a moment…* · *Saving…* · *✓ All changes saved* · *⚠ Not saved: <reason> · Retry*.
* **Held back while incomplete, never lost:** an override with no reason, or a pre-opportunity with no name, is not sent; the line says what is missing and it saves as soon as it is supplied.
* **Safe:** saves are queued one at a time (a slow save can never overwrite a newer one); a failed save is not retried in a loop (the next change, or *Retry*, tries again); opening another deal stores any change still waiting; a save that finishes after you have moved to another deal never puts the old deal back on screen; if the record changes elsewhere (a list edit, a verify) the open form shows it unless you have unsaved typing.
* The server API is unchanged: the same partial updates.

### 4.7 Probability is chosen, not typed (BR-52) **[Built]**

A probability is entered with a **slider in steps of 5%** (`ProbabilitySlider`): the value is shown large beside it with the **confidence band** it would land in (Firm / Likely / Speculative — the slider takes that band's colour) and quick-pick chips **10 · 25 · 50 · 75 · 90 %**, plus *Clear* where a probability is optional. It works by drag, tap, arrow keys and Home/End. Used for the opportunity probability and the override, the New pre-opportunity form, a solution's probability, the override form on a list row and a signal raised from intel. In the list a pre-opportunity's probability is a **dropdown** of steps, and the probability range filter is two dropdowns. So a stored probability is always a clean 0–100 in steps of 5.

Anywhere a percentage is still typed (option shares, channel shares, band thresholds in Settings) it goes through one parser, `parsePercent` (`forecastUi.ts`): it understands what people type — `50`, `50%`, ` 7.5 % `, `12,5` — clamps to 0–100 and **refuses to guess**: text that is not a number returns null and is **not saved** (the form says so) rather than becoming 0. (The rule exists because a bug once stored "50%" typed into a probability box as 0.)

### 4.8 Hand-off with RouteBuilder, and carrying a map selection (BR-49, BR-51) **[Built]**

**View in RouteBuilder ↗** on a circuit does three things: saves **where you are** (page, open deal, Deals filters, demand view) to `sessionStorage` `rb.demandState`; writes the route to `rb.showRoute` (with a label and the return address); and opens RouteBuilder (`/`), which on start shows the route exactly as if it had just been found by a search and forgets that note. **The way back:** while that circuit is on screen RouteBuilder shows a banner — *Viewing a circuit from RouteForecaster — <circuit> · ← Back to RouteForecaster · ×* — kept in `rb.demandReturn` so it survives a reload and goes when you go back or dismiss it. *Back to RouteForecaster* loads `/forecaster.html#<page>`; the shell reads `rb.demandState` once, restores the page, **reopens the deal** (and, on the Map page, redraws it) and brings back the filters and demand view. The browser's Back button also returns. There is no RouteBuilder state in RouteForecaster and none of RouteForecaster's in RouteBuilder: the coupling is these notes and the header links. **Full select** uses `rb.addToSolution` the same way ([`option-finder-and-parsers.md`](option-finder-and-parsers.md) §4.1).

**Carry a map selection across (BR-51).** Clicking a cable on the Map opens its panel (the deals behind it). It offers **Open these deals →** (the Deals page, filtered to open deals that run over it) and **Slice dashboard →** (the Dashboard, Analytics and the map narrowed to those deals), for **the segment** or, ticking *The whole cable*, **its whole cable system**. The selection is an ordinary deal filter — `on_segment` / `on_system` on `/deals` and every analytics endpoint ("deals with a circuit option, primary or protect, over any of these") — so it appears as a removable chip ("On cable segment: …") in every filter bar and as *Map filtered — …* on the map, and combines with any other filter. A deal under NDA the viewer cannot see never matches it. Test: `test_filter_to_deals_on_a_cable_segment_or_system`.

### 4.9 Focusing on one deal on the map (BR-55) **[Built]**

When a deal is drawn on the Map (from *🗺 Show on map*), a card (top left) offers **Other demand — Show · Fade · Hide** (default **Fade**: other cables' demand lines and circles stay as a faint backdrop at about 20% opacity; Hide removes them), **Network — Show · Hide** (Hide removes the background cables and nodes, leaving only the deal) and **⤢ Zoom to this deal** (frames its end points and routes; a newly shown deal is framed automatically). The deal itself is drawn **bolder in every mode** — a wide white halo, thicker legs (dashed for the end-to-end line, solid for routed options) and larger end-point markers. The settings apply only while a deal is shown; without one the map is unchanged.

### 4.10 Usability and visual standards (BR-56) **[Built; one standard not met]**

A review against Nielsen's ten heuristics, WCAG 2.2 AA (contrast 4.5:1, target size 24 px, headings, skip link, labels) and data-visualisation practice produced these standing rules for **every** RouteForecaster page:

| Rule | Detail |
|---|---|
| One heading per page | an `h1`, a **skip-to-content** link ("Skip to content" → `#main`), a labelled control for every input; Map and Deals keep their heading for screen readers only |
| **Nothing under 11 px** | text and small figures; the code face too |
| **4.5 : 1 contrast** | small text must reach 4.5:1 on its surface; red / orange / blue status text is lifted per theme with `readable(color, background)` in `utils/contrast.ts` (a 12-step blend towards white or black until it passes; also applied to `iconBtn` and enrichment colours) |
| **24 px target floor** | pointer targets at least 24 px tall, including the inline-edit controls in the deal table |
| **`CODE_FONT`** | record ids, segment codes and system badges use the one monospace stack `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` (`SegmentChain.tsx`) |
| **Figures look like figures** | tabular numerals throughout (`font-variant-numeric: tabular-nums` on the shell), units set smaller and quieter than the number, one shared `Kpi` tile (a colour key square, not a side stripe) with equal heights, stack totals printed above each chart bar |
| **No layout animation** | nothing animates width, height, position or margin; the POC animates only `transform` (the search progress bar) and respects `prefers-reduced-motion` (`DESIGN.md`) |
| Drawn icons | one stroke weight in the navigation rail (`NavIcon`) instead of emoji or symbols; role chips read as tags, not buttons |
| Names first | a deal's name is never squeezed out by badges |
| Controls carry visible labels | Measure, Mode, From quarter, To quarter, Service, Commercial; an empty Enrichment queue offers the next step ("See everyone's workload") |
| Colour is never the only signal | enrichment levels have icon + label + colour; line patterns have names; band colours carry text; charts offer "Show as table" |
| Phone | the header is two compact rows; the rail is a scrolling tab row |

Chart colours follow the validated data-viz palette (ordinal blue for confidence bands; the first four categorical slots for serviceability reasons; one colour per basis).

*(Fixed 2026-12-05: the five places that used 10.5 px text — `DealList.tsx`, `SystemBadges.tsx`, `NdaCablesTab.tsx`, `FinderParts.tsx`, `CablesPanel.tsx` — now use 11 px.)*

### 4.11 Responsive rules **[Built]**

* Breakpoints are measured, not assumed: `PHONE_PX = 600` for the shell (`useMaxWidth`; the `NarrowContext` tells pages), and each component decides from its **own** width (`useBoxWidth`): the deal list switches to a table at 1,200 px; compact rows below 520 px stack their controls.
* No horizontal page overflow at phone width; wide tables scroll inside their own container.
* Layout is flex / grid with `auto-fit, minmax(…)` cards, so tiles and panels wrap; the deal editor is two columns only when wide.
* Pages that need every pixel (Map, Deals) keep their heading for screen readers and move their controls into floating cards or the sticky bar.

### 4.12 In-app guides **[Built]**

* **How it works** (header button) opens the in-app guide on **page 11, "Demand Logic"** (`DemandLogicGuide.tsx`, with its shared drawing kit in `guideKit.tsx` and the overview and newer diagrams in `DemandLogicOverview.tsx`; `UserGuide.tsx` page list `[11, 'Demand Logic']`, prop "Open on this page"). It is a diagram-first explanation, static SVG / HTML so it prints with the rest of the guide and takes its colours from the theme. It opens with **what RouteForecaster does** ([`what-it-does.md`](what-it-does.md): a short and a fuller explanation, business-value and technical cards, a signal-to-decision diagram) and *the big idea*, then: **1** why RouteForecaster and the solution architect's role; **2** the whole pipeline; **3** one demand signal, four questions; **4** CRM → enrichment; **5** pre-opportunity types; **6** from a deal to weighted demand; **7** RouteWise and SegmentWise; **8** endpoint demand vs segment demand and segment affinity; **9** how it aggregates; **10** how it disaggregates; **11** can we serve it today; **12** four cable types, local loops, locked vs fungible; **13** real, target and future sites and cables; **14** the staged Option Finder; **15** the Solution Parser; **16** the Demand Pyramid; **17** the Projection (Monte Carlo); **18** markets, sub-regions and the market yardstick; **19** where to look (Filter & configure, the eight views, the map's modes). **Spec drift:** some older diagrams still draw "Cable under discussion — PLANNED, spec §29" ([`cables-and-nda.md`](cables-and-nda.md) §4.7); update them to InfraDev NDA / Prospective.
* The other guide pages (RouteBuilder, the suite) are `frontend/src/components/UserGuide.tsx`; the rebuild guide and the page listing it are described in [`rebuild-guide.md`](rebuild-guide.md).
* Hovers and `title` attributes carry the definitions of badges (CRM / RB provenance, ASSUMED LOOP, MIXED, PROSPECTIVE CABLE).

---

## 5. API (what each page calls)

Endpoint contracts are in [`api.md`](api.md). Page to endpoint: Dashboard — `/forecast/demand` (`group_by` reason, system, city_pair, site, customer), `/unmet`, `/cable-exposure`, `/pipeline`, `/lead-analytics`, `/deals`; Analytics — `/demand`, `/demand/drilldown`, `/unmet`, `/cable-exposure`, `/price-curve`; Map — `/demand` (segment, site), `/demand/drilldown`; Deals — `/deals` (facets, paging), `/opportunities/*`, `/queue`; Export — `/export/master`; Settings — `/settings`, `/alias-rules`, `/roles`, `/sample-data`; identity — `/forecast/me` on every page load, with `X-Forecast-User` (URL-encoded) and `X-Forecast-View-As` headers set by `setForecastIdentity` in `frontend/src/api/client.ts`.

## 6. Code map

| Concern | Reference implementation |
|---|---|
| Entry, theme, reference data | `frontend/forecaster.html`, `frontend/src/demand/main.tsx`, `DemandApp.tsx` |
| Shell, navigation, pages, saved state | `frontend/src/components/forecast/DemandShell.tsx`, `NavIcon.tsx`, `narrow.ts` |
| Pages | `DashboardTab.tsx`, `MapPage.tsx`, `AnalyticsTab.tsx`, `DealsTab.tsx`, `QueueTab.tsx`, `PipelineTab.tsx`, `LinkedTab.tsx`, `LeadsTab.tsx`, `SitesTab.tsx`, `NdaCablesTab.tsx`, `ExportTab.tsx`, `ImportTab.tsx`, `FeasibilityPreview.tsx`, `UnmappedCodesTab.tsx`, `EnrichmentStatusTab.tsx`, `useEnrichmentStatus.ts`, `SettingsTab.tsx`, `components/cablewizard/CableWizard.tsx` |
| Deal list and editor | `DealList.tsx`, `PipeBadge.tsx`, `FilterBar.tsx`, `FacetPicker.tsx`, `SmartSearch.tsx`, `searchRefs.ts`, `SliceBar.tsx`, `OwnershipNote.tsx`, `OpportunityEditor.tsx`, `SolutionCard.tsx`, `SolutionsMap.tsx`, `SolutionStyle.tsx`, `SystemBadges.tsx`, `SegmentChain.tsx`, `RoutingChips.tsx`, `LeadFields.tsx`, `IntelPanel.tsx` |
| Saving and inputs | `useAutosave.tsx`, `ProbabilitySlider.tsx`, `forecastUi.ts` (`parsePercent`, `percentOk`) |
| Demand map | `components/DemandMapLayer.tsx`, `forecast/useDemandMapLayer.ts`, `DemandMapControls.tsx` |
| Charts and tiles | `charts.tsx`, `Kpi.tsx`, `basis.tsx` |
| Hand-off | `utils/demandHandoff.ts`, `components/ReturnToDemand.tsx`, `components/AddToSolutionBar.tsx`, `App.tsx` (reads `rb.showRoute`) |
| Contrast and accessibility helpers | `utils/contrast.ts`, `components/fullViewChrome.tsx` (`PHONE_PX`, `useMaxWidth`, `inputStyle`, `iconBtn`, `scrollerStyle`) |
| Guides | `components/DemandLogicGuide.tsx`, `components/UserGuide.tsx` |

## 7. Tests

The UI has no automated component tests in the POC. What is covered: server behaviour the UI depends on — `backend/tests/test_forecast_search.py` (list rows carry what in-place editing needs; filters; facets; `on_segment` / `on_system`; customer and place; city/country pair and PoP filters; search reach and NDA), `test_forecast_leads.py` (a lead saves with missing "needed" fields), `test_forecast_queue.py`, `test_forecast_pipeline.py`; and the browser-side engines (`npm run test:parser`, `npm run test:wizard`). The original build was verified in a browser against demo data: the application page and its rail, the dashboard, the master–detail Deals page, the wide table, in-place edits persisting on the server, the Map with the open deal drawn, the phone layout (no horizontal overflow), the portal card linking to `/forecaster.html`, and a production build emitting both `index.html` and `forecaster.html`. A rebuild **should** add component tests for `parsePercent`, `useAutosave` (queueing, hold-back, no overwrite by a slow save), `editRules`, and the hand-off round trip.

## 8. Rebuild notes

* **Server decides, UI renders.** Every figure on every page is computed by the server; the UI must not re-derive demand, bands or serviceability. Hide nothing client-side that the server could send: send a redacted deal, show it read-only.
* **Keep the view state in one place.** One demand view object, held by the shell, read by Dashboard, Analytics and Map. A filter chip anywhere is a deal filter everywhere.
* **Round trips are state notes, not shared state.** Preserve the hand-off exactly: save where you are, open the other application, bring the person back to the same deal with the same filters.
* **Autosave semantics are the contract**: debounce 0.7 s, queue one save at a time, hold back incomplete saves without losing them, never let a late response replace a newer screen.
* **Responsive by container, not window.** Reproduce `useBoxWidth` (or container queries).
* **Meet the standards** (§4.10) in the design system of the target stack, including the 11 px floor.
* **Navigation entries follow roles**; the server enforces the same roles (a hidden page is a convenience, not a control).

## 9. Limitations

* The map is a planning view (straight or waypoint lines, not surveyed routes); clicking a Target Site circle shows only a tooltip (no deal drill-down).
* The Dashboard offers no saved views or export (the Master export is its own page).
* The deal list holds one page at a time, so Previous / Next inside a deal moves within the current page.
* Segment and Vertical are free text (no controlled vocabulary).
* The Cable wizard page is new: its behaviour is in [`../platform/cable-wizard.md`](../platform/cable-wizard.md); this document records only its place in the navigation.
* "RouteForecaster" on the suite portal was a future-scope placeholder; a later, broader capacity or investment-case application would need its own card.

### Downloading the guide as PDF
Every page of the in-app guide (`UserGuide.tsx`) has a **↓ Download as PDF** button in its tab bar (the Feature Backlog, a live per-user form, does not); the hero buttons export the whole guide. The button renders a second, **light-theme** copy of the page into a print portal under `<body>` and opens the print dialog (choose "Save as PDF"); the injected print stylesheet hides the rest of the app and sets **A4, margins, a white canvas, page numbers ("n / N"), no break through a diagram or table and no heading stranded at a page foot**. The window title is set to the page name while printing so the saved file is named after it. A ready-made copy of the Demand Logic page is in `docs/routeforecaster/guides/Demand_Logic.pdf`. The **Demo walkthrough** (page 13, `DemoWalkthrough.tsx`) is the key features as user stories and screenshots of simulated demand in `frontend/public/guide/demo/` — with its own PDF, `docs/routeforecaster/guides/Demo_Walkthrough.pdf`.


## Number fields

Every quantity, price, percentage and count is a **`NumberInput`** (`frontend/src/components/NumberInput.tsx`), never a control that rewrites what is typed on every keystroke: you can clear the box and type a new number, type a decimal point, and use the arrow keys to step. It tells the form only when the entry is a **valid number in range**; until then the box turns red and says what is wrong ("At least 1", "Whole numbers only", "At most 2 decimal places", "Enter a number"). On leaving the box an out-of-range number settles on the nearest limit and anything that is not a number reverts to the last good value. Ranges in use: solution quantity 1–9,999 (whole), prices ≥ 0 (2 decimals), option shares 0–100, bandwidth > 0, and the Settings fields (firm / likely %, quarters shown 1–40, stale days 7–365, projection slip 0–100 / low 1–49 / high 51–99 / outcomes 200–10,000), with cross-field checks on save (likely below firm; low below high). The probability slider is deliberately not typed (steps of 5%). Rules are tested by `npm run test:numbers`.


## ASV (Annual Sales Value)

A quiet second line, `≈ $12.4M forecast circuit ASV · P10–P90 $6.1M–$19.6M · 12% estimated · 4% thin · 40 G not priced`, under the RouteWise capacity on the Dashboard tiles (the range is on the main tile), on each Analytics group row and the selected group's header, on the Analytics totals strip, and on the Pyramid's RouteWise tiers. It never appears beside SegmentWise. Forecasting / InfraDev NDA only, and only when the Settings switch is on and a price file is loaded. The price file is uploaded on the Analytics **Market** tab, above the capacity upload (`PricePanel`); the Master Export gets four ASV columns when the viewer can see ASV. Rules: BR-96.


## Naming PoPs and nodes

A PoP, landing station or Target Site is always shown **code first, then name**: `PER1 - Perth`. The codes are what people say out loud, so they lead, in lists, pickers, chips, tooltips and the export's text alike. One helper in each language writes it (`node_label` in `forecast/places.py`, `codeLabel` in `frontend/src/utils/nodeLabel.ts`), so the server and the browser agree. A node hidden behind an NDA has an opaque id, so it keeps its generic name (`NDA landing`). Where only a city is meant (a city pair, a pyramid tier) the city is shown as before.


## Explanations are hover hints

An explanation of a figure, chart or section is not printed on the page: it sits behind a small ⓘ (`Hint`), or on the ASV figure itself, and shows in the app's themed tooltip on hover or keyboard focus. A tile keeps its number and its data (`SegmentWise 24.7 T`, `94.7 T wet · 193.3 T terrestrial`); what the numbers mean lives in the hint. Put new explanatory text behind a `Hint` (or `Kpi`'s `info`, `StackedBars`' `info`) rather than on the screen. The Controls menu's Tooltips switch turns every hint off.
