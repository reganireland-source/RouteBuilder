# RouteForecaster API

Every endpoint under `/api/forecast*`, grouped by the router file that serves it (`backend/app/api/forecast*.py`, all mounted under `/api` in `backend/app/main.py`). The list below was taken from the code, not from the original spec. JSON in and out unless stated.

Related: [`business-rules.md`](business-rules.md) (BR ids) · [`data-model.md`](data-model.md) (record shapes) · [`algorithms.md`](algorithms.md) · [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) (query language, import file) · [`demand-views.md`](demand-views.md) (what the demand endpoints mean).

Changes the forecaster made to the shared endpoints — `/api/routes` (`include_target_cables`, `include_nda_cables`, `include_assumed_loops`, `candidate_pool`, `subsea_only`), `/api/systems`, `/api/nodes`, `/api/segments`, `/api/capacity`, `/api/projects`, `/api/config` (`our_owners`) and the Cable Wizard (`/api/cable-wizard/*`) — are documented in [`../platform/core-changes.md`](../platform/core-changes.md) and [`../platform/cable-wizard.md`](../platform/cable-wizard.md).

## Conventions

**Identity and personas.** Every request carries an identity; `viewer_from_request` (`backend/app/forecast/access.py`) turns it into a user and a set of personas (`sales`, `forecasting`, `infradev_nda`).

| Mode | How the caller is identified | Personas |
|---|---|---|
| SSO (Okta / Entra) | the signed-in session; `email` / `preferred_username` / `upn` / `sub` | from the token's groups / roles matched against `FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`, plus the in-app role list; a signed-in user with none is Sales unless `FORECAST_DEFAULT_SALES=false` |
| Admin key (POC) | header `X-Admin-Token` (admin) and a self-declared, URL-encoded `X-Forecast-User` | the key holder holds all three; everyone else is Sales |
| Either | optional header `X-Forecast-View-As: sales,forecasting` | can only **remove** personas |

Writes under `/api/forecast/` are not behind the admin-only write gate (`backend/app/main.py`, `_persona_gated`); each handler applies the persona rules itself. SSO mode still requires a valid session.

In this document **"editor"** = may edit that deal: its owner or solution architect, Forecasting, or InfraDev NDA (for an NDA deal, InfraDev NDA only). **"identity"** = `require_identity`: a name is known (400 "Enter your name…" otherwise) and the caller holds at least one persona (403 otherwise). **"Forecasting"** = Forecasting **or** InfraDev NDA (`viewer.sees_all`) unless stated.

**Errors.** `400` name missing · `403` persona does not allow it · `404` not found **or not visible** (existence is never revealed, BR-09) · `409` conflict (in use, already loaded, already linked) · `413` import larger than 10 MB · `422` validation or a business rule (the human-readable message is in `detail`). A write that breaks a share rule (BR-06, BR-08) is a 422.

**Redaction.** Every response that names a deal is redacted on the server for viewers without InfraDev NDA (BR-09, ALG-11); a hidden NDA deal appears under an opaque `nda-…` id which the opportunity endpoints accept as `{id}` (read-only for non-InfraDev viewers).

**Writes return the whole updated opportunity** (with `summary`, `enrichment_status`, `routing_status`, `can_edit`) unless stated.

### Shared deal filters

Accepted by `GET /forecast/deals` and — the same names — by every analytics endpoint, the pipeline, lead analytics and the export, so a slice is exactly a list you can open (BR-29). List parameters repeat (`?owner=a&owner=b`) and match any-of, case-insensitively.

| Parameter | Meaning |
|---|---|
| `q` (≤ 300 chars) | query language: words (AND), `"phrases"`, `field:value`, `-exclude`, `prob>=50`, `gbps>=400`, `fp>=1`, `asv>=100000` (ASV; a deal with none, or an NDA deal the viewer cannot see, never matches) — see [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#search-and-filter-language) |
| `owner`, `architect`, `stage`, `commit`, `customer` | seller, architect, CRM stage, commit status, customer |
| `status`, `level`, `source` | `open/won/lost/absent/merged/retired`; `unenriched/auto_low/auto_high/verified`; `crm/pre_opportunity` |
| `segment`, `vertical`, `close` (quarter), `service` (`lit/fibre/spectrum`) | CRM segment / vertical, close quarter, service type of any solution |
| `prob_min`, `prob_max` (0–100) | the probability the forecast uses |
| `nda`, `linked`, `in_forecast`, `protected`, `watchlist`, `stale` | booleans |
| `lead_family`, `lead_type`, `evidence` | lead class |
| `on_segment`, `on_system` | deals with an option over any of these cable segments / systems (BR-51) |
| `place` | a city / country / node on an end point or a route |
| `city_pair`, `country_pair`, `subregion_pair` | "Perth ↔ Singapore" / "Australia ↔ Singapore" / "East Asia ↔ Oceania" (either way round; a city pair is a market pair) |
| `pop` | **Handoff PoP**: node ids a circuit terminates at (BR-72) |
| `pop_route` | **Handoff or transit PoP**: node ids on a circuit's primary or protect route, end or transit, branching units excluded (BR-72); restricted like `pop` |
| `pipe` | **Opportunity type** (BR-80): `pre_opportunity`, `opp_no_feasibility`, `opp_with_feasibility`; derived from the raw feasibilities; an open dimension (an NDA deal still matches) |
| `enrich` | **Auto-enrichment state** (BR-81): `pending`, `done`, `skipped`, `failed`; a deal never marked is the blank bucket (`facet_blank.enrich`); an open dimension |

Analytics endpoints (`/demand`, `/demand/drilldown`, `/unmet`, `/cable-exposure`, `/price-curve`, `/pipeline`, `/lead-analytics`, `/export/master`) add: `include_won` (bool), `service_type` and `commercial` (comma lists: `lit,fibre,spectrum`; `lease,iru`), `bands` (comma list of `firm,likely,speculative,won,watchlist`), `assume_sites`, `assume_cables` (comma lists, what-if), `include_watchlist`. Those endpoints require at least one persona, and a viewer without Forecasting gets **403** if the slice names `q`, `owner`, `architect`, `stage`, `commit` or `customer` (a seller must not read others' pipeline out of totals); aggregates otherwise cover every deal, NDA quantities included.

---

## 1. `backend/app/api/forecast.py` — opportunities, solutions, options, Target Sites, roles

### Identity

| Method | Path | Who | Response |
|---|---|---|---|
| GET | `/forecast/me` | anyone | `{user, display, roles[], mode: "sso"\|"admin_key", app_admin, needs_name}` |

### Opportunities

| Method | Path | Query / body | Response | Who / notable errors |
|---|---|---|---|---|
| GET | `/forecast/opportunities` | `scope=mine\|all` (default `mine`) | list of full (or redacted) opportunity documents, newest first; merged deals omitted; **not paged** (use `/forecast/deals` at scale) | any viewer; what each may see follows BR-09 |
| POST | `/forecast/opportunities` | `{name*, customer, close_quarter, crm_probability, notes, nda, account_manager, solution_architect, opportunity_id, segment, vertical, lead_type, evidence, evidence_source, heard_on, date_basis, decision_date, need_by_date, competitors[], in_forecast}` | `201` the new pre-opportunity (`PRE-<year>-<NNNN>`, `owner` = caller) | identity. `403` `nda: true` without InfraDev NDA; `422` unknown lead type / evidence / date basis / malformed date. `in_forecast` omitted = the class default (BR-36); `decision_date` sets `close_quarter` |
| GET | `/forecast/opportunities/{id}` | `{id}` real or opaque | one opportunity | `404` if not visible |
| PUT | `/forecast/opportunities/{id}` | any subset of `name, customer, close_quarter, crm_probability, probability_override, probability_override_reason, notes, nda, status (open\|won\|lost\|absent), in_forecast, account_manager, solution_architect, opportunity_id, owner, segment, vertical` + lead fields | the updated opportunity | editor. `422` a CRM-owned field on a CRM deal (BR-26); an override without a reason (BR-04); a share error. `403` changing `nda` without InfraDev NDA; `owner` without Forecasting. Audited fields: BR-15 |
| DELETE | `/forecast/opportunities/{id}` | | `204` | editor |
| POST | `/forecast/opportunities/{id}/close-out` | `{outcome: lost\|retired, reason, note?}` | the opportunity (`status` = outcome, `retired_reason`, `retired_on`, a line appended to notes) | editor. `422` not a pre-opportunity; already closed; reason not one of the list or `absorbed_into_crm` (BR-39) |
| POST | `/forecast/opportunities/{id}/reopen` | | the opportunity (`status` back to `open`) | editor. `422` unless a closed-out pre-opportunity |
| POST | `/forecast/opportunities/{id}/verify` | `{solution_ids[]}` (empty = all) | the opportunity | editor. `404` unknown solution; `422` an unverified lit solution has no bandwidth, or an end point is missing (BR-20) |

### Solutions

| Method | Path | Body | Response | Notes |
|---|---|---|---|---|
| POST | `/forecast/opportunities/{id}/solutions` | `{name*, a_end, z_end, service_type, bandwidth_gbps, spectrum_fraction, quantity, protected, commercial (lease\|iru; "unknown" read as lease), rfs_quarter, probability, routing, channel, channel_partner, channel_share, target_price, win_price, price_basis}` | `201` opportunity | editor. The new solution is **verified** by the caller (BR-20). `422` unknown PoP / Target Site; spectrum without a fraction |
| PUT | `/forecast/opportunities/{id}/solutions/{sid}` | same body | opportunity | merges over the stored solution (fields the form does not carry, e.g. `duplicates_solution`, survive; omitted `routing` is unchanged). `422` protected but an option has no protect path (BR-07). Audited: probability, channel share, protected, quantity, bandwidth, service type, spectrum fraction, prices, routing, commercial |
| DELETE | `/forecast/opportunities/{id}/solutions/{sid}` | | opportunity (`200`, not `204`) | removes the solution and its options |

### Circuit options

| Method | Path | Body | Response | Notes |
|---|---|---|---|---|
| POST | `/forecast/opportunities/{id}/solutions/{sid}/options` | `{label, search_label, route_snapshot*, protect_route_snapshot, share, share_overridden}` | `201` opportunity | editor. `422` protected solution without a protect path (BR-07); a path with no segments; `share_overridden` without a `share`; shares over 100% (BR-06). `403` the path uses an InfraDev NDA cable and the caller lacks InfraDev NDA; when it does, the deal becomes an NDA deal (BR-67) |
| PUT | `/forecast/opportunities/{id}/solutions/{sid}/options/{cid}` | same | opportunity | `404` unknown option |
| DELETE | `/forecast/opportunities/{id}/solutions/{sid}/options/{cid}` | | opportunity | |

### Target Sites

| Method | Path | Body | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/target-sites` | | list of sites (not deleted) each with `nearest_on_net` | any persona |
| POST | `/forecast/target-sites/check` | `{name*, facility, operator, city*, country* (2 letters), lat*, lng*, notes}` | `{duplicates[{site, distance_km, reason}], nearest_on_net}` (ALG-08) | any persona; writes nothing |
| POST | `/forecast/target-sites` | same | `201` the site (code generated, ALG-07) plus `duplicates` and `nearest_on_net` | identity |
| PUT | `/forecast/target-sites/{id}` | same | the site | creator or Forecasting (`403`); `404` |
| DELETE | `/forecast/target-sites/{id}` | | `204` (tombstone) | creator or Forecasting; `409` when it is an end point of any solution |

### In-app roles (fallback until identity groups exist)

| Method | Path | Body | Response | Who |
|---|---|---|---|---|
| GET | `/forecast/roles` | | list of `{user, roles[]}` | Forecasting or app admin |
| PUT | `/forecast/roles/{user}` | `{user, roles[] ⊂ sales,forecasting,infradev_nda}` | the record | Forecasting or app admin |
| DELETE | `/forecast/roles/{user}` | | `204` / `404` | Forecasting or app admin |

---

## 2. `backend/app/api/forecast_crm.py` — settings, CRM import, merge, wizard, alias rules

### Settings

| Method | Path | Body | Response | Who |
|---|---|---|---|---|
| GET | `/forecast/settings` | | `ForecastSettings` | any persona |
| PUT | `/forecast/settings` | full `ForecastSettings` (`band_firm`, `band_likely` < firm, `horizon_quarters`, `currency`, `stale_days`, `auto_enrich_routes`, `crm_columns`, `won_stages`, `lost_stages`) | the stored settings | **Forecasting persona or app admin** (InfraDev NDA alone is refused, `403`); `422` likely ≥ firm. Only bands, horizon, currency are audited |

### CRM import (BR-02, BR-03, BR-17, BR-19)

| Method | Path | Body | Response | Who / errors |
|---|---|---|---|---|
| POST | `/forecast/import/validate` | multipart `file` (CSV or XLSX, ≤ 10 MB) | **no writes.** `{filename, rows, opportunities, mapping{field → column}, unmapped[], errors[], counts{new, changed, unchanged, absent, reappeared, matches}, new[…, match?], changed[{crm_id, …, diffs[{field, before, after}]}], absent[], reappeared[]}` | Forecasting. `413`; `422` empty file, unreadable workbook, `.xls`, or no opportunity-id column |
| POST | `/forecast/import/apply` | multipart `file` + form field `merges` = JSON `{crm_id: pre-opportunity project id}` (`""` = do not merge) | the `CrmImportBatch` (`added`, `changed`, `absent`, `reappeared`, `merged`, `auto_enriched`, `errors`) | Forecasting + identity. Writes once for the whole snapshot (bulk upsert) |
| GET | `/forecast/import/history` | | last 50 batches, newest first | Forecasting |

**The feasibility profile** (a header row with `Feasibility Number`; [`feasibility-import.md`](feasibility-import.md)) uses the same two endpoints:

- `POST /forecast/import/validate` → the fields above plus `profile: "feasibility"`, `columns{field → header}`, `warnings[]`, `stages{pre_opportunity, opp_no_feasibility, opp_with_feasibility}`, `feasibilities{rows, with_path, with_both_pops, empty}`, `codes{distinct, mapped, unmapped[{code, uses}]}`, `paths{plain, sequence, alternates, node_level, narrative, contingency, off_net, resolved, unresolved}`, `unresolved_names[{name, uses}]` (25 most used), `bandwidth{readable, unknown}`, `status{open, won, lost}`, `order_types{counted{value → n}, not_counted{value → n}}`, `new_to_read`, `new_skipped`; `new[]` items add `asv`, `asv_currency`, `not_counted_reason`, `feasibilities`. No writes.
- `POST /forecast/import/apply` is **flat** (nothing is read; about a second for the real file) → the `CrmImportBatch` with `profile: "feasibility"`, `queued_for_enrichment: n`, `skipped: {reason → n}` (`closed lost`, `not counted: renewal`, `verified by an architect` …) and `unmapped_codes: {open, total}`. There is no import job to poll. The older format (`profile: "crm"`) still reads new and changed deals as it applies them.

File format and flow: [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#crm-import-file).

### Merge, wizard, automatic enrichment

| Method | Path | Body | Response | Who / errors |
|---|---|---|---|---|
| POST | `/forecast/opportunities/{id}/merge` | `{crm_opportunity}` (project id of the CRM deal) | the surviving CRM opportunity | editor of both. `422` source is not an unmerged pre-opportunity, or the target is not a CRM deal (BR-17) |
| POST | `/forecast/wizard/{id}` | query `with_routes=true` | `{proposals[…], inputs{crm_lines, has_crm_fields}}`; each proposal has `a_end`/`z_end` with `confidence`, service fields, `routing`, `level`, and `options[]` (route snapshots) when routes are requested | editor; writes nothing (ALG-09) |
| POST | `/forecast/wizard/{id}/apply` | `{proposals[{…SolutionIn, options[{label, search_label, route_snapshot, protect_route_snapshot}]}], replace_auto: true}` | the opportunity: confirmed proposals become **verified** solutions, earlier automatic ones are replaced, `in_forecast` set to true | editor. `422` a protected option without a protect path |
| POST | `/forecast/solution-parse` | `{text (1–2000), default_quarter?}` | `{proposals[] (max 10, each with level and source_line), unread[]}` — one line or `;` part per solution; **nothing saved** | any persona (BR-60) |
| POST | `/forecast/opportunities/{id}/auto-enrich` | | the opportunity | editor. `409` an architect has verified part of it |
| POST | `/forecast/auto-enrich` | `{ids[]}` (empty = every open deal) | tally `{auto_high, auto_low, unenriched, kept_verified}` | Forecasting + identity; skips non-open and (without InfraDev NDA) NDA deals |

### Alias rules

| Method | Path | Body | Response | Who |
|---|---|---|---|---|
| GET | `/forecast/alias-rules` | | all rules | any persona |
| POST | `/forecast/alias-rules` | `{pattern (≤ 120), kind: endpoint\|system\|ignore, endpoint?, system_id?}` | `201` the rule; an older rule with the same tokens is deleted (newest teaching wins) | identity + any persona. `422` the kind's target missing, or no letter or digit in the text |
| DELETE | `/forecast/alias-rules/{rid}` | | `204` | creator or Forecasting; `404` |

---

## 3. `backend/app/api/forecast_search.py` — the deal list

| Method | Path | Query | Response | Who |
|---|---|---|---|---|
| GET | `/forecast/deals` | the [shared deal filters](#shared-deal-filters) plus `scope=mine\|all` (default `all`), `sort` (`name, customer, owner, architect, stage, segment, vertical, probability, close, demand, level, asv, updated`; default `updated`), `dir=asc\|desc`, `offset`, `limit` (1–200, default 50), `facets` (default true) | `{total, offset, limit, items[slim rows], totals{deals, by_level, weighted_gbps, weighted_fp, counted_gbps, counted_fp}, facets{dim → [{value, count, label?}]}, facet_blank{dim → n}}`. A row has no circuits or route snapshots; it carries `solution_count`, `top_systems[]` (BR-74), `pipe_stage`, `counts_demand`, `not_counted_reason`, `enrich_status`, `enrich_note`, `asv`, `asv_currency`, `contract_term_months`, `watchlist`, `stale`, the lead class, and `crm_probability` / `probability_override` for edit-in-place (never for a hidden NDA deal) | any viewer: a seller sees own deals, Forecasting everything, NDA deals quantities-only (BR-29). Facet dimensions: `segment, vertical, owner, architect, stage, commit, status, level, source, quarter, service, lead_family, lead_type, evidence, customer, city_pair, country_pair, pop` |

---

## 4. `backend/app/api/forecast_analytics.py` — demand views, promotion, audit

Every demand figure is returned in both bases, **RouteWise** (`gbps, fp, eq_gbps, eq_fp, unconv_*`) and **SegmentWise** (`sw_gbps, sw_fp, sw_eq_gbps, sw_eq_fp`), BR-65. What the metrics and groupings mean: [`demand-views.md`](demand-views.md).

| Method | Path | Query | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/demand` | `group_by` ∈ `system, segment, city_pair, country_pair, subregion_pair, site, pop (Handoff Traffic), pop_route (Transiting plus Handoff traffic), reason, customer, customer_segment, vertical, owner, architect` (default `system`); `from`, `to` (quarters); `limit` (1–2000, default 50); `basis=route\|segment` (ranking); the analytics filters | `{group_by, quarters[], bands[], currency, band_thresholds, groups[{key, label, total, series{new, cumulative}, carried_in, segment_split{wet, terrestrial}, deals, …}], group_count, overall, overall_split, unrouted, basis, deals, coverage}` (segment groups also carry Free / Reserved / Total and `excess_gbps[]`; site, pop and pop_route groups `lat`/`lng`; system groups `design_t`) | any persona. `403` `customer`, `owner`, `architect` groupings without Forecasting; `422` bad quarter Each group also carries `parent`: for `city_pair` and `country_pair` the sub-region pair it sits under ("East Asia ↔ Oceania"), else empty. |
| GET | `/forecast/demand/pyramid` | `metric` (any demand metric: `eq_gbps`, `eq_fp`, `gbps`, `fp` = RouteWise; `sw_*` = SegmentWise), `from`, `to`; the usual filters | `{metric, quarters, total: {value, deals}, countries, cities, blocks}` — each a list of `{key, label, parent, value, deals}` (`blocks` also `kind`: `wet` \| `backhaul` \| `none`), largest first; the Demand Pyramid (BR-89). In RouteWise the screen asks twice: the chosen metric for the first three tiers and the matching `sw_*` metric for the `blocks`, which are always SegmentWise |
| GET | `/forecast/subregions` | — | `{subregions: [{name, region, lat, lng, nodes}]}` — the middle of each TeleGeography sub-region's nodes (Pacific-normalised longitudes), for drawing sub-region pairs on the map |
| GET | `/forecast/demand/segment-use` | `segment_id` (required; `segment` is the CRM customer-segment filter), `metric` (`eq_gbps` default, `eq_fp`, `gbps`, `fp`), `from`, `to`; the usual filters | `{segment {id, name, system, kind, start, end}, total, deals, classes {end_to_end, one_end, through}, levels {city_pair, country_pair, subregion_pair: [{label, value, deals, class, share}]}}` — how one segment is consumed (BR-93); 404 for an unknown segment |
| GET | `/forecast/demand/segment-affinity` | `segment_id` (omit for every pair), `wet_only` (default true), `min_share` (0.1), `limit` (40, up to 200), `sort` (`shared` default, or `tied`: with no `segment_id`, rank by shared demand or by how tightly tied the pair is, the Jaccard score); the usual filters | `{pairs: [{a, b, shared, share_a, share_b, jaccard, deals, relation, why[]}], count}` — segments consumed together and why (BR-94) |
| GET | `/forecast/demand/market-share` | `from_year` (required), `to_year` (default = `from_year`; at most 15 years); the usual filters | `{from_year, to_year, rows: [{key, label, sub1, sub2, region1, region2, market_start_gbps, market_end_gbps, market_growth_gbps, market_cagr, ours_new_gbps, deals, share}], totals {market_growth_gbps, ours_new_gbps, share, pairs}, ours_total_new_gbps, domestic_left_out_gbps, unassigned_countries}` — our share of the market's NEW GROWTH per sub-region pair (BR-92). Forecasting / InfraDev NDA only; 404 until the data is loaded |
| GET / POST / DELETE | `/forecast/market` | POST: multipart `file` (the TeleGeography Subregion-to-Subregion .xlsx, ≤ 10 MB) | status `{loaded, source, report, filename, uploaded_by, uploaded_at, years, rows, subregions, uncertain_countries, regions}`; POST replaces what is loaded; 422 with a reason for any other file. Forecasting / InfraDev NDA only |
| GET / POST / DELETE | `/forecast/prices` | POST: multipart `file` (the TeleGeography wavelength price .xlsx, ≤ 10 MB) | status `{enabled, visible, loaded, source, unit, filename, uploaded_by, uploaded_at, latest_quarter, quarters, country_pairs, prices, unmatched}`; anyone signed in gets only `{enabled, visible}` (is ASV shown to me), Forecasting / InfraDev NDA get the rest. POST replaces the latest table and the history; 422 with a reason for any other file. Upload and removal: Forecasting / InfraDev NDA only (BR-96) |
| POST | `/forecast/prices/target-prices` | query `replace` (default false) | counts `{filled, replaced, kept, no_price, nda_skipped, higher, around, lower, deals, currency}`. Sets target prices around the loaded price book (BR-99). Forecasting / InfraDev NDA; 409 until a price file is loaded. |
| GET | `/future-builds` | none | every build `{id, segment_id, build_capacity_t, reserved_capacity_t, timeframe, quarter, status (scheduled / due), sellable_t}`; builds on an NDA cable's segments are left out without InfraDev NDA. Public read, like capacity (BR-100). |
| POST / PUT / DELETE | `/future-builds`, `/future-builds/{id}` | `{segment_id, build_capacity_t, reserved_capacity_t, timeframe}` | add or replace (same segment and timeframe), change (moves it if the segment or timeframe changed), delete. Forecasting / InfraDev NDA; 404 for a segment that does not exist or an NDA segment without InfraDev NDA; 422 for a bad timeframe or reserved above the build. |
| POST | `/future-builds/import` | multipart `file` (CSV or XLSX, ≤ 10 MB): `Segment, Build Capacity, Amount Reserved, Timeframe` (headers matched loosely, Amount Reserved optional) | `{added, updated, skipped: [{line, reason}], skipped_count}`. Merges by segment and timeframe; rows not in the file are left alone. |
| GET / POST / DELETE | `/future-builds/sample` | none | `{loaded}` (POST replaces the last simulated set; DELETE also gives `removed`). The simulated builds, separate from the simulated demand; real builds are never touched. Load and remove: Forecasting / InfraDev NDA. |
| GET | `/forecast/demand/segment-supply` | `segment_id`, `from`, `to`; the usual filters | `{segment, quarters, now, has_capacity, demand: {firm, likely, speculative, total}, supply: [{quarter, free_gbps, build_gbps, reserved_build_gbps, supply_gbps}], runs_short_from, builds}` in Gbps (BR-100). The `segment` demand groups also carry `free_gbps_by_quarter` and `builds`; `/forecast/price-curve` supply follows its `quarter`. |
| GET | `/forecast/network-value` | `quarter` (capacity and pipeline up to its end; default the horizon end); the usual slice / band filters | Forecasting / InfraDev NDA. `{ready, quarter, pairs: [{pair, label, value_per_gbps, region_pair, market_cap_gbps, perfect, demand, pipeline_gbps, gap_gbps, gap_value}] (`perfect` and `demand` are `{gbps, protected_gbps, value, routes}`; `routes` holds up to 12 routes the allocation uses, biggest first: `{a_market, z_market, a_label, z_label, km, protect_km, gbps, value, systems, segments: [{id, name, system, kind}], protect_segments}`), segments: [{id, name, system, capacity_gbps, perfect: {used, stranded, shadow}, demand: {…}}], stranding: {perfect, demand: {max_value, min_stranded, cost_of_avoiding_stranding}}, routes_considered, options_considered, pipeline_unpriced_gbps, suspect_prices: [{pair, label, value_per_gbps, price_monthly, estimated, pipeline_gbps}] (prices far out of line, left out), pipeline_unpriced: [{pair, label, gbps, reason}] (the pipeline left out, biggest first, and why), notes, params}`; each pair also has `price_estimated` (region-pair average or older / scaled price), `price_monthly` (the circuit price behind it) and `routes_available`; `{ready: false, needs: "prices"}` until the TeleGeography price file is loaded. BR-101. |
| POST | `/nodes/fill-countries` | `apply` (default false: preview only) | Admin write. Finds nodes whose country is not a clean two-letter code and proposes one by rule (a country name or alias, a lower-case code, other nodes in the same city, a country named in the node's name or city); branching units are skipped. `{applied, fixes: [{id, name, city, current, proposed, how}], unresolved: [{id, name, city, current}]}`. A confidential node is only touched by a caller with InfraDev NDA. |
| POST | `/capacity/limit-free` | `system_id`, `max_t` (Tbps; 0.1 is 100G), `apply` (default false: preview only) | Admin write. Caps the Free capacity of every segment of one cable at `max_t`; Free already at or under it, Total and Reserved are not touched. `{applied, system_id, max_t, changes: [{segment_id, name, free_t, new_free_t}], unchanged}`. 404 for an unknown (or hidden NDA) cable. |
| POST | `/forecast/unmapped-codes/reload` | `{run?: true}` | `{checked, closed[], requeued, run, blocked}`: re-checks every open unmapped code against our nodes and alias rules; those that now resolve are closed as mapped, the opportunities that used them (only those) are re-queued, and with `run` a run over exactly them is started (`blocked` if one was already running, then they stay queued). Forecasting / InfraDev NDA, named user |
| GET | `/forecast/demand/projection` | `group_by` (default `reason`), `key` (one group; omit for everything in the slice), `metrics` (comma list, default `eq_gbps`), `from`, `to`; the usual filters | `{quarters, runs, slip, low, high, series: {metric: {new\|cumulative: {low, mean, median, high: [per quarter]}}}}` — the Monte Carlo **Projection** (BR-88); the runs are capped so one request stays near a second |
| GET | `/forecast/demand/drilldown` | `group_by`, `key`, `quarter` (required); `mode=cumulative\|new`; `metric` (default `eq_gbps`); `limit` (1–100, default 10); filters | `{group_by, key, label, quarter, mode, total, contributors[…], others{count, values}, deals}`; an NDA deal the viewer may not see shows as "NDA deal · quantities"; deals the viewer may not see at all roll into `others` | any persona. `422` unknown metric / quarter |
| GET | `/forecast/unmet` | `from`, `to`; filters incl. `assume_sites`, `assume_cables` | `{quarters, bands, by_reason{reason → {total, series, deals}}, target_sites[ranked], target_cables[ranked], full_segments[{segment_id, free_gbps, excess_gbps[], max_excess_gbps, first_full}], assumed, baseline_by_reason?}` | any persona (ALG-05) |
| GET | `/forecast/cable-exposure` | `from`, `to`; filters | `{quarters, cables[{id, name, type, state, label, mixed, rfs_status, rfs_quarter, deals, solutions, exposed, locked, locked_single, fungible, fungible_late, at_risk}], by_type, type_labels}` | any persona; a confidential cable is named only to InfraDev NDA, else "NDA cable N" (BR-68, BR-70) |
| GET | `/forecast/price-curve` | `group_by` (default `city_pair`), `key` (required), `quarter`, `unit=gbps\|fp\|lit\|fibre` (default `gbps`), `basis=monthly\|one_off`, `won` (default true); filters | `{group_by, key, label, unit, basis, currency, points[{price, quantity, band, label, lines, status, id, cumulative}] (highest price first), unpriced{count, eq_gbps}, nda_hidden, supply}`; an NDA deal's price is hidden from viewers without InfraDev NDA (BR-22) | any persona |
| POST | `/forecast/target-sites/{id}/promote` | `{node_id}` | the site with `promoted_to_node_id` | identity + **Forecasting or InfraDev NDA** (BR-12). `404`; `422` the PoP does not exist |
| POST | `/forecast/target-cables/promote` | `{system_id?, segment_ids[], ownership: offnet_resell (default) \| integrated_lit_lease \| iru \| consortium \| owned}` | `{promoted[segment ids], ownership}` — Prospective segments only | identity + **Forecasting persona** (InfraDev NDA alone is refused). `404` none matched |
| GET | `/forecast/audit` | `entity_id` (matches the id or `<id>/…`), `limit` (1–1000, default 100) | newest-first audit events; NDA deals' events hidden without InfraDev NDA | Forecasting |

---

## 5. `backend/app/api/forecast_queue.py` — architect work queue

| Method | Path | Query / body | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/queue` | `architect=me\|<name>\|unassigned` (default `me`), `state=all\|not_started\|needs_completing\|ready`, `sort=priority\|close\|demand\|state\|asv`, `offset`, `limit` (1–200, default 50) | `{architect, unassigned, total, offset, limit, items[row + state, state_label, next_action, reasons[] (first: "ASV 600k" when the deal has an ASV; "Waiting for auto-enrichment" while pending), priority, ready, architect; the row carries asv, asv_currency], counts{not_started, needs_completing, ready}, progress{verified, open_deals, verified_last_7_days, share}, pending{gbps, fp}, ready_ids[≤ 200]}` | own queue, or Forecasting for anyone's and the unassigned bucket (`403` otherwise; `400` for `me` with no name) — BR-30, BR-31 |
| GET | `/forecast/queue/architects` | | `{architects[{architect, open_deals, verified, not_started, needs_completing, ready, waiting, pending_gbps, pending_fp, earliest_close, verified_last_7_days, urgent, share}], totals}`, the unassigned row last | Forecasting (`403` otherwise) |
| POST | `/forecast/queue/verify` | `{ids[1–200]}` | `{verified[ids], skipped[{id, reason}]}` — verifies only what can be confirmed as it stands (BR-32) | identity; per deal, the caller must be able to edit it |

## 6. `backend/app/api/forecast_pipeline.py` — enrichment pipeline

| Method | Path | Query | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/pipeline` | `group_by=segment\|vertical\|close\|stage\|source\|owner\|architect` (default `segment`), `weeks` (4–52, default 12), the shared filters | `{group_by, totals{deals, by_level, verified_share, not_complete, asv, waiting_gbps/fp, counted_gbps/fp, urgent_incomplete}, groups[{key, label, value, deals, by_level, verified_share, not_complete, waiting_*, urgent_incomplete, earliest_close}], weekly[{week, verified}], top_incomplete[10], as_of}`; `value` is the filter value for click-through (`null` for blank / NDA buckets) | any persona; `403` `owner` / `architect` breakdown or people slicing without Forecasting (BR-33) |

## 7. `backend/app/api/forecast_groups.py` — Linked Groups (BR-08)

All endpoints: **Forecasting or InfraDev NDA** (`403` otherwise); a group containing an NDA deal needs InfraDev NDA to change (`403`).

| Method | Path | Body | Response | Errors |
|---|---|---|---|---|
| GET | `/forecast/linked-groups` | | groups with member solutions, `errors[]`, `weighted_gbps`; NDA members redacted (name "NDA deal"; group renamed "Linked NDA deals") | |
| POST | `/forecast/linked-groups` | `{name*, notes, members[≥ 2 of {opportunity_id, role, partner}]}` | `201` the group; defaults applied (direct 100%, indirect 0%, `duplicates_solution` matched) | `422` not exactly one direct; a deal twice; unknown deal. `409` a deal already in another group |
| PUT | `/forecast/linked-groups/{gid}` | same | the group; dropped members are reset; new members get defaults, existing keep their shares | as above; `404` |
| PUT | `/forecast/linked-groups/{gid}/shares` | `{items[1+ of {opportunity_id, solution_id, channel_share, duplicates_solution}]}` | the group | `422` a need over 100% (ALG-04), a solution duplicating itself or a solution outside the group; `404` |
| DELETE | `/forecast/linked-groups/{gid}` | | `204`; every member reset to standalone 100% | `404` |

## 8. `backend/app/api/forecast_leads.py` — lead classes, lead analytics, market intel

| Method | Path | Query / body | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/lead-classes` | | the catalogue (`families[{types[…]}]`, `evidence`, `date_basis`, `retire_reasons`, `intel_impact`) plus `stats{types, families, min_sample}` and `stale_days` | any identity; no role check |
| GET | `/forecast/lead-analytics` | the analytics filters | `{open_signals, unclassified, stale_days, families[], types[], evidence[], date_basis[], untrusted_dates, watchlist{deals, gbps, fp, by_family}, stale{deals, items[10]}, conversion{types, families, min_sample}}` | any persona (BR-34 … BR-41) |
| GET | `/forecast/intel` | `q`, `family[]`, `type[]`, `impact[]`, `status[]`, `competitor`, `customer`, `offset`, `limit` (1–200) | `{total, offset, limit, families{family → n}, items[{…, can_edit}]}` | any; NDA intel only to InfraDev NDA |
| GET | `/forecast/intel/related` | `customer`, `cities`, `sites`, `systems` (comma lists), `limit` (1–30, default 8) | open intel ranked by number of matches, then evidence, then recency, each with `why[]` | any (BR-42) |
| POST | `/forecast/intel` | `{title*, type*, summary, evidence, evidence_source, heard_on, effective_date, date_basis, impact, competitors[], customers[], places[], system_ids[], status, nda}` | `201` the record (`INT-<year>-<NNNN>`) | identity. `422` not an intel type, bad evidence / impact / date basis / date, or the type's required fields missing (customer, competitors, place / route / system). `403` `nda: true` without InfraDev NDA |
| PUT | `/forecast/intel/{id}` | same | the record | creator or Forecasting; `404` not visible; `403` |
| DELETE | `/forecast/intel/{id}` | | `204` | creator or Forecasting |
| POST | `/forecast/intel/{id}/spawn` | `{name*, lead_type* (a demand type), customer, decision_date, date_basis, crm_probability, notes}` | `201` the new pre-opportunity (inherits evidence and source, `source_intel_id`); the intel becomes `actioned` | identity. `422` not a demand lead type |

## 9. `backend/app/api/forecast_export.py` — Master Export (BR-58)

| Method | Path | Query | Response | Who |
|---|---|---|---|---|
| GET | `/forecast/export/master` | `format=xlsx\|csv` (default `xlsx`), `from`, `to`, the analytics filters (`include_won`, `include_watchlist`, `bands` …) | the file: an XLSX workbook, or a zip with one CSV per tab. Headers `Content-Disposition` (`RouteForecaster-Master-Export-<date>.xlsx\|zip`), `X-Export-Tabs`, `X-Export-Rows`, `Cache-Control: no-store`. The export is audit-logged | any persona; what is included follows the app's NDA / seller rules (the Customer tab is for Forecasting only) |

## 10. `backend/app/api/forecast_sample.py` — simulated demand

Prefix `/forecast/sample-data`. Fictional data only; remove before real data is loaded ([`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#simulated-sample-data)).

| Method | Path | Query | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/sample-data` | | `{loaded, crm_deals, pre_opportunities, by_enrichment, job{state: idle\|running\|done\|error, stage, route_searches, seconds, result, error}}` | Forecasting |
| POST | `/forecast/sample-data` | `reset=false`, `scale=false` (true = ~3,000 deals) | `202` the job view; the load runs in a background thread; poll GET | **InfraDev NDA only** (it includes NDA deals). `409` already loaded and no `reset` |
| DELETE | `/forecast/sample-data` | | counts removed `{projects, target_sites, segments, systems, alias_rules, groups, imports, intel}` | InfraDev NDA only; `409` while a load is running |
| GET | `/forecast/sample-data/crm-snapshot` | `week=1\|2` | the simulated weekly CRM export, `text/csv` attachment | Forecasting |

The job status is in process memory (per worker); the data itself is in storage.

---

## 11. `backend/app/api/forecast_feasibility.py` — Unmapped Node Codes and the auto-enrichment run

All endpoints: **Forecasting or InfraDev NDA** (`403` otherwise; writes also need an identity). Rules: BR-80 … BR-87; the design: [`feasibility-import.md`](feasibility-import.md).

### Unmapped Node Codes (BR-84)

| Method | Path | Query / body | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/unmapped-codes` | `status=open\|resolved\|all` (default `open`), `q` (substring of the code) | `{items[{code, status: open\|target_site\|mapped\|error, uses, opportunity_count, opportunities[{id, crm_id, name}] (≤ 5; "NDA deal" for a hidden one), first_seen, last_seen, resolution{action, node_id?, target_site_id?, by, at, note?, alias_rule_id?, created_site?} \| null}], counts{open, target_site, mapped, error}}`, open first then by `uses` | Forecasting |
| POST | `/forecast/unmapped-codes/{code}/resolve` | `{action: target_site\|map\|error\|reopen, target_site_id?, new_target_site?{name, city, country (2 letters), lat, lng, facility?}, node_id?, note?}` | `{code, status, requeued: n}` — `map` creates an alias rule (kind `endpoint`, pattern = the code, a `pop` end point) and sets `mapped`; `target_site` links an existing site or creates one; `reopen` removes the alias rule (and a site the resolution created); every action marks the opportunities that use the code `pending` again — verified, closed and not-counted ones excluded (`requeued` counts them). Audited | identity + Forecasting. `404` the code is not in the list; `422` no such node (or a confidential one) for `map`, no site for `target_site` |

### Auto-enrichment runs (BR-81, BR-82)

An `EnrichRun` (as returned, without its internal queue): `{id, started_by, started_at, finished_at, state: running\|paused\|done\|cancelled\|failed\|interrupted, scope, total, done, remaining, outcomes{auto_high, auto_low, unenriched, kept_verified, skipped, failed}, current (name of the deal being read), errors[{opportunity_id, message}] (≤ 50), batch_size, stats{chained, fallbacks, fallback_found, fallback_failed, fallback_skipped, fallback_unreachable, options, solutions, structured, text_fallback, no_bandwidth, no_pair}, min_asv, limit}`.

| Method | Path | Query / body | Response | Who / errors |
|---|---|---|---|---|
| GET | `/forecast/enrichment/status` | | `{counts{pending, done, skipped, failed, verified, total_open}, run: EnrichRun \| null (the running one, else the latest), history[EnrichRun] (last 10), by_stage{pre_opportunity, opp_no_feasibility, opp_with_feasibility: {pending, done}}}`. A run stored as `running` with no thread is reported `interrupted` | Forecasting |
| POST | `/forecast/enrichment/start` | `{scope: pending\|failed\|all_unverified\|ids (default pending), ids?[], limit?, min_asv?, batch_size? (1–200, default 25)}` | the new `EnrichRun` (`state: running`; `done` with `total: 0` when nothing matches). Targets are put in priority order (BR-31: ASV × urgency × (0.5 + probability)) and cut by `min_asv` then `limit`; an NDA deal is included only for InfraDev NDA | identity + Forecasting. `409` a run is already running |
| POST | `/forecast/enrichment/runs/{id}/pause` | | the run, `paused` (stops after the deal in hand; done work is committed) | `409` already finished; `404` |
| POST | `/forecast/enrichment/runs/{id}/resume` | | the run, `running` — from `paused` or `interrupted`, continuing at `done` | `409` not paused / interrupted, or another run is running |
| POST | `/forecast/enrichment/runs/{id}/cancel` | | the run, `cancelled`; what was not read stays `pending` | `409` already finished |
| GET | `/forecast/enrichment/runs` | `limit` (1–100, default 20) | `[EnrichRun]`, newest first | Forecasting |
| GET | `/forecast/enrichment/runs/{id}` | | `EnrichRun` (the live copy while running) | `404` |

The older `POST /forecast/opportunities/{id}/auto-enrich` and `POST /forecast/auto-enrich` (§2) stay.

---

## Spec drift

- The spec's planned list (§10) named `GET /forecast/demand?…&mode=…`, `GET /forecast/unmet?group_by=…`, `PUT /alias-rules/{id}` and `PUT /linked-groups/{id}` with a different shape. As built: `/demand` has no `mode` (both series are in the response), `/unmet` has no `group_by`, alias rules have no PUT, and `PUT /linked-groups/{gid}/shares` is separate.
- Endpoints that did not exist in the spec's list: close-out / reopen, verify, solution-parse, auto-enrich (one / all), the queue, pipeline, deals, lead and intel endpoints, `cable-exposure`, `price-curve`, `audit`, `export/master`, `sample-data`.
- The promotion of a Target Site is a `POST` (spec: `POST …/promote`, Forecasting only); as built it is also open to InfraDev NDA, while Prospective Cable promotion is Forecasting only.
- `GET /forecast/settings` is open to any persona and `PUT` to the Forecasting persona or an app admin; InfraDev NDA without Forecasting cannot change settings.
- `DELETE …/solutions/{sid}` and `…/options/{cid}` return the updated opportunity (`200`), not `204`.

