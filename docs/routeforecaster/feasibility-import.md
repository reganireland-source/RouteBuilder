# Feasibility import — the three-stage pipe

Status: **[Built 2026-12-07]**. This document describes the importer of the "EPL Opportunities flat file" (one row per Engineering feasibility), the Unmapped Node Codes list and the separate, resumable auto-enrichment run, **as built**. Rules: BR-80 … BR-87 in [`business-rules.md`](business-rules.md#13-feasibility-import-built). Record shapes: [`data-model.md`](data-model.md). Endpoints: [`api.md`](api.md#11-backendappapiforecast_feasibilitypy--unmapped-node-codes-and-the-auto-enrichment-run). Code: `backend/app/forecast/feasibility.py` (pure reader), `enrichment.py` (rules of a run), `crm_import.py` (planner, shared with the older format), `backend/app/api/forecast_crm.py` (`/import/*`), `backend/app/api/forecast_feasibility.py` (codes and runs). Tests: `backend/tests/test_feasibility_import.py`, golden cases `backend/tests/fixtures/feasibility_cases.json` (synthetic; no real rows are kept in the repository).

## 1. The pipe

Every opportunity is in one of three stages, derived (never typed) from the stored record — `logic.pipe_stage`:

| Pipe stage (`pipe_stage`) | Meaning | How it is read |
|---|---|---|
| `pre_opportunity` | a hand-entered signal (source `pre_opportunity`) | as before (lead families, evidence, watchlist) |
| `opp_no_feasibility` | a CRM opportunity with no Engineering feasibility | the **text path**: name and description read by the rule-based engine (`wizard.py`) — cities to landing stations, cables, constraints; confidence auto low / high; counts at city pair when it cannot be routed |

A deal with no feasibility is first tried on **the cable path typed into its description** (§4a); only when none is found, or it cannot be mapped, does the text path above run.
| `opp_with_feasibility` | a CRM opportunity with at least one feasibility | the **structured path**: PoP node codes and the cable path are mapped to our nodes, systems and segments; confidence starts at `auto_high`; what does not resolve is kept and counted, not guessed |

`pipe_stage` is on every deal row (`DealRow.pipe_stage`) and on the opportunity document, is a filter and facet (`pipe`, multi-value, like `pop`), a slice on every analytics view (Dashboard, Analytics, Map, Pipeline, export filter text) and a badge in the deals list. It comes from the **raw** feasibilities, so it is right the moment the flat import finishes, before anything is enriched.

The auto-enrichment *run state* is a second, independent filter and facet, `enrich` (`pending | done | skipped | failed`; no state = the blank bucket) — same rules as `pipe`.

## 2. The file (as received, 2026-12-07)

One sheet, one row **per feasibility**: 3,673 rows, 2,668 opportunities (1,578 with no feasibility, 1,090 with at least one; 426 with several, up to 45). A file is the feasibility profile when the header row has a **`Feasibility Number`** cell (xlsx or csv; the check is case, space and punctuation insensitive). The duplicated `Created Date` header is read by position: the **first** is the feasibility's, the **second** the opportunity's. Dates are day first (`d/mm/yyyy`) or real dates. Columns used (`feasibility.COLS`):

| Column | Becomes |
|---|---|
| `Opportunity ID` | `opportunity_id` (the grouping key) |
| `Account Name: Account Name` | `customer` |
| `Opportunity Name`, `Description` | name; description (text path) |
| `Opportunity Owner: Full Name` | `owner` (seller; lower-cased like the old format) |
| `Telstra Global Technical Sales Contact: Full Name` | `solution_architect` |
| `Stage` | `crm_stage`; `Closed Lost` → status `lost`, `Closed Won` → `won`, else `open` (the settings' won / lost stage words) |
| `Probability (%)` | `crm_probability` (always a percentage: `70` → 0.7) |
| `Confidence Level` | `crm_commit_status` |
| `Close Date` | `close_quarter` |
| `Products` (`EPL`, `IPL`, `IRU`) | commercial construct of every solution: `IRU` → iru, others → lease |
| `Feasibility Number` | one `Feasibility`; blank ⇒ no feasibility on this row; a number seen twice is one |
| `A End POP`, `Z End POP (P2P only)` | node codes (our node ids) |
| `A End CLS / Backhaul / Diversity info`, `Z End …` | read for a landing-station code, backhaul ids and flags (§6); the text is kept |
| `Cable Path (TX platform only)` | the cable path (§4) |
| `Bandwidth Type` | bandwidth class (§5), kept per feasibility |
| `New ASV (converted)`, `New ASV (converted) Currency` | `Project.asv`, `asv_currency` (Annual Sales Value; CRM-owned; `USD` when only the amount is present) and `crm_fields` |
| `Order Type` | counts as new demand or not (§7); kept in `crm_fields` |
| `Key Deal`, `Product`, `Products`, the created dates | `crm_fields` (`Created Date` = the opportunity's, `Feasibility Created Date` = the earliest feasibility's) |
| optional `Segment`, `Vertical` / `Industry` | `segment`, `vertical`; blank ("not set") when the column is absent |
| optional **`Contract Term`** (also `Contract Term (months)`, `Term`) — *future* | `Project.contract_term_months`, stored and shown, **used in no calculation yet**. `12`, `24.0`, `36 months`, `1 year` → months; anything else → blank with a **warning** in the preview and the import batch. The raw cell is kept in `crm_fields`. A file without the column behaves exactly as before. |

`crm_fields` holds **only** the columns named above (not the whole row), so the text path never reads a person's or customer's name as a place. NDA is **not** marked by the CRM: imported opportunities are `nda=false`.

## 3. Import is flat; enrichment is a separate, long-running job (decision 2026-12-07)

The CRM data cannot be changed, but cleaning up solutions is long-running work, so the two are **separate steps**.

1. **Import (fast, flat).** `POST /import/apply` writes the opportunities exactly as the CRM states them — every column above, status, stage, probability, close quarter, ASV, order type, contract term and the **raw feasibilities** — creates **no solutions**, refreshes the Unmapped Node Codes list (§6), and marks each new or changed opportunity that needs reading `enrich_status = "pending"`. The real file (3,673 rows) applies in about a second. The result is the `CrmImportBatch` plus `queued_for_enrichment: n` and `skipped: {reason: n}`. Re-running the same file is idempotent: nothing changes, nothing is re-queued.
   - **Skipped** (`enrich_status = "skipped"`, `enrich_note` = the reason): `verified by an architect` (never touched), `closed lost`, and an order type that is not new demand (`not counted: renewal` …). Choice made (amended 2026-12-07: **won deals are read**, so the catch-up backlog is enriched too): a lost deal and a not-counted order are **imported, searchable and visible but not read** — reading them would cost route searches for demand that does not count. They can still be read on request (`scope: "ids"`).
   - **What re-queues a changed deal**: a changed feasibility (raw cells), name, description, status, or an order type / `Products` change. A change of probability, stage, ASV, close date or term only updates the CRM fields. A re-imported deal keeps its solutions until a run replaces them.
   - **The older CRM format** (no `Feasibility Number`) keeps its previous behaviour: it reads new and changed deals as it applies them (`auto_enriched` tally). Making it flat would change a dozen existing tests and the simulated-data loader, so it was left as it is (it also reads `ASV` / `Annual Sales Value` columns now).
2. **Auto-enrichment (a resumable background run).** Started from the Auto-enrichment page (`POST /enrichment/start`) it works through the pending opportunities **in priority order — ASV × urgency × (0.5 + probability), BR-31** — reading each one (structured path, or the text path), replacing its earlier *automatic* solutions with new ones and assigning `auto_high` / `auto_low` / `unenriched`. It works in **batches** (default 25), **commits after each batch**, and records outcomes. It can be **paused, resumed and cancelled**; a stop or crash loses nothing already committed (a pause or cancel stops after the deal in hand). A run left `running` in storage with no thread (the process restarted) shows as **`interrupted`** and **resumes** from where it stopped. One run at a time (`409`). A deal that raises is marked `failed` (`enrich_note`), listed in the run's capped `errors`, and the run goes on; `scope: "failed"` retries them.
3. **Review / enrichment queue.** What the run produced lands in the architect queue (Not started / Needs completing / Ready to verify), ordered by the same priority. A deal still `pending` shows the reason "Waiting for auto-enrichment".

Real-file timing and counts are in §10.

## 4. Reading a cable path (rule-based, no AI)

`feasibility.PathParser.parse(text)` returns a `ParsedPath`: a `shape` (`plain | sequence | alternates | node_level`), flags (`labelled`, `bare_slash`, `tagged`, `contingency`, `narrative`, `offnet`), one or more **options** (each a worker leg and optionally a protect leg), notes, and the names it could not read. A leg is a list of hops — a system with its segments, or a system alone — and the node codes of node-level notation.

**Names** are matched loosely: lower case, with spaces, hyphens, underscores and brackets ignored, through system ids and names, segment ids and names, and the alias rules (kind `system`). The text is split into a system (the longest system key that starts it) and a segment suffix, tried as `<SYS>-<suffix>` and `<SYS>-S<suffix>` against that system's segment ids (and names): `C2C S7`, `C2C (S7)`, `C2C-S7` and `c2c seg 7` are all `C2C-S7`; `EAC 2A1`, `C2C (3C` (an unbalanced bracket is tolerated), `RNAL EF`, `SX Next`, `AAE-1`. A suffix that names two segments in one go is split greedily into known segments (`RNAL EF` = E + F; `C2C 2AB` = 2A + 2B, the second inheriting the number); `F` for the segments `F1` and `F2` is a group. A system with **one** segment and no suffix = that segment; a system with several and no suffix = "the system" (a `must_include_systems` constraint). A name that is ambiguous (two systems share it) or unknown, or a suffix no segment has, is **unresolved** — never guessed.

**Shapes** (rules applied in this order):

1. **Contingency text** — `A if A is not available, please reserve B or any equivalent`: the first clause is circuit option 1, the contingency (`reserve | use | go with | route via | revert to | switch to …`) an **extra option** (alternative, shares even); `or any equivalent` is dropped.
2. **Numbered narrative** — `1. JPN (EQHS-JAAJ via JP17+JP13) BH 2. Subsea: EAC Seg L (JAAJ-JSOM) - EAC Seg (A+C) (JSOM-HKCK) … 3. SNG (…) BH`: the `Subsea:` part is read as wet segments with the landing stations from the `(A-B)` brackets; `BH` / `via X` are backhaul circuit ids, noted, not routed.
3. **Roles** — `Worker | Working | Primary | W:` = primary, `Protect | Protection | Protected path | P:` = protect (`Worker: … ; Protection: …`, `Working : … / Protected path : …`; a bare `Protected` after a worker label also counts). The protect leg makes the solution **protected**.
4. **Node-level notation** — nodes and links in order, where **`/` is just a separator, not a protection mark**: `SYDO/AU06-02/SXAL<SX(A+B+C+D)>MRBC/US41-05/1WMR` = node SYDO, a backhaul circuit, landing SXAL, the wet cable, landing MRBC, backhaul, node 1WMR. Detected before the bare slash, by `<…>` or `<< … >>` between codes, `--cable--`, backhaul circuit ids like `AU06-02`, or three or more `/` parts that are all node codes or backhaul. Each item is one of: a **node** (a known node id, else 4 upper-case letters / digits), a **backhaul** circuit (`SG39`, `AU06-02`, `JP BH`, `SG-BH`, `x-connect`: a country code and digits, or the word BH — noted, not routed), a **cable** (names a system → a wet hop, read like a plain name, `+` allowed) or, at the very ends of the path, a site label (`(TY2)`, `1Wilshire`). Anything else — a cable-looking name nothing matches, an unknown word in the middle — is **unresolved**. `W:` / `P:` also work around node-level paths.
5. **Bare slash** (no roles, not node-level) — `EAC 2A1 / C2C S7`, `Faster/PC-1 South`, `C2C/EAC`, `EAC(BC)/RNAL(CD)`: **alternate = protect path**; the first is primary, the second protect (a third is noted and not used).
6. **Tags on a cable** — `BBG(W) / I2I (P)`, `AAG+AJC (Worker)`, `UNITY (Worker) / FASTER + EAC L (Protection)`: a `(W)`, `(P)`, `(Worker)`, `(Protection)` tag sets that cable's role.
7. **`+` sequence** — hops one after another. **Inside brackets after a cable name `+` and `,` both list segments of that system**: `EAC(DF+K+L)` = D, F, K, L; `C2C (5+6)`; `AAG (1,2) + RNAL (DC,BA)`; `EAC Seg (D+F+K)`. **Without brackets** a `+` followed by a short segment-looking code (≤ 3 letters or digits, optionally with `S` or `Seg`) **continues the same system** (`C2C Seg 6+5+4`, `EAC AB+L`, `C2C 3C+S4`); a `+` followed by a cable name starts a new system (`C2C (5+6) + UNITY`).

**Comments** — trailing notes are kept as the feasibility's notes, not routing: `(keep)`, `(NO MODIFICATION)`, `(CTG will acquire it by themselves)`, `- existing & no change`, `proposed replacement to …`, `subject to …`.

**Off-net** — `Offnet`, `Off-net`, `Offnet Bearer`, `Offnet EPL (Juno via Shima CLS)`: a **leased** link on that cable. The system and segments are used as normal, the demand counts on that cable, and the option is labelled "Off-net · …" with a description saying so. Ownership tiers stay as they are in the network data (reference data is never changed); where the landing is not ours the existing assumed-local-loop logic applies in the route search.

Whatever cannot be resolved is kept as text on the feasibility with `resolved=false` and counted in the preview (`paths.unresolved`, `unresolved_names`), never guessed.

### Grouping feasibilities into solutions

One opportunity = all rows with the same `Opportunity ID`; its `Project.feasibilities` keeps every feasibility (number, created date, A / Z code, path text, A / Z info, bandwidth type) raw, so it can be re-read when a code is mapped later. At enrichment: distinct (A, Z) pairs → one **solution** each at the opportunity's bandwidth, PoP-level ends, `auto_high`, `rfs_quarter` = the close quarter; several different paths for the same pair → **circuit options** of that solution (alternatives, shares even; identical paths are one). A path with a protect leg (roles, tags, bare slash) makes the solution **protected** and its options carry a protect snapshot (an option whose protect leg cannot be read or routed is left out; the solution still counts at its ends). A feasibility whose codes do not resolve contributes no pair; when **no** feasibility of the opportunity resolves, the ends are read from the name and description (the text path), sized by the class — and the unresolved codes are on the Unmapped Node Codes list. An opportunity with feasibilities but no readable bandwidth gets no solution.

### Routes: chained, not searched

A circuit option's route snapshot is built by **chaining the resolved segments** between the resolved end nodes (they form a trail in the graph; ordered by connectivity, either direction, each segment once) — no search at all (`feasibility.chain_nodes`). Only when the segments leave a gap (a backhaul from the PoP to the landing station nobody named, a system-level hop, a landing-station code in an info cell) is the existing route finder called, with `must_include_segments`, `must_include_systems`, the info-cell landing stations as `must_include_nodes`, assumed loops on and a small `candidate_pool` (20); results are cached per (ends, segments), a search is **skipped when the ends and the named segments are not in one connected component** (it cannot succeed), and fallbacks are **capped per run** (800; reported in the run's `stats`: `chained`, `fallbacks`, `fallback_found`, `fallback_failed`, `fallback_skipped`, `fallback_unreachable`). Ends that are a Target Site or a city are never routed over. The text path (ends read from the name and description) uses the existing finder with `candidate_pool = 100` during a run.

## 4a. Cable paths typed into the description (no feasibility)

`feasibility.description_paths(text)` cuts node-level paths out of the CRM description: a line with `<…>` or `--…--` is a candidate; a leading label (`Path:`, `Route Path:`, `Trailpath:`, `Routing:`) or prose before the first `CODE<` is dropped; a `Worker:` line and a `Protect:` line are joined into one protected path; mail headers (`From: … <[email removed]>`) are ignored. `Importer.described(p)` turns each into a **synthetic feasibility** (`number = "description-N"`, ends = the path's first and last node) that goes through the same reader, chaining and grouping as a real one. It is **never stored on the deal** — the deal stays a "CRM opportunity" (no feasibility), and the solution's `auto_source` says *Cable path in the CRM description*. Needs a readable bandwidth and two mapped ends, otherwise the text path runs as before.

Also read now (in feasibilities and descriptions alike): an end written `KIX56 (via JOS1)` — a 5–6 character code of ours not yet in the node list is kept as an **unmapped code**, and `JOS1` is the landing station of that end; `KSGG via C2C 3C+4` — the cable text after an end is the link's segments; `MRBC protected backhaul JP17` — words after a code are not part of the path. Codes found in descriptions appear on **Unmapped Node Codes** and re-queue their deals when mapped (`Importer.codes_of`). On the real file 116 of the 1,578 deals with no feasibility carry a readable path.

## 5. Bandwidth

Per opportunity: the **most common readable `Bandwidth Type`** among its feasibilities, else the text reader (`wizard.read_units`) on name and description. `100 GIGE BASE-LAN` / `OTU4` → 100 G; `10GIGE BASE-LAN` / `10GIGE BASE-WAN` / `OTU2` / `OTU2e` / `STM64` → 10 G; `Fibre Pair` → dark fibre; `Other` or blank → the text reader (`100G Japan to US`, `2 x 10G`, `1T`); `2 x 10G` in the text multiplies a class that matches it. With no readable bandwidth the opportunity gets **no solution** (unenriched, not counted) and its feasibilities stay stored. For an `Upgrade and Renewal` order the solution is the readable increase only (§7).

## 6. Node codes and the Unmapped Node Codes list

A code (an A / Z POP cell, or a landing-station code in an info cell) is looked up in: **our node ids** → the **alias rules** (kind `endpoint`, pattern = the code) → the **resolutions** below. A confidential node is never resolved for an import (imported deals are not NDA). A code that is none of them is stored in `forecast_unmapped_codes` (`UnmappedCode`: code, status `open`, `uses` = feasibility cells carrying it, `opportunity_count`, the opportunity ids up to 200, first / last seen). The list is recomputed from every stored deal after each import, so counts stay exact and never double on a re-import; a code that has since become a node or an alias closes itself (`mapped`, action `auto`).

**Info cells** (`A End CLS / Backhaul / Diversity info`): a **bare code** = the landing station (CLS) at that end — used as the start / end of the wet route when it resolves to a node, else stored as an unmapped code like any other; `PoP<BH>CLS` (`SGGS<SG01>SGCN`) = backhaul from the PoP to that CLS (the CLS is the code, the backhaul id is noted); `Protected backhaul` and `Diverse from …` are flags on the feasibility (`protected_backhaul`, `diverse_from`).

The **Unmapped Node Codes** page lists them (open first, by uses) and each can be resolved with `POST /unmapped-codes/{code}/resolve`:

| Action | Effect |
|---|---|
| `target_site` | link to an existing Target Site (`target_site_id`), or create one from the code (`new_target_site`: name, city, country, lat, lng) — the opportunities then count at a place we are not present (unmet demand); never routed over |
| `map` | the code is a bad or alternate code for a node we have (`node_id`): an alias rule (kind `endpoint`, pattern = the code, a `pop` end point) is created, so the next import resolves it too; status `mapped` |
| `error` | the code is wrong: status `error`, no end point; the affected feasibilities stay `resolved=false` |
| `reopen` | undo any of the above (the alias rule goes; a Target Site this resolution created is tombstoned when nothing else uses it) |

Resolving **no longer re-reads synchronously**: it marks every opportunity that uses the code `pending` again (never one an architect has verified, nor a closed or not-counted one) and returns `{code, status, requeued: n}`; the next auto-enrichment run reads them. The resolution is audited.

## 7. Order type, ASV and priority

**Order type** — a per-opportunity "counts as new demand" decision from `Order Type`: `New`, `Upgrade` and `Parallel Change` count; `Renewal`, `Reconfiguration`, `Commercial Change`, `Relocation` and `Downgrade` are imported (pipe, history, conversion) but **not counted**; a compound counts if any part is new demand (`Parallel Change and Renewal`), and `Upgrade and Renewal` counts **only an increase if one is readable** (`10G to 100G` in the name or description → a 90 G solution), otherwise it is not counted; anything unrecognised counts (demand is never hidden). Mechanism: `Project.not_counted_reason` ("Not counted: renewal") with `in_forecast = false`, so every demand view, the queue and the pipeline leave it out while the deals list, search and facets still show it (`counts_demand: false`, `not_counted_reason` on the row). The preview reports `order_types {counted: {…}, not_counted: {…}}` by value.

**ASV** — `Project.asv` / `asv_currency`, CRM-owned: shown, sortable (`sort=asv`), searchable (`asv>=100000` in the smart-search box) and part of change detection. It prioritises enrichment: **queue priority = value × urgency × (0.5 + probability)** with `value` = ASV in thousands of currency units, at least 20, when the deal has an ASV, else the demand-based value as before (BR-31); queue items carry `asv`, `asv_currency`, the first reason reads "ASV 600k", and the queue sorts by `asv`. A run reads in the same order. The Pipeline view's totals and groups carry `asv` (open deals in the forecast; not for an NDA bucket).

## 8. Preview (`POST /import/validate`)

Adds, for the feasibility profile: `profile: "feasibility"`, `stages {pre_opportunity, opp_no_feasibility, opp_with_feasibility}` (incoming opportunities), `feasibilities {rows, with_path, with_both_pops, empty}`, `codes {distinct, mapped, unmapped: [{code, uses}]}`, `paths {plain, sequence, alternates, node_level, narrative, contingency, off_net, resolved, unresolved}`, `unresolved_names [{name, uses}]` (the 25 most used — the list to teach with alias rules), `bandwidth {readable, unknown}`, `status {open, won, lost}`, `order_types {counted, not_counted}`, `columns` (recognised columns, field → header), `unmapped` (columns nothing uses), `warnings` (contract term), `new_to_read` / `new_skipped`, and the usual `counts`, `new`, `changed`, `absent`, `reappeared`. Nothing is written.

## 9. API (all under `/api/forecast`, Forecasting and InfraDev NDA only)

Exact shapes: [`api.md`](api.md). In short: `POST /import/validate`, `POST /import/apply` (flat; `queued_for_enrichment`, `skipped`, `unmapped_codes`), `GET /unmapped-codes`, `POST /unmapped-codes/{code}/resolve`, `GET /enrichment/status`, `POST /enrichment/start`, `GET /enrichment/runs[/{id}]`, `POST /enrichment/runs/{id}/pause | resume | cancel`; `GET /deals` rows gain `pipe_stage`, `counts_demand`, `not_counted_reason`, `enrich_status`, `enrich_note`, `asv`, `asv_currency`, `contract_term_months`; the `pipe` and `enrich` filters and facets; analytics views take the same slice. The old per-deal and selected-deal `/auto-enrich` endpoints stay (an architect can enrich one deal now). There is no import job: the import only parses and writes.

## 10. As built: the real file

Imported on the repository's reference network (230 nodes, 322 segments, 35 systems — a sample network, **not** production; production data resolves more names and codes). The import applies in about a second; the 1,268 deals queued for reading are read by one run in a few minutes; what does not resolve is dominated by cable names the sample network does not have and segment numbering it does not use. Both are taught with alias rules and reference data, not code. Figures from that run are in [`changelog.md`](changelog.md) row 1.32.

## 11. Tests

`backend/tests/test_feasibility_import.py` — path grammar (every shape in §4, each as a golden case in `fixtures/feasibility_cases.json`, including the node-level `/`, `W:` / `P:`, `C2C S7`, `EAC 2A1`, `ADC`, `C2C (3C`, `SX Next`, unresolvable names), bandwidth classes, order types, contract term, info cells, chaining (no search when the segments chain; a capped finder only for gaps), grouping into solutions and options, protected and contingency options, stage classification, the flat import (no solutions, everything pending, idempotent), the unmapped-code store and each resolution (alias created, requeue, reopen), a run in ASV order that commits per batch and can pause, resume, cancel and resume after an interruption, the `pipe` / `enrich` filters and facets, ASV sort / filter / queue priority, status and date mapping, optional Segment / Vertical / term, xlsx with real dates and the duplicated header, and a Sales-only viewer getting 403.
