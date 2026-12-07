# Feasibility import — the three-stage pipe

Status: **[Designed 2026-12-07 — being built]**. This document is the contract for the importer of the "EPL Opportunities flat file" (one row per Engineering feasibility) and for the Unmapped Node Codes list. When built, the as-built details replace the design here.

## 1. The pipe

Every opportunity is in one of three stages, derived (never typed):

| Pipe stage (`pipe_stage`) | Meaning | How it is read |
|---|---|---|
| `pre_opportunity` | a hand-entered signal (source `pre_opportunity`) | as today (lead families, evidence, watchlist) |
| `opp_no_feasibility` | a CRM opportunity with no Engineering feasibility | the **text path**: name and description read by the rule-based engine (`wizard.py`) — cities to landing stations, cables, constraints; confidence auto low / high; counts at city pair when it cannot be routed |
| `opp_with_feasibility` | a CRM opportunity with at least one feasibility | the **structured path**: PoP node codes and the cable path are mapped to our nodes, systems and segments; confidence starts at `auto_high`; anything that does not resolve goes to a queue instead of being guessed |

`pipe_stage` is on every deal row (`DealRow.pipe_stage`), is a filter and facet (`pipe`), a slice on the Dashboard, Analytics, Map and Pipeline views, and a badge in the deals list.

## 2. The file (as received, 2026-12-07)

One sheet, one row **per feasibility**: 3,673 rows, 2,668 opportunities (1,578 with no feasibility, 1,090 with at least one; 426 with several, up to 45). Columns used:

| Column | Becomes |
|---|---|
| `Opportunity ID` | `opportunity_id` (the grouping key) |
| `Account Name: Account Name` | `customer` |
| `Opportunity Name`, `Description` | name; description (text path) |
| `Opportunity Owner: Full Name` | `owner` (seller) |
| `Telstra Global Technical Sales Contact: Full Name` | `solution_architect` |
| `Stage` | `crm_stage`; `Closed Lost` → status `lost`, `Closed Won` → `won`, else `open` |
| `Probability (%)` | `crm_probability` |
| `Confidence Level` | `crm_commit_status` |
| `Close Date` (day first, `d/mm/yyyy`) | `close_quarter` |
| second `Created Date` (opportunity) / first `Created Date` (feasibility) | opportunity created / feasibility created |
| `Products` (`EPL`, `IPL`, `IRU`) | commercial construct: `IRU` → iru, others → lease |
| `Feasibility Number` | one feasibility; blank ⇒ no feasibility on this row |
| `A End POP`, `Z End POP (P2P only)` | node codes (our node ids) |
| `A End CLS / Backhaul / Diversity info`, `Z End …` | free text kept with the feasibility |
| `Cable Path (TX platform only)` | the cable path (§4) |
| `Bandwidth Type` | bandwidth class (§5) |
| `New ASV (converted)`, `Order Type`, `Key Deal`, `Product` | kept in `crm_fields` |
| (absent) `Segment`, `Vertical` | optional: read if the columns exist; otherwise blank ("not set"); a later account lookup table fills them |

NDA is **not** marked by the CRM: imported opportunities are `nda=false`.

## 3. Grouping feasibilities into solutions

- One opportunity = all rows with the same `Opportunity ID`. Its `Project.feasibilities` keeps every feasibility (number, created date, A / Z code, path text, A / Z info) — raw, so it can be re-read when a code is mapped later.
- Distinct (A, Z) pairs → one **solution** each, at the opportunity's bandwidth; several different paths for the same pair → **circuit options** of that solution (alternatives, shares even). Identical rows are one.
- A path that says "protected" (§4) makes the solution protected, with a protect snapshot.
- A solution needs a bandwidth: with none readable (§5) the opportunity imports with **no solution** (unenriched, not counted) and its feasibilities stored — an architect (or a later re-read) adds the quantity.

## 4. Reading a cable path (rule-based, no AI)

A path is one of:

1. **A system name, optionally with a segment** ("plain" — 869 of 1,634): the text before the segment part is the system; the rest names the segment. `ADC` = system ADC, whose only segment is used; `C2C S7` = system C2C, segment 7; `EAC 2A1` = system EAC, segment 2A1. Names are matched loosely: case, spaces, hyphens, brackets ignored (`C2C (3C`, `C2C(4)`, `Indigo`, `SX Next`, `AAE-1`, `RNAL EF`), through system names, ids and the alias rules. A segment suffix is tried as `<SYSTEM>-<suffix>` and `<SYSTEM>-S<suffix>` against the system's segment ids and names. A system with **one** segment and no suffix = that segment; a system with several and no suffix = "the system" (a `must_include_systems` constraint).
2. **A sequence with `+`** (610): hops one after another: `EAC+PC-1S`.
3. **Alternatives with `/`** (149): `/` separates **alternate (protect) paths**: `A + B / C + D` = primary A then B, protect C then D. `W: … / P: …` (15) marks worker and protect explicitly.
4. **Node-level notation** (126), where `/` is **just a separator, not a protection mark**: nodes and links in order, e.g. `SYDO/AU06-02/SXAL<SX(A+B+C+D)>MRBC/US41-05/1WMR` = node SYDO, a backhaul circuit `AU06-02`, landing SXAL, the wet cable `SX(A+B+C+D)` (Southern Cross segments A, B, C, D) to landing MRBC, backhaul `US41-05`, node 1WMR. Detect it before applying rule 3: it contains `<…>` between two codes, or backhaul circuit ids like `AU06-02`, or most `/` parts are node codes. The nodes give the end points; the `<…>` part is read like rule 1.

Whatever cannot be resolved is kept as text on the feasibility with `resolved=false` (shown in the preview and on the deal), never guessed.

## 5. Bandwidth

From `Bandwidth Type`: `100 GIGE BASE-LAN` / `OTU4` → 100 G; `10GIGE BASE-LAN` / `10GIGE BASE-WAN` / `OTU2` / `OTU2e` → 10 G; `Other` or blank → the rule-based text reader on name and description (`100G Japan to US`, `2 x 10G`, `1T`). Readable for 1,777 of 2,668 opportunities.

## 6. Node codes and the Unmapped Node Codes list

A node code is looked up in: our node ids → the alias rules (kind `endpoint`, pattern = the code) → the Target Site / `mapped` / `error` resolutions below. A code that is none of them is stored (`forecast_unmapped_codes`): code, status `open`, uses (feasibility rows), the opportunities using it, first / last seen.

The **Unmapped Node Codes** page lists them (open first, by uses) and each can be resolved:

| Action | Effect |
|---|---|
| **Target Site** | link to an existing Target Site, or create one from the code (name, city, country, lat / lng) — the opportunities then count at a place we are not present (unmet demand) |
| **Map to a node** | the code is a bad or alternate code for a node we have: stored as an alias rule (so the next import resolves it) and the code is `mapped` |
| **Error** | the code is wrong: status `error`, no end point; the affected feasibilities stay `resolved=false` |
| **Reopen** | undo any of the above |

Resolving re-reads every opportunity that uses the code (not the ones an architect has verified), without a new import.

## 7. API (all under `/api/forecast`, Forecasting and InfraDev NDA only)

- `POST /import/validate` and `POST /import/apply` auto-detect the file: a header row containing `Feasibility Number` selects this profile. The preview adds `profile: "feasibility"`, `stages {pre_opportunity, opp_no_feasibility, opp_with_feasibility}` (counts of incoming opportunities), `feasibilities {rows, with_path, with_both_pops, empty}`, `codes {distinct, mapped, unmapped: [{code, uses}]}`, `paths {plain, sequence, alternates, node_level, resolved, unresolved}`, `bandwidth {readable, unknown}`, `status {open, won, lost}` and the usual new / changed / unchanged counts. A large apply runs as a **background job**: `POST /import/apply` returns `{job_id}` and `GET /import/jobs/{job_id}` returns `{state: running|done|failed, stage, done, total, result?, error?}` (the same pattern as sample data).
- `GET /unmapped-codes?status=open|resolved|all&q=` → `{items: [{code, status, uses, opportunity_count, opportunities: [{id, name}] (up to 5), first_seen, last_seen, resolution: {action, node_id?, target_site_id?, by, at, note?}|null}], counts: {open, target_site, mapped, error}}`.
- `POST /unmapped-codes/{code}/resolve` body `{action: "target_site"|"map"|"error"|"reopen", target_site_id?, new_target_site?: {name, city, country, lat, lng}, node_id?, note?}` → `{code, status, reread: n}`.
- `GET /deals` rows gain `pipe_stage`; the `pipe` filter (multi-value) and facet; analytics views take the same slice.

## 8. Tests (`backend/tests/test_feasibility_import.py`, golden file `backend/tests/fixtures/feasibility_cases.json`)

Path grammar (every shape above, incl. the node-level `/`), plain system / segment names, bandwidth classes, grouping into solutions and options, stage classification, unmapped-code store and each resolution (re-read, alias created), status and date mapping, optional Segment / Vertical, large-file background job.

## 9. Import is flat; enrichment is a separate, long-running job (decision 2026-12-07)

The CRM data cannot be changed, but cleaning up solutions and enrichment is long-running work. So the two are **separate steps**:

1. **Import (fast, flat).** Applying a file writes the CRM opportunities exactly as the CRM states them — all CRM columns, status, stage, probability, close quarter, ASV, and the **raw feasibilities** (codes, path text, info) — creates **no solutions**, stores unmapped node codes, and marks every new or changed opportunity that needs reading `enrich_status = "pending"` (closed lost / won opportunities that need none are `skipped` with a reason). It returns in seconds, with the counts and "N opportunities are waiting for enrichment". Verified work is never touched.
2. **Auto-enrichment (a resumable background run).** Started from the **Auto-enrichment** page (or "Start" after an import), it works through the pending opportunities **in priority order — ASV × urgency × probability (BR-31)** — reading each one (text path or structured path), creating its solutions and circuit options, assigning confidence levels (`auto_high` / `auto_low` / `unenriched`) and recording the outcome. It runs in batches and commits after each batch, so the screen shows real progress, a stop or crash loses at most one batch, and it can be **paused, resumed and cancelled**; a run interrupted by a restart is marked `interrupted` and can be resumed.
3. **Review / enrichment queue.** What the run produced (and what needs help) lands in the existing architect queue (Not started / Needs completing / Ready to verify), now prioritised by ASV.

Resolving an unmapped node code (§6) no longer re-reads synchronously: it marks every opportunity that uses the code `pending` again and offers "Run auto-enrichment now".

### Data
- `Project.enrich_status: Optional[Literal["pending","done","skipped","failed"]]`, `enriched_at: Optional[str]`, `enrich_note: Optional[str]` (why skipped / failed / the one-line outcome).
- Document table `forecast_enrich_runs` (`EnrichRun`): `id`, `started_by`, `started_at`, `finished_at`, `state` (`running|paused|done|cancelled|failed|interrupted`), `scope`, `total`, `done`, `outcomes {auto_high, auto_low, unenriched, kept_verified, skipped, failed}`, `current` (name of the deal being read), `errors` (capped list of `{opportunity_id, message}`), `batch_size`.

### API (`/api/forecast`, Forecasting and InfraDev NDA only)
- `GET /enrichment/status` → `{counts: {pending, done, skipped, failed, verified, total_open}, run: EnrichRun|null (the running one, else the latest), history: [EnrichRun] (last 10), by_stage: {pre_opportunity, opp_no_feasibility, opp_with_feasibility: {pending, done}}}`.
- `POST /enrichment/start` body `{scope: "pending"|"failed"|"all_unverified"|"ids", ids?: [], limit?: n, min_asv?: n}` → `EnrichRun`; `409` if a run is already running.
- `POST /enrichment/runs/{id}/pause` · `/resume` · `/cancel` → `EnrichRun`.
- `GET /enrichment/runs` → `[EnrichRun]`.
- `POST /import/apply` is **flat** (no enrichment): its result gains `queued_for_enrichment: n` and `skipped: {reason: n}`; no background job is needed for the import itself (a large file may still stream, but it only parses and writes).
- The old per-deal and selected-deal `/auto-enrich` endpoints stay (an architect can enrich one deal now).
