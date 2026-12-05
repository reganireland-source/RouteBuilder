# RouteForecaster algorithms (ALG-xx)

Each algorithm: **inputs → steps → edge cases → worked example → reference code → tests**. Ids are stable and never renumbered. The original spec defines ALG-01 … ALG-11 and, in §30, ALG-12; code comments cite ALG-01 … ALG-11.

Status **[Built]** unless marked. Where the spec and the code differed, the code's behaviour is documented and the difference is listed under *Spec drift* in each entry. Paths are relative to the repository root; tests are under `backend/tests/`.

Related: [`business-rules.md`](business-rules.md) · [`data-model.md`](data-model.md) · [`api.md`](api.md) · [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) · [`demand-views.md`](demand-views.md) · [`option-finder-and-parsers.md`](option-finder-and-parsers.md) · [`cables-and-nda.md`](cables-and-nda.md).

| ID | Name | Code | Where specified in more depth |
|---|---|---|---|
| ALG-01 | Weighted demand of a circuit option | `backend/app/forecast/logic.py` (`summary`, `effective_shares`, `opportunity_probability`) | here |
| ALG-02 | Services, demand lines and aggregation | `backend/app/forecast/demand.py` (`services`, `records`, `aggregate`) | [`demand-views.md`](demand-views.md) |
| ALG-03 | Option share defaults | `backend/app/forecast/logic.py` (`effective_shares`, `share_error`) | here |
| ALG-04 | Channel share constraint | `backend/app/forecast/logic.py` (`channel_errors`, `match_direct_solution`) | here |
| ALG-05 | Serviceability classification | `backend/app/forecast/demand.py` (`services`, `segment_extras`) | [`demand-views.md`](demand-views.md) |
| ALG-06 | City end-point resolution | `backend/app/forecast/wizard.py` (`candidate_nodes`); `frontend/src/components/forecast/forecastUi.ts` (`candidateNodes`) | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) |
| ALG-07 | Target Site code | `backend/app/forecast/logic.py` (`next_target_site_code`) | here |
| ALG-08 | Target Site duplicate check and nearest PoP | `backend/app/forecast/logic.py` (`duplicate_candidates`, `nearest_on_net`) | here |
| ALG-09 | Enrichment Wizard (rule-based, no AI) | `backend/app/forecast/wizard.py`, `auto_enrich.py` | [`option-finder-and-parsers.md`](option-finder-and-parsers.md), [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) |
| ALG-10 | Project migration | `backend/app/forecast/logic.py` (`normalise`, `parse_bandwidth_gbps`) | here |
| ALG-11 | NDA redaction (server side) | `backend/app/forecast/logic.py` (`redact`, `present`, `_opaque`) | [`../platform/security-and-nda.md`](../platform/security-and-nda.md) |
| ALG-12 | RouteWise and SegmentWise | `backend/app/forecast/demand.py` (`Record.split`, `Record.values`) | [`demand-views.md`](demand-views.md) |

Not given an ALG id by the spec, specified elsewhere: **locked vs fungible demand** (BR-70; `backend/app/forecast/demand.py` `cable_exposure`; [`cables-and-nda.md`](cables-and-nda.md)); **Option Finder staging** (BR-73; [`option-finder-and-parsers.md`](option-finder-and-parsers.md)); **queue priority** (BR-31, [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#architect-enrichment-work-queue)); **lead conversion** (BR-40, [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#lead-classification-market-intel-and-the-watchlist)).

---

## ALG-01 Weighted demand of a circuit option

**Inputs:** opportunity (probability override, CRM probability, status), solution (service type, bandwidth or spectrum fraction, quantity, probability, channel share), option share (ALG-03).

**Steps**
```
P_opp   = probability_override ?? crm_probability ?? 1.0                    (BR-04)
unit    = (lit Gbps, fibre pairs) of ONE circuit of the solution            (Solution.unit_demand)
            lit      → (bandwidth_gbps, 0)
            fibre    → (0, 1)
            spectrum → (0, spectrum_fraction)
factor  = quantity × P_opp × solution.probability × solution.channel_share
option  = unit × factor × option.share                                       (each in both units)
solution total = Σ options  — or unit × factor when the solution has no options yet
```
A solution has one unit, so one of the two figures is always 0 (BR-21).

**Edge cases**
- Only opportunities that count contribute: `in_forecast` (or `watchlist` when asked), status `open` (and `won` only when asked — BR-14), and solutions whose `enrichment` is `verified` or `auto_high` (BR-18). `logic.summary` itself computes all solutions; the filtering is in `demand.services`.
- A solution with no options still carries its demand (one *unrouted* service, BR-16 superseded).
- Option shares of a solution sum to ≤ 1, so the solution total is `unit × factor × Σshares`; with every option unset the shares sum to 1.
- A protected option's weighted demand is **the same figure on both paths** (BR-07); it is counted once in RouteWise (ALG-12).

**Worked example** (reuses the spec's UI example). Solution "2 × 100G", opportunity CRM probability 35%, solution probability 100%, channel share 100%, two options with even shares:
`factor = 2 × 0.35 × 1.0 × 1.0 = 0.7`; each option `100 × 0.7 × 0.5 = 35 G`; solution total `70 G`, shown as "2 × 100 G × 35% probability = 70 G". Phase-1 test: a 100G solution at 50% with three even options is `50 G` (`100 × 1 × 0.5 × 3 × ⅓`).

**Code:** `backend/app/forecast/logic.py` (`opportunity_probability`, `summary`); `backend/app/models.py` (`ForecastSolution.unit_demand`).
**Tests:** `test_forecast_phase1.py` (`test_option_shares_split_evenly_and_cannot_exceed_100`); `test_forecast_phase2_4.py` (`test_fibre_and_spectrum_demand_weighs_in_fibre_pairs`, `test_t3_1_segment_demand_reconciles_with_options`).

---

## ALG-02 Services, demand lines and aggregation

**Inputs:** all opportunities, the network (nodes, segments, systems, Target Sites, Free capacity), settings (bands), the window (from / to quarter), the what-if (`assume_sites`, `assume_cables`), flags (`include_won`, `include_watchlist`).

**Steps**
1. **Select** (`demand.services`): for each opportunity (after `normalise`, ALG-10) that counts (see ALG-01 edge cases), for each counted solution.
2. **Band**: `won` if the deal is won; `watchlist` if it is counted only because the watchlist was asked for; else by `P_opp × solution.probability` — `firm` ≥ `band_firm` (75%), `likely` ≥ `band_likely` (40%), else `speculative`.
3. **Timing**: `quarter = solution.rfs_quarter → quarter of need_by_date → close_quarter → current quarter` (BR-37).
4. **Ends**: resolve both ends (`resolve_end`): a PoP is `pop:<node>`; a Target Site is `site:<id>`, or `pop:<node>` once promoted (BR-12, BR-24); a city is `city:<name>|<cc>`.
5. **One *service* per circuit option** (a solution with no options is one unrouted service), carrying its weighted demand in both units, its primary path and — for a protected solution — its protect path (each a list of `(segment, system, ownership)`), the lowest design capacity along the primary path, the assumed local loops it uses, and its serviceability reason (ALG-05).
6. **Records** (`demand.records`): what one service contributes to one group:

| Grouping (`group_by`) | One service contributes |
|---|---|
| `segment` | its full demand on **every** segment of every path (a segment on both paths counts twice) |
| `system` | once per path per system crossed (three segments of one cable are one use of it) |
| `city_pair`, `country_pair` | once, under the sorted pair "A ↔ B" |
| `site` | once at each of its two ends (an identical key at both ends counts once) |
| `reason`, `customer`, `customer_segment`, `vertical`, `owner`, `architect` | once; the attribute groupings hide an NDA deal's attributes behind an "NDA deals" bucket for viewers without InfraDev NDA |

7. **Aggregate** (`demand.aggregate`): for each group, per metric and band, a **new-per-quarter** series; demand that started before the window is `carried_in`; the **cumulative** series is the running sum starting from `carried_in`; a record after the last quarter is ignored; `total` = Σ over bands of the last cumulative value. `deals` is the count of distinct opportunities.

**Edge cases:** the window defaults to the current quarter + `horizon_quarters` (8) and is capped at 60 quarters; a reversed window is swapped. Cumulative = running sum of new (verified by test). Demand whose path has no design capacity cannot convert and is reported as `unconv_*`. A won deal is a separate band and never in the capacity comparison (BR-14).

**Worked example.** One service, 100G, band `firm`, starting 2027-Q2, on segments S1, S2 (primary only). `group_by=segment`: S1 and S2 each get 100G new in 2027-Q2 and 100G cumulative from 2027-Q2 on. `group_by=city_pair`: one 100G line under "Hong Kong ↔ Singapore", RouteWise 100G (ALG-12 gives 200G SegmentWise).

**Spec drift:** the spec emitted a persisted `DemandLine` per segment; the POC builds services and records in memory on every read (cached against the identity of the loaded data and the settings, `backend/app/api/forecast_analytics.py` `_services_cached`). BR-16's "city-pair line with no segment" for unenriched deals is gone — an unenriched deal is not counted; a counted solution with no options is one unrouted service.

**Code:** `backend/app/forecast/demand.py` (`services`, `records`, `aggregate`, `band_of`, `window`, `q_index`, `current_quarter`, `Service`, `Record`).
**Tests:** `test_forecast_phase2_4.py` (`test_t3_1_segment_demand_reconciles_with_options`, `test_t3_2_cumulative_is_running_sum_of_new`, `test_t3_3_drilldown_matches_element_and_hides_nda`); `test_forecast_routewise.py`; `test_forecast_export.py` (`test_summary_tabs_reconcile_with_the_demand_views`, `test_demand_lines_add_up_to_the_forecast`).

---

## ALG-03 Option share defaults

**Inputs:** the options of one solution, each with `share_overridden` and `share`.

**Steps**
```
fixed     = options where share_overridden            (their stored share)
free      = the others
remainder = max(0, 1 − Σ fixed)
each free option gets remainder ÷ len(free)
reject the save when Σ fixed > 1 + 1e-9               (422 "cannot exceed 100%")
```
`share_overridden = false` means "keep re-splitting evenly as options are added or removed". The check is on the *overridden* shares only; the rest is derived.

**Edge cases:** all options overridden totalling < 100% leaves the remainder unassigned (the solution's demand is then < 100% of the unit — by design, "20 of 50 realistic" is expressed with the solution probability, spec Q3). All overridden totalling exactly 100% leaves free options 0. An empty solution has no shares.

**Worked example** (from the test): three options, none overridden → ⅓ each. Override one at 60% → the others become 20% / 20%. Then override a second at 50% → Σ = 110% → 422.

**Code:** `backend/app/forecast/logic.py` (`effective_shares`, `share_error`); enforced in `backend/app/api/forecast.py` (`_save`, `_option_payload`).
**Tests:** `test_forecast_phase1.py` (`test_option_shares_split_evenly_and_cannot_exceed_100`).

---

## ALG-04 Channel share constraint

**Inputs:** all solutions of the deals in a Linked Group; each indirect solution's `duplicates_solution` (`"<opportunity id>/<solution id>"`) and every solution's `channel_share`.

**Steps:** a *need* is a direct solution plus every solution whose `duplicates_solution` points at it. For each need, `Σ channel_share ≤ 1 + 1e-9`; otherwise the save is refused (422). `channel_share` multiplies weighted demand (ALG-01), so a linked RFP bid four ways counts once.
**Linking defaults:** exactly one direct deal; indirect solutions default to `channel_share = 0` and `duplicates_solution` = the direct solution with the same city pair (either direction) and service type, else the direct deal's only solution (`match_direct_solution`); the direct deal's solutions default to 1.0 — **100 / 0 / 0**. Dissolving a group resets every member to 100% standalone.

**Edge cases:** a solution may duplicate only a solution of a deal in the same group and never itself; an indirect solution with no `duplicates_solution` is its own need (its share cannot exceed 100% alone); NDA members need InfraDev NDA.

**Worked example:** a global RFP bid directly (1 solution), and by two partners (1 solution each, `duplicates_solution` = the direct one). 100 / 0 / 0 counts the need once; changing to 60 / 40 / 0 still counts it once (Σ = 100%); 60 / 60 / 0 → 422 "add up to 120% — at most 100%".

**Code:** `backend/app/forecast/logic.py` (`channel_errors`, `solution_key`, `match_direct_solution`); `backend/app/api/forecast_groups.py` (`set_shares`, `_apply_defaults`, `_reset`).
**Tests:** `test_forecast_phase2_4.py` (`test_t4_1_channel_shares_over_100_are_rejected`, `test_t4_2_linked_rfp_counts_once`, `test_linked_groups_need_forecasting`); `test_forecast_sample_data.py` (the sample RFP group).

---

## ALG-05 Serviceability classification

**Inputs:** a service (ALG-02), the what-if sets, per-segment Free capacity.

**Steps — per service (`reason`), first match wins**
1. Either end resolves to an **unpromoted Target Site** (and the site is not in `assume_sites`) → `no_presence`.
2. Any segment on any path has ownership `target` (a Prospective Cable) and neither the segment nor its system is in `assume_cables` → `not_on_system`.
3. No circuit option yet → `unrouted`.
4. Else → `serviceable`.

**Steps — per segment and quarter ("owned but full")**
```
cumulative eq_gbps of the segment, all bands except won and watchlist   (a unit-converted total)
free = Free capacity (Tbps) × 1000
excess[q] = max(0, total[q] − free)         0 if the segment has no capacity record or is a Prospective Cable
first_full = the first quarter with excess > 0
```
The excess is reported per segment (`excess_gbps`, `max_excess_gbps`, `first_full`) — it is **not** a per-line reason.

**What-if:** `assume_sites` treats those Target Sites as popped out; `assume_cables` (system or segment ids) treats those Prospective Cables as leased; the response also returns the baseline for comparison.

**Worked example:** a 120G cumulative demand on a segment with Free 0.1 T (100 G) → `excess_gbps = 20` from that quarter on; `first_full` is that quarter. A service from a Target Site over an owned segment is `no_presence` even if the segment is also full.

**Spec drift:** the spec listed "owned_but_full" as a fourth per-line reason with only the excess portion; the POC reports it separately per segment and adds the reason `unrouted`. `REASONS = serviceable, unrouted, no_presence, not_on_system`.

**Code:** `backend/app/forecast/demand.py` (`services`, `segment_extras`, `REASONS`); `backend/app/api/forecast_analytics.py` (`unmet_view`, `_unmet_rankings`).
**Tests:** `test_forecast_phase2_4.py` (`test_t3_4_unmet_reasons_and_what_if`, `test_owned_but_full_flags_excess_over_free`, `test_target_cable_demand_is_not_on_system`).

---

## ALG-06 City end-point resolution [Changed in build]

**Inputs:** an end point; the network's nodes, which nodes are *connected* (touch at least one segment), which cable systems land at each node, optional named systems (from the text or the solution's `routing`).

**Steps — candidate nodes for route search, best first (at most 8)**
1. **PoP**: the node itself.
2. **City** (BR-62): in-city nodes that are connected; if any are landing stations (CLS), offer **only** those (those on named systems first, most-overlapping first). If none is a CLS and the city has nodes: the nearest connected landing stations **in the same country** (named systems first), measured from the mean position of the city's nodes, then the city's own connected nodes as a fallback. No metro segment is added (BR-13).
3. **Target Site** (BR-10): promoted → its PoP; else nearby connected nodes in the site's country, landing stations first (the browser puts the site's nearest on-net PoP first — see drift).
The architect (or the finder) chooses among the candidates; a route search tries the next pairing when the first has no route. The finder's *staged* use of these candidates is BR-73.

**Edge cases:** a city with no nodes → no candidates; a city whose landing stations are elsewhere (Tokyo) uses the nearest in-country ones; naming a cable system ("using BiFrost") moves that cable's landing station first.

**Worked example:** *Singapore* has its own connected landing stations → only they are offered. *Tokyo* has none in the city → the nearest connected landing stations in Japan, then Tokyo's own PoPs as a fallback.

**Spec drift:** the spec's rule 1 ("nodes in that city on at least one cable — landing stations first") offered the city's non-CLS PoPs too; BR-62 now offers only landing stations when the city has any. The spec named only the TypeScript function; there is a **Python twin** (`wizard.candidate_nodes`) that differs for a Target Site end: it returns nearby connected nodes (landing stations first, by distance) without putting the nearest on-net PoP first.

**Code:** `backend/app/forecast/wizard.py` (`candidate_nodes`); `frontend/src/components/forecast/forecastUi.ts` (`candidateNodes`, `cityCandidates`, `endStages`, `nodeSystemsOf`).
**Tests:** `test_forecast_solution_parser.py` (`test_a_city_with_no_pop_named_is_routed_from_a_landing_station`, `test_a_named_cable_takes_each_end_to_its_landing_station`, `test_a_city_with_a_named_cable_becomes_that_cables_landing_station_there`). The TypeScript copy has no dedicated test.

---

## ALG-07 Target Site code

**Inputs:** country (ISO alpha-2), city, all Target Sites including tombstones.

**Steps:** `prefix = "TGT-" + upper(country) + "-" + first 3 letters of the city + "-"`, where the city is NFKD-folded and only ASCII letters are kept, upper-cased and padded with `X` to three; `code = prefix + (max numeric suffix among sites with that prefix + 1)` as at least three digits. **Codes are never reused**: deleted sites stay as tombstones and still count toward the maximum.

**Edge cases:** `Zürich`, CH → `TGT-CH-ZUR-001`; `Ho`, VN → `TGT-VN-HOX-001`; the 1000th site of a prefix has a four-digit suffix.

**Worked example (from the test):** first Singapore site `TGT-SG-SIN-001`; a second `-002`; delete `-002` (tombstone); the next is `-003`.

**Code:** `backend/app/forecast/logic.py` (`next_target_site_code`, `_ascii_upper`). **Tests:** `test_forecast_phase1.py` (`test_target_site_codes_duplicates_and_nearest_pop`).

---

## ALG-08 Target Site duplicate check and nearest PoP

**Inputs:** a candidate site (name, facility, city, lat/lng) and all non-deleted sites (excluding itself when editing).

**Steps:** for each existing site compute the great-circle distance (haversine, R = 6371 km). It is a likely duplicate when **distance ≤ 2.0 km**, **or** the two are in the same city (case-insensitive) and the name similarity ≥ **0.8**. Name similarity = `difflib.SequenceMatcher` ratio of the lower-cased, alphanumeric-tokenised, **token-sorted** names, taking the better of name-vs-name and facility-vs-facility. Results are sorted by distance, each with `{site, distance_km (2 dp), reason}`.
**Nearest on-net PoP:** the nearest node that is **not** off-net (its `on_net` is not `off_net` and its type is not `off_net`), `distance_km` to 1 dp. *Changed in build:* the spec required an explicit `on_net`; most PoPs leave it empty, which picked PoPs thousands of km away.

**Edge cases:** a site more than 2 km away with a similar name in a *different* city is not flagged; a same-name site in the same city 10 km away is.

**Worked example (from the test):** an existing "Equinix SG3" at (1.3294, 103.6927); a check for "SG3 Equinix" at (1.3301, 103.6930), about 0.1 km away, is returned as a duplicate ("0.1 km away").

**Code:** `backend/app/forecast/logic.py` (`duplicate_candidates`, `nearest_on_net`, `haversine_km`, `similar_names`); `backend/app/api/forecast.py` (`check_target_site`, `create_target_site`).
**Tests:** `test_forecast_phase1.py` (`test_target_site_codes_duplicates_and_nearest_pop`).

---

## ALG-09 Enrichment Wizard (rule-based, no AI)

A rule-based reader of an opportunity's free text that **proposes** solutions; nothing is saved without confirmation, and **no language model or external service may be used** (README convention). The same engine is the Solution Parser and (in the browser) TSABuddy: [`option-finder-and-parsers.md`](option-finder-and-parsers.md) (BR-60, BR-61). Behaviour in the CRM flow: [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#enrichment-levels-and-the-enrichment-wizard).

**Inputs:** the opportunity (CRM line items; or name + opportunity name + description + every raw CRM string column + notes); the gazetteer (nodes, Target Sites, systems, segments, alias rules, country names).

**Steps** (`wizard.py`)
1. **Normalise**: fold case and accents, split into word tokens.
2. **Alias rules first** (kinds `endpoint`, `system`, `ignore`): taught wording; the newest rule for the same tokens wins; confidence `alias`.
3. **Gazetteer match, longest phrase first**: node ids and names, Target Site ids / names / facilities, node cities (a node with a city but no country is not a place), common city / airport abbreviations (`SG`, `HKG`, `TYO`, `LAX`, `SYD` …); then a fuzzy pass (difflib ≥ 0.85, ≥ 5 letters) over city names. Priority on a tie: alias, PoP id, Target Site, city, PoP name, abbreviation. Cities outrank a node of the same name.
4. **Units**: lit (`2 x 100G`, `100GE x 4`, `1T`, `500M`), dark fibre (`dark fibre`, `2 FP`, `fibre pair`), spectrum (`quarter / half / third / three-quarter / eighth / full spectrum`, `1/2`, `N GHz` as a share of 4,800 GHz C-band; no fraction → ¼, *guessed*); protection words (`protected, diverse, 1+1, dual path, ring …`; `no protection / unprotected` negate); IRU / lease; term; RFS date; target price.
5. **Technical constraints** (via / avoid, diversity, hop limits, objective, Prospective Cables allowed) — stored on the proposal as `routing`.
6. **Pair end points in reading order** — (1st, 2nd), (3rd, 4th) …; the same corridor named twice (name and description), either way round, is proposed once; an unpaired end becomes a half-proposal. **Sources**: CRM line items first (one proposal per line, A/Z from the A-End / Z-End columns, else the first two places in the path column); else the free text.
7. **Landing**: a named cable system takes a city end to its landing station (BR-62).
8. **Route options** per proposal (`auto_enrich.RouteFinder`): route search with diversity if protected; up to three options that differ in their wet segments (BR-63); real backhaul before an assumed loop (BR-69); results cached per end-point pair.
9. **Confidence on every field** — `alias` / `exact` / `fuzzy` / `guessed` / `missing`.

**Level** (BR-19, `auto_enrich.classify`): `auto_high` iff both end points are `exact` or `alias` **and** service type and size are both `exact`; otherwise `auto_low`. Applying a proposal in the wizard creates **verified** solutions that replace the automatic ones (BR-20).

**Edge cases:** a deal with any verified solution is never touched; re-running replaces only that deal's earlier automatic solutions; a country is not an end unless a cable is named; quantity from "2 x" is `exact`, otherwise 1 (`guessed`); with several pairs in free text, a stated size is downgraded to `guessed`.

**Worked examples** (from the tests)
- "Singapore to Hong Kong 2 x 100G protected IRU" → one proposal: A = city Singapore, Z = city Hong Kong (both `exact`), lit 100 G × 2 (`exact`, `exact`), protected, IRU → `auto_high`; name "Singapore–Hong Kong Protected 100G".
- "Singapore to Hong Kong capacity" (no size) → ends `exact`, size `missing` → `auto_low` (not counted).
- Teach `LAX` as PoP `LAX2`: the next reading of "… LAX" has `z_end = {level: pop, node_id: LAX2}` with confidence `alias`.

**Spec drift:** spec §9 said alias kinds `site | system | bandwidth | term` and a bandwidth regex of `(\d+)\s*[xX×]\s*(\d+)\s*(G|GE|Gbps|T)`; §18.3 and the code have `endpoint | system | ignore` and the richer reading above. The engine now also reads routing constraints (§28.21) and pairs by reading order.

**Code:** `backend/app/forecast/wizard.py` (`Gazetteer`, `propose`, `propose_text`, `read_units`, `read_terms`, `read_price`, `_land_ends`, `candidate_nodes`); `backend/app/forecast/auto_enrich.py` (`classify`, `auto_enrich`, `RouteFinder`, `wet_key`, `distinct_cores`); `backend/app/api/forecast_crm.py` (`wizard_proposals`, `wizard_apply`, `solution_parse`).
**Tests:** `test_forecast_phase2_4.py` (`test_t2_3_wizard_proposes_end_points_units_and_learns_aliases`, `test_wizard_apply_creates_solutions_with_route_options`, `test_only_verified_and_high_confidence_demand_counts`); `test_forecast_solution_parser.py`; `test_forecast_text_engines.py`; `test_forecast_leads.py` (`test_gazetteer_skips_waypoint_nodes_with_a_city_but_no_country`); `fixtures/solution_text_cases.json`.

---

## ALG-10 Project migration

**Inputs:** an existing Project saved before forecasting (circuits with no `solution_id`).

**Steps** (`logic.normalise`, **idempotent, on read**): every circuit whose `solution_id` is missing or unknown gets a solution `sol-<circuit_id>` (created once) and its `solution_id` is set; the solution's name = circuit label, else search label, else "Circuit <id>"; end points = the **first and last node** of the route snapshot as PoP end points; `bandwidth_gbps` parsed from the legacy `bandwidth` text where possible (`10G`, `10 Gbps`, `1T`, `500M`, `GE`, `Gb`); `protected` = a protect route snapshot is present; the circuit becomes one option with the existing route snapshots untouched. The migration is **persisted the next time the project is saved**; until then the Projects API still returns the original document.

**Edge cases:** a circuit with no route nodes gets a solution with no end points (it cannot be verified); the project stays `in_forecast = false` ("Not yet in the forecast") until someone includes it; `source` is not changed.

**Worked example (from the test):** a legacy circuit `c1`, label "SG-HK 10G", bandwidth "10G" → solution `sol-c1`, `bandwidth_gbps = 10`, one option with the original route snapshot.

**Spec drift:** the spec said `source = crm` when `opportunity_id` is set; the code leaves `source` at its default `pre_opportunity`. There is no one-off migration job — it is lazy and per read.

**Code:** `backend/app/forecast/logic.py` (`normalise`, `parse_bandwidth_gbps`, `_snapshot_end_nodes`). **Tests:** `test_forecast_phase1.py` (`test_existing_project_circuits_become_solutions_without_loss`).

---

## ALG-11 NDA redaction (server side)

**Inputs:** an opportunity, the viewer's personas.

**Steps** (`logic.present`): not visible at all (a seller who does not own it, for a normal deal; anyone without Forecasting or InfraDev for an NDA deal) → `None` (a 404, so existence is not revealed). A normal deal, or an NDA deal and the viewer holds InfraDev NDA → the full document plus `summary`, `enrichment_status`, `routing_status`, `can_edit`, `redacted: false`. An NDA deal and the viewer lacks InfraDev NDA (Forecasting) → `redact`: drop the detail fields listed in [`data-model.md`](data-model.md#nda-redaction-what-a-viewer-without-infradev-nda-receives); replace ids with salted-hash opaque tokens (`nda-` + first 12 hex of SHA-256 of `salt:id`, salt = `FORECAST_REDACTION_SALT`, else `ADMIN_KEY`, else a built-in constant) — **stable per deployment**, so Forecasting can reopen the deal by its opaque id; solution names become "<A city> – <Z city>"; circuits are reduced to opaque id, solution, share and route snapshots; the per-option shares and weighted figures are kept under the opaque ids; `can_edit = false`. **Aggregates include NDA quantities unchanged** (BR-09); drill-downs show "NDA deal · <lines>"; attribute groupings put NDA deals in an "NDA deals" bucket.

The same redaction applies to the existing `GET /api/projects` (NDA projects left out) and every `/api/projects/{id}` write (404).

**Edge cases:** the id is looked up by real id **or** opaque id; a hidden NDA deal never matches a search word or a restricted filter; the audit log hides NDA deals' events from viewers without InfraDev NDA.

**Worked example:** a Sales user with no stake sees nothing; Forecasting sees `{"id": "nda-3fa9…", "name": "NDA deal", "redacted": true, "solutions": [{"name": "Singapore – Tokyo", …quantities…}]}`; InfraDev NDA sees the deal in full.

**Code:** `backend/app/forecast/logic.py` (`redact`, `present`, `can_view`, `can_edit`, `owns`, `_opaque`); `backend/app/api/projects.py` (`_nda_hidden`). Design: [`../platform/security-and-nda.md`](../platform/security-and-nda.md).
**Tests:** `test_forecast_phase1.py` (`test_nda_detail_never_reaches_anyone_without_infradev`, `test_only_infradev_can_flag_a_deal_nda`); `test_forecast_phase2_4.py` (`test_t3_3_drilldown_matches_element_and_hides_nda`); `test_forecast_search.py` (`test_nda_deals_are_quantities_only_and_unsearchable_without_infradev`).

---

## ALG-12 RouteWise and SegmentWise [Built]

**Inputs:** a service (weighted demand in Gbps and FP, its paths) and a *scope* (the segments that count for the group being built).

**Steps** (`Record.split`, `Record.values`)
```
RouteWise (gbps, fp, eq_gbps, eq_fp) = the service once, at the group's design capacity
SegmentWise, for each segment sid in the record's segments (repeats allowed):
    d   = design capacity of sid (segment's own, else its system's)
    kind = terrestrial if the segment is terrestrial or an assumed local loop, else wet
    sw_gbps    += gbps
    sw_fp      += fp
    sw_eq_gbps += gbps + fp × d × 1000      (fp contribution 0 if d is unknown)
    sw_eq_fp   += fp + gbps ÷ (d × 1000)    (gbps contribution 0 if d is unknown)
SegmentWise = wet + terrestrial
```
**Scope of a group's SegmentWise:** a *segment* row is that segment alone (RouteWise and SegmentWise are the same figure there, which is why the rows of a segment list add up to SegmentWise, never RouteWise); a *system* row is that system's segments on the service's paths (RouteWise is the circuits that use it once); *city pair, country pair, site, customer, vertical, seller, architect, reason* rows use the service's whole footprint (`all_segments`); a Prospective Cable shows what is needed *on that cable*; the PoP summary is RouteWise only.

**Edge cases:** a **protect path adds its own segments** to SegmentWise (BR-07) and never to RouteWise; a segment used by both paths counts twice; a service with **no route** has RouteWise and **no** SegmentWise and the totals report it as "not routed yet"; SegmentWise ≥ RouteWise for routed demand; each segment converts with **its own** design capacity.

**Worked example (spec §30 and the test):** a 100G circuit over two wet and two terrestrial hops → **RouteWise 100 G; SegmentWise 400 G = 200 G wet + 200 G terrestrial**. The same circuit protected, with the primary over one wet and one terrestrial segment and the protect path over another wet and terrestrial pair (the test): RouteWise 100 G, SegmentWise 400 G.

**Code:** `backend/app/forecast/demand.py` (`Record`, `service_record`, `all_segments`, `aggregate` → `segment_split`, `SEG_METRICS`, `SEG_KINDS`); `backend/app/api/forecast_analytics.py` (`demand_view` `basis`, `overall_split`, `unrouted`). BR-65.
**Tests:** `test_forecast_routewise.py` (all 11 tests, including `test_a_100g_circuit_over_2_wet_and_2_terrestrial_hops_is_100g_routewise_and_400g_segmentwise`).

---

## Other computations with a rule id (specified elsewhere)

| Computation | Rule | Where |
|---|---|---|
| Locked / fungible exposure per cable | BR-70 | [`cables-and-nda.md`](cables-and-nda.md); `demand.cable_exposure` |
| Option Finder stages and de-duplication by wet core | BR-63, BR-73 | [`option-finder-and-parsers.md`](option-finder-and-parsers.md) |
| Queue priority `demand × urgency × (0.5 + p)` | BR-31 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#architect-enrichment-work-queue) |
| Lead conversion, win rate, minimum sample 5 | BR-38, BR-40 | [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#lead-classification-market-intel-and-the-watchlist) |
| Price curve (one point per solution, sorted by price, running total vs Free) | BR-22 | [`demand-views.md`](demand-views.md) |
| Assumed local loops | BR-69 | [`cables-and-nda.md`](cables-and-nda.md); `local_loops.assumed_loops` |
