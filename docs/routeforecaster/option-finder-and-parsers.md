# Option Finder and parsers

How circuit options are found for a solution (the **Option Finder**), and the rule-based readers that turn words into structure: the **Solution Parser** and its rule engine (one engine, two homes), **TSABuddy** rebuilt on that engine, and the **Outage Parser**. Nothing here uses a language model or any AI service: that is a decision, not an omission (§2).

Status tags: **[Built]**, **[Changed in build]**, **[Designed]**. Rules are cited by id ([`business-rules.md`](business-rules.md)); algorithms ALG-06 (end-point resolution) and ALG-09 (the wizard's engine) in [`algorithms.md`](algorithms.md); spec sections resolve through [`section-map.md`](section-map.md). Related: [`cables-and-nda.md`](cables-and-nda.md) (the three cable kinds the tabs search), [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) (the CRM import, Enrichment Wizard and alias rules that use the same engine), [`ui-and-pages.md`](ui-and-pages.md) (where the panels sit), [`demand-views.md`](demand-views.md) (how options become demand), [`../platform/core-changes.md`](../platform/core-changes.md) (route-search changes the finder depends on).

---

## 1. Purpose

* **Option Finder.** A solution says where it starts and ends; the finder proposes the circuit options (routes, with a protect path for a protected solution) a person can add to it, in seconds, without ever asking them to pick a PoP.
* **Solution Parser.** A person types a solution in plain words ("Singapore to Tokyo 2 x 100G protected IRU Q3 2027 via Guam avoiding Hong Kong") and sees it built as they type.
* **Rule engine.** The one reader behind the Solution Parser, TSABuddy, the CRM import and the Enrichment Wizard.
* **TSABuddy.** The natural-language bar above RouteBuilder's route search, rebuilt without AI on the same engine.
* **Outage Parser.** A pasted or uploaded outage / planned-event table becomes proposed outage records, read by rule.

## 2. Rules

| Id | Rule (normative) |
|---|---|
| BR-53 | Adding circuit options never asks for a PoP. A PoP end is itself; a city (or Target Site) stands for all the nodes there. Results are merged, de-duplicated, ranked and added in one go. "Full select" hands the solution to RouteBuilder and brings the ticked routes back. |
| BR-60 | The Solution Parser reads typed text live, in the browser, with the rule engine; its technical routing constraints are stored on the solution (`routing`) and applied wherever options are generated. |
| BR-61 | TSABuddy uses the same engine, live as you type, with no LLM and no request. |
| BR-62 | A city with no PoP named always terminates at a cable landing station (CLS); a named cable picks its landing station; a country can be an end only when a cable is named. |
| BR-63 | Circuit options are alternatives that differ in their **wet segments**: routes over the same wet segments differ only in backhaul and are offered once. |
| BR-73 | The finder searches in stages, cheapest first (subsea only, then the primary PoP and backhaul, then deeper on request), for all tabs at once; a later stage only adds routes over new wet cores at the end of the list (§4.2). |
| BR-11 | Prospective Cables stay out of a search unless it includes them (the Prospective and InfraDev NDA tabs do). |
| BR-13 | A city end point is a valid, complete end point; no metro segment is added. |
| BR-52 | A percentage that is typed (option shares) is parsed by `parsePercent` and never guessed ([`ui-and-pages.md`](ui-and-pages.md)). |
| **AI-free** | The Outage Parser, the Solution Parser, TSABuddy and the Enrichment Wizard are rule-based **by decision**. A rebuild must not substitute a language model, and must not carry over the retired LLM route-query endpoint (§8). Pictures and PDFs are refused with a message, not read with AI. |
| **One engine, two homes** | The reading engine exists in Python (`wizard.py`) and TypeScript (`solutionText.ts`); the two must read the shared golden cases identically, and the vocabulary is generated from the Python one. |

---

## 3. Data

### 3.1 Option Finder structures (`frontend/src/components/forecast/finderSearch.ts`, `forecastUi.ts`) **[Built]**

| Structure | Fields | Meaning |
|---|---|---|
| `Candidate` | `primary` (Route), `protect` (Route or null), `pair` ("A → B" label) | One proposed option; for a protected solution the protect route is the matching diverse path |
| `EndStages` | `subsea`, `backhaul`, `deep` (lists of nodes) | The nodes an end point offers at each depth |
| `StagePlan` | `id` (`subsea` \| `backhaul` \| `deep`), `pairs` (`[from, to][]`) | The node pairs searched in one stage |
| `FinderTab` | `available` \| `prospective` \| `nda` | Where to look; `nda` only for InfraDev NDA viewers |
| `TabResult` | `list`, `error`, `stages` (how many planned stages have answered) | What one tab has found |
| `Run` | `key`, `events` (last 60 lines), `done`, `total`, `tab`, `stage` | Progress of the one background job |

Constants: `MAX_RESULTS = 8`; later stages may add up to 4 more (`MORE_RESULTS`), so a tab holds at most 12; `STAGE_LANDINGS = 4` landing stations per end in the subsea stage; `DEEP_PER_END = 4`; `METRO_KM = 150`; `PARALLEL = 2` requests in flight; `CANDIDATE_POOL = 400`; `SUBSEA_POOL = 1000`.

### 3.2 The route-search request (`POST /api/routes`, `RouteRequest`) **[Built]**

The finder sets: `start_node_id`, `end_node_id`; the solution's `routing` constraints (`must_include_nodes`, `must_avoid_nodes`, `must_include_segments`, `must_avoid_segments`, `must_include_systems`, `must_avoid_systems`, `must_include_countries`, `must_avoid_countries`, `max_wet_hops`, `max_terrestrial_hops`, `optimise_for`, `service_date`); `diversity` (`none` unless the solution is protected, then the chosen type); `candidate_pool`; `include_target_cables` (true on the Prospective and NDA tabs); `include_nda_cables` (NDA tab); `include_assumed_loops`; `subsea_only`. `candidate_pool` is 20–1000 (default 1000 on the server); `subsea_only` defaults to false. See [`cables-and-nda.md`](cables-and-nda.md) §4.2.

### 3.3 `RouteConstraints` (stored on a solution as `routing`) **[Built]**

`must_include_nodes`, `must_avoid_nodes`, `must_include_segments`, `must_avoid_segments`, `must_include_systems`, `must_avoid_systems`, `must_include_countries`, `must_avoid_countries` (lists of ids / ISO codes); `diversity` (`none`, `terrestrial_origin`, `terrestrial_destination`, `terrestrial_both`, `wet`, `full`, `full_nodes`, or null = "full if protected, none if not"); `max_wet_hops`, `max_terrestrial_hops` (≥ 1); `optimise_for` (`hops`, `distance`, `latency`, `ownership`, `capacity`); `service_date` (ISO date); `include_target_cables`. All empty means unconstrained. An edit from a form that does not carry `routing` leaves it unchanged.

### 3.4 The engine's vocabulary and gazetteer **[Built]**

Generated word lists (`backend/app/forecast/lexicon.py` → `frontend/src/utils/textLexicon.ts`): `STOPWORDS`, `ABBREVIATIONS` (SG/SIN → Singapore, HK/HKG → Hong Kong, TYO/NRT/HND → Tokyo, LA/LAX → Los Angeles, SYD, MEL, LON/LHR, DXB, GUM/GUAM → Hagåtña, …), `COUNTRY_PHRASES`, `COUNTRY_DISPLAY`, `INCLUDE_CUES`, `AVOID_CUES`, `NEGATORS`, `FILLERS`, `SCOPE_END`. Country names and aliases ("usa", "united states", "uk", "great britain") come from `backend/app/forecast/places.py`.

The **gazetteer** is built from the network and what people have taught it, then matched longest phrase first. Entry kinds, with the priority that wins when two entries have the same words (lower wins):

| Priority | Kind | Confidence it yields |
|---|---|---|
| 0 | Alias rule of kind `endpoint` (taught: "SG3" means this Target Site) | `alias` |
| 1 | Node id | `exact` |
| 2 | Target Site id, name, facility (unpromoted sites only) | `exact` |
| 3 | City (a node's city, when the node also has a country; a waypoint such as a branching unit with a city but no country is not a place) | `exact` |
| 4 | Node name | `exact` |
| 5 | City abbreviation (only when that city has nodes) | `exact` |
| – | Fuzzy city (below) | `fuzzy` |

Separate tables: cable **systems** (id and name; alias rules of kind `system` override), cable **segments** (id and name), **countries** (every phrase for the country), and `ignore` rules (alias kind `ignore`: "c/o" means nothing). A single-token phrase that is a stopword or a number is never indexed. Also kept: which nodes are `connected` (touch any segment), each node's `degree`, which systems land at each node, and a city's nodes ordered best first (landing stations, then connected, then highest degree, then id).

---

## 4. Behaviour

### Part A — The Option Finder

#### 4.1 Quick select and full select (BR-53) **[Built]**

**Quick select (the default).** *+ Add circuit option* opens the finder on the solution. The solution's two ends say where it starts and ends (§4.5). The finder searches pairings of nodes with RouteBuilder's own route search (a protected solution searches with diversity, so each result is a primary plus protect pair), merges the answers, drops duplicates and shows the best routes, **ranked by the weighted cost RouteBuilder sorts by (its default weighting), best first**. Each result row shows the segment codes end to end in a monospace chain (`SEG ⏐ SEG ⏐ SEG`, hover for the segment name), length in km and latency in ms, the node pair it came from (when more than one pair was searched), the protect path, and chips **PROSPECTIVE CABLE**, **INFRADEV NDA** and **ASSUMED LOOP**. Tick any number and *Add n options to the solution*, or *Add option* on one. *Search again* forgets everything and reruns; *Search deeper* adds stage 3; *Choose the PoPs myself* is one full search of one chosen node pair (the old way, kept behind a link).

**Full select.** For a long list or fine control, *Full select in RouteBuilder ↗* saves where you are (`rb.demandState`), writes the solution to `rb.addToSolution` (deal, solution, whether it is protected, the two end nodes, the way back) and opens RouteBuilder with the search form prefilled. A bar at the bottom counts the ticked routes; *Add n selected to solution* stores each as an option through `POST …/solutions/{id}/options` and returns to RouteForecaster with page, open deal and filters restored. A protected solution accepts only primary routes of a diverse search; the bar says so when nothing qualifies. Code: `frontend/src/components/AddToSolutionBar.tsx`, `utils/demandHandoff.ts`.

#### 4.2 Staged search and the route-search options **[Built]**

A city pair is a question about **subsea** cable, so the finder does not search every node at each end. It searches in stages, cheapest first, for all the tabs at once (**one background job**; switching tabs never starts, stops or restarts anything), and each later stage only **adds** routes over wet cores not yet offered, at the **end** of the list, so the list never reshuffles under the person's hands.

| Stage | Pairs searched | Route-search options |
|---|---|---|
| 1 **Subsea** | landing station to landing station: up to 4 per end (§4.5) | `subsea_only = true`, `include_assumed_loops = false`, `candidate_pool = 1000` |
| 2 **Backhaul** | adds the city's **primary PoP** at each end (primary, then secondary, then extension; connected, on-net, same city): pairs of (4 landings + PoP) per end not already searched | `include_assumed_loops = true`, `candidate_pool = 400` |
| 3 **Deeper** (on request, *Search deeper*) | up to 4 candidate nodes per end, pairs not already searched | as stage 2 |

A PoP end or a Target Site end has no landing station to start from: its stage 1 is empty, so its search is stage 2 directly (its first two candidate nodes). A stage with no new pair is dropped. "Choose the PoPs myself" is a single stage-2-style search of that pair. Each pair is searched once per stage and tab: the finder runs the tabs' jobs stage by stage, two requests at a time.

**`subsea_only`** (`RouteRequest.subsea_only`, `backend/app/api/routes.py`): the graph is built without any `terrestrial` segment (assumed loops included). Landing station to landing station, "which wet cores connect these two cities" is answered with no backhaul variants.

**`candidate_pool`** (`RouteRequest.candidate_pool`, 20–1000, default 1000; `pathfinder.find_routes`): how many shortest simple paths (Yen's enumeration, `networkx.shortest_simple_paths`) are enumerated before the constraints, diversity and ranking are applied.

**Why (measured).** Recorded by the POC author on the POC dataset during the build (2026-12-04): a full search of one node pair took about **2.2 s**; the default 1,000-path enumeration is **dominated by backhaul variants of the same wet core**, which the finder discards anyway because it keeps one route per distinct wet core. Searching with `candidate_pool = 400`, and subsea-only for the first stage, was **5–9× faster** for the same distinct wet-core options; the subsea stage is cheap enough (about a second per pair, per the comment in `finderSearch.ts`) to keep the full pool of 1,000 so a cable that is only a little longer is not missed. The repository holds these as comments and one coarse assertion (`test_subsea_only_routes_have_no_terrestrial_segment_and_are_faster`: subsea-only is not slower than 3× the full search); a rebuild **should** re-measure on its own network and tune the pool.

**Request volume.** For a city pair with 4 landing stations at each end, stage 1 is up to 16 pairs per tab; with three tabs, 48 requests at two in flight. Stage 2 adds up to 9 more pairs per tab (5 × 5 − 16).

#### 4.3 Tabs, merging by wet core and ranking (BR-63) **[Built]**

Tabs say where to look (`FinderTab`): **Available** (cables we hold rights on or can readily lease), **Prospective** (publicly known, no capacity or agreement of ours; an option on one is badged), **InfraDev NDA** (InfraDev NDA viewers only; an option on one makes the deal an NDA deal). All are searched in the one background job; each tab's request differs only in its cable flags (Available: neither; Prospective: `include_target_cables`; NDA: `include_target_cables` and `include_nda_cables`). A route is **kept for a tab** by `categoryOf`: any segment of a confidential system → NDA; else any segment with ownership `target` → Prospective; else Available. Ticks are kept as you move between tabs.

* **Core.** `coreOf(candidate)` = the set of wet segment ids of the primary and protect paths together (sorted, joined); an all-terrestrial route has no wet segments, so its whole path is its core.
* **Rank** (`rank`): sort by (number of assumed local loops on the route, ascending; then the primary route's `total_cost`, ascending); keep the first route of each distinct **core** and each distinct route (same node sequence for primary and protect); take the first 8.
* **Merge a later stage** (`mergeStage`): keep what is offered; append routes whose core and route are both new; cap at 12.
* **When few cores come back.** The batch finder (§4.7) asks again keeping off the wet segments already found; the interactive finder instead relies on the later stages.
* The finder says so under its results: "Each option runs over different wet segments. Routes that only change the terrestrial backhaul around the same wet route are shown once."
* **No route.** "No route found between these places [over Prospective cables] [with a diverse protect path] [that meets this solution's routing constraints — edit the solution to relax one]. Try another tab, or 'Full select'." A pairing with no route is normal; only a stage in which every pairing fails raises an error.

#### 4.4 Progress, the live log and the percentage tray **[Built]**

*Progress bar semantics* (`SearchShell.tsx` `SearchBar`). One bar spans every stage and tab: `total` is the sum of pairs over all planned jobs (stage × tab), `done` the pairs answered. The bar is **eased and monotone**: every 60 ms it moves towards `min(0.98, (done + eased) / total)` with `eased = 0.85 × (1 − e^(−ticks since the last answer / 45))`, and never goes backwards. The label reads "N% · done/total". It is a progressbar with `aria-valuenow`. While a tab has nothing yet the full **terminal** is shown (a note names the tab being searched first); once a tab has results, a slim bar says "Looking for more — <stage label>, <tab> cables. Anything new is added at the end of the list." and disappears when the job ends.

*Live log.* A small terminal prints real events (`$ rb-route search --tab … --pairs … --diversity … --subsea-only|--assume-loops`, `» [w1] A → B POST /api/routes`, `✓ … n paths · m wet cores · best x km · t ms`, `· … no route`, `rank …`, `done …`), one real line after every 7 lines of a **crawl** of the actual network (a breadth-first walk from the first start node, each segment "relaxed" with its system, kind and cumulative distance, or "pruned" for the tab: an InfraDev NDA cable on a non-NDA tab; a Prospective cable on the Available tab; up to 600 lines). The terminal is decoration over real progress (`aria-hidden`); the last 60 events are kept.

*Percentage tray.* Everything ticked, across tabs. Each option gets a percentage (the chance the customer picks it). Until the person types one, the tray shows an even split with whole numbers adding to 100 (`⌊100/n⌋`, remainder to the first ones) and the options are sent as **not overridden** (`share_overridden = false`), so the server splits evenly across **all** the solution's non-overridden options, existing ones included; once any percentage is typed (integer 0–100) all picked options are sent overridden (`share = pct/100`). Total over 100 shows "over 100%" and disables *Add*; under 100 shows "n% left for the solution's other options". Options are added **one at a time** (each answer is the whole updated deal) and the finder closes on success. The server rejects overridden shares that total more than `1 + 1e-9` (BR-06, ALG-03).

#### 4.5 Candidate nodes for an end point (ALG-06 as built) **[Changed in build]**

`candidateNodes` (TypeScript, `forecastUi.ts`) and its Python twin `wizard.candidate_nodes` (`wizard.py`, used by the batch finder). `connected` = nodes that touch at least one segment.

| End | Candidates, best first |
|---|---|
| PoP | itself |
| City | its own **connected** nodes, landing stations first, and **only the landing stations when it has any**; naming cable systems puts the landing stations on those systems first. A city with **no** landing station of its own (Tokyo's are outside Tokyo) uses the nearest connected landing stations in the same country, those on the named systems first, then the city's own connected nodes as a fallback; at most 8 |
| Target Site | promoted: its PoP. Otherwise: the TypeScript version puts the site's nearest on-net PoP first, then connected nodes in its country (landing stations first, nearest first), at most 8. **Spec drift:** the Python twin omits the "nearest on-net first" rule |

The stage lists (`endStages`, TypeScript only) refine a **city** end:

* **subsea**: the city's own connected landing stations (named systems first); if it has none, the connected landing stations of its country by distance from the city's centre (mean of its nodes' positions): if **at least two lie within 150 km** (`METRO_KM`; "Tokyo Bay") those, otherwise the nearest few; at most 4.
* **backhaul**: the subsea list plus the city's primary PoP when it is not already there.
* **deep**: `candidateNodes` (≤ 8; only the first 4 per end are searched).

**Spec drift:** the archived spec's `EndPoint.landing_node_id` ("the CLS chosen") does not exist in the model: the city end stays a city on the solution, and the landing station is chosen at route time.

#### 4.6 A city ends at a landing station; a named cable says which one (BR-62) **[Built]**

Both reading engines (Python `wizard.py`, TypeScript `solutionText.ts`, held together by the golden cases) and route search from a solution follow one rule:

* **A city with no PoP named always terminates at a CLS.** At route time its own connected landing stations come first and are the only ones offered when it has any; when it has none the nearest connected ones in the same country are used, with the city's own PoPs only as a fallback. TSABuddy and the Option Finder use the same rule; a route search tries the next landing-station pairing when the first has no route (the batch finder tries the first two starts × first two ends, up to three pairings).
* **Naming a cable system picks its landing station** (`Gazetteer.landing`): "Singapore to Los Angeles using BiFrost" ends at BiFrost's CLS in each city (TUAS and LAX1): the city end becomes that PoP, shown as a chip ("Singapore ends at TUAS (BiFrost landing station)"). Among a city's connected landing stations on the named systems the best is chosen (most named systems landing there, then highest degree, then id); when several exist the chip says so ("name one to choose"). If the named cable does not land in the city the end stays a city.
* **A country can be an end when a cable is named**: "Singapore to USA using BiFrost" ends at BiFrost's CLS in the United States. Without a named cable a country is not an end ("Japan is a country — pick a city or PoP for the end point (or say 'via / avoid Japan')").
* Solution names use the place ("Singapore–Los Angeles"), not the station's own name. The end's confidence is that of the place that was read (a country resolved this way is `exact`).

Worked example from the golden cases: `Singapore to USA using BiFrost` → A `TUAS · SMW3 (2) CLS, Singapore` (exact), Z `LAX1 · Los Angeles` (exact), `routing.must_include_systems = [BIFROST]`, name "Singapore–Los Angeles", level `auto_low` (size not stated).

#### 4.7 The batch route finder (CRM import, Enrichment Wizard, sample data) **[Built]**

`backend/app/forecast/auto_enrich.py` `RouteFinder` runs server-side for high-confidence automatic readings and the wizard. Per proposal (cached per end-point pair, protection, named systems, constraints): candidate nodes by the Python twin (§4.5); up to **3 options**; tries the named-systems hint first, then none; for each of at most three (start, end) pairings from the first two candidates each, runs `search_routes` with `include_assumed_loops = true`, the solution's constraints, diversity `rc.diversity` or `full` if protected, the default pool of 1,000; orders routes with fewer assumed loops first; keeps the best route of each distinct wet core (`wet_key`: the wet segment set of primary and protect together, or the whole path when all-terrestrial); if fewer than 3 cores, asks again up to twice with `must_avoid_segments` extended by the wet segments already chosen; labels an option by its systems in order ("A → B / protect C"). This is the "1–3 s per distinct end-point pair" cost of the import ([`deals-ingest-and-scale.md`](deals-ingest-and-scale.md)).

### Part B — The Solution Parser and the rule engine

#### 4.8 One engine, two homes **[Built]**

| Home | Used by | Code |
|---|---|---|
| Python | CRM import, Enrichment Wizard, auto-enrichment, `POST /forecast/solution-parse`, the export of routing constraints | `backend/app/forecast/wizard.py` (`Gazetteer`, `propose`, `propose_text`, `read_units`, `read_terms`, `candidate_nodes`) |
| TypeScript | Solution Parser and TSABuddy, on every keystroke, no request | `frontend/src/utils/solutionText.ts` (`Gazetteer`, `proposeText`, `parseSolutionLines`), `utils/textLexicon.ts` (generated) |

Held together by three artefacts:

1. **The generated lexicon.** `python -m app.forecast.lexicon > ../frontend/src/utils/textLexicon.ts` (run from `backend/`) writes the word lists. `test_the_browsers_vocabulary_is_generated_from_this_one` fails if the committed file is out of date.
2. **The golden cases.** `backend/tests/fixtures/solution_text_cases.json`: **41** phrases with their expected readings (each: `text`, optional `default_quarter`, `expect.proposals[]` holding `a`, `a_conf`, `z`, `z_conf`, `service_type`, `bandwidth_gbps`, `spectrum_fraction` (rounded to 4 places), `quantity`, `protected`, `commercial`, `rfs_quarter`, `target_price`, `systems_hint`, `routing` (empty values dropped), `unresolved`, `level`, `name`; and `unread`). The list of phrases lives in `backend/tests/test_forecast_text_engines.py` (`TEXTS`); the fixture must match it exactly.
3. **The two test commands.** `python tests/test_forecast_text_engines.py` regenerates the expected readings after a **deliberate** engine change; `pytest backend/tests/test_forecast_text_engines.py` checks the Python engine against them; `npm run test:parser` (in `frontend/`, `scripts/test-solution-text.mjs`) bundles `solutionText.ts` and `tsaBuddy.ts` with esbuild, builds the gazetteer from `backend/data/{nodes,systems,segments}.json`, and fails on any difference. The TypeScript engine also re-implements difflib's `SequenceMatcher.ratio()` (`ratio`) so fuzzy city matches agree.

The regular expressions are copied between the two files **character for character**; nothing generates them. A change to a pattern, cue list or rule is a change in both files and the golden cases.

Golden-case example: "Singapore to Tokyo 2 x 100G protected IRU Q3 2027 target $14,000" reads as A "Singapore (city)" exact, Z "Tokyo (city)" exact, lit, 100 Gbps × 2, protected, `iru`, `rfs_quarter 2027-Q3`, `target_price 14000.0`, `routing = {service_date: "2027-09-30"}`, level `auto_high`, name "Singapore–Tokyo Protected 100G".

#### 4.9 What the engine reads **[Built]**

*Reading order.* Fold case and accents; words split on non-alphanumerics; `;`, `·`, `|`, newline and a full stop followed by space end a "thought" (a scope boundary). Each line (split on newline or `;`) is read on its own. Technical phrases (diversity, hop limits, objective, "include prospective cables") are cut out first (replaced by a thought boundary) so their words ("terrestrial", "via prospective cables") are not mistaken for cable systems or via cues.

*Places.* Longest phrase first against the gazetteer (§3.4). If nothing matches and the word is not a stopword, a **fuzzy** pass tries two-word then one-word phrases: at least 5 letters, no digits or stopwords, best city by `SequenceMatcher` ratio **≥ 0.85**, yielding `fuzzy`. End points pair **in reading order** ((1st, 2nd), (3rd, 4th) …); the same corridor named twice, either way round, is one pair; a single place gives a half-read pair (Z missing). Several pairs lower the size confidence (`exact` → `guessed`).

*Technical constraints with cues.* A cue sets a scope that runs until a thought boundary, a scope-ending word (`to`, `from`, `but`, `then`, `for`, `with`, `x`) or an unknown non-filler word:

| Cue | Words |
|---|---|
| include | via, through, thru, over, using, use, include, including, incl, transit, transiting, routed, routing |
| avoid | avoid, avoiding, avoids, avoided, without, exclude, excluding, excl, bypass, bypassing, except, skip, skipping, never; "not via X" (a negator before an include cue); "no X" when X is a known thing ("no Russia") — "no protection" is not an avoid |

| What is named | With **no** cue | With a cue |
|---|---|---|
| Place (PoP / city / abbreviation) | an **end point** | a **constraint**: a PoP is itself; a **city** include = its best-connected landing station (any one will do), a city **avoid** = every connected node in it (or all nodes if none connected); a Target Site cannot be routed via or around ("is a Target Site — routes cannot go via one") |
| Cable system | a **soft preference** (`systems_hint`, "a preference, not a rule"): "Singapore to Tokyo 100G APG" and "… with APG" (`with` ends a scope) | a hard `must_include_systems` / `must_avoid_systems`: "over APG", "via BiFrost", "using BiFrost" are hard includes; "avoid SMW3" a hard avoid |
| Cable segment | always a constraint (include by default) | include or avoid |
| Country | not an end ("is a country") unless a cable is named (§4.6) | `must_include_countries` / `must_avoid_countries` |

A list shares its cue ("avoid China and Russia"). A thing both included and avoided is reported ("X is both included and avoided — nothing can satisfy that").

*Technical phrases* (`_technical`): **diversity**: "wet / submarine / subsea / undersea" + diverse / diversity / protected / protection / disjoint → `wet`; "node diverse / node disjoint / full node" → `full_nodes`; "terrestrial / backhaul / land / tail" + diverse / diversity / protected / protection, optionally "at origin / a-end / destination / z-end / both" → `terrestrial_origin`, `terrestrial_destination` or `terrestrial_both` (default both); asking for any diversity type implies `protected`. **Hop limits**: "max / maximum / up to / at most / no more than / limited to N wet|submarine|subsea|undersea|terrestrial|land|backhaul [hops|segments|legs|cables]" → `max_wet_hops` / `max_terrestrial_hops` (≥ 1). **Objective** (first matching, in this order): lowest / low / minimum / min latency, fastest, quickest → `latency`; shortest, least distance, minimum distance → `distance`; fewest hops|segments|cables|systems, least hops → `hops`; most / max / highest / largest [available] capacity → `capacity`; most / max on-net|owned, "on-net first|preferred" → `ownership`. **Prospective Cables**: "include / including / allow / allowing / with / using / via / plus target|prospective cables" → `include_target_cables`.

*Units* (`read_units`). First match wins: **spectrum** (`spectrum`, `oss`, `open|managed spectrum`, `ghz`): "N GHz" → fraction = `min(1, N / 4800)` (usable C-band GHz per fibre pair), else three-quarters (also 3/4, 75%) · half (1/2, 50%) · third (1/3) · quarter (1/4, 25%) · eighth (1/8, 12.5%) · full/whole spectrum (100%); none found → ¼, confidence `guessed`. **Dark fibre** (`dark fibre`, `fibre pair(s)`, `N FP`, `FP x N`, `df`): quantity from "N FP" / "FP x N". **Lit**: `[N x] <number> <t|tb|tbps|g|gb|gbps|gbe|ge|gig|m|mb|mbps> [x N]` → Gbps (`t` × 1000, `m` ÷ 1000); the leading or trailing count is the quantity. Confidence per field: `exact`, `guessed` (service type or size), `missing`.

*Terms* (`read_terms`): `protected` if any of protected, protection, diverse, diversity, 1+1, dual path, resilient, redundant, ring appears **after** removing "no protection / not protected / without protection / non-protected / unprotected"; `commercial` = `iru` if the word IRU, else `lease` for lease / leased / leasing / MRC / monthly / rental, else `unknown`; `term` = "N years|months" (text).

*RFS and price* (typed text only): a quarter (`2027-Q3`, `Q3 2027`, `Q3 FY27`, or a date) via `parse_quarter`; a typed RFS also sets `routing.service_date` to the quarter's last day ("2027-Q3" → 2027-09-30); with none, the deal's close quarter is used (confidence `guessed`). Price: a number after "target / price / budget / MRC / NRC [of|is|at|:|=]", a currency symbol (`$ £ €`) or a currency code (USD, AUD, SGD, EUR, GBP), with an optional `k` multiplier.

*Level.* `auto_high` iff both ends are `exact` or `alias` **and** service type and size are both `exact`; otherwise `auto_low` (`classify`). A typed solution's level is informational: *Create* makes it `verified` by the person.

*Result per line* (`ParsedSolution`): `name` ("A–Z [Protected] size"), `a_end` / `z_end` (`endpoint`, `label`, `confidence`, `matched`), `service_type`, `bandwidth_gbps`, `spectrum_fraction`, `quantity`, `protected`, `commercial` (`lease`, `iru` or `unknown`), `term`, `rfs_quarter`, `target_price`, `systems_hint`, `routing`, `routing_read` (chips: `polarity` include/avoid/info, `what`, `id`, `label`, `matched`), `unresolved` (messages), `confidence` (per field), `level`, `source_line`. At most **10** proposals are returned.

#### 4.10 The Solution Parser panel (BR-60) **[Built]**

Opened from a deal's *Solutions* area (✎ **Describe a solution in plain words**), **open by default** and kept open for further solutions; *or add a solution with the form instead* is a link beneath it. The panel is a textarea; one solution per line (or `;`); several lines become tabs. It reads in the browser on every keystroke using the gazetteer built from the network, Target Sites and the taught alias rules (`GET /forecast/alias-rules`, ignored if the user may not read them). The live card shows each thing read with how sure the reading was — **✓ read** (exact / alias), **≈ check** (fuzzy), **assumed** (guessed), **not stated** (optional field with nothing), **needed** (required and missing) — the routing constraints as removable chips (`＋ via`, `− avoid`, `◆ info`), the landing-station notes ("↳ Singapore ends at TUAS (…)"), unresolved messages as warnings, and what is missing. *Create solution and find circuits* is enabled once both ends and a size (for lit) are known; it creates the solution **verified by you** (`commercial` `unknown` becomes `lease`) and opens the Option Finder on it with the routing applied. *Edit details first* snapshots the reading into the full solution form. Four example chips fill the box when it is empty. `POST /forecast/solution-parse {text (≤ 2000 chars), default_quarter}` does the same on the server (used by tests and non-browser clients); nothing is saved.

**Stored and applied.** The constraints are stored as `routing` and applied wherever options are generated for the solution (Option Finder, Enrichment Wizard, auto-enrichment), shown as chips on the card, the form and the finder (each removable), and exported (Solutions tab, "Routing constraints"). The CRM import and Enrichment Wizard read the same constraints from line items, deal text and the path column.

### Part C — TSABuddy

#### 4.11 TSABuddy, rebuilt without AI (BR-61) **[Built]**

TSABuddy is the natural-language bar above the route search in RouteBuilder. `frontend/src/utils/tsaBuddy.ts` (`understand`, `toRouteRequest`) reads the text with the same engine (first proposal of `parseSolutionLines`), in the browser, on every keystroke, and **fills the route search form live**; Enter (or *Find routes*) runs the search and applies the sort.

| Reading | Result |
|---|---|
| Start / end | a PoP is itself; a city becomes its best-connected landing station (`cityLanding`, else the first connected node) with a note "X has N landing stations — using ID (name); name another to choose it"; a Target Site is not on the network ("name a PoP or city") |
| via / avoid | nodes, segments, systems, countries as in §4.9 |
| diversity | the reading's diversity, else `full` if "protected", else `none` |
| hop limits, include prospective cables | straight from the reading |
| optimise-for | the engine's objective, or a **search-only** one from "optimise / optimize / prioritise / focus on [for] [highest|lowest|best] hops, distance, latency, margin, capacity, ownership, outages"; "avoid / no / without outages", "healthy routes", "outage-free" → `outages` |
| result **sort** | "sort / order / rank [them|the] [results|routes] by [the] [highest|lowest] hops|distance|latency|margin|capacity|ownership|outages|availability"; "push outages down" / "outage routes last" → sort by outages; "most reliable" / "highest availability" → sort by availability |
| RFS | ignored (`service_date` is nulled: a route search has its own date field) |
| certainty | `high` when both ends are exact/alias and nothing is ambiguous; `medium` when complete but not sure; `low` when an end is missing |

It shows what it understands as you type ("Routes from Singapore (TUAS) to Tokyo (…) via Guam avoiding Hong Kong — wet diversity; at most 2 wet hops; optimise for latency") and, when incomplete, fills what it can. It is **always on**: the `VITE_ENABLE_NLP` flag and the LLM keys are retired. Words taught to the CRM wizard (alias rules) work here too. Tests: the TSABuddy block of `frontend/scripts/test-solution-text.mjs` (both ends become landing stations, sort by margin, optimise vs sort, avoid outages, constraints reach the request, protected means full diversity, half-typed requests, systems, a country with a named system ends at its landing station).

### Part D — The Outage Parser

#### 4.12 Outage Parser (rule-based) **[Built]**

A network engineer pastes (or uploads as CSV / XLSX) their current outage table, or a planned-events (maintenance) table. The tables are mostly structured but never identical: columns, order, headers and date formats vary. `backend/app/outage_reader/` reads them by rule and returns **proposed rows plus how the table was read**, so the screen can show the mapping and let the person correct it; a corrected mapping is sent back and the table is read again. It **never writes data**: saving is the separate destructive `PUT /api/outages?event_type=…`.

Pipeline: **text/file → grid** (`grid.py`) → **header row and column mapping** (`columns.py`) → **rows with dates, references and service impact** (`dates.py`, `rows.py`) → **segment match** (`segments.py`).

**Input** (`__init__.py`, `api/outage_parser.py`). `POST /api/outages/parse` multipart: `text`, `files[]` (CSV, TSV, TXT, MD, XLSX, XLSM; total ≤ 25 MB → 413), `event_type` (`outage` | `planned_event`), `mappings` (JSON `{"<table #>": {"header_row", "columns": {"<col #>": field | ""}, "day_first"}}`). Pictures (`.png .jpg .jpeg .gif .webp .bmp .heic`) are refused ("a picture cannot be read without AI — paste the table's text, or upload it as CSV / XLSX"); `.xls .xlsb .pdf .doc .docx` are refused with "save it as XLSX or CSV"; nothing readable → 422. Admin-only (a POST, behind the admin write guard).

**Grid** (`grid.py`): text is decoded `utf-8-sig`, then `cp1252`, then latin-1. The delimiter is detected from the first 60 lines, in this order: **tab** (≥ 60% of lines contain a tab) → **pipe / box-drawn bars** (rule lines skipped) → **comma**, **semicolon** (csv rules) → **runs of 2+ spaces** → otherwise **one fault per line**. A layout is accepted when the most common cell count is ≥ 2 and at least **60%** of lines agree. At most 2,000 rows. A workbook is read with openpyxl: visible sheets with at least two filled rows, dates as ISO text, merged cells repeated down their rows.

**Header row** (`find_header_row`). Among the first **15** rows, the first with the most recognised headers and at least **two**. A cell counts as a possible header only if it is non-empty, ≤ 40 characters, has **no digit** and ≤ 4 words, and scores ≥ 66 against the synonym table. *False-positive rules:* data rows (digits, long text) are never headers; a single recognised word is not enough; a header row repeated mid-table (a multi-page paste: ≥ 2 cells equal to the real header and at least half of the filled cells) is skipped as a body row.

**Column mapping** (`map_columns`) in three passes, each filling only what the one before left open:

1. **Header** — each header is normalised (lower case, `/` and `_` as spaces, stopwords `the of for a an` dropped) and scored against synonym phrases per field (`ref`, `cable`, `segment`, `fault_date`, `repair_start`, `etr`, `planned_start`, `planned_end`, `window`, `description`, `impact`, hundreds of phrases, e.g. "fault ref", "SNI / PN number", "ETR", "Est. Repair", "Expected restoration", "scheduled start"). Score: exact phrase **100**; phrase contained in the header `70 + 4 × phrase words − 2 × extra header words`; the bare words `start`/`end`/`from`/`to` score 55 base and so count only on an **exact** header match (outage: start → fault date, end → ETR; planned: start → planned start, end → planned end). A near-miss typo ("Refrence", "Descripton") matches by `difflib` ≥ 0.86 and scores 66. A field is given to the highest-scoring column (ties by position); `description` and `note` may take several columns. Outage tables never take `planned_*`; planned tables never take `repair_start`, `etr` or `impact`.
2. **Content** — a column with no usable header is profiled over up to 60 rows: share of dates, reference-shaped cells (`[A-Za-z0-9][A-Za-z0-9._/#-]{3,28}` with a digit, not a date), impact words (yes/no/SI/NSI/partial/impacting…), long text (≥ 40 chars), average length, share that name a known place or system. Then: a column where ≥ 50% of cells name a place and < 50% are dates is the **cable** (if two such columns and the first mostly names systems, first = cable, second = segment); a column with ≥ 60% references is the **ref**; ≥ 70% impact words is **impact** (outages); date columns (≥ 60% dates) left to right become fault date, repair start, ETR (outage) or planned start, planned end, date raised (planned); the column with the longest average text (≥ 25) becomes the description.
3. **Override** — the person's mapping wins; assigning a field to a column un-assigns it from any other column (except `description` and `note`).

Left-over columns that have a header keep their text as a note appended to the description ("Header: value").

**Dates** (`dates.py`). Formats read: ISO (`2025-10-12`), day-month-name (`12th Oct 2025`, `12-Oct-25`, `12 of October`), month-name-day (`Oct 12, 2025`), numeric (`12/10/2025`, `12.10.25`), Excel serials (5-digit numbers 40000–60000, i.e. 2009–2064), two dates in one cell ("12 Oct - 15 Oct 2025"); weekday words are stripped; two-digit years are 20xx below 70 else 19xx; a date with no year takes the year of a dated neighbour in the cell (a year earlier if that would put it after the dated one) or the table's most common year. "Not known yet" in any spelling (TBC, TBD, TBA, unknown, n/a, pending, ongoing, open, none, nil, dashes, "to be confirmed", "not yet known") is **TBC**, never a date. **Day-first certainty:** a numeric date is read day-first unless the column proves otherwise (one cell whose *first* number is above 12 proves day-first; one whose *second* is above 12 and first ≤ 12 proves month-first); a column with no proof follows the table; if nothing proves it the table is read day-first and reported **not certain**, with a warning ("dates like 12/10/2025 are read day first (12 October). Change the date order if that is wrong") and an override.

**Window vs start** (`rows._row`). The *start* of a repair or planned window is the start cell's first date, else the **window** cell's first date; the *end* is the end cell's last date (if it holds more than one) or its only date, else the window cell's last date (when it holds two), else the start cell's last date ("12 Oct - 15 Oct" in a single start cell). A start cell always beats a window cell. For outages, the ETR is the end date, or the text **"TBC"** when the end or window says to be confirmed, else null; a date is never invented. A cell with two fault dates keeps the first and notes "(also …)" in the description.

**Rows.** A row is kept when anchored by a real reference, a date, a window or a segment match; otherwise it is counted ("n rows had no reference, date or recognisable cable and were left out"). `fault_id` is the reference as written; a blank or placeholder ("TBD", "PN TBD", "pending", "n/a", "-", …; an optional PN / REF / CHANGE label ignored) gets a unique `TMP-<8 hex>` id (it is the table's primary key). A single-cell row in a cable/segment/unmapped column (or column 0) is a **group heading** applied as the cable to following rows that name none ("SEA-ME-WE 3"); a single filled description cell with no system in it is a **wrapped line** appended to the row above. **Service impact** comes only from explicit wording: from an impact column ≤ 40 chars, yes/y/true/SI/impacting/affecting/outage/down → `impacting`, no/n/false/NSI/none/nil/non-impacting → `non_impacting`; otherwise from the text in this order: non-impacting patterns (non-service-impacting, no customer impact, NSI, traffic unaffected …), then partial (partial impact, degraded, reduced capacity …), then full (service impacting, customers affected, traffic down, full outage, SI …); silence is `null`, which the review screen makes a person decide. Tables with no columns at all ("SNI3976365 C2C Segment 3C (Korea-Japan) raised 12th Oct 2025 …" one per line) are read line by line: reference = the first token shaped like one and not a date; dates = every date in order (outage: raised, repair start, ETR; planned: window start/end).

**Segment matching** (`segments.py` `SegmentMatcher.match(cable_text, segment_text)`). Scores every segment against the words; never invents one: the answer is an id in the catalogue or nothing. Evidence and points: segment id written out (≥ 5 compact chars) **+80**; the system named in the cable text **+35** (a *different* system named: **−35**; systems whose names are ordinary words — Echo, Unity, Topaz, Juno, Jupiter, Apricot, Faster, Proa, Tabua, Terrestrial, BiFrost — count only in a cable column); the segment code ("Segment 3C", "S3C", "2A1") **+45** (a bare code elsewhere +22); the endpoints: a node or the segment name's own end phrase **+30**, a city **+22**, a country **+9** (one mention does not name both ends: 4); all ends named **+10**, all at city level or better **+10 more**; each stray city/country **−5** (max −15). System aliases ("sea me we 3", "SCC North", "SX NEXT" …) and place synonyms (Pusan → Busan) are tables. Verdict: top score < 20 → **none**; **high** when top ≥ 55 and no rival within 8 points; else **low**, listing up to 4 rival candidates (rivals: score ≥ max(top − 20, 70% of top) and ≥ 20); a named cable that is not one of ours with no segment code makes it **low**.

**Output.** `{proposals[], existing_count, sources[{name, format, rows, header_row, day_first, day_first_certain, columns[{index, header, field, how, sample}], preview}], warnings[], fields}`; each proposal: `segment_id`, `fault_id`, `fault_date`, `repair_start`, `estimated_repair_date`, `planned_start`, `planned_end`, `description`, `event_type`, `service_impact`, `matched`, `confidence` (`high`/`low`/`none`), `candidates`, `raw_cable`, `raw_segment`, `match_reason`, `source_row`, `source`. UI: `OutageParserModal.tsx`, `OutageInputStage.tsx`, `OutageMappingPanel.tsx`, `OutageReviewRow.tsx`, `OutageReviewFooter.tsx` (mapping dropdowns, date-order switch, amber low-confidence rows).

---

## 5. API

| Method | Path | Notes |
|---|---|---|
| POST | `/api/routes` | the route search the finder, TSABuddy and the batch finder call; `candidate_pool`, `subsea_only`, `include_*` (§3.2). A read-style query: exempt from the admin token, rate limited |
| POST | `/api/forecast/solution-parse` | §4.10: `{text (1–2000 chars), default_quarter?}` → `{proposals[≤10], unread[]}`; needs a forecasting role; no write |
| GET/POST/DELETE | `/api/forecast/alias-rules[/{id}]` | taught wording (kinds `endpoint`, `system`, `ignore`); read by the Solution Parser if permitted |
| POST | `/api/forecast/opportunities/{id}/solutions/{sid}/options` (PUT/DELETE `…/options/{cid}`) | stores a chosen option: body `{label, search_label, route_snapshot, protect_route_snapshot?, share?, share_overridden}`; a protected solution needs a protect path; an option over an NDA cable needs InfraDev NDA |
| POST | `/api/forecast/wizard/{id}` and `…/apply` | proposals with route options; apply creates **verified** solutions ([`deals-ingest-and-scale.md`](deals-ingest-and-scale.md)) |
| POST | `/api/outages/parse` | §4.12 |
| PUT | `/api/outages?event_type=` | the destructive save of reviewed rows (not part of the parser) |
| POST | `/api/nlp/parse` | **retired — see §8** |

## 6. Code map

| Concern | Reference implementation |
|---|---|
| Finder UI and search | `frontend/src/components/forecast/OptionFinder.tsx`, `finderSearch.ts` (`request`, `searchPairs`, `stagePlans`, `describePlan`, `rank`, `coreOf`, `categoryOf`, `mergeStage`, `crawlLines`), `useFinderSearch.ts`, `SearchShell.tsx`, `FinderParts.tsx`, `forecastUi.ts` (`candidateNodes`, `endStages`), `SegmentChain.tsx` |
| Route search options | `backend/app/api/routes.py`, `backend/app/models.py` (`RouteRequest`), `backend/app/pathfinder.py` (`find_routes`), `backend/app/graph.py` |
| Batch finder | `backend/app/forecast/auto_enrich.py` (`RouteFinder`, `wet_key`, `distinct_cores`) |
| Rule engine | `backend/app/forecast/wizard.py`, `lexicon.py`, `places.py`; `frontend/src/utils/solutionText.ts`, `textLexicon.ts` |
| Solution Parser | `frontend/src/components/forecast/SolutionParser.tsx`, `RoutingChips.tsx`; endpoint in `backend/app/api/forecast_crm.py` (`solution_parse`) |
| TSABuddy | `frontend/src/utils/tsaBuddy.ts`; used by `NlpChat.tsx`, `SearchForm.tsx` |
| Hand-off to RouteBuilder | `frontend/src/utils/demandHandoff.ts`, `components/AddToSolutionBar.tsx`, `components/ReturnToDemand.tsx` |
| Outage Parser | `backend/app/outage_reader/` (`grid.py`, `columns.py`, `dates.py`, `rows.py`, `segments.py`, `__init__.py`), `backend/app/api/outage_parser.py` |

## 7. Tests

| Behaviour | Test |
|---|---|
| Both engines read every golden case; vocabulary is generated | `backend/tests/test_forecast_text_engines.py`; `npm run test:parser` (`frontend/scripts/test-solution-text.mjs`, 41 cases + TSABuddy checks) |
| Commercial and unit detail like the CRM import; places at every level with include/avoid; systems and segments hard with a cue, soft without; technical phrases; what cannot be used is reported, not guessed | `backend/tests/test_forecast_solution_parser.py` (`test_reads_the_commercial_and_unit_detail_like_the_crm_import`, `test_places_at_every_level_with_include_and_avoid_cues`, `test_systems_and_segments_are_hard_with_a_cue_and_soft_without`, `test_technical_phrases`, `test_what_cannot_be_used_is_reported_not_guessed`) |
| Routing stored and surviving edits; the CRM wizard reads the same detail; circuit generation honours constraints; the export carries them | `test_routing_is_stored_on_the_solution_and_survives_edits`, `test_the_crm_wizard_reads_the_same_technical_detail`, `test_circuit_generation_honours_the_constraints`, `test_the_export_carries_the_routing_constraints` |
| City / named cable / country ends (BR-62) | `test_a_named_cable_takes_each_end_to_its_landing_station`, `test_a_city_with_a_named_cable_becomes_that_cables_landing_station_there`, `test_a_country_is_still_not_an_end_without_a_cable_to_name_its_landing_station`, `test_a_city_with_no_pop_named_is_routed_from_a_landing_station` |
| Wet cores (BR-63) | `test_routes_over_the_same_wet_segments_are_one_option_whatever_the_backhaul`, `test_the_route_finder_offers_options_over_different_wet_segments` |
| `subsea_only` | `backend/tests/test_route_subsea_only.py` |
| Outage Parser | `backend/tests/test_outage_reader.py` (dates in many ways, TBC and numeric-order proof, service impact only from explicit wording, placeholder references, cable and segment text, places alone are a guess, pasted Excel with a title and merged cell, same table with different headers, no header, markdown table and a planned window, planned start/end and group headings, bare "When" column, start/end in outage mode, one fault per line, repeated header and footer, unmatched rows kept, mapping override and forced date order, nothing readable is an error, XLSX, endpoint) |
| The Finder itself | no automated frontend test: stage planning (`stagePlans`, `endStages`), `rank`, `mergeStage` and the progress bar are untested in the POC. A rebuild **should** add unit tests for them |

## 8. Rebuild notes

* **Port the engine as a specification, not as two programs.** Make one the home (the POC's is the Python one), generate the lexicon, and hold every other port to the golden cases. If the enterprise stack has no browser-side port, call the parse endpoint on every keystroke with a short debounce, but keep results identical.
* **No model.** Keep the reading engine, the gazetteer built from the network, and the cue words. Do **not** reuse `backend/app/api/nlp.py`, `backend/app/nlp/*` or `api.parseNlp` (`frontend/src/api/client.ts`): **Spec drift:** the archive says the old endpoint is unused, but the POC still mounts an LLM-backed `POST /api/nlp/parse` when `NLP_ENABLED=true` and lists it in the admin write guard's exempt paths. Remove it.
* **Re-measure the search budget.** `candidate_pool`, 4 landings per end, 2 requests in flight and the 12-result cap are tuned to the POC network. On the enterprise network, measure per-pair time with and without `subsea_only` and set the pool so the first answer arrives within a second or two.
* **Search stages are idempotent.** A stage may be abandoned; a later stage only appends. Keep the list append-only so it never reshuffles.
* **Cache** the batch finder per (end points, protection, named systems, constraints, include-target), and per import, not globally: network edits change the answers.
* **Outage Parser:** keep the three-pass mapping and show it to the person; never guess a segment, never invent a date; keep the save separate from the parse. Add per-sheet size limits for a large workbook.

## 9. Limitations

* The finder's stages, ranking and progress behaviour have no automated test (see §7).
* The Python `candidate_nodes` twin and the TypeScript `candidateNodes` differ for Target Sites (§4.5), and `endStages` has no Python twin.
* A country cannot be an end point without a named cable; a Target Site cannot be routed via or around.
* The engine knows only the abbreviations in `ABBREVIATIONS` and the node/city names in the network; teaching more is by alias rule or a code change.
* The Outage Parser needs text it can split into cells: a screenshot or PDF is refused. Two-digit-year and day/month ambiguity is reported, not resolved.
* `commercial: "unknown"` is a reading, not a stored value; storage is lease or IRU only ([`demand-views.md`](demand-views.md) §4.5).
