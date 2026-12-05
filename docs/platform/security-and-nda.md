# Security and the InfraDev NDA design

How RouteSuite decides who someone is, what they may do, and what they must never see: identity, personas and roles, the admin guard, and the **InfraDev NDA** regime that keeps confidential cables and deals out of sight everywhere. It ends with the hardening done, the **known gaps** (several found while writing this document), a threat sketch, the tests, and the decisions the product owner must take before a rebuild.

Related: [`architecture.md`](architecture.md) (middleware, identity headers, caches) · [`reference-data.md`](reference-data.md) · [`cable-wizard.md`](cable-wizard.md) · [`core-changes.md`](core-changes.md) · [`../routeforecaster/README.md`](../routeforecaster/README.md#personas-and-permissions) (the persona permission matrix — **not repeated here**) · BR-09, BR-26, BR-66 … BR-68, BR-76 in [`../routeforecaster/business-rules.md`](../routeforecaster/business-rules.md) · [`../routeforecaster/cables-and-nda.md`](../routeforecaster/cables-and-nda.md) · [`../../SECURITY_REVIEW.md`](../../SECURITY_REVIEW.md) (platform security posture, with a 2026-12-05 addendum) · identity-provider set-up: [`../okta-setup.md`](../okta-setup.md), [`../entra-setup.md`](../entra-setup.md).

Status: **[Built]** unless tagged; "must" is a requirement for a rebuild.

## Contents

1. [Purpose and principles](#1-purpose-and-principles)
2. [Identity and personas](#2-identity-and-personas)
3. [The InfraDev NDA design](#3-the-infradev-nda-design)
4. [Endpoint families and their NDA behaviour](#endpoint-families-and-their-nda-behaviour)
5. [Hardening done](#hardening-done)
6. [Known gaps](#known-gaps)
7. [Threat notes](#7-threat-notes)
8. [Tests](#8-tests)
9. [Code map](#9-code-map)
10. [Rebuild notes](#10-rebuild-notes)
11. [Decisions needed](#11-decisions-needed)

---

## 1. Purpose and principles

| # | Principle | Where it shows |
|---|---|---|
| P1 | **The server decides.** The UI hides things for tidiness; it is never the boundary | BR-09; every list function in `nda.py` |
| P2 | **Default deny.** A request with no usable identity is a viewer without InfraDev NDA | `viewer_from_request` |
| P3 | **Honest totals.** Confidential demand still counts in every total; only names and detail go | BR-09, BR-68 |
| P4 | **A hidden thing does not exist.** 404, never 403, so existence is not revealed (with the exceptions listed under [Known gaps](#known-gaps)) | `_find` in the wizard, `_guard` in projects |
| P5 | **One place per decision.** Visibility = `nda.py` + `forecast/access.py`; redaction = `forecast/logic.py`; handlers call them | architecture |
| P6 | **Every change is audited** for forecast data (BR-15); reference-data writes are not | `forecast_audit` |

## 2. Identity and personas

### 2.1 Gates (who may call the API at all)

`AUTH_MODE` (backend) and `VITE_AUTH_MODE` (frontend build) choose the identity model. The guard is `auth_guard` in `backend/app/main.py` ([`architecture.md`](architecture.md#5-request-flow-and-middleware)); the generic OIDC verification is `backend/app/auth/oidc.py`, with `okta.py` / `entra.py` loading each provider's settings.

| Mode | Who is let in | Admin (can write the network model) | Set-up |
|---|---|---|---|
| `admin_key` (default, POC) | anyone for reads; writes need `X-Admin-Token` = `ADMIN_KEY` (constant-time compare); no key and no `ALLOW_OPEN_WRITES=true` → 503 fail-closed | the key holder | [`../../SECURITY_REVIEW.md`](../../SECURITY_REVIEW.md) |
| `okta` | every request needs a valid Okta bearer token | members of the configured admin **group** | [`../okta-setup.md`](../okta-setup.md) |
| `entra` | every request needs a valid Entra ID token | holders of the configured admin app **role** | [`../entra-setup.md`](../entra-setup.md) |

An SSO mode requested but not configured fails closed (503). **The rebuild must run in an SSO mode**: admin-key mode has no per-user identity, so ownership checks and the audit trail are advisory there.

### 2.2 Personas (what a user may do in the forecast and with NDA)

Three personas, defined in `backend/app/forecast/access.py` and tabulated in [`../routeforecaster/README.md`](../routeforecaster/README.md#personas-and-permissions): **Sales / Solutions** (`sales`), **Forecasting Management** (`forecasting`), **InfraDev NDA** (`infradev_nda`). A person may hold several. Derived flags on the `Viewer`: `sees_all` = Forecasting or InfraDev; **`sees_nda` = InfraDev NDA**; `app_admin` = the admin gate.

**How roles are resolved** (`viewer_from_request`):

| Mode | User | Personas | `app_admin` |
|---|---|---|---|
| SSO | `email`, else `preferred_username`, `upn`, `sub` (lower-cased) from the validated claims | union of (a) the token's `groups` and `roles` claims matched against the comma-separated env lists `FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`; (b) the in-app role list (`forecast_roles` table, `GET/PUT/DELETE /api/forecast/roles`, Forecasting or app admin only); (c) **Sales by default** for a signed-in user with none, unless `FORECAST_DEFAULT_SALES=false` | the admin group / role (`sso_is_admin`) — **separate from the personas**: an app admin without InfraDev NDA does not see NDA |
| admin key | the self-declared `X-Forecast-User` (URL-decoded, ≤ 80 chars; `admin` if blank for the key holder) | **the admin-key holder, and every caller when `ALLOW_OPEN_WRITES=true`, holds all three personas**; everyone else is `sales` | key holder only |
| either | `X-Forecast-View-As: sales,forecasting` **intersects** the personas with that list: it can only **remove** personas | unchanged | unchanged |

`require_identity` (writes): a name must be known (400 "Enter your name…") and at least one persona held (403). `require_role` is the per-endpoint check.

**Admin key.** `ADMIN_KEY` is a shared secret held in the browser's memory after "unlock" (`api/client.ts`, `_adminToken`). It is compared in constant time in `auth_guard` and in `forecast/access.py` (`_admin_key_holder`). **Holding it means InfraDev NDA in the POC**: whoever can write reference data in admin-key mode can read every NDA cable and deal. In SSO mode the two are independent.

**Capability summary for the editors** (the backend enforces the admin gate for every reference-data write; the NDA pieces additionally need InfraDev NDA):

| Task | Gate | Extra |
|---|---|---|
| Edit nodes, segments, systems, capacity, rules, outages, bulk import, Cable Wizard (all writes), KML | admin gate | NDA cable / landing / code name needs InfraDev NDA ([4](#endpoint-families-and-their-nda-behaviour)) |
| Forecast writes (`/api/forecast/*`) | persona rules, not the admin gate | NDA deals InfraDev only |
| Route search | any authenticated viewer | NDA cables only with InfraDev NDA and `include_nda_cables` |

*Inconsistency to resolve:* the RouteForecaster "Cable wizard" page is shown to Forecasting and InfraDev (`seesAll`, `DemandShell.tsx`), but the wizard's POST / PUT / DELETE need the **admin gate**; in SSO mode a Forecasting user who is not in the admin group sees the page and every save returns 403.

## 3. The InfraDev NDA design

### 3.1 What is confidential, and what each viewer sees

| Object | Flag | Without InfraDev NDA | With InfraDev NDA |
|---|---|---|---|
| **Cable** (system) | `CableSystem.confidential` (+ `code_name`) | absent from `/api/systems`; its segments absent from `/api/segments` and capacity; never in the routing graph; in forecast views shown as **"NDA cable N"** (N = rank among confidential system ids), legs **"NDA cable N · leg k"**, no RFS or real name, `cable-exposure` id `nda-N` | everything, under the **code name** (`display_name`) |
| **Landing / PoP** | `Node.confidential` | absent from `/api/nodes` and coverage; excluded from the graph; in forecast views named **"NDA landing"** (city "NDA") | everything |
| **Deal** | `Project.nda` | `GET /api/projects` leaves it out and by-id calls 404; in the forecast API Sales get 404, Forecasting get the **redacted** form (3.2) | everything; only InfraDev edits |
| **Intel** | `MarketIntel.nda` | not listed | everything |
| **Cable draft** | `is_nda_doc` | not listed; 404 | everything |
| **Option on a confidential cable** | derived from the path | 403 for anyone without InfraDev NDA; when InfraDev NDA adds one, **the deal becomes an NDA deal** (`_nda_option_guard`) | |
| **Circuit saved into a Project with a route on a confidential cable** | derived from the primary or protect route snapshot (`nda.snapshots_use_nda_cable`: the segments' `system_id`, or their `segment_id` looked up in the stored segments) | 403 for anyone without InfraDev NDA; when InfraDev NDA saves one into a project that is not NDA, **the project is flagged `nda = true`** (`_nda_route_guard`, as `_nda_option_guard` does for options) | |

A confidential cable is "no rights held" and is never offered as a route to anyone without InfraDev NDA; with InfraDev NDA it is routed only on request (`include_nda_cables`, which also switches on Prospective cables — [`core-changes.md`](core-changes.md#3-graph-and-route-search)). Every segment of a confidential cable therefore carries ownership **`target`** (BR-79): any other value is refused, not rewritten (422 on segment create / update, a blocking error in the Cable Wizard check, a row error in bulk segments validate and a failed row in import).

### 3.2 The redaction function

`backend/app/forecast/logic.py`. `present(project, viewer, nodes, sites)` returns the opportunity as this viewer may see it, or `None` (a 404 upstream): `can_view` (an NDA deal is viewable by `sees_all`; a normal deal by `sees_all` or its owner / architect); an NDA deal for a viewer without InfraDev NDA goes through **`redact`**:

| Step | Detail |
|---|---|
| Fields removed | `_NDA_OPPORTUNITY_FIELDS` (name → "NDA deal", customer, account manager, architect, opportunity ids and names, description, notes, owner, CRM stage and commit, segment, vertical, lead class and dates, competitors, `crm_fields`, `crm_lines`, links, …) and `_NDA_SOLUTION_FIELDS` (`channel_partner`, `duplicates_solution`, prices, `auto_source`, `verified_by`) — the full list is in [`../routeforecaster/data-model.md`](../routeforecaster/data-model.md#nda-redaction-what-a-viewer-without-infradev-nda-receives) |
| Ids | deal, solution and circuit ids become **opaque** `nda-<12 hex>`: SHA-256 of `<salt>:<value>`, salt = `FORECAST_REDACTION_SALT`, else `ADMIN_KEY`, else the constant `routebuilder-forecast` — stable per deployment so Forecasting can reopen the deal |
| Names | solution names become "<A city> – <Z city>" |
| Circuits | reduced to opaque id, solution id, share, `share_overridden` and **the two route snapshots** |
| Kept | `source`, `status`, `in_forecast`, `close_quarter`, `crm_probability`, `probability_override`, dates, and per solution: end points, service, quantity, probability, RFS quarter, **`routing`** and **`auto_confidence`**; `summary` figures under the opaque ids |
| Flags | `redacted: true`, `can_edit: false` |

The list rows (`forecast/search.py` `build_row`, `_hidden`) apply the same idea: opaque id, name "NDA deal", headline "quantities only", and they hide `crm_probability` / `probability_override` for hidden deals. See [Known gaps](#known-gaps) for what the redacted form still reveals.

### 3.3 Where it is enforced, layer by layer

| Layer | Mechanism | Code |
|---|---|---|
| Network lists | `visible_systems`, `visible_segments`, `visible_nodes`, `visible_capacity` filter by `sees_nda(request)` | `backend/app/nda.py`; `api/systems.py`, `segments.py`, `nodes.py`, `capacity.py` |
| Network writes | `require_nda_to_set(request, wants_confidential)` → 403 "Only InfraDev NDA can create or change an InfraDev NDA cable." where the record is visible and only the change is NDA-only; **`require_visible(request, hidden, detail)` → 404** (the detail an unknown id gets) where the **target record is itself hidden**; `merge_validated` re-runs the model validators on `PUT` (422); `nda_ownership_error` → 422 for a segment of a confidential cable that is not `target` | nodes (create / update 403; `DELETE` of a confidential landing 404), systems (create; update when confidential, making confidential, or any `code_name`: 403; `DELETE` of a confidential cable 404), segments (create / update / delete when on a confidential cable, or moving onto one: 403; ownership not `target`: 422), capacity (create / update / delete on a segment of a confidential cable: 404) |
| Route search | `hidden_systems`, `hidden_nodes` excluded from `build_graph(exclude_systems, exclude_nodes)` unless `include_nda_cables` **and** `viewer.sees_nda`; assumed loops are built only from visible nodes and segments | `backend/app/api/routes.py`, `graph.py` |
| Bulk CSV | exports use the `visible_*` functions; `_NdaScope` refuses (403) any row naming a confidential record or making one; `full_replace` never deletes what the viewer cannot see; a segments row on a confidential cable whose ownership is not `target` is a row error in validate and a failed row in import (status `partial`, for every viewer: `_nda_ownership_problem`) | `backend/app/api/bulk.py` |
| Cable Wizard | drafts filtered by `is_nda_doc`; NDA drafts 404 / 403; checks refuse NDA type, confidential landings and code names, and a segment of an NDA cable whose ownership (its own, else the cable's default) is not `target` (blocking error on `ownership`) | `backend/app/api/cable_wizard.py`, `cable_wizard.py` |
| Projects | `_nda_hidden` filters the list; `_guard` 404s by-id writes; creating an NDA project needs InfraDev NDA; **`_nda_route_guard`** (`nda.snapshots_use_nda_cable`) → 403 for a viewer without InfraDev NDA who saves a route over a confidential cable (create project with circuits, add / update circuit; primary or protect snapshot) and flags the project `nda` when InfraDev NDA does | `backend/app/api/projects.py` |
| Forecast views | `_network(viewer)` anonymises cable, leg and landing **names** for the demand engine; `display_name`; opaque ids in `cable-exposure`; hidden deals roll into "others" in drill-down; filters on restricted dimensions never match a hidden deal | `backend/app/api/forecast_analytics.py`, `forecast/search.py`, `forecast/cable_types.py` |
| Caches | the demand-services cache key includes **`viewer.sees_nda`**, so a result built for an NDA viewer never serves anyone else | `_services_cached` |
| Exports | master export built by the same engine; raw tabs omit deals the viewer may not see; audit logged | `backend/app/forecast/export.py` |
| Sample data | load / remove is InfraDev NDA only (it includes NDA deals) | `backend/app/api/forecast_sample.py` |

`nda.sees_nda(request)` is `viewer_from_request(request).sees_nda`; **`viewer_from_request` must therefore be given every request**, including GETs (which is why the frontend sends the identity headers on every call).

### 3.4 `require_nda_to_set`

`nda.require_nda_to_set(request, wants_confidential)` raises 403 when `wants_confidential` is true and the caller lacks InfraDev NDA. Callers compute `wants_confidential` as "the **existing** record is confidential **or** the request would make one (or sets a code name)", so that a non-NDA caller can neither touch an existing confidential record nor create one.

Three more helpers in `nda.py` (2026-12-05):

- **`require_visible(request, hidden, detail)`** is for a write whose **target record is itself confidential** (delete of a cable or landing, any capacity write on a confidential cable's segment): a viewer without InfraDev NDA gets **404 with the detail an unknown id gets**, because the GET lists already leave the record out and a 403 would confirm that it exists. Use `require_nda_to_set` (403) where the record is visible and only the change is NDA-only (a route saved into a project the viewer can read). No request (a direct Python call) means no InfraDev NDA.
- **`snapshots_use_nda_cable(snapshots)`** says whether any route snapshot runs over a confidential cable, judged on each segment's `system_id` **and** on its `segment_id` against the stored segments (so a snapshot that omits or alters the system id still counts); ids are compared stripped and upper-cased. The Projects API and, by the same rule, the forecast option guard use it.
- **`nda_ownership_error(ownership, what)`** returns the message for a segment of a confidential cable whose ownership is not `target`, else `None`; callers turn it into a 422, a wizard error or a bulk row error. It is a validation error, never a silent rewrite.

`id_utils.merge_validated(model_cls, existing, changes)` is the shared piece behind the other write fix: `PUT` on nodes, segments and systems builds the record it would store (existing + the explicitly supplied fields), runs it back through the model so the validators apply, and answers 422 naming the field and the rule if the combination is one `POST` would refuse (e.g. `rfs_status` `planned` with no quarter). `model_copy(update=...)` skipped them.

## Endpoint families and their NDA behaviour

"Hidden" means as if it did not exist. **Gap** rows are explained under [Known gaps](#known-gaps).

| Family | Endpoint(s) | NDA behaviour (without InfraDev NDA) |
|---|---|---|
| Systems | `GET /api/systems` | confidential cables left out |
| | `POST` / `PUT /api/systems` | 403 to create or change a confidential cable, make one, or set a code name; `PUT` re-validates the merged record (422) |
| | `DELETE /api/systems/{id}` | **404** for a confidential cable (the answer for an unknown id) |
| Segments | `GET /api/segments` | segments of confidential cables left out |
| | `POST` / `PUT` / `DELETE` | 403 on a segment of a confidential cable, or moving one onto it; **422** when a segment of a confidential cable is not ownership `target` |
| Nodes | `GET /api/nodes` | confidential landings left out |
| | `POST` / `PUT` | 403 to create or change a confidential landing, or make one; `PUT` re-validates (422) |
| | `DELETE /api/nodes/{id}` | **404** for a confidential landing |
| Capacity | `GET /api/capacity` | rows of hidden segments left out |
| | `POST` / `PUT` / `DELETE /api/capacity` | **404** on a segment of a confidential cable. *Open (G9):* `POST` accepts any unknown `segment_id` with 201, so a hidden segment answers 404 and an unknown one 201 |
| Route search | `POST /api/routes` | hidden cables and landings never in the graph; `include_nda_cables` ignored |
| City pairs | **`GET /api/city-pairs/cities`, `POST /api/city-pairs/search`** | **not NDA-filtered (G7)** — built from `load_nodes` / `load_segments` directly; `search` always drops Prospective (`target`) segments (BR-11), which is what keeps a confidential cable's `target` segments out of it |
| Projects | `GET /api/projects` and by-id | NDA projects left out / 404; `POST` NDA project 403 |
| | `POST /api/projects` with circuits, circuit add / update | **403** for a route over a confidential cable (primary or protect snapshot, by `system_id` or `segment_id`); InfraDev NDA saving one flags the project NDA |
| Bulk | `GET /api/bulk/export/*`, `POST /api/bulk/validate/*`, `POST /api/bulk/import/*` | exports leave out hidden records; validate / import refuse hidden or confidential rows with 403; `full_replace` spares hidden rows |
| Cable Wizard | `/api/cable-wizard/*` | NDA drafts hidden (404) and unsavable (403); NDA cable and landings refused by `check`; `from-system` 404 for a hidden cable |
| Outages, notes, rules | **`GET /api/outages`, `/api/solution-notes`, `/api/rules`** | **not filtered (G7)** |
| Health | **`GET /api/health/checks`**, `/api/health` | **not filtered (G7)** — integrity findings and counts name hidden ids |
| KML | **`GET /api/kml/paths`, `/paths/{id}`, `/library`, `/versions/{id}`, `/download/{id}`** | **not filtered (G7)** — geometry and segment ids of hidden cables |
| Forecast: deals | `GET /api/forecast/opportunities[/{id}]`, `/forecast/deals` | Sales: others' deals and NDA deals 404 / absent; Forecasting: NDA deals redacted (3.2), opaque id; searches and filters on restricted dimensions never match a hidden deal |
| Forecast: writes | `PUT` / `DELETE` deal, solutions, options | NDA deal: 403/404; an option on a hidden cable 403; `nda` flag changes InfraDev only |
| Forecast: demand | `/forecast/demand`, `/demand/drilldown`, `/unmet`, `/cable-exposure`, `/price-curve` | quantities **included in totals**; cable, leg and landing **names** anonymised; hidden deals as "NDA deal · quantities" or rolled into "others"; prices of NDA deals removed. **Real ids still appear (G6)** |
| Forecast: lists | `/forecast/queue`, `/pipeline`, `/lead-analytics`, `/intel`, `/linked-groups` | NDA deals in an "NDA deals" bucket with no reasons; NDA intel hidden; NDA groups need InfraDev to change and show as "Linked NDA deals" |
| Forecast: export | `/forecast/export/master` | summary tabs include every deal's quantities; raw tabs omit hidden deals (quantities only for NDA); Customer tab Forecasting only; audit logged; cells starting `= + - @` written as text |
| Forecast: audit | `/forecast/audit` | NDA deals' events hidden |
| Forecast: sample data | `/forecast/sample-data` | InfraDev NDA only (load and remove) |
| Forecast: Target Sites, settings, alias rules | | not NDA-sensitive |
| Anchor downloads | **`GET /api/bulk/export/{table}` via the browser's download link** | **sends no identity headers (G1)**: in admin-key mode always the non-NDA view |

## Hardening done

Work completed with the Cable Wizard (commit `b0e5b0a`), on top of the first NDA implementation (`b92f1c2`, `4e4ef5c`):

| Area | What was closed | Test |
|---|---|---|
| Bulk CSV export | exports leave out confidential systems, their segments, confidential nodes and their capacity rows | `test_nda_hardening.py` (`test_exports_leave_out_nda_cables_segments_landings_and_capacity`) |
| Bulk CSV validate / import | a row that is, or would make, a confidential record, or points a segment at a confidential cable, or sets a code name → 403, nothing written; `full_replace` never deletes what the viewer cannot see | `test_a_viewer_without_nda_cannot_make_or_change_a_confidential_row_in_bulk`, `test_infradev_nda_can_still_bulk_import_nda_rows`, `test_an_ordinary_round_trip_by_a_viewer_without_nda_works_and_full_replace_spares_what_they_cannot_see`, `test_coverage_for_a_public_landing_is_still_importable_without_nda` |
| Segment writes | create / update / delete of a segment of a confidential cable, or moving one onto it, needs InfraDev NDA (ids compared stripped and upper-cased) | `test_only_infradev_nda_can_create_change_or_delete_a_segment_of_a_confidential_cable` |
| New columns round trip | the lifecycle, design-capacity, fibre-pair, consortium, `confidential` and `code_name` columns; absent columns leave stored values alone | `test_systems_csv_round_trips_the_lifecycle_and_design_columns`, `test_an_old_csv_without_the_new_columns_leaves_the_stored_values_alone`, `test_segments_csv_round_trips_lifecycle_and_design_capacity`, `test_nodes_csv_round_trips_confidential_for_infradev_nda` |
| Wizard drafts | NDA drafts invisible, unsavable, unpublishable without InfraDev NDA | `test_cable_wizard.py` (`test_an_nda_draft_is_invisible_to_everyone_without_infradev_nda`, `test_an_nda_cable_publishes_only_with_infradev_nda_and_stays_hidden`) |

A second pass (2026-12-05) closed the write-side gaps G2 and G8 and the Prospective half of G7, and added the target-ownership rule. Tests are in `test_nda_write_guards.py` (14 cases) unless stated:

| Area | What was closed | Test |
|---|---|---|
| Deleting hidden records (G2) | `DELETE /api/systems/{id}` and `DELETE /api/nodes/{id}` on a confidential target answer **404** with the same detail as an unknown id for a viewer without InfraDev NDA; nothing changes; InfraDev NDA and public records unaffected | `test_a_viewer_without_nda_cannot_delete_a_confidential_system_or_landing_and_gets_404`, `test_infradev_nda_can_still_delete_them_and_everyone_can_delete_public_records` |
| Capacity writes (G2) | create / update / delete on a segment of a confidential cable → **404** for a viewer without InfraDev NDA (ids stripped and upper-cased; same detail as a segment with no row) | `test_capacity_writes_on_a_confidential_segment_are_404_for_a_viewer_without_nda_and_change_nothing`, `test_infradev_nda_can_still_write_capacity_of_a_confidential_segment_and_everyone_can_write_a_public_one` |
| Routes saved into Projects (G8) | create / update circuit, and create-project-with-circuits, with a route over a confidential cable (primary or protect, by `system_id` or `segment_id`) → **403** without InfraDev NDA; with InfraDev NDA the project is flagged `nda = true` | `test_a_viewer_without_nda_cannot_save_a_route_over_a_confidential_cable_into_a_project` (two cases), `test_infradev_nda_can_save_such_a_route_and_the_project_then_becomes_an_nda_deal` |
| `PUT` re-validates | `PUT` on nodes, segments and systems validates the merged record (`merge_validated`): 422 naming the field | `test_put_on_a_segment_system_or_node_rejects_a_merged_record_the_model_would_refuse` |
| Confidential cable = `target` | a segment of a confidential cable with any other ownership: 422 on segment create / update (also when moving a segment onto the cable), a blocking wizard error on `ownership`, a bulk segments row error (validate) and failed row (import, status `partial`); never rewritten. `test_nda_hardening.py` now creates its NDA segment with `target` | `test_a_segment_of_a_confidential_cable_must_be_target_on_create_and_update`, `test_the_cable_wizard_blocks_an_nda_segment_that_is_not_target`, `test_bulk_segments_validate_and_import_refuse_a_non_target_segment_on_a_confidential_cable` |
| City-pair search (part of G7) | `POST /api/city-pairs/search` drops `target` segments, always (no include flag) | `test_city_pair_search_leaves_out_prospective_cables_the_way_route_search_does` |
| Ownership ranking | `pathfinder._ownership_score` reads the enum value (owned / iru 3, consortium 2, integrated_lit_lease 1, leasable 0.5, offnet_resell 0, target −1); ranking only. Not a security item; it shipped with these | `test_ownership_score_reads_the_enum_value_and_orders_every_tier`, `test_optimising_for_ownership_prefers_the_owned_route_over_the_shorter_off_net_one` |

## Known gaps

**Closed 2026-12-05:** G2 and G8, and the Prospective-cable part of G7 (see [Hardening done](#hardening-done)); their rows stay so the ids keep their meaning. **Open and new:** G14, the rest of G7, and the capacity-create oracle under G9.

**Reported by the backend work (re-verified in the code):**

| # | Gap | Effect | Fix |
|---|---|---|---|
| **G1** | The Bulk export download is a synthetic anchor click (`BulkImportPanel.tsx` `handleDownload`, `api.bulkExportUrl`); an anchor cannot send `X-Admin-Token` or the bearer token | in admin-key mode the export is always the **non-NDA** view (safe but wrong); in SSO mode a bare navigation carries no token, so the download is refused or anonymous — either way the NDA CSV cannot be downloaded in the browser | fetch with headers and save the blob (as the master export already does, `client.ts` ~line 607) |
| **G2** *(closed 2026-12-05)* | `capacity.py` create / update / delete, `DELETE /api/systems/{id}` and `DELETE /api/nodes/{id}` had **no NDA check** | a caller with the admin gate but no InfraDev NDA (an SSO app admin; or anyone in `ALLOW_OPEN_WRITES` dev mode) could change or delete a hidden cable's capacity, or delete a hidden system or landing, if they knew the id; the 204 / 404 also confirmed existence. The InfraDev NDA Cables page itself deletes through `DELETE /api/systems` | **done:** `nda.require_visible` on the target record → 404, the same answer as an unknown id (capacity: see the open oracle in G9) |
| **G3** | A hidden confidential landing on a **public** cable reads as an unknown end in Cable Review for a viewer without InfraDev NDA | the review is blocked with "unknown start / end landing" errors the viewer cannot fix; harmless but confusing | name the state explicitly |
| **G4** | Seed segment ids are mixed-case (11 of 322; `TERRESTRIAL_PH02a`) | the wizard's upper-cased lookups miss them; a review would create duplicates | normalise the seed; compare ids case-insensitively |

**Found while writing this document (verified by running the code, or by reading it where marked):**

| # | Gap | Effect | Fix |
|---|---|---|---|
| **G5** | **Redacted deals still carry end points, routing constraints and `auto_confidence`** (3.2); list rows also keep `solution_count`, service type, commercial, `protected`, `weighted_*`, close quarter | a Forecasting user can tell *where* an NDA deal runs and what it asks for; spec ALG-11 said "quantities only" | **a product decision** — [11](#11-decisions-needed) |
| **G6** | **Real ids of NDA cables leak through the forecast views.** Names are anonymised but ids are not: `/forecast/demand` group `key` is the real system / segment id (e.g. `PROJKESTREL`, `PROJKESTREL-SG-HK`) beside the label "NDA cable 1"; `/forecast/unmet` carries real ids; a **redacted deal's route snapshots hold the real `segment_id` and `system_id`** (verified: a Forecasting viewer received `PROJKESTREL`). `cable-exposure` is the exception (`nda-N`) | the cable's real id is a name in practice | give NDA cables opaque ids in every non-NDA response (the `nda-N` scheme), rewrite snapshots on redaction, or generate NDA cable ids that carry no meaning |
| **G7** | **Unfiltered endpoints**: `/api/city-pairs/cities` and `/search` (code read: they build from `load_nodes` / `load_segments` / `load_systems` with no NDA filter; since 2026-12-05 `/search` no longer offers Prospective `target` segments, which the segments of a confidential cable are, but `/cities` still lists confidential landings and a confidential cable made so after the fact with non-`target` segments (G14) would still be offered), `/api/outages`, `/api/solution-notes`, `/api/rules`, `/api/kml/*`, `/api/health/checks` (verified: the integrity findings named the hidden cable), `/api/health` counts | a viewer without InfraDev NDA can learn that hidden cables, segments or landings exist, and their ids, geometry, outages and notes | filter by `visible_*` in each, or restrict them to admins |
| **G8** *(closed 2026-12-05)* | `POST` / `PUT /api/projects/{id}/circuits` (and create-project-with-circuits) had no NDA-cable check (only the forecast option endpoints made the deal NDA) | a route over a hidden cable saved into a normal project was visible to everyone who can read that project | **done:** `_nda_route_guard` (`nda.snapshots_use_nda_cable`): 403 without InfraDev NDA; with it the project is flagged `nda` |
| **G9** | **Existence oracles**: bulk validate / import answer 403 naming the row when an id is confidential ("is an InfraDev NDA system"); `409 already exists` on creating an id that is hidden; the wizard's id-clash errors use the full network; **`POST /api/capacity` accepts any unknown `segment_id` with 201**, while a segment of a confidential cable answers 404 for a viewer without InfraDev NDA (since 2026-12-05), so the two answers tell them apart | an attacker with the admin gate can probe for hidden ids | accept for admins; otherwise answer as for a missing record (for capacity: require the segment to exist, 404 for both) |
| **G10** | The opaque-id salt falls back to a **constant** when neither `FORECAST_REDACTION_SALT` nor `ADMIN_KEY` is set (SSO deployments with no admin key) | opaque ids become guessable from a deal id | require the salt in SSO mode |
| **G11** | `include_nda_cables` also switches on Prospective cables (`include_target_cables = request.include_target_cables or allow_nda`, `routes.py`) | an NDA viewer asking for NDA cables gets every Prospective cable too | decouple |
| **G12** | Admin-key mode: the shared key is also InfraDev NDA; `ALLOW_OPEN_WRITES=true` makes **every caller** hold all three personas, reads included, and nothing prevents setting it in production (BACKLOG 4.4) | no separation at all | SSO only; fail startup if both a deployed `DATABASE_URL` and `ALLOW_OPEN_WRITES` are set |
| **G13** | The page "Cable wizard" is offered to Forecasting but its writes need the admin gate (2.2) | confusing 403s in SSO mode | align the nav with the gate, or give Forecasting a scoped write permission |
| **G14** | **A cable can be made confidential while it still has non-`target` segments.** `PUT /api/systems/{id}` with `confidential: true` and a bulk systems import that sets `confidential` check the caller's NDA but not the cable's segments (the `target` rule of BR-79 is enforced on the segment side only) | the cable keeps `owned` / `iru` … segments, which rank and count as held rights when InfraDev NDA routes over it, and `/api/city-pairs/search` still offers it; every later segment write that changes its ownership or cable is 422 until the value is `target`, and a Cable Review shows a blocking ownership error on each such segment | refuse (422) making a cable confidential while any of its segments is not `target`, naming them (reuse `nda_ownership_error`), in `PUT /api/systems` and the bulk systems import; or offer to set them to `target` explicitly |

## 7. Threat notes

| Threat | Today | Notes |
|---|---|---|
| A Forecasting user infers an NDA cable from totals or ids | possible (G5, G6) | the product accepts totals including NDA demand (BR-09); ids are the avoidable part |
| A Sales user reads others' pipeline through aggregates | blocked: slicing or grouping by people, stage, text → 403 (BR-29) | tested in `test_forecast_search.py` |
| A client omits the identity headers to look "unknown" | gets Sales / no InfraDev NDA — default deny | admin-key mode: a caller can **claim** any name; ownership is advisory |
| A user without the key sets `X-Forecast-View-As` to gain a persona | cannot: it only removes | `test_view_as_only_removes_roles` |
| Cache poisoning across viewers | the services cache key includes `sees_nda`; derived per-deal figures do not depend on the viewer | a rebuild with a shared cache must keep both |
| CSV / formula injection in exports | master export writes cells starting `= + - @` as text; bulk export uses `_csv_safe` | BR-58 |
| SQL injection through table names | identifiers allow-listed (`_safe_ident`) | architecture |
| Partial writes exposing a half-built cable | drafts live outside the network; publish restores the snapshot on failure | [`cable-wizard.md`](cable-wizard.md#8-publish) |
| Replay / enumeration of opaque ids | salted hash; weak only if the salt is the constant (G10) | |
| Overload of exempt POSTs (route search) | per-IP sliding window, in memory, per process | `RATE_LIMIT_PER_MINUTE` |

## 8. Tests

| Concern | Tests (`backend/tests/`) |
|---|---|
| Persona and NDA basics | `test_forecast_phase1.py` (`test_nda_detail_never_reaches_anyone_without_infradev`, `test_only_infradev_can_flag_a_deal_nda`, `test_view_as_only_removes_roles`, `test_sales_edits_own_deals_only_and_forecasting_edits_all`, `test_sales_writes_need_a_name_but_not_the_admin_key`) |
| Cables and NDA | `test_forecast_cables.py` (`test_only_infradev_nda_can_make_a_confidential_cable`, `test_the_public_network_lists_leave_out_a_confidential_cable_for_anyone_without_infradev_nda`, `test_a_confidential_cable_is_never_routed_over_unless_infradev_nda_asks`, `test_an_option_on_a_confidential_cable_is_infradev_nda_only_and_makes_the_deal_an_nda_deal`, `test_demand_on_a_confidential_cable_is_counted_but_named_only_for_infradev_nda`, `test_a_confidential_cable_shows_its_code_name_only_to_infradev_nda`, `test_only_infradev_nda_can_make_or_change_a_confidential_landing`) |
| Hardening | `test_nda_hardening.py` (section 5), `test_nda_write_guards.py` (14 cases: 404 deletes and capacity writes, route-in-Project guard, `PUT` re-validation, the `target` rule in segments, wizard and bulk, ownership ranking, city-pair Prospective exclusion) |
| Search, export, queue, leads | `test_forecast_search.py`, `test_forecast_export.py`, `test_forecast_leads.py`, `test_forecast_phase2_4.py` (BR-09 rows in [`../routeforecaster/business-rules.md`](../routeforecaster/business-rules.md)) |
| Wizard | `test_cable_wizard.py` (draft visibility, NDA publish, guards) |
| SSO | `test_oidc.py`, `test_okta_auth.py`, `test_entra_auth.py` |
| **Not tested** | G1, G3, G6, G7, G10, G11, G14, and the capacity-create oracle in G9 (G2 and G8 are covered by `test_nda_write_guards.py`) |

## 9. Code map

| Concern | Path (`symbol`) |
|---|---|
| Personas, viewer | `backend/app/forecast/access.py` (`Viewer`, `viewer_from_request`, `require_identity`, `require_role`) |
| Visibility helpers | `backend/app/nda.py` (`sees_nda`, `visible_*`, `hidden_system_ids`, `require_nda_to_set`, `require_visible`, `snapshots_use_nda_cable`, `nda_ownership_error`); `backend/app/id_utils.py` (`merge_validated`) |
| Redaction and ownership | `backend/app/forecast/logic.py` (`redact`, `present`, `can_view`, `can_edit`, `owns`, `_opaque`, `_NDA_OPPORTUNITY_FIELDS`, `_NDA_SOLUTION_FIELDS`) |
| Row redaction | `backend/app/forecast/search.py` (`build_row`, `_hidden`, `_system_badges`) |
| View anonymisation | `backend/app/api/forecast_analytics.py` (`_network`, `cable_exposure_view`, `_deal_label`); `backend/app/forecast/cable_types.py` (`display_name`) |
| Guards | `backend/app/main.py` (`auth_guard`, `_persona_gated`, `_sso_auth_check`) |
| Bulk | `backend/app/api/bulk.py` (`_NdaScope`, `_refuse_nda_rows`, `_refuse_nda_system_cells`) |
| Option and route guards | `backend/app/api/forecast.py` (`_nda_option_guard`, `_uses_nda_cable`); `backend/app/api/projects.py` (`_nda_route_guard`) |
| Frontend | `frontend/src/api/client.ts` (`authHeaders`, `forecastHeaders`); `components/forecast/NdaCablesTab.tsx`; `components/forecast/DemandShell.tsx` (`navFor`) |

## 10. Rebuild notes

- Reuse the **function boundary**: `viewer`, `visible_*`, `redact`, `require_nda_to_set`, `require_visible`; call them from every handler and make a **linter-checkable rule** that no handler returns network records without going through them (the gaps G2 and G8, now closed, and G7 were all handlers that forgot).
- Enforce NDA in **one query layer** if the rebuild has one (row-level security or a view that already excludes confidential rows), rather than per handler.
- Decide the opaque-id scheme once and apply it to *every* output that names a cable, segment, landing or deal (G6).
- Keep the cache key rule: viewer NDA flag plus data version.
- Never let a persona endpoint write reference data, and never let the admin gate imply InfraDev NDA (the POC conflates them in admin-key mode only).
- Audit reference-data writes as well as forecast writes.
- Re-run the leak checks in section 8 against the rebuild: for each of the endpoint families in section 4, call it as Sales, Forecasting-without-NDA and InfraDev with a confidential cable, landing and deal in the data and assert that no real name, real id or geometry appears for the first two.

## 11. Decisions needed

For the product owner, **before a rebuild**:

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D1 | **What may a redacted NDA deal reveal to Forecasting?** Today: end points, routing constraints, `auto_confidence`, the two route snapshots (real segment and system ids), service type, commercial, protected, quantities, probability and quarters (G5, G6) | (a) **quantities only** (the original ALG-11): totals stay honest but a deal can no longer be shown on a path or on the map; (b) quantities + **city-level** end points + anonymised path (`nda-N` ids); (c) as built | (b), with the route snapshots rewritten to opaque ids; drop `routing` and `auto_confidence` |
| D2 | Should real ids of NDA cables appear in any non-NDA response (demand keys, unmet, snapshots)? | never / only opaque | never (fix G6) |
| D3 | Who may use the Cable Wizard and bulk tools? Forecasting sees the page, only admins can save | admin only / Forecasting write scope for public cables | a scoped permission for public cables; NDA stays InfraDev |
| D4 | Are the unfiltered endpoints (G7) in scope for NDA? | filter / admin-only / accept | filter |
| D5 | Is admin = InfraDev NDA acceptable in the rebuild's identity model? | yes (key holder) / no | no: separate groups |
| D6 | Should drafts be per author? | shared (POC) / author only | author plus Forecasting and InfraDev override |
