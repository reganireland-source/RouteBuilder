# RouteForecaster data model

Every record the forecaster reads or writes, as field tables: type, required, default, meaning, **who may write it**. Status **[Built]** unless marked. The POC stores each record as one JSON document (pydantic models in `backend/app/models.py`); a rebuild may normalise them into tables — the mapping is in [Storage](#storage).

Related: [`business-rules.md`](business-rules.md) (the BR ids cited here) · [`algorithms.md`](algorithms.md) · [`api.md`](api.md) · [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) · [`cables-and-nda.md`](cables-and-nda.md) · [`../platform/reference-data.md`](../platform/reference-data.md) · [`../platform/security-and-nda.md`](../platform/security-and-nda.md).

## Conventions

| Notation | Meaning |
|---|---|
| `str`, `int`, `float`, `bool` | as usual; a `?` suffix means optional (null allowed) |
| `quarter` | `YYYY-Qn`, e.g. `2027-Q3`; trimmed and upper-cased on write; anything else is a 422 (`_check_quarter`) |
| `date` | ISO `YYYY-MM-DD` as a string; `created_at` / `updated_at` of a Project are *dates*, not date-times |
| `datetime` | ISO UTC `YYYY-MM-DDTHH:MM:SSZ` |
| Gbps | stored bandwidth unit; the UI shows T where compared with capacity (capacity itself is in Tbps) |
| Probability | a fraction `0–1`, stored in steps the UI produces (multiples of 0.05) but not enforced by the server |
| **Written by** | **CRM** = only the weekly import; **Editor** = anyone who can edit the deal (its owner or solution architect; Forecasting; InfraDev NDA — and for an NDA deal InfraDev NDA only); **Forecasting** = Forecasting or InfraDev NDA; **InfraDev** = InfraDev NDA; **System** = set by the server |

Money is never stored beyond a per-circuit price (BR-22); there is no revenue field.

## Ownership tiers and the three cable kinds (existing enum, extended)

`Ownership` (`backend/app/models.py`, `Ownership`) on every cable segment, from most to least held: `owned`, `iru`, `consortium`, `integrated_lit_lease`, `offnet_resell`, then the two forecasting additions:

| Value | Meaning | Added for |
|---|---|---|
| `leasable` | no contract, but we could likely lease it from an existing partner if required; routed by default; no known Free capacity | Available · leasable (BR-66) |
| `target` | no rights held — shown as **Prospective Cable**; excluded from route search unless asked (BR-11); promoted to a commercial tier by Forecasting (BR-12) | Prospective |

`target` is the **stored** value; "Target Cable" survives only in stored data and typed text. A system's kind (Available contracted / leasable, Prospective, InfraDev NDA) is **derived**, never stored — [`cables-and-nda.md`](cables-and-nda.md), BR-66, `backend/app/forecast/cable_types.py` (`system_type`).

## Opportunity (extends `Project`)

An opportunity **is** a `Project` (`backend/app/models.py`, `Project`); the existing Projects screen, SLD and customer documents keep working. Projects saved before forecasting load with `in_forecast = false` ("Not yet in the forecast"), and `normalise` (ALG-10) gives every legacy circuit a solution on read.

| Field | Type | Req | Default | Meaning | Written by |
|---|---|---|---|---|---|
| `id` | str | ✔ | `uuid4().hex[:12]` (sample data `sim-…`) | internal key; an NDA deal's id is replaced by an opaque `nda-…` token for viewers without InfraDev NDA | System |
| `name` | str | ✔ | — | deal name | CRM (CRM deal) / Editor (pre-opportunity) |
| `source` | `crm` \| `pre_opportunity` | ✔ | `pre_opportunity` | BR-01 | System (import → `crm`; create → `pre_opportunity`) |
| `pre_opportunity_id` | str? | for pre-opps | next of `PRE-<year>-<NNNN>` | stable human id; kept on the CRM deal after a merge | System |
| `opportunity_id` | str? | for CRM | null | **the CRM opportunity id** (match key; there is no separate `crm_opportunity_id`) | CRM; for a pre-opp, set by an editor when it is known |
| `opportunity_name` | str? | | null | the CRM's name, kept beside `name` | CRM |
| `description` | str? | | null | CRM description; read by the wizard | CRM |
| `customer` | str? | | null | account; **redacted for NDA** | CRM / Editor (pre-opp) |
| `owner` | str? | ✔ in practice | creator's user (lower-case) | the seller: CRM owner, or the pre-opportunity's creator; `owner` may be reassigned only by Forecasting | CRM / Forecasting |
| `account_manager` | str? | | null | existing Project field; CRM-guarded | CRM / Editor (pre-opp) |
| `solution_architect` | str? | | null | the architect (lower-case); the CRM's value when it supplies one, else settable while blank (BR-26) | CRM / Editor while blank |
| `segment` | str? | | null | customer segment, free text (BR-28) | CRM / Editor (pre-opp) |
| `vertical` | str? | | null | industry vertical, free text (BR-28) | CRM / Editor (pre-opp) |
| `feasibilities` | `Feasibility[]` | | `[]` | the Engineering feasibilities of a CRM deal, **raw** (below); the pipe stage is derived from whether there are any (BR-80) | CRM (feasibility import); `resolved`, `notes` and the flags by the reader at enrichment |
| `asv` / `asv_currency` | float? / str? | | null | Annual Sales Value as the CRM states it (`USD` when only the amount is present) — prioritises enrichment (BR-31, BR-87) | CRM |
| `contract_term_months` | int? (≥ 1) | | null | contract term in months; **stored, used in no calculation** (BR-87) | CRM |
| `not_counted_reason` | str? | | null | "Not counted: renewal" — set when the order type is not new demand (BR-86); the deal then has `in_forecast = false` | CRM (feasibility import) |
| `enrich_status` / `enriched_at` / `enrich_note` | `pending` \| `done` \| `skipped` \| `failed`? / str? / str? | | null | the auto-enrichment state of the deal and the one-line outcome or reason (BR-81, BR-82) | System (import marks; a run completes) |
| `close_quarter` | quarter? | | null | expected close; **derived from `decision_date`** for a pre-opp with one (BR-37); the CRM's for a CRM deal | CRM / Editor |
| `crm_probability` | float 0–1? | | null | CRM probability; for a pre-opportunity, **the creator's own estimate** (labelled "Probability %") | CRM / Editor (pre-opp) |
| `probability_override` | float 0–1? | | null | architect's override (BR-04) | Editor |
| `probability_override_reason` | str? | if override | null | mandatory with an override (422 otherwise); cleared when the override is removed | Editor |
| `crm_stage` | str? | | null | CRM stage text (no write endpoint) | CRM |
| `crm_commit_status` | str? | | null | Salesforce forecast category (Commit / Best Case / Pipeline / Omitted); shown, not used in the maths | CRM |
| `status` | `open` \| `won` \| `lost` \| `absent` \| `merged` \| `retired` | ✔ | `open` | `absent` = missing from the latest snapshot (BR-03); `merged` = folded into its CRM deal (BR-17); `retired` = a closed-out pre-opp (BR-39). CRM deals: set by the import from the stage (`won_stages`, `lost_stages`); an editor may set `open/won/lost/absent` on a pre-opp | CRM / Editor / System |
| `nda` | bool | ✔ | false | NDA deal (BR-09). Only InfraDev NDA may create a deal under NDA or change this; an import can set it, never clear it | InfraDev / CRM (set only) |
| `notes` | str? | | null | **redacted for NDA** | Editor |
| `in_forecast` | bool | ✔ | `false` on the model; a new CRM deal is created with `true`; a new pre-opp takes its lead class's default (BR-36) | counts in the forecast; for an open pre-opp, `false` = **watchlist** | Editor |
| `solutions` | list[Solution] | | [] | the end products — see [Solution](#solution) | Editor / System |
| `circuits` | list[Circuit option] | | [] | the circuit options of all solutions — see [Circuit option](#circuit-option-projectcircuit) | Editor / System |
| `crm_fields` | dict[str,str] | | {} | raw columns of the first row of the last import (kept for diffing and for the wizard) | CRM |
| `crm_lines` | list[dict] | | [] | line items of the last import (product, bandwidth, quantity, a_end, z_end, path, target_price, term, rfs) | CRM |
| `crm_last_seen` | date? | | null | date of the last snapshot containing the deal | CRM |
| `merged_into` | str? | | null | project id of the surviving CRM deal | System |
| `linked_group_id` | str? | | null | the [Linked Group](#linked-group) it belongs to (at most one) | Forecasting |
| `visibility`, `sld_config`, `date_prepared` | existing Project fields | | `"confidential"`, defaults, null | unchanged RouteBuilder fields | Editor |
| `created_at`, `updated_at` | date? | | today | | System |

Lead classification (all optional, RouteBuilder-owned, kept permanently; **redacted for NDA**; BR-34 … BR-41):

| Field | Type | Meaning | Written by |
|---|---|---|---|
| `lead_family`, `lead_type` | str? | the driver (family follows the type); codes in `backend/app/forecast/lead_taxonomy.py` | Editor |
| `evidence` | `confirmed_written` \| `confirmed_verbal` \| `third_party` \| `inference` \| `rumour`? | how sure we are it is real (BR-35) | Editor |
| `evidence_source` | str? | who or what told us | Editor |
| `heard_on` | date? | when we learned of it (defaults to today on create) | Editor |
| `date_basis` | `hard` \| `customer_quarter` \| `estimate` \| `placeholder`? | how far to trust the dates (BR-37) | Editor |
| `decision_date`, `need_by_date` | date? | when the customer decides / needs service | Editor |
| `competitors` | list[str] | competitors involved | Editor |
| `source_intel_id` | str? | the market intel it was raised from (BR-42) | System |
| `retired_reason`, `retired_on` | str?, date? | why and when a signal ended (BR-39); `absorbed_into_crm` for a merge | System |

**Derived, never stored** (computed on read by `backend/app/forecast/logic.py`): `enrichment_status` (`unenriched` < `auto_low` < `auto_high` < `verified`, the weakest solution's level), `routing_status` (`none` / `partial` / `complete`: how many solutions have options), `summary` (probability and weighted demand per solution and option, ALG-01), `can_edit`, `redacted`.

## Solution

`backend/app/models.py` (`ForecastSolution`). Lives inside `Project.solutions`; its circuit options are the project's circuits whose `solution_id` points at it.

| Field | Type | Req | Default | Meaning / rule | Written by |
|---|---|---|---|---|---|
| `solution_id` | str | ✔ | `sol-<8 hex>` (manual / wizard), `auto-<8 hex>` (automatic), `sol-<circuit id>` (migrated) | unique within the opportunity | System |
| `name` | str (≥ 1 char) | ✔ | — | e.g. "Singapore–Tokyo Protected 100G"; for a redacted NDA deal "<A city> – <Z city>" | Editor |
| `a_end`, `z_end` | EndPoint? | ✔ to verify | null | see [End point](#end-point) | Editor |
| `service_type` | `lit` \| `fibre` \| `spectrum` | ✔ | `lit` | shown as **Lit / Dark / Spectrum** (BR-21, BR-64) | Editor |
| `bandwidth_gbps` | float > 0? | for `lit` | null | per circuit; required to verify a lit solution (BR-20) | Editor |
| `spectrum_fraction` | float 0 < x ≤ 1? | for `spectrum` | null | share of a fibre pair per circuit (⅛, ¼, ⅓, ½, ¾, 1); spectrum without it is a 422 | Editor |
| `quantity` | int ≥ 1 | ✔ | 1 | circuits; multiplies the unit | Editor |
| `protected` | bool | ✔ | false | BR-07: every option needs a protect path | Editor |
| `commercial` | `lease` \| `iru` | ✔ | `lease` | BR-64. `unknown`/null input is read as lease; an older solution priced `one_off` is an IRU | Editor |
| `rfs_quarter` | quarter? | | null | target ready-for-service; first choice for demand timing (BR-37) | Editor |
| `probability` | float 0–1 | ✔ | 1.0 | BR-05 | Editor |
| `routing` | RouteConstraints | ✔ | all empty | technical routing constraints applied when options are generated (BR-60); an edit from a form that does not carry it leaves it unchanged | Editor |
| `channel` | `direct` \| `indirect` | ✔ | `direct` | linked deals (BR-08) | Forecasting (via Linked Groups) / Editor |
| `channel_partner` | str? | if indirect | null | partner name; **redacted for NDA** | Forecasting |
| `channel_share` | float 0–1 | ✔ | 1.0 | share of the common need expected through this solution (BR-08) | Forecasting |
| `duplicates_solution` | str? | indirect | null | `"<opportunity id>/<solution id>"` of the direct solution this duplicates; **redacted for NDA** | Forecasting (system-set at link time) |
| `target_price`, `win_price` | float ≥ 0? | | null | per circuit, in `ForecastSettings.currency`; **redacted for NDA** (BR-22) | Editor |
| `price_basis` | `monthly` \| `one_off` | ✔ | follows `commercial` | IRU → `one_off`, lease → `monthly`; forced by the model | System |
| `enrichment` | `verified` \| `auto_high` \| `auto_low` | ✔ | `verified` | BR-18 … BR-20. A person entering it = `verified`; the importer sets `auto_*` | Editor (verify) / System |
| `auto_confidence` | dict[str,str] | | {} | how sure each reading was: `a_end`, `z_end`, `service_type`, `size`, `quantity`, `protected`, `commercial`, `rfs_quarter` ∈ `alias`/`exact`/`fuzzy`/`guessed`/`missing` | System |
| `auto_source` | str? | | null | the CRM text it was read from (≤ 500 chars); redacted for NDA | System |
| `verified_by`, `verified_at` | str?, datetime? | | null | who confirmed it and when; `verified_by` redacted for NDA | System |

Methods: `unit_demand()` → `(lit Gbps, fibre pairs)` for **one** circuit (`fibre` → `(0, 1)`; `spectrum` → `(0, fraction)`; `lit` → `(bandwidth, 0)`).

### RouteConstraints

`backend/app/models.py` (`RouteConstraints`) — the same constraint types RouteBuilder's route search takes. All empty = unconstrained. Written by the Solution Parser, the CRM wizard and editors; applied wherever options are generated (BR-60).

| Field | Type | Default | Meaning |
|---|---|---|---|
| `must_include_nodes`, `must_avoid_nodes` | list[str] | [] | PoP / node ids (a *via* city means its best-connected landing station; an *avoided* city means every node in it) |
| `must_include_segments`, `must_avoid_segments` | list[str] | [] | cable segment ids |
| `must_include_systems`, `must_avoid_systems` | list[str] | [] | cable system ids |
| `must_include_countries`, `must_avoid_countries` | list[str] | [] | ISO codes |
| `diversity` | `DiversityType`? | null | null = default for the solution: `full` if protected, `none` if not; others `wet`, `full_nodes`, `terrestrial_origin`, `terrestrial_destination`, `terrestrial_both` |
| `max_wet_hops`, `max_terrestrial_hops` | int ≥ 1? | null | |
| `optimise_for` | `hops` \| `distance` \| `latency` \| `ownership` \| `capacity`? | null | objective |
| `service_date` | date? | null | "in service by" (set from the RFS quarter's end) |
| `include_target_cables` | bool | false | Prospective Cables allowed (BR-11) |

## End point

`backend/app/models.py` (`ForecastEndpoint`). One end of a solution at one of three precision levels (BR-13).

| Field | Type | Required when | Meaning |
|---|---|---|---|
| `level` | `pop` \| `target_site` \| `city` | always | |
| `node_id` | str? | `pop` | any network node (PoP, landing station…); must exist (422 otherwise) |
| `target_site_id` | str? | `target_site` | must exist and not be deleted (422 otherwise) |
| `city`, `country` | str? | `city` (both) | country is the ISO code the network uses |

The model validator rejects a missing reference for the level. **Not stored:** a per-option landing node (`landing_node_id` in the original design) — the landing station chosen is visible only in the option's route snapshot (ALG-06, BR-62).

## Circuit option (`ProjectCircuit`)

An option **is** a Project circuit linked to its solution (`backend/app/models.py`, `ProjectCircuit`); the pre-forecasting Projects fields are unchanged.

| Field | Type | Req | Default | Meaning | Written by |
|---|---|---|---|---|---|
| `circuit_id` | str | ✔ | `uuid4().hex[:8]` | | System |
| `solution_id` | str? | ✔ for options | null | the owning solution; null on legacy circuits until `normalise` | System |
| `route_snapshot` | dict (a frozen RouteBuilder `Route`) | ✔ | — | **the primary path**: ordered `segments[]` (each with `segment_id`, `system_id`, `ownership`, `type`, length…) and `nodes[]`; must have ≥ 1 segment | Editor (from route search) |
| `protect_route_snapshot` | dict? | if solution protected | null | **the protect path** (BR-07); dropped if the solution is unprotected | Editor |
| `share` | float 0–1? | when overridden | null | chance this option is the one chosen; null = even split | Editor |
| `share_overridden` | bool | ✔ | false | false = keep re-splitting evenly as options are added or removed (ALG-03) | Editor |
| `label`, `search_label` | str? | | `""` | e.g. "via APRICOT"; "SGCH → HKCL" | System / Editor |
| `order`, `pin_color`, `circuit_description`, `service_type`, `bandwidth`, `protection`, `frame_size`, `l1_settings`, `a_end`, `z_end`, `sld_config_override` | existing | | | the pre-forecasting circuit fields (SLD, customer documents); legacy `bandwidth` text is what ALG-10 parses | Editor |

There is **no stored `valid` flag**: when a saved path's segment no longer exists the demand engine falls back to the snapshot's own system / ownership (`backend/app/forecast/demand.py`, `_path`). *Spec drift:* the spec's `Path.valid` and `uses_target_cable` are not stored (a Prospective path is derived from `ownership == "target"`).

## Target Site

`backend/app/models.py` (`TargetSite`) — a location where we have no presence but see demand. Never routed over (BR-10).

| Field | Type | Req | Default | Meaning | Written by |
|---|---|---|---|---|---|
| `id` | str | ✔ | generated `TGT-<CC>-<CITY3>-<NNN>` (ALG-07) | temporary node code; never reused | System |
| `name` | str ≥ 1 | ✔ | — | | Editor |
| `facility`, `operator` | str? | | null | e.g. "Equinix SG3" | Editor |
| `city` | str ≥ 1 | ✔ | — | | Editor |
| `country` | str, exactly 2 | ✔ | — | ISO-3166 alpha-2, stored upper-case | Editor |
| `lat`, `lng` | float | ✔ | — | WGS-84; −90…90, −180…180 | Editor |
| `notes` | str? | | null | intel | Editor |
| `created_by`, `created_at` | str?, datetime? | | | | System |
| `promoted_to_node_id` | str? | | null | set on promotion; demand then resolves to this PoP (BR-12, BR-24) | Forecasting |
| `deleted` | bool | | false | **tombstone** so a code is never reused; deleting a site used as an end point is a 409 | Creator / Forecasting |

Create / edit by anyone with an identity; edit or delete only by its creator or Forecasting (`backend/app/api/forecast.py`, `update_target_site`, `delete_target_site`).

## Linked Group

`backend/app/models.py` (`LinkedGroup`, `LinkedMember`) — deals that are the same underlying need. Managed by Forecasting / InfraDev NDA; NDA members need InfraDev NDA.

| Field | Type | Req | Meaning |
|---|---|---|---|
| `id` | str | ✔ | `uuid4().hex[:10]` (sample `sim-…`) |
| `name` | str ≥ 1 | ✔ | e.g. "Bank X global network"; shown as "Linked NDA deals" to viewers without InfraDev NDA when the direct deal is NDA |
| `members` | list[`LinkedMember`] | ✔ (≥ 2) | `{opportunity_id, role: direct\|indirect, partner?}`; exactly one `direct`; a deal is in at most one group (409) |
| `notes`, `created_by`, `created_at` | | | |

Membership is mirrored on `Project.linked_group_id`. The spec's group-level `nda` flag is **not stored**; whether a group involves NDA deals is derived from its members. Dissolving a group resets every member to `direct`, `channel_share = 1`, no partner, no `duplicates_solution`.

## Supporting records

| Record (model) | Fields | Purpose | Written by |
|---|---|---|---|
| **Settings** (`ForecastSettings`, one document, id `default`) | `band_firm` 0.75 (0 < x ≤ 1), `band_likely` 0.40 (0 ≤ x < `band_firm`), `horizon_quarters` 8 (1–40), `currency` `USD` (3 letters), `stale_days` 45 (7–365), `auto_enrich_routes` true, `crm_columns` {field → [extra header names]}, `won_stages` `["closed won","won"]`, `lost_stages` `["closed lost","lost","closed - lost","dead","no bid"]`, `projection_runs` 2000 (200–10000), `projection_slip` 0.25 (0–1), `projection_low` 0.10, `projection_high` 0.90 (BR-88) | bands apply to P(opportunity) × P(solution); the rest as named | Forecasting (or an app admin) |
| **Alias rule** (`AliasRule`) | `id`, `pattern` (1–120 chars), `kind` `endpoint` \| `system` \| `ignore`, `endpoint` (End point, for `endpoint`), `system_id` (for `system`), `created_by`, `created_at` | wizard learning (ALG-09): wording that always means an end point, a cable system, or nothing; the newest rule for the same tokens wins | any role; delete by creator or Forecasting |
| **Import batch** (`CrmImportBatch`) | `id`, `uploaded_by`, `uploaded_at`, `filename`, `row_count`, `opportunities`, `added[]`, `changed[]`, `absent[]`, `reappeared[]`, `merged[]` ("PRE-… → crm id"), `auto_enriched{auto_high, auto_low, unenriched, kept_verified}`, `errors[]` | import history (the last 50 are listed) | System |
| **Feasibility** (`Feasibility`, inside `Project.feasibilities`) | `number` (the file's Feasibility Number), `created` (ISO date), `a_code`, `z_code` (node codes as typed), `path_text`, `a_info`, `z_info` (the cells as typed), `bandwidth_type`, and derived by the reader: `resolved` (both end codes and the path understood), `notes` (comments, backhaul ids, what could not be read, unmapped codes), `protected_backhaul`, `diverse_from` | the raw feasibility, kept so the deal can be re-read when a code is mapped later; change detection compares the raw cells only | CRM file; derived fields by enrichment |
| **Unmapped Node Code** (`UnmappedCode`, table `forecast_unmapped_codes`, id = the code) | `code`, `status` `open` \| `target_site` \| `mapped` \| `error`, `uses` (feasibility cells carrying it), `opportunity_count`, `opportunity_ids[]` (CRM ids, capped at 200), `first_seen`, `last_seen`, `resolution` `{action, node_id?, target_site_id?, by, at, note?, alias_rule_id?, created_site?}` | BR-85 | import (recomputed from every stored deal); a person's resolution |
| **Market data** (`MarketData`, table `forecast_market_data`, id `telegeography`) | `source`, `report`, `unit` (`Gbps`), `filename`, `uploaded_by`, `uploaded_at`, `years[]`, `notes`, `rows[]` of `MarketRow` `{sub1, sub2, region1, region2, network_type ("Total Used"), values {year → Gbps}, cagr?}` | BR-92 | the Market upload (Forecasting / InfraDev NDA); licensed TeleGeography data, never in the repository |
| **Price data** (`PriceData`, table `forecast_price_data`, id `telegeography_prices`) | `source`, `unit` (`USD per month per circuit`), `filename`, `uploaded_by`, `uploaded_at`, `latest_quarter`, `quarters`, `rows[]` of `PriceRow` `{pair ("AU|JP"), size (GigE, 2.5G, 10G, 40G, 100G, 400G), quarter, price, n}` (the newest price per country pair and size), `regions[]` (region-pair averages, same shape), `unmatched[]` | BR-96 | the price upload (Forecasting / InfraDev NDA); licensed TeleGeography data, never in the repository. The only price table the calculations read |
| **Future build** (`FutureBuild`, table `future_builds`, id = hash of segment + timeframe) | `segment_id`, `build_capacity_t` (Tbps, > 0), `reserved_capacity_t` (0 to the build), `timeframe` (`2027-Q3` or `2027-05`), `updated_by`, `updated_at`. Separate from `SegmentCapacity`. |
| **Price history** (`PriceHistory`, table `forecast_price_history`, id `telegeography_prices`) | `rows[]` of `[pair, size, quarter, price, n]`, every quarter since the file begins | BR-96 | stored for a future Price Trend Analyser; read by nothing in the live figures |
| **Enrichment run** (`EnrichRun`, table `forecast_enrich_runs`) | `id`, `started_by`, `started_at`, `finished_at`, `state` `running` \| `paused` \| `done` \| `cancelled` \| `failed` \| `interrupted`, `scope`, `total`, `done`, `outcomes{auto_high, auto_low, unenriched, kept_verified, skipped, failed}`, `current`, `errors[{opportunity_id, message}]` (≤ 50), `batch_size`, `stats{…route work…}`, `ids[]` (the queue in priority order — internal, never sent to the browser), `include_nda`, `min_asv`, `limit` | BR-82 | the run's thread, after every batch |
| **Audit event** (`ForecastAudit`) | `id`, `at`, `user`, `entity`, `entity_id`, `field`, `before`, `after` | BR-15; `entity` ∈ `opportunity`, `solution`, `option`, `target_site`, `target_cable`, `linked_group`, `alias_rule`, `intel`, `role`, `settings`, `export`, `sample_data`, `forecast`; `entity_id` is `<project>` or `<project>/<child>`; append-only | System |
| **Role** (`ForecastRole`) | `user` (lower-case email / username, the key), `roles[]` ⊂ {`sales`, `forecasting`, `infradev_nda`} | in-app persona fallback until identity-provider groups exist | Forecasting / app admin |
| **Market intel** (`MarketIntel`) | `id` `INT-<year>-<NNNN>`, `title` (1–200), `family`, `type`, `summary`, `evidence` (default `third_party`), `evidence_source`, `heard_on`, `effective_date`, `date_basis`, `impact` (`more_demand` \| `less_demand` \| `price_pressure` \| `threat` \| `opportunity` \| `neutral`), `competitors[]`, `customers[]`, `places[]` (End points: city / PoP / Target Site), `system_ids[]`, `status` (`open` \| `actioned` \| `expired`), `spawned_ids[]`, `nda`, `created_by`, `created_at`, `updated_at` | qualitative knowledge (BR-42); everyone sees it except NDA intel | creator / Forecasting; `nda` only by InfraDev |
| **Cable draft** (`CableDraft`) | `id`, `step`, `author`, `updated_at`, `doc` (the `WizardDoc` as plain JSON) | a half-built cable in the Cable Wizard — outside the network (BR-76); contract in [`../platform/cable-wizard.md`](../platform/cable-wizard.md) | wizard users; an NDA draft only InfraDev |

Not stored: **sample-data job status** (in-process memory, per worker — `backend/app/api/forecast_sample.py`). The `our_owners` setting (whose sites are "ours" for assumed local loops, BR-69) lives in `/api/config`, not in `ForecastSettings`.

## Reference data the forecaster depends on

Defined in [`../platform/reference-data.md`](../platform/reference-data.md); listed here because forecasting fields were added to them ([`../platform/core-changes.md`](../platform/core-changes.md)).

| Record | Field | Meaning |
|---|---|---|
| Cable system | `design_capacity_per_fp_t` (Tbps, > 0?) | lit capacity one fibre pair is designed to carry; converts FP ↔ Gbps (BR-21); a segment may override |
| Cable system | `confidential` (bool), `code_name` (str?) | InfraDev NDA cable (BR-66, BR-67) |
| Cable system / segment | `rfs_status`, `rfs_quarter`, `eol_status`, `eol_quarter` | build status — a separate axis from cable kind; `rfs_quarter` drives "fungible, late" (BR-70) |
| Cable system | `fiber_pair_count`, `consortium_owners` | system-level facts |
| Cable segment | `ownership` ∈ the tiers above, `design_capacity_per_fp_t` | rights are held per segment |
| Node | `confidential` (bool) | a landing or PoP of an InfraDev NDA cable (BR-67); `on_net` (`on_net`\|`off_net`) feeds "nearest on-net PoP" |
| Segment capacity | `total_capacity_t` = `available_capacity_t` (Free) + `reserved_capacity_t` + Used (derived) | forecasts compare demand with **Free** only |
| Route request | `include_target_cables`, `include_nda_cables`, `include_assumed_loops`, `candidate_pool`, `subsea_only` | search switches the finder uses (BR-11, BR-67, BR-69, BR-73) |

## NDA redaction: what a viewer without InfraDev NDA receives

`backend/app/forecast/logic.py` (`redact`, `_NDA_OPPORTUNITY_FIELDS`, `_NDA_SOLUTION_FIELDS`) — BR-09, ALG-11.

| Removed from the deal | Removed from each solution | Replaced |
|---|---|---|
| `name` (→ "NDA deal"), `customer`, `account_manager`, `solution_architect`, `opportunity_id`, `opportunity_name`, `description`, `notes`, `owner`, `crm_stage`, `probability_override_reason`, `pre_opportunity_id`, `sld_config`, `date_prepared`, `crm_fields`, `crm_lines`, `merged_into`, `linked_group_id`, `crm_commit_status`, `segment`, `vertical`, `lead_family`, `lead_type`, `evidence`, `evidence_source`, `heard_on`, `date_basis`, `decision_date`, `need_by_date`, `source_intel_id`, `retired_reason`, `retired_on`, `competitors`, `feasibilities`, `asv`, `asv_currency`, `not_counted_reason`, `enrich_note` | `channel_partner`, `duplicates_solution`, `target_price`, `win_price`, `auto_source`, `verified_by` | `id`, solution ids and circuit ids → opaque `nda-<12 hex>` (salted SHA-256, `FORECAST_REDACTION_SALT`, falling back to `ADMIN_KEY`; stable per deployment so Forecasting can reopen the deal); solution names → "<A city> – <Z city>"; circuits reduced to opaque id, solution id, share, share_overridden and the two route snapshots; per-option shares and weighted figures kept under the opaque ids |

Kept in a redacted deal (needed for totals, paths and timing): `source`, `status`, `in_forecast`, `close_quarter`, `crm_probability`, `probability_override`, `created_at` / `updated_at`, and per solution the end points, service, quantity, probability, rfs quarter, `routing` and `auto_confidence`. *Spec drift (review before a rebuild):* spec ALG-11 says "quantities only"; the POC keeps end points, `routing` constraints and `auto_confidence` in the redacted document, and `GET /forecast/deals` rows additionally hide `crm_probability` and `probability_override` (`backend/app/forecast/search.py`, `build_row`). A rebuild should decide deliberately which of these a non-NDA viewer may see.

## Storage

**Two modes** (`backend/app/data_loader.py`, `_use_db`): PostgreSQL when `DATABASE_URL` is set, otherwise JSON files in `backend/data/`. Same Python API either way.

| Collection | DB table (JSONB: `id TEXT PRIMARY KEY, data JSONB`) | File mode | Notes |
|---|---|---|---|
| Opportunities | `projects` | `projects.json` | row-level `upsert_project`; `upsert_projects` / `delete_projects` for bulk (a CRM import writes once, not per deal) |
| Target Sites | `target_sites` | `target_sites.json` | tombstones kept |
| Roles | `forecast_roles` (key column `username`) | `forecast_roles.json` | `user` is reserved in PostgreSQL |
| Audit | `forecast_audit` | `forecast_audit.json` | append-only |
| Settings | `forecast_settings` | `forecast_settings.json` | one row `default` |
| Alias rules | `forecast_alias_rules` | `forecast_alias_rules.json` | |
| Market intel | `forecast_intel` | `forecast_intel.json` | |
| Import batches | `forecast_imports` | `forecast_imports.json` | feasibility profile adds `profile`, `queued_for_enrichment`, `skipped{reason → n}` |
| Unmapped Node Codes | `forecast_unmapped_codes` | `forecast_unmapped_codes.json` | key = the code; `upsert_forecast_docs` writes many at once |
| Market data (TeleGeography) | `forecast_market_data` | `forecast_market_data.json` | one document, id `telegeography`; replaced by each upload |
| Enrichment runs | `forecast_enrich_runs` | `forecast_enrich_runs.json` | one document per run; a run left `running` with no thread reads as `interrupted` |
| Linked groups | `forecast_linked_groups` | `forecast_linked_groups.json` | |
| Cable drafts | `cable_drafts` | `cable_drafts.json` | missing file = no drafts |

New tables are registered in `backend/app/db.py` (`_CREATE_SQL`) and allow-listed in `data_loader._ALLOWED_IDENTIFIERS` (a SQL-injection guard); the seven document tables share `load_forecast_docs` / `upsert_forecast_doc` / `delete_forecast_doc` (`_FORECAST_DOC_TABLES`). Loaded collections are cached in memory and the cache is replaced on write; the demand engine's per-process cache is keyed on the identity of those lists, so any write invalidates it ([`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#scale)).

**Visibility columns.** There is no NDA column other than `Project.nda` (deals), `MarketIntel.nda`, `CableSystem.confidential` and `Node.confidential`; NDA is enforced **in the service layer on every read**, never by the UI (BR-09, BR-67).

**Rebuild notes.**
- Any relational database works. Suggested tables: `opportunity`, `solution` (FK opportunity), `circuit_option` (FK solution; paths in a child `option_segment(option_id, role, ordinal, segment_id)` so "deals over this segment" is an index, not a scan), `target_site`, `linked_group` + `linked_member`, `market_intel` (+ child tables for places and systems), `alias_rule`, `import_batch`, `audit_event`, `forecast_role`, `forecast_settings`, `cable_draft`.
- Saving one deal today rewrites the whole Project document; use row-level child tables (the original risk, spec §17.3).
- The POC recomputes demand on read; at tens of thousands of deals, materialise demand lines (ALG-02) and the facet counts ([`deals-ingest-and-scale.md`](deals-ingest-and-scale.md#scale)).
- Keep route snapshots (they freeze the path as sold); add a validity check so a deleted segment is flagged rather than silently read from the snapshot (original risk R2).

## Identifier formats

| Id | Format | Source |
|---|---|---|
| Opportunity | `uuid4().hex[:12]`; sample `sim-…`; CRM id in `opportunity_id` | `backend/app/api/forecast.py`, `crm_import.py` |
| Pre-opportunity | `PRE-<year>-<NNNN>` (max + 1 within the year) | `logic.next_pre_opportunity_id` |
| Solution / option | `sol-<8 hex>` / `uuid4().hex[:8]` | |
| Target Site | `TGT-<CC>-<CITY3>-<NNN>`; the three letters are the city's ASCII letters upper-cased, padded with `X` | `logic.next_target_site_code` (ALG-07) |
| Market intel | `INT-<year>-<NNNN>` | `forecast_leads._next_id` |
| Linked group, alias rule | `uuid4().hex[:10]` | |
| Opaque NDA id | `nda-<12 hex>` | `logic._opaque` |
| Assumed local loop segment | `LOOP:<landing>><our site>` (virtual) | `local_loops.py` |

## Spec drift

- `status` has six values (`merged`, `retired` added); `enrichment_status`, `linked_group_id`, `crm_fields` are now stored/derived as built, not "deferred".
- `commercial` is `lease | iru` only (spec §8.2 still shows `unknown`; §31 is right).
- Solution gained `service_type`, `spectrum_fraction`, `routing`, `target_price`, `win_price`, `price_basis`, `enrichment` and friends (spec §21, §28.21).
- Alias rule kinds are `endpoint | system | ignore` (spec §8.8 said `site | system | bandwidth | term`); import batch and settings fields differ from §8.8.
- `Path.valid`, `uses_target_cable`, `EndPoint.landing_node_id`, `LinkedGroup.nda` are not stored.
- `source` is **not** switched to `crm` by migration when a legacy Project has an `opportunity_id` (spec ALG-10); `normalise` only adds solutions.
