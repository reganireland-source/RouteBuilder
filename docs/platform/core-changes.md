# Changes the forecaster work made to the shared RouteBuilder core

**Read this before touching the internal RouteBuilder.** RouteForecaster, the NDA regime and the Cable Wizard were built *inside* the RouteBuilder repository, and each of them depends on changes made to files the original RouteBuilder owns: models, the route graph, the network CRUD endpoints, storage, the middleware, the editors and the shared frontend. This document lists **every** such change, with why it was made, whether the forecaster **requires** it, and the test that covers it, in an order an engineer can apply to a fresh RouteBuilder.

Related: [`architecture.md`](architecture.md) · [`reference-data.md`](reference-data.md) (what the fields mean) · [`cable-wizard.md`](cable-wizard.md) · [`security-and-nda.md`](security-and-nda.md) · [`../routeforecaster/api.md`](../routeforecaster/api.md) · [`../routeforecaster/data-model.md`](../routeforecaster/data-model.md) · [`../../DEVELOPER_GUIDE.md`](../../DEVELOPER_GUIDE.md).

## How this was built, and how to re-derive it

The forecasting work began at commit `a223a36` ("Demand Forecasting Phase 1 (backend)", 2026-12-01); its parent is `8c857c2`. Everything below is the diff of the **non-forecast** files:

```
git diff --stat a223a36^..HEAD -- backend frontend \
  ':!backend/app/forecast' ':!backend/tests' ':!frontend/src/components/forecast' \
  ':!backend/app/api/forecast*.py' ':!backend/data'
```

At the time of writing: **94 files changed, +10,746 / −1,818** (most of it new files: the Cable Wizard, the outage reader, the shared types and the demand guide). `backend/app/rfs.py`, `backend/app/city_pair_finder.py` and `backend/data/*` were **not** changed; they are listed where a reader might expect a change. Two files first thought unchanged **were changed** in the 2026-12-05 hardening pass: `backend/app/id_utils.py` (new `merge_validated`, 4.3) and `backend/app/pathfinder.py` (the ownership score, 3.5); `api/city_pairs.py` gained the Prospective exclusion (3.8).

**Legend — "Needed by forecaster":** **Yes** = RouteForecaster fails or loses a stated rule without it; **Perf** = needed for the stated speed, not for correctness; **Wizard** = needed by the Cable Wizard only; **No** = unrelated to forecasting, made in the same period (kept so the diff is fully accounted for); **UI** = a convenience on the RouteBuilder side.

Test paths are under `backend/tests/` unless they start `frontend/`.

## Contents

1. [Models](#1-models-backendappmodelspy)
2. [Storage](#2-storage-data_loaderpy-dbpy)
3. [Graph and route search](#3-graph-and-route-search)
4. [Visibility and ids](#4-visibility-and-ids-ndapy-id_utilspy-rfspy)
5. [Network CRUD, projects, config](#5-network-crud-projects-config)
6. [Bulk import and export](#6-bulk-import-and-export-apibulkpy)
7. [Application wiring](#7-application-wiring-mainpy-requirements-env)
8. [Outage reader (replaces the AI parser)](#8-outage-reader-replaces-the-ai-outage-parser-and-what-happened-to-appnlp)
9. [The Cable Wizard (backend)](#9-the-cable-wizard-backend)
10. [Frontend: shared types, client, entry points](#10-frontend-shared-types-client-entry-points)
11. [Frontend: editors and map](#11-frontend-editors-map-and-shared-components)
12. [Frontend: hand-over between the two apps and TSABuddy](#12-frontend-hand-over-between-the-apps-tsabuddy-guides)
13. [Apply in this order](#13-apply-in-this-order)
14. [Behaviour changes that surprise people](#14-behaviour-changes-that-surprise-people)

---

## 1. Models (`backend/app/models.py`)

Every field is optional with a default, so old JSONB documents still parse; no migration is needed (DEVELOPER_GUIDE, "Add a field to Projects").

| # | Change | Defaults / constraints | Why | Needed | Test |
|---|---|---|---|---|---|
| 1.1 | `Ownership` gains **`leasable`** and **`target`** | enum values `"leasable"`, `"target"` | the two new rights tiers: Available · leasable; Prospective (no rights). Cable kinds are derived from them (BR-66) | Yes | `test_forecast_cables.py` (`test_a_systems_type_is_derived_from_the_rights_on_its_segments`) |
| 1.2 | `Node.confidential`; `NodeUpdate.confidential` | `False` / `None` | InfraDev NDA landing (BR-67) | Yes | `test_forecast_cables.py` (`test_only_infradev_nda_can_make_or_change_a_confidential_landing`) |
| 1.3 | `CableSystem.design_capacity_per_fp_t`; `CableSystemUpdate` same | `None`, `gt=0` (Tbps) | convert fibre pairs ↔ Gbps (BR-21) | Yes | `test_forecast_phase2_4.py` (`test_design_capacity_converts_units_on_segments`) |
| 1.4 | `CableSystem.confidential`, `CableSystem.code_name`; `CableSystemUpdate` same | `False`, `None` | InfraDev NDA cable | Yes | `test_forecast_cables.py` (`test_only_infradev_nda_can_make_a_confidential_cable`) |
| 1.5 | `CableSegment.design_capacity_per_fp_t`; `CableSegmentUpdate` same | `None`, `gt=0` | per-segment override of the system's | Yes | `test_forecast_routewise.py` (`test_segmentwise_fibre_converts_segment_by_segment_with_each_segments_own_design_capacity`) |
| 1.6 | `RouteRequest.include_target_cables` | `False` | route over Prospective cables only when asked (BR-11) | Yes | `test_forecast_phase1.py` (`test_route_search_excludes_target_cables_unless_asked`) |
| 1.7 | `RouteRequest.include_nda_cables` | `False`; honoured only for a viewer with InfraDev NDA | route over confidential cables (the NDA tab of the finder) | Yes | `test_forecast_cables.py` (`test_a_confidential_cable_is_never_routed_over_unless_infradev_nda_asks`) |
| 1.8 | `RouteRequest.include_assumed_loops` | `False` | assumed local loops for leased landings (BR-69) | Yes | `test_forecast_cables.py` (`test_route_search_uses_assumed_loops_only_when_asked_and_a_loop_is_a_terrestrial_hop`) |
| 1.9 | `RouteRequest.candidate_pool` | `None`, `ge=20, le=1000`; `None` means 1,000 | the finder keeps one route per wet core, so it needs far fewer than 1,000 paths | Perf | `test_route_subsea_only.py` (indirect) |
| 1.10 | `RouteRequest.subsea_only` | `False` | drop every terrestrial segment (and loops): landing station to landing station, finder stage 1 (BR-73) | Perf | `test_route_subsea_only.py` (`test_subsea_only_routes_have_no_terrestrial_segment_and_are_faster`, `test_subsea_only_defaults_off`) |
| 1.11 | `ProjectCircuit.solution_id`, `share`, `share_overridden` | `None` (0–1), `False` | a circuit **is** a circuit option of a solution (BR-06) | Yes | `test_forecast_phase1.py` (`test_option_shares_split_evenly_and_cannot_exceed_100`) |
| 1.12 | `Project` gains the opportunity and lead fields: `in_forecast`, `source`, `pre_opportunity_id`, `customer`, `owner`, `close_quarter`, `crm_probability`, `probability_override`, `probability_override_reason`, `crm_stage`, `status` (`open/won/lost/absent/merged/retired`), `nda`, `notes`, `solutions`, lead class (`lead_family`, `lead_type`, `evidence`, `evidence_source`, `heard_on`, `date_basis`, `decision_date`, `need_by_date`, `source_intel_id`, `competitors`, `retired_reason`, `retired_on`), `crm_fields`, `crm_lines`, `crm_commit_status`, `segment`, `vertical`, `crm_last_seen`, `merged_into`, `linked_group_id`; `_check_quarter` validator on `close_quarter` | defaults make a legacy project `in_forecast = False`, `source = pre_opportunity`, `status = open`, `nda = False`; `opportunity_id` doubles as the CRM id | a Project **is** an opportunity | Yes | all `test_forecast_*.py` |
| 1.13 | New models in the same file: `ForecastEndpoint`, `RouteConstraints`, `ForecastSolution` (incl. the lease / IRU validator and `unit_demand`), `TargetSite`, `ForecastRole`, `ForecastAudit`, `ForecastSettings`, `MarketIntel`, `AliasRule`, `CrmImportBatch`, `LinkedMember`, `LinkedGroup` | field tables in [`../routeforecaster/data-model.md`](../routeforecaster/data-model.md) | forecast records (stored as documents) | Yes | `test_forecast_phase1.py`, `test_forecast_phase2_4.py` |
| 1.14 | New model **`CableDraft`** `{id, step, author, updated_at, doc: dict}` | `step = "cable"` | wizard draft, kept as plain JSON so storage needs no wizard knowledge | Wizard | `test_cable_wizard.py` (`test_draft_crud`) |
| 1.15 | imports `Any`, `Literal`, `re`; `SegmentOutage` docstring (the AI wording replaced) | — | housekeeping | No | — |

## 2. Storage (`data_loader.py`, `db.py`)

| # | Change | Why | Needed | Test |
|---|---|---|---|---|
| 2.1 | `db.py` `_CREATE_SQL`: `CREATE TABLE IF NOT EXISTS` for `target_sites`, `cable_drafts`, `forecast_roles` (key `username`), `forecast_audit`, `forecast_settings`, `forecast_alias_rules`, `forecast_intel`, `forecast_imports`, `forecast_linked_groups`; **no new numbered migration** | new document tables | Yes (`cable_drafts`: Wizard) | every forecast test (file mode); Postgres path not covered by an automated test |
| 2.2 | `data_loader._ALLOWED_IDENTIFIERS` gains the nine table names and `username` | the SQL-identifier allow-list; without it `_safe_ident` raises | Yes | as above |
| 2.3 | `_load_simple(key, table, pk, model, filename)`: cached load with "missing file = empty" | the new tables have no seed file | Yes | as above |
| 2.4 | per-record accessors: `load/upsert/delete_target_site(_row)`, `load/upsert/delete_forecast_role(_row)`, `load_forecast_audit`, `append_forecast_audit`, `load/upsert/delete_cable_draft(_row)` | storage API | Yes | as above |
| 2.5 | `_FORECAST_DOC_TABLES` + `load_forecast_docs`, `upsert_forecast_doc`, `delete_forecast_doc` for the five document tables | settings, alias rules, intel, import batches, linked groups | Yes | as above |
| 2.6 | bulk helpers `_db_upsert_many`, `_file_upsert_many`, `_db_delete_many`; `upsert_projects`, `delete_projects` | one write for a CRM import or the sample data load, not one per deal | Yes (scale) | `test_forecast_search.py` (`test_search_stays_fast_with_thousands_of_deals`), `test_forecast_phase2_4.py` (import tests) |
| 2.7 | **projects cache semantics changed**: `upsert_project` / `delete_project_row` no longer `_bust("projects")`; they patch the cached list via `_cache_project` (a **new list object** each time) | with thousands of deals a re-read after every save costs seconds | Yes (scale) | `test_forecast_search.py` (`test_sorting_paging_and_totals`, the scale test) |
| 2.8 | `data_checks.py`: the ownership allow-list in the integrity check gains `leasable`, `target` | otherwise `/api/health/checks` flags the new tiers as errors | Yes | `test_data_integrity.py` |

Not changed: the `config` table / `load_config` (the new `our_owners` key lives in the existing document), `seed.sql`, `backend/data/*.json`, `db.py` migrations.

## 3. Graph and route search

| # | File | Change | Why | Needed | Test |
|---|---|---|---|---|---|
| 3.1 | `graph.py` `build_graph` | new args `include_target_cables=False`, `exclude_systems=None`, `exclude_nodes=None`; skip a segment whose ownership is `target` unless included; skip segments of excluded systems; skip excluded nodes | BR-11 (Prospective off by default); BR-67 (NDA cables never in the graph) | Yes | `test_forecast_phase1.py`, `test_forecast_cables.py` |
| 3.2 | `api/routes.py` `search_routes(request, http_request)` | takes the HTTP request to learn the viewer: `allow_nda = include_nda_cables and viewer.sees_nda`; `hidden_systems` / `hidden_nodes` (None when allowed) passed as `exclude_*`; `include_target_cables = include_target_cables or allow_nda` (**an NDA viewer asking for NDA cables also gets Prospective cables**) | NDA exclusion; Prospective switch | Yes | `test_forecast_cables.py` (`test_a_confidential_cable_is_never_routed_over_unless_infradev_nda_asks`) |
| 3.3 | `api/routes.py` | `subsea_only`: filter `segments` to non-terrestrial before the graph is built; `include_assumed_loops` (ignored with `subsea_only`): load `our_owners` (default `("Telstra",)`) and append `assumed_loops(visible nodes, visible segments, owners)` to the segment list | BR-73, BR-69 | Perf / Yes | `test_route_subsea_only.py`; `test_forecast_cables.py` (loops) |
| 3.4 | `api/routes.py` | passes `candidate_pool=request.candidate_pool or 1000` to `find_routes` | BR-73 | Perf | `test_route_subsea_only.py` |
| 3.5 | `pathfinder.py` | `find_routes(..., candidate_pool: int = 1000)`; `raw_k = candidate_pool` replaces the literal 1000; `_OWNERSHIP_SCORE` gains `leasable: 0.5` and now has every tier (owned / iru 3, consortium 2, integrated_lit_lease 1, leasable 0.5, offnet_resell 0, target −1); **new `_ownership_score(ownership)`** looks the score up by the enum **value** (`getattr(ownership, "value", ownership)`), used for ranking only | the pool switch; the ownership ranking dimension (`optimise_for=ownership`, the multi-dimension pooling) — before the fix the table was keyed by `str(enum)` (`"Ownership.owned"`), so every tier scored 0 ([`reference-data.md`](reference-data.md#35-ownership-tiers)) | Perf / cosmetic | `test_pathfinder_diversity.py` (unchanged, must still pass); `test_nda_write_guards.py` (`test_ownership_score_reads_the_enum_value_and_orders_every_tier`, `test_optimising_for_ownership_prefers_the_owned_route_over_the_shorter_off_net_one`) |
| 3.6 | **new** `forecast/local_loops.py` (`assumed_loops`, `is_ours`, `LOOP_PREFIX`, `LEASED`, `OUR_SITE_TYPES`) | virtual terrestrial segments `LOOP:<landing>><our site>`, system `LOCAL_LOOP`, ownership `offnet_resell`, `cost_weight` 20 | BR-69 | Yes | `test_forecast_cables.py` (loop tests) |
| 3.7 | **new** `forecast/cable_types.py` (`system_type`, `segment_rights`, `display_name`) | the derived cable kind | BR-66, BR-68 | Yes | `test_forecast_cables.py` |
| 3.8 | `api/city_pairs.py` (`city_pair_finder.py` **unchanged**) | `POST /city-pairs/search` drops every segment whose ownership is `target` before searching, always (there is no include flag); **not NDA-filtered otherwise** ([`security-and-nda.md`](security-and-nda.md#known-gaps) G7) | BR-11: never offer a route we cannot sell; it also keeps a confidential cable's `target` segments out | Yes | `test_nda_write_guards.py` (`test_city_pair_search_leaves_out_prospective_cables_the_way_route_search_does`) |

Semantics of the new request parameters:

| Parameter | Meaning exactly |
|---|---|
| `include_target_cables` | add segments whose ownership is `target`; also forced on by an allowed `include_nda_cables` |
| `include_nda_cables` | add confidential systems' segments and confidential nodes to the graph; **ignored** unless the caller holds InfraDev NDA (the HTTP request is consulted, so a direct Python call with `http_request=None` never allows it) |
| `include_assumed_loops` | add the virtual loop segments for the landings of leased cables (`integrated_lit_lease`, `offnet_resell`, `leasable`) that are not ours, to each of our CLS / primary / secondary PoPs in the same city (matched on `(city, country)`, case-insensitive); loops are cost 20, reliability 0.999, length = great-circle × 1.3 (≥ 1 km), latency = km × 0.005; ignored when `subsea_only` |
| `candidate_pool` | how many loopless paths Yen's enumeration streams before constraints and ranking (20–1000, default 1000) |
| `subsea_only` | remove every `terrestrial` segment, and therefore every loop, before building the graph |

## 4. Visibility and ids (`nda.py`, `id_utils.py`, `rfs.py`)

| # | File | Change | Why | Needed | Test |
|---|---|---|---|---|---|
| 4.1 | **new** `backend/app/nda.py` | `sees_nda(request)` (= `viewer_from_request(...).sees_nda`), `hidden_system_ids`, `visible_systems`, `visible_segments`, `visible_nodes`, `visible_capacity`, `require_nda_to_set` (403); **`require_visible(request, hidden, detail)`** (404 when the target record is itself hidden), **`snapshots_use_nda_cable(snapshots)`** (does a route snapshot run over a confidential cable, by `system_id` or `segment_id`), **`nda_ownership_error(ownership, what)`** (the `target` rule) | one place for network visibility (BR-67, BR-79). **It imports `forecast.access`**, so the personas module must exist first | Yes | `test_forecast_cables.py`, `test_nda_hardening.py`, `test_nda_write_guards.py` |
| 4.2 | **new** `forecast/access.py` (`Viewer`, `viewer_from_request`, `require_identity`, `require_role`) | personas from SSO claims, the in-app role list or the admin key | the identity the NDA helpers need | Yes | `test_forecast_phase1.py` |
| 4.3 | `id_utils.py` | `normalize_id` is unchanged (the wizard and bulk import call it: ids are upper-cased, 15 / 30 / 15 chars); **new `merge_validated(model_cls, existing, changes)`** — the record a `PUT` would store: `existing` with the supplied fields merged on, run back through the model so its validators apply (422 naming the field and rule); `model_copy(update=...)` skipped them | `PUT` on nodes, segments and systems could store a combination `POST` refuses (e.g. `rfs_status` `planned` with no quarter) | No | `test_id_rules.py`; `test_nda_write_guards.py` (`test_put_on_a_segment_system_or_node_rejects_a_merged_record_the_model_would_refuse`) |
| 4.4 | `rfs.py` | **unchanged**; `rfs_quarter` of a Prospective cable feeds BR-70 | — | — | `test_rfs.py`, `test_eol.py` |

## 5. Network CRUD, projects, config

| # | File | Change | Why | Needed | Test |
|---|---|---|---|---|---|
| 5.1 | `api/systems.py` | `GET` → `nda.visible_systems`; `POST` → `require_nda_to_set(system.confidential)`; `PUT` → `require_nda_to_set(existing.confidential or changes.confidential or "code_name" in changes)`, then `merge_validated(CableSystem, …)` (422); `DELETE` → `require_visible` (**404** for a confidential cable without InfraDev NDA, the detail an unknown id gets). **Not done:** making an existing cable confidential while it has non-`target` segments is not refused ([`security-and-nda.md`](security-and-nda.md#known-gaps) G14) | BR-67 | Yes | `test_forecast_cables.py`; `test_nda_write_guards.py` |
| 5.2 | `api/nodes.py` | `GET` → `visible_nodes`; `POST` → `require_nda_to_set(node.confidential)`; `PUT` → existing or requested `confidential`, then `merge_validated(Node, …)` (422); `DELETE` → `require_visible` (**404** for a confidential landing) | BR-67 | Yes | `test_forecast_cables.py` (`…confidential_landing`); `test_nda_write_guards.py` |
| 5.3 | `api/segments.py` | `GET` → `visible_segments`; `POST` / `PUT` / `DELETE` → `require_nda_to_set` when the segment (or its new `system_id`) is on a confidential cable (`_on_nda_cable`, ids compared stripped and upper-cased); `PUT` → `merge_validated(CableSegment, …)`; **`_require_target_on_nda_cable`** → 422 when the segment of a confidential cable is not ownership `target` (on create; on update when `system_id` or `ownership` changes, so a stored legacy mismatch does not block an unrelated edit) | BR-67, BR-79; closes the segment-write hole | Yes | `test_nda_hardening.py` (`test_only_infradev_nda_can_create_change_or_delete_a_segment_of_a_confidential_cable`); `test_nda_write_guards.py` (`test_a_segment_of_a_confidential_cable_must_be_target_on_create_and_update`) |
| 5.4 | `api/capacity.py` | `GET` → `nda.visible_capacity`; `POST` / `PUT` / `DELETE` → `_guard` → `require_visible` (**404** on a segment of a confidential cable for a viewer without InfraDev NDA, the detail a segment with no row gets; ids stripped and upper-cased). **Not done:** `POST` still accepts an unknown `segment_id` with 201, so a hidden segment (404) and an unknown one (201) differ ([`security-and-nda.md`](security-and-nda.md#known-gaps) G9) | BR-67 | Yes | `test_forecast_cables.py`; `test_nda_write_guards.py` (`test_capacity_writes_on_a_confidential_segment_are_404_for_a_viewer_without_nda_and_change_nothing`) |
| 5.5 | `api/projects.py` | every handler takes the `Request`; `_nda_hidden` filters the list; `_guard` 404s by-id reads / writes of a hidden project; creating a project with `nda = true` needs InfraDev NDA (403); **`_nda_route_guard`** (via `nda.snapshots_use_nda_cable`) on create-project-with-circuits, `add_circuit` and `update_circuit`: a primary or protect snapshot over a confidential cable is 403 without InfraDev NDA, and with it the project is flagged `nda = true` (G8); `update_circuit` keeps `solution_id`, `share`, `share_overridden` when the body does not send them (`_FORECAST_CIRCUIT_FIELDS`) | a Project can be an NDA deal; editing a circuit in the Projects screen must not detach it from its solution | Yes | `test_forecast_phase1.py` (`test_nda_detail_never_reaches_anyone_without_infradev`); `test_nda_write_guards.py` (`test_a_viewer_without_nda_cannot_save_a_route_over_a_confidential_cable_into_a_project`, `test_infradev_nda_can_save_such_a_route_and_the_project_then_becomes_an_nda_deal`) |
| 5.6 | `api/config.py` | `PUT` recognises **`our_owners`** (list of strings, 400 otherwise; trimmed, blanks dropped) | whose sites are "ours" for loops and the wizard | Yes | `test_forecast_cables.py` (`test_whose_sites_are_ours_is_a_setting_and_an_unstated_owner_is_ours`) |
| 5.7 | `api/outages.py`, `api/rules.py`, `api/solution_notes.py`, `api/kml.py`, `api/health.py` | **unchanged** (not NDA-filtered); `api/city_pairs.py` is 3.8 | — | — | — |

## 6. Bulk import and export (`api/bulk.py`)

| # | Change | Why | Needed | Test |
|---|---|---|---|---|
| 6.1 | column sets extended: nodes `+confidential`; segments `+rfs_status, rfs_quarter, eol_status, eol_quarter, design_capacity_per_fp_t`; systems `+rfs_status, rfs_quarter, eol_status, eol_quarter, fiber_pair_count, consortium_owners, design_capacity_per_fp_t, confidential, code_name` | round-trip the forecast properties | Yes | `test_nda_hardening.py` (the four round-trip tests) |
| 6.2 | optional-column rule (`_extra_cells`, `_checked_cells`, `_extra_diff`, `_lifecycle_problems`): absent column keeps the stored value; present and blank clears a nullable field; status ↔ quarter validated; bad cells fail the row | old CSVs keep working; no silent wipe | Yes | `test_an_old_csv_without_the_new_columns_leaves_the_stored_values_alone`, `test_bad_lifecycle_cells_are_validation_errors_and_failed_rows` |
| 6.3 | NDA gate: `_NdaScope`, `_refuse_nda_rows`, `_refuse_nda_system_cells`; exports use `nda.visible_*`; `full_replace` deletes only what the viewer can see; every endpoint takes the `Request`; **`_nda_ownership_problem`**: a segments row on a confidential cable whose ownership is not `target` is a validation error (validate) and a failed row (import, status `partial`), for every viewer | BR-67, BR-79 on the bulk tools | Yes | `test_nda_hardening.py`; `test_nda_write_guards.py` (`test_bulk_segments_validate_and_import_refuse_a_non_target_segment_on_a_confidential_cable`) |
| 6.4 | `BulkImportPanel.tsx` help text lists `target` (not `leasable`) | the ownership vocabulary | UI | — |
| 6.5 | `test_reserved_capacity.py` stub segments gain `system_id` | `_NdaScope` reads it | — | `test_reserved_capacity.py` |

## 7. Application wiring (`main.py`, requirements, env)

| # | Change | Why | Needed | Test |
|---|---|---|---|---|
| 7.1 | imports and `include_router` for `forecast`, `forecast_analytics`, `forecast_export`, `forecast_crm`, `forecast_groups`, `forecast_leads`, `forecast_pipeline`, `forecast_queue`, `forecast_sample`, `forecast_search` and `cable_wizard`, all under `/api` | the new endpoints | Yes | every API test |
| 7.2 | **`_persona_gated(path)`**: paths starting `/api/forecast/` skip the admin-only write gate (both modes) | forecast writes authorise per persona (Sales edit their own deals without being app admins) | Yes | `test_forecast_phase1.py` (`test_sales_writes_need_a_name_but_not_the_admin_key`) |
| 7.3 | `_sso_auth_check` stores `request.state.sso_claims` and `request.state.sso_is_admin`; `needs_admin` excludes persona-gated paths | `forecast/access.py` reads them | Yes | `test_okta_auth.py`, `test_entra_auth.py` (unchanged, must pass) |
| 7.4 | `_EXEMPT_WRITE_PATHS` **unchanged**; the finder and TSABuddy use `/api/routes` | the finder calls route search many times | — | — |
| 7.5 | removed `_outage_parser_enabled` and its conditional mount; `outage_parser` is always mounted | the parser is rule-based now | No | `test_outage_reader.py` |
| 7.6 | `requirements.txt` `+httpx==0.28.1` | FastAPI test client | Tests | all |
| 7.7 | `backend/.env.example`: removed `OUTAGE_PARSER_ENABLED`; TSABuddy note; added `FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`, `FORECAST_DEFAULT_SALES`, `FORECAST_REDACTION_SALT` | identity | Yes | — |
| 7.8 | no change to the middleware order, CORS, CSP, body cap, rate limiter | — | — | — |

## 8. Outage reader (replaces the AI outage parser) and what happened to `app/nlp`

| # | Change | Why | Needed | Test |
|---|---|---|---|---|
| 8.1 | **new package** `backend/app/outage_reader/` (`grid.py`, `columns.py`, `dates.py`, `rows.py`, `segments.py`, `__init__.py` `read_tables`): split into a grid, find the header and map columns by header or content, read dates / refs / service impact by rule, match each cable or segment text to a segment id | the decision "no AI in the parsers" | No (suite decision) | `test_outage_reader.py` (20 test functions, 3 parametrized) |
| 8.2 | `api/outage_parser.py` rewritten: `POST /api/outages/parse` multipart `text`, `files` (CSV, TSV, TXT, MD, XLSX), `event_type`, `mappings`; JSON response `{proposals, existing_count, sources, warnings, fields}` (the SSE stream and token counter are gone); images, PDFs and `.xls` answer with a message | rule-based | No | `test_outage_reader.py` (`test_endpoint_returns_json_with_the_mapping_and_accepts_overrides`) |
| 8.3 | frontend: `OutageParserModal.tsx` rewritten; new `OutageInputStage.tsx`, `OutageMappingPanel.tsx`, `OutageReviewRow.tsx`, `OutageReviewFooter.tsx`; `api/client.ts` `parseOutagesTable` replaces the streaming reader; types `OutageColumn`, `OutageSource`, `ParsedOutage.match_reason / source / source_row`; `VITE_ENABLE_OUTAGE_PARSER` removed | as above | No | — (no automated UI test) |
| 8.4 | **`backend/app/nlp/` is retained.** It is still imported by `api/cableimport.py` (`get_provider`) for the optional Cable Import "Research" step, and `api/nlp.py` (`POST /api/nlp/parse`) is still mounted when `NLP_ENABLED=true`, **but nothing in the app calls it any more**: TSABuddy is browser-side (`utils/solutionText.ts`, `utils/tsaBuddy.ts`). `VITE_ENABLE_NLP` was removed | decision: keep the research step; dead code removal is optional ([`../../BACKLOG.md`](../../BACKLOG.md)) | No | `test_cableimport_research.py` (unchanged) |

## 9. The Cable Wizard (backend)

| # | Change | Why | Needed | Test |
|---|---|---|---|---|
| 9.1 | **new** `backend/app/cable_wizard.py` (document, `check`, `build`, `commit`, `from_system`, `estimate`) | [`cable-wizard.md`](cable-wizard.md) | Wizard | `test_cable_wizard.py` |
| 9.2 | **new** `backend/app/api/cable_wizard.py` (prefix `/api/cable-wizard`; drafts, publish with `_publish_lock`, review) and its registration | HTTP layer and draft store | Wizard | `test_cable_wizard.py` |
| 9.3 | `CableDraft` model, `cable_drafts` table and loaders (1.14, 2.1, 2.4) | draft store | Wizard | `test_draft_crud` |
| 9.4 | `cable_wizard.py` `check`: a segment of an NDA cable whose ownership (its own, else the cable's default) is not `target` is a **blocking error** on step `segments`, field `ownership` (`nda_ownership_error`); publish re-runs the check, so it is a 422 and nothing is written | BR-79 | Wizard | `test_nda_write_guards.py` (`test_the_cable_wizard_blocks_an_nda_segment_that_is_not_target`) |

## 10. Frontend: shared types, client, entry points

| # | File | Change | Why | Needed | Test |
|---|---|---|---|---|---|
| 10.1 | `types/index.ts` | `Ownership` gains `leasable`, `target`; `AppConfig.our_owners`; `CableNode.confidential`; `CableSystem.design_capacity_per_fp_t`, `confidential`, `code_name` (and `margin` nullable); `CableSegment.design_capacity_per_fp_t`; `RouteRequest.include_target_cables`, `include_nda_cables`, `include_assumed_loops`, `candidate_pool` (**`subsea_only` is missing from the TypeScript `RouteRequest`**; the finder passes it through an untyped request object — add it); `ProjectCircuit` forecast fields; ~900 lines of forecast, wizard and outage types appended | mirror of the models ("Data model changes: backend model + frontend type + UI + exporters in the same commit") | Yes | `npx tsc --noEmit` |
| 10.2 | `api/client.ts` | `authHeaders()` now merges **`forecastHeaders()`** (`X-Forecast-User` URL-encoded, `X-Forecast-View-As`) into **every** request; `setForecastIdentity(user, viewAs)`; the forecast functions; the cable-wizard functions and `WizardPublishError` (a 422 on publish is a result); `parseOutagesTable`; `bulkExportUrl` unchanged | NDA and persona decisions depend on these headers on GETs too | Yes | — |
| 10.3 | `index.html` | the inline `<style>` block moved to **`public/rb-global.css`** (+204 lines: the same rules plus the shared accessibility floor) | two pages share one stylesheet | UI | — |
| 10.4 | **new** `forecaster.html`, `src/demand/main.tsx`, `src/demand/DemandApp.tsx` | the second application, same `AuthProvider` + `AuthGate` | Yes | — |
| 10.5 | **new** `public/demand.html` | redirect to `/forecaster.html` keeping search and hash | old links | UI | — |
| 10.6 | `vite.config.ts` | `build.rollupOptions.input = { main: index.html, forecaster: forecaster.html }` | two built pages | Yes | build |
| 10.7 | `vercel.json` | rewrites `/forecaster` and `/demand` to `/forecaster.html` before the catch-all | Vercel | Yes | — |
| 10.8 | `package.json` | scripts `test:parser` (`scripts/test-solution-text.mjs`), `test:wizard` (`scripts/test-cable-wizard.mjs`) | tests | Tests | those scripts |
| 10.9 | `public/suite.html` | the RouteForecaster card becomes a live link to `/forecaster.html` | portal | UI | — |
| 10.10 | `frontend/.env.example`; `src/vite-env.d.ts` (−1 line) | removed `VITE_ENABLE_NLP`, `VITE_ENABLE_OUTAGE_PARSER` | flags gone | No | — |

## 11. Frontend: editors, map and shared components

| # | File | Change | Why | Needed | Test |
|---|---|---|---|---|---|
| 11.1 | `components/RefDataModal.tsx` | Systems / Segments / Nodes forms edit the forecast properties via `utils/refData.ts` (design capacity per fibre pair, fibre pairs, consortium owners, RFS / EOL, `NdaFields` for `confidential` and `code_name`); **Cable type** badge (`CableTypeBadge`, derived per system), NDA badge on nodes; `OWNERSHIP_OPTS` includes the new tiers; per-system **Review** action and the **New cable wizard** button; PUT bodies send `confidential` / `code_name` only when changed (the server demands InfraDev NDA for any request that mentions them); client-side `lifecycleError` (an earlier message; since 2026-12-05 the server re-runs the validators on PUT too and answers 422) | the Reference Data editor is where cable properties are corrected | Yes (editing), Wizard (launch) | — (no automated UI test) |
| 11.2 | **new** `utils/refData.ts` | `systemCableKind`, body builders, `lifecycleError`, `designCapacityError`, `lifecycleSummary` | as above | Yes | — |
| 11.3 | `components/NetworkEditor.tsx`; `NewSegmentForm.tsx` | "New cable (wizard)" button in the create sub-mode and `onCablePublished`; new-segment form gains **EOL status / quarter** and **design capacity per pair** | minor edits stay here, whole cables go to the wizard | Wizard / Yes | — |
| 11.4 | `components/NodeFullView.tsx`, `SegmentInfoPanel.tsx`, `RouteManual.tsx`, `CountryNodeDiagram.tsx`, `Map.tsx`, `CableImportWizard.tsx`, `formFields.tsx` | labels for `leasable` ("Leasable (not contracted)") and `target` ("Prospective Cable"); NodeFullView edits `confidential` (sent only when changed) | the new tiers must read correctly everywhere | UI | — |
| 11.5 | `components/Map.tsx` | `target` segments drawn **dotted and fainter** (`dashArray '2 6'`, opacity ≤ 0.5); new prop **`demandLayer`** rendering `<DemandMapLayer>` | Prospective must never look sellable; the forecaster's Map page reuses this map | Yes | — |
| 11.6 | **new** `components/DemandMapLayer.tsx` | demand drawn on the network, Target Site circles, the open deal | BR-43 | Yes | — |
| 11.7 | `components/AssetFilterBar.tsx`, `utils/assetFilters.ts` | **Cable Type** filter (`available_contracted`, `available_leasable`, `prospective`, `nda`; `cableTypeOf`); `OWNERSHIP_OPTS` gains the two tiers; `confidentialSystems` threaded into `segmentMatchesFilter`; saved filter state gains `cableTypes` | filter the main map by cable type | UI | — |
| 11.8 | `components/fullViewChrome.tsx`; **new** `utils/contrast.ts` | `iconBtn` colours pass through `readable(color, background)` | the 4.5:1 contrast floor (BR-56) | UI | — |
| 11.9 | `components/MobileLayout.tsx` | `onOpenForecast` and a drawer entry **RouteForecaster**; `optionalItem` helper; TSABuddy mounted unconditionally | portal links on phones | UI | — |
| 11.10 | `components/BulkImportPanel.tsx` | ownership note lists `target` | vocabulary | UI | — |

## 12. Frontend: hand-over between the apps, TSABuddy, guides

| # | File | Change | Why | Needed | Test |
|---|---|---|---|---|---|
| 12.1 | `App.tsx` | **RouteForecaster ↗** link in the top bar; `onOpenForecast` to `MobileLayout`; `readAddToSolution` seeds the search form's origin / destination; `AddToSolutionBar` shown while an `addTarget` is open; `ReturnToDemand` banner; an effect consumes `sessionStorage` `rb.showRoute` once and sets `rb.demandReturn`; `NetworkEditor` gets `onCablePublished`; `NlpChat` lazy-loaded unconditionally and given `segments`, `systems` | BR-49 (one-way, two-note coupling), BR-53 (Full select) | Yes | — |
| 12.2 | **new** `components/AddToSolutionBar.tsx`, `components/ReturnToDemand.tsx`, `utils/demandHandoff.ts` | the bottom bar that adds ticked routes to a solution and the banner that returns | as above | Yes | — |
| 12.3 | `components/NlpChat.tsx` (TSABuddy) rewritten; **new** `utils/solutionText.ts`, `utils/textLexicon.ts`, `utils/tsaBuddy.ts` | rule-based, browser-side, shares its reading engine and word lists with the server (`forecast/wizard.py`, `lexicon.py` generates `textLexicon.ts`) | decision: no AI in the parsers (BR-60, BR-61) | No (suite) | `frontend/scripts/test-solution-text.mjs` (`npm run test:parser`); `test_forecast_text_engines.py` |
| 12.4 | `components/UserGuide.tsx`; `components/DemandLogicGuide.tsx` (new) | guide pages for the suite and the demand logic | BR-59 | UI | — |
| 12.5 | **new** `components/cablewizard/*`, `utils/cableWizard.ts`, `utils/cableWizardChecks.ts` | the wizard UI | Wizard | `npm run test:wizard` |

## 13. Apply in this order

An engineer applying the changes to a **fresh RouteBuilder** should follow this sequence; each step leaves the application working and the existing tests green, and names the tests that prove it.

- [ ] **1. Models** (section 1): add the enum values, fields and request parameters (1.1 – 1.11), then the forecast models (1.12 – 1.14). *Check:* the whole existing suite still passes (old documents parse).
- [ ] **2. Integrity check allow-list** (2.8): add `leasable`, `target`. *Check:* `test_data_integrity.py`.
- [ ] **3. Storage** (section 2): tables (2.1), allow-list (2.2), `_load_simple` and accessors (2.3 – 2.5), bulk helpers and the **projects cache change** (2.6, 2.7). *Check:* `test_shiptracker_data_loader.py` (unchanged) and a round trip of each new table in file mode.
- [ ] **4. Personas and visibility** (4.1, 4.2): add `forecast/access.py` first (it needs `load_forecast_roles`), then `nda.py` (with `require_visible`, `snapshots_use_nda_cable`, `nda_ownership_error`) and `merge_validated` in `id_utils.py` (4.3). *Check:* `test_forecast_phase1.py` identity tests.
- [ ] **5. Cable types and loops** (3.6, 3.7): `forecast/cable_types.py`, `forecast/local_loops.py` (they need `forecast/logic.py`'s `haversine_km`).
- [ ] **6. Graph and route search** (3.1 – 3.5, 3.8): include the ownership score fix (`_ownership_score` by enum value) and the city-pair Prospective exclusion. *Check:* `test_pathfinder_diversity.py` (unchanged), `test_route_subsea_only.py`, the `test_forecast_cables.py` routing tests, the ranking and city-pair tests in `test_nda_write_guards.py`.
- [ ] **7. Network CRUD and config** (5.1 – 5.4, 5.6): NDA checks on systems, nodes, segments **and, with `require_visible` (404), on capacity writes and on `DELETE` of systems and nodes**; `merge_validated` on `PUT`; the ownership `target` rule on segments (5.3); add `our_owners`. *Check:* `test_forecast_cables.py`, `test_nda_hardening.py`, `test_nda_write_guards.py`.
- [ ] **8. Projects** (5.5): NDA filtering, the circuit-field preservation and the route guard (`_nda_route_guard`: 403 without InfraDev NDA, project flagged `nda` with it). *Check:* `test_nda_write_guards.py` (the two Projects tests).
- [ ] **9. Bulk** (section 6): columns, optional-column rule, NDA scope and the `target` rule for segments of a confidential cable. *Check:* `test_nda_hardening.py`, `test_nda_write_guards.py`, `test_bulk_preserves_fields.py`, `test_reserved_capacity.py`.
- [ ] **10. Application wiring** (section 7): routers, `_persona_gated`, SSO claims on `request.state`, env variables. *Check:* `test_okta_auth.py`, `test_entra_auth.py`, `test_oidc.py`, then the forecast API tests.
- [ ] **11. Forecast package** ([`../routeforecaster/`](../routeforecaster/README.md) — outside this document): `backend/app/forecast/*` and `backend/app/api/forecast*.py`.
- [ ] **12. Outage reader** (section 8, optional but part of the suite's "no AI" decision): new package, router rewrite, frontend modal. *Check:* `test_outage_reader.py`.
- [ ] **13. Cable Wizard backend** (section 9): `cable_wizard.py` (including the NDA-segment `target` check, 9.4), its API and `CableDraft`. *Check:* `test_cable_wizard.py`, `test_nda_write_guards.py` (the wizard test).
- [ ] **14. Frontend types and client** (10.1, 10.2): types first, then `authHeaders` with the forecast headers on **every** request. *Check:* `npx tsc --noEmit`.
- [ ] **15. Frontend shared UI** (sections 11, 12.1 – 12.3): labels, the cable-type filter, dotted Prospective segments, `Map` `demandLayer`, `DemandMapLayer`, contrast helper, Reference Data and Network Editor changes, the hand-over files and `App.tsx`, TSABuddy. *Check:* `npm run test:parser`, manual check of the handover (open a deal, "View in RouteBuilder", return).
- [ ] **16. Entry points** (10.3 – 10.9): `rb-global.css`, `forecaster.html`, `demand/main.tsx`, Vite inputs, Vercel rewrites, redirect page, suite card.
- [ ] **17. Wizard UI** (12.5, 11.1, 11.3 launch points). *Check:* `npm run test:wizard`.
- [ ] **18. Forecast UI** (`frontend/src/components/forecast/*`, outside this document).
- [ ] **19. Full regression:** `cd backend && python3 -m pytest tests/ -q`; `cd frontend && npx tsc --noEmit && npm run test:parser && npm run test:wizard && npm run build`.

## 14. Behaviour changes that surprise people

1. **Reads now depend on identity headers.** `GET /api/nodes`, `/segments`, `/systems`, `/capacity`, `/projects` and the bulk exports return different data to different viewers. A script or an anchor link that sends no headers sees the non-NDA network.
2. **`ownership = target` segments vanish from route search by default.** Any consumer of `/api/routes` (including saved searches) that relied on seeing every segment must now pass `include_target_cables`.
3. **The projects list is cached differently.** Writes patch the cached list; anything that mutated `load_projects()`'s result in place would now corrupt the cache (and the id-keyed forecast caches).
4. **A Project is an opportunity.** Old projects load as "not in the forecast"; they do not count until an architect adds solutions.
5. **`/api/forecast/*` writes bypass the admin gate** by design; everything else that writes the network still needs it.
6. **`include_nda_cables` also includes Prospective cables** ([3.2](#3-graph-and-route-search)).
7. **TSABuddy and the Outage Parser no longer call an LLM**; `NLP_ENABLED` and the Cable Import research step are the only remaining model calls.
8. **The ownership ranking dimension works now** (fixed 2026-12-05; it was inert, [`reference-data.md`](reference-data.md#35-ownership-tiers)): `_ownership_score` compares the enum **value**, so `optimise_for=ownership` and the multi-dimension pooling prefer owned / IRU over consortium, leases, leasable and Prospective routes. Rankings that used to tie on ownership can order differently; ranking only, nothing is filtered by it.
9. **Writes on a hidden record answer 404, not 403 or 204.** `DELETE` of a confidential system or landing and every capacity write on a confidential cable's segment look, to a viewer without InfraDev NDA, exactly like an unknown id (`require_visible`). Writes on a *visible* record whose change is NDA-only (a route over a confidential cable saved into a project they can read) are 403.
10. **A segment of a confidential cable must be `target`.** Segment create / update, the wizard check and bulk segments validate / import refuse any other ownership (422 / blocking error / row error); a caller that used to send `owned` or `offnet_resell` for an NDA segment now gets an error, not a rewrite.
11. **`PUT` on nodes, segments and systems re-validates** the merged record: a one-field change that would break a model rule (a `planned` status with no quarter) is 422 where it used to be stored.
12. **`/api/city-pairs/search` never offers Prospective cables** (it has no include flag), as `/api/routes` does by default.
13. **A route over a confidential cable saved into a Project** is 403 without InfraDev NDA, and flags the project `nda` when InfraDev NDA saves it.
