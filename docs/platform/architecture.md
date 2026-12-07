# Platform architecture

RouteSuite is **three parts on one platform**: **RouteBuilder** (route finding and the network model), **RouteForecaster** (demand forecasting on that network) and the **Cable Wizard / reference-data tooling** (how the network model is maintained). They share one backend process, one storage layer, one identity layer, one API client and one map component; they are two single-page applications (two HTML entry points) over one API.

Related: [`../README.md`](../README.md) (map, conventions) · [`reference-data.md`](reference-data.md) · [`cable-wizard.md`](cable-wizard.md) · [`security-and-nda.md`](security-and-nda.md) · [`core-changes.md`](core-changes.md) · [`../routeforecaster/ui-and-pages.md`](../routeforecaster/ui-and-pages.md) · [`../routeforecaster/rebuild-guide.md`](../routeforecaster/rebuild-guide.md) · [`../../DEVELOPER_GUIDE.md`](../../DEVELOPER_GUIDE.md) (core handover, how-to recipes).

Status tags and "must / does" wording follow [`../README.md`](../README.md#conventions-every-document-follows). Everything below is **[Built]** unless tagged.

## Contents

1. [The suite as three parts](#1-the-suite-as-three-parts)
2. [Runtime stack](#2-runtime-stack)
3. [Component diagram](#3-component-diagram)
4. [Page entry points](#4-page-entry-points)
5. [Request flow and middleware](#5-request-flow-and-middleware)
6. [Identity headers](#6-identity-headers)
7. [Storage: two modes, one pattern](#7-storage-two-modes-one-pattern)
8. [Caches and their invalidation](#8-caches-and-their-invalidation)
9. [Deployment](#9-deployment)
10. [Configuration](#10-configuration)
11. [Performance notes](#11-performance-notes)
12. [Code map](#12-code-map)
13. [Tests](#13-tests)
14. [Rebuild notes](#14-rebuild-notes)
15. [Limitations](#15-limitations)

---

## 1. The suite as three parts

| Part | Entry point | What it owns | Reads / writes the network model |
|---|---|---|---|
| **RouteBuilder** | `frontend/index.html` → `frontend/src/main.tsx` → `App.tsx` | route search (`/api/routes`), city pairs, network explorer, projects and circuits, SLD export, outages, hazards, ships, KML library | reads; writes only through the editors below |
| **RouteForecaster** | `frontend/forecaster.html` → `frontend/src/demand/main.tsx` → `DemandApp.tsx` → `components/forecast/DemandShell.tsx` | opportunities, solutions, circuit options, demand views, Target Sites, cable types, NDA cables page | reads (nodes, segments, systems, capacity); never edits circuits (BR-49); writes cables only via the Cable Wizard page |
| **Reference-data tooling** | `RefDataModal.tsx`, `NetworkEditor.tsx`, `CableImportWizard.tsx`, `cablewizard/*`, `BulkImportPanel.tsx`, `KmlLibrary.tsx` | creating and correcting nodes, segments, systems, capacity, rules, outages, notes | writes ([`reference-data.md`](reference-data.md)) |

The coupling between the two applications is deliberately thin: shared infrastructure (sign-in, `frontend/src/api/client.ts`, `types/index.ts`, theme, the `Map.tsx` component) and **two `sessionStorage` notes** (`rb.demandState`, `rb.showRoute`, plus `rb.demandReturn` and `rb.addToSolution`) that carry a person between the apps (BR-49). A Project is both a RouteBuilder project and a forecast opportunity ([`../routeforecaster/data-model.md`](../routeforecaster/data-model.md)).

## 2. Runtime stack

| Layer | Technology | Notes |
|---|---|---|
| Frontend | React 18 + TypeScript + Vite; Leaflet (`react-leaflet`) with optional Google tiles; inline style objects with theme tokens (`theme.ts`) | two built pages (Vite `rollupOptions.input`: `main`, `forecaster`); static portal `public/suite.html`; no server-side rendering |
| Backend | FastAPI (Python 3.12), networkx for route search, psycopg2, pydantic v2 | one process; routers in `backend/app/api/*.py`, mounted under `/api` in `main.py` |
| Storage | PostgreSQL (JSONB document tables) **or** JSON files in `backend/data/` | chosen at runtime by `DATABASE_URL` (section 7) |
| Auth | shared admin key (default), Okta or Entra ID SSO | `AUTH_MODE` / `VITE_AUTH_MODE`; guards and identity in section 5 and 6 |
| Tests | pytest (`backend/tests`), Node scripts for the browser logic (`frontend/scripts`) | section 13 |

There are **no background workers or queues**. Long work runs in the request, or (sample data load only) in a daemon thread inside the API process whose status lives in process memory (`backend/app/api/forecast_sample.py`). The one persistent background task is ShipTracker's AIS client, started in the FastAPI `lifespan` (`main.py`).

## 3. Component diagram

```
 Browser
 ┌───────────────────────────────────────────────────────────────────────────────┐
 │ suite.html (portal) ── index.html ─▶ RouteBuilder SPA   (App.tsx)             │
 │                    └── forecaster.html ─▶ RouteForecaster SPA (DemandShell)   │
 │                                                                               │
 │  shared: AuthGate/AuthProvider · api/client.ts · types/index.ts · theme.ts    │
 │          Map.tsx (+ DemandMapLayer) · cablewizard/* · fullViewChrome.tsx      │
 │                                                                               │
 │  RouteBuilder ──(sessionStorage notes rb.showRoute / rb.addToSolution)──▶ RouteForecaster │
 └───────────────┬───────────────────────────────────────────────────────────────┘
                 │ HTTPS  /api/*   headers: Authorization (SSO) | X-Admin-Token,
                 │                          X-Forecast-User, X-Forecast-View-As
 ┌───────────────▼───────────────────────────────────────────────────────────────┐
 │ FastAPI process (backend/app/main.py)                                         │
 │  middleware (outer→inner): CORS · request_context · security_headers ·        │
 │                            BodySizeLimit · auth_guard                         │
 │                                                                               │
 │  routers ── core: nodes segments systems capacity rules routes city_pairs     │
 │             outages outage_parser projects config health bulk kml …           │
 │          ── wizard: cable_wizard ──▶ app/cable_wizard.py                      │
 │          ── forecast: forecast forecast_crm forecast_search forecast_analytics│
 │             forecast_queue forecast_pipeline forecast_groups forecast_leads   │
 │             forecast_export forecast_sample ──▶ app/forecast/*                │
 │                                                                               │
 │  cross-cutting: nda.py (visibility) · forecast/access.py (personas)           │
 │                 id_utils.py · rfs.py · graph.py + pathfinder.py (route search)│
 │                                                                               │
 │  data_loader.py  ── process cache ── _use_db()? ──┐                           │
 └───────────────────────────────────────────────────┼───────────────────────────┘
                                                     ▼
                         PostgreSQL (id, data JSONB)   or   backend/data/*.json
```

## 4. Page entry points

| URL | File | Behaviour |
|---|---|---|
| `/suite.html` | `frontend/public/suite.html` | static RouteSuite portal: cards for RouteBuilder, NetworkExplorer, RouteForecaster |
| `/` | `frontend/index.html` | RouteBuilder (modes: RouteBuilder, NetworkExplorer, Network Editor, admin-gated); top bar link "RouteForecaster ↗" |
| `/forecaster.html` | `frontend/forecaster.html` | RouteForecaster; same `AuthProvider` + `AuthGate` as RouteBuilder |
| `/demand.html` | `frontend/public/demand.html` | **redirect** to `/forecaster.html` keeping `search` and `hash` (the app was called RouteDemand; old bookmarks and "back to" notes still land here) |
| `/forecaster`, `/demand` | `frontend/vercel.json` rewrites | to `/forecaster.html`; everything else rewrites to `/index.html` |

Both HTML files load `public/rb-global.css` (global focus ring, scrollbars, selection; it replaced the inline `<style>` that used to sit in `index.html`). Leaflet's CSS is imported by each entry script and bundled, not fetched from a CDN. A rebuild with one SPA and a router is fine; what must survive is the one-way, two-note handover of BR-49 and the redirect for old links.

## 5. Request flow and middleware

A request enters through the middleware chain in `backend/app/main.py`. Registration order is deliberate; **CORS must stay outermost** (a short-circuit 401/403/429 from the guard would otherwise leave without `Access-Control-Allow-Origin`, and the browser would report it as an opaque "Failed to fetch").

| # | Middleware | Does |
|---|---|---|
| 1 (outermost) | `CORSMiddleware` | `ALLOWED_ORIGINS`; exposes `X-Request-ID` |
| 2 | `request_context` | correlation id (reuses a sanitised inbound `X-Request-ID`), one access-log line per request (method, path, status, duration, id, IP — never headers, query or body) |
| 3 | `security_headers` | CSP `default-src 'none'`, `nosniff`, `X-Frame-Options: DENY`, referrer policy, HSTS |
| 4 | `BodySizeLimitMiddleware` | 413 over `MAX_BODY_BYTES` (default 25 MB), counted on bytes received |
| 5 (innermost) | `auth_guard` (the older name `admin_write_guard` still appears in comments) | admin-key or SSO check, rate limit of exempt POSTs |

**`auth_guard` rules**

| Mode | Gated | Passes without the admin token |
|---|---|---|
| admin key (default) | every `POST/PUT/PATCH/DELETE` must carry `X-Admin-Token` equal to `ADMIN_KEY` (constant-time compare). No `ADMIN_KEY` and no `ALLOW_OPEN_WRITES=true` → **503** fail-closed | reads; `_EXEMPT_WRITE_PATHS` (below); `/api/forecast/*` writes |
| `okta` / `entra` | **every** request needs a valid bearer token (401 / 503 if the provider is not configured); a write additionally needs the admin group / role (403) | `_SSO_PUBLIC_PATHS` (`/api/health`, `/api/health/live`, `/api/auth/config`); exempt POSTs and `/api/forecast/*` need a session but not the admin role |

- **Exempt read-style POSTs** (`_EXEMPT_WRITE_PATHS`): `/api/routes`, `/api/nlp/parse`, `/api/city-pairs/search`, `/api/feature-requests`, `/api/auth/verify`. They are queries that happen to use POST; they are rate limited per client IP instead (`RATE_LIMIT_PER_MINUTE`, default 120, in-memory sliding window, per process).
- **Persona-gated writes** (`_persona_gated`): any path starting `/api/forecast/` (or equal to `/api/forecast`) skips the admin-only gate, because those handlers apply the persona rules themselves (`backend/app/forecast/access.py`: Sales edit their own deals without being admins). SSO mode still requires a session. **Everything else that writes the network model — including `/api/cable-wizard/*`, `/api/bulk/*`, `/api/projects` — is behind the admin gate.**
- In SSO mode the guard stores `request.state.sso_claims` and `request.state.sso_is_admin`; `viewer_from_request` reads them. This is why identity is available on GETs in SSO mode but, in admin-key mode, only if the client sends the headers on the GET itself (section 6, and the export gap in [`security-and-nda.md`](security-and-nda.md#known-gaps)).

**Typical flow, a route search.** `SearchForm.tsx` → `api.findRoutes()` → `POST /api/routes` (exempt, rate limited) → `search_routes` (`backend/app/api/routes.py`) loads cached nodes / segments / rules / capacity / outages, applies the NDA and Prospective filters, optionally adds assumed loops, `build_graph` (`graph.py`) → `find_routes` (`pathfinder.py`) → `RouteResponse`. **Typical flow, a forecast read.** `GET /api/forecast/demand` → `_filters` builds a `Filters` object from the viewer → `_services_cached` returns the demand services for the current data → the endpoint aggregates and serialises ([`../routeforecaster/demand-views.md`](../routeforecaster/demand-views.md)).

## 6. Identity headers

| Header | Sent by | Meaning | Honoured |
|---|---|---|---|
| `Authorization: Bearer …` | `api/client.ts` (`authHeaders`) in SSO modes, every request | the SSO session; claims give user, groups, roles | `auth_guard` |
| `X-Admin-Token` | `api/client.ts` after the user unlocks admin mode (admin-key mode) | the shared admin key | `auth_guard` for writes; `forecast/access.py` (`_admin_key_holder`) to make the caller hold **all three personas** on every request, GETs included |
| `X-Forecast-User` | `api/client.ts` (`forecastHeaders`), URL-encoded | self-declared name in admin-key mode (advisory); ignored for identity in SSO mode | `forecast/access.py` (`_admin_key_viewer`), truncated to 80 chars |
| `X-Forecast-View-As` | `api/client.ts`, e.g. `sales,forecasting` | intersect the caller's personas with this list; can only **remove** | `viewer_from_request` |

The frontend sends the forecast headers on **every** call (not only forecast calls) because the shared endpoints (`/api/nodes`, `/api/systems`, `/api/segments`, `/api/capacity`, `/api/projects`, `/api/bulk/export/*`, `/api/routes`) also decide NDA visibility from them. A client that omits them is treated as a viewer without InfraDev NDA. Who holds which persona and how roles resolve: [`security-and-nda.md`](security-and-nda.md#2-identity-and-personas).

## 7. Storage: two modes, one pattern

`backend/app/data_loader.py` is the **only** place that reads or writes data. `_use_db()` is `bool(app.db.DATABASE_URL)`, evaluated on every call (imported lazily so tests can flip it): set → PostgreSQL; unset → files in `backend/data/`. Both modes return the same pydantic models and have the same function names, so no router knows which is active.

**The document-table pattern.** Every collection is a table `(<pk> TEXT PRIMARY KEY, data JSONB)`; the model is `model_dump()`-ed into `data`. Adding a field to a model needs **no migration** (old rows get the default); adding a **table** needs an entry in `backend/app/db.py` (`_CREATE_SQL`, a `CREATE TABLE IF NOT EXISTS`) **and** in `data_loader._ALLOWED_IDENTIFIERS` (a SQL-identifier allow-list; `_safe_ident` raises for anything else — the injection guard). In file mode a missing file means "empty" for the forecast tables.

| Write granularity | Functions | Use |
|---|---|---|
| Replace the whole collection | `save_nodes`, `save_systems`, `save_segments`, `save_capacity`, `save_outages`, `save_rules`, … | bulk import, Cable Wizard commit, legacy single-record endpoints (load-all, mutate, save-all) |
| One row | `upsert_*`, `delete_*_row` | projects, target sites, drafts, roles, settings |
| Many rows, one transaction | `_db_upsert_many` / `_file_upsert_many`; `upsert_projects`, `append_forecast_audit`, `delete_projects` | CRM import, sample data, audit |

New tables added by the forecaster and wizard: `target_sites`, `cable_drafts`, `forecast_roles` (key column `username`; `user` is reserved in PostgreSQL), `forecast_audit`, `forecast_settings`, `forecast_alias_rules`, `forecast_intel`, `forecast_imports`, `forecast_linked_groups`, `forecast_unmapped_codes`, `forecast_enrich_runs`. The seven `forecast_*` document tables go through `load_forecast_docs` / `upsert_forecast_doc` / `delete_forecast_doc` (`_FORECAST_DOC_TABLES`). Field-level detail: [`../routeforecaster/data-model.md`](../routeforecaster/data-model.md#storage).

**Gotcha.** The single-record network endpoints (`/api/nodes`, `/segments`, `/systems`, `/capacity`) are load-all / mutate / save-all, so two concurrent edits to *different* rows can lose one (the finding-#1 pattern; projects and the forecast tables use row-level upserts instead). The Cable Wizard publish takes a process-wide lock (`_publish_lock`) for the same reason but only serialises wizard publishes.

## 8. Caches and their invalidation

| Cache | Where | Keyed on | Invalidated by |
|---|---|---|---|
| Collections (`nodes`, `segments`, `systems`, `capacity`, `outages`, `rules`, `config`, `projects`, `target_sites`, `cable_drafts`, forecast tables …) | `data_loader._cache` (process-wide dict) | collection name | `_bust(key)` — called at the **start** of every save / upsert / delete, so even a write that fails part-way forces a re-read. Next `load_*` rebuilds the list (a **new list object**) |
| Projects | same dict | `"projects"` | **not** busted by row writes: `_cache_project`, `upsert_projects`, `delete_project_row` patch the cached list in place of re-reading (with thousands of deals a re-read per save would cost seconds); `save_projects` and `delete_projects` (file mode) still bust. Every patch builds a **new list**, so identity-keyed caches see it |
| Reference lookup for deal search | `forecast/search._ref_cache` | `(id(nodes), id(segments), id(systems), id(target_sites))` | the lists are rebuilt on any reference write → new ids |
| Per-deal derived figures | `forecast/search._derived` | project id; valid only while `hit[0] is p` (the same `Project` object) **and** the reference key matches | an edit produces a new object |
| Demand services | `api/forecast_analytics._svc_cache` (max 6 entries, cleared when over) | `(id(projects), id(segments), id(capacity), id(target_sites), id(systems), settings JSON, viewer.sees_nda, include_won, include_watchlist, assume_sites, assume_cables)`; a hit also requires `hit[0] is projects` | any write that replaces one of the lists |
| Rate-limit buckets | `main._rate_buckets` | client IP | sliding window, periodic sweep, capped at `RATE_LIMIT_MAX_BUCKETS` |

**The `id()`-keyed pattern and its rules.** The forecast caches do not hash data; they compare the **identity** of the lists `data_loader` returns, which is cheap and exactly as fresh as the loader. This is correct only if:

1. every write goes through `data_loader` (which busts / replaces the list), never by mutating a returned list in place (a mutation would not change the id and the caches would serve stale results);
2. a new list can never be given the id of a list a cache still keys on. `_svc_cache` holds a strong reference only to `projects` (hence the `is` check); the other lists are only held by the key's integer, so after garbage collection a new list *could* reuse an id. The Cable Wizard `commit` therefore re-reads nodes, systems and segments **while it still holds the pre-write snapshot lists** (`backend/app/cable_wizard.py`, `commit`) so the new lists are allocated while the old ones are alive and cannot share an id;
3. `sees_nda` is part of the services key (a cached result built for an NDA viewer must never serve anyone else). The per-deal `_derived` entries do not depend on the viewer.

A rebuild that uses an external cache must key on a **data version** (a counter bumped by every write to nodes, segments, systems, capacity, projects, target sites, settings) plus the viewer's NDA flag; see the rebuild notes.

Caches are **per process**. With more than one worker, a write in one process is not seen by another until it restarts (the POC assumes one process; see limitations).

## 9. Deployment

As in [`../../DEVELOPER_GUIDE.md`](../../DEVELOPER_GUIDE.md) section 6; nothing about deployment changed except what is listed here.

| Piece | Where | Trigger | Notes |
|---|---|---|---|
| Frontend (both pages) | Vercel | push to `main` | `frontend/vercel.json` rewrites `/forecaster` and `/demand` to `forecaster.html`; `VITE_*` variables are baked in at build time |
| Backend | Railway (`backend/Dockerfile`, `railway.toml`) | push to `main`; migrations run on boot (`init_db`) | runs as non-root `appuser`; `data/` must be writable for file mode and `POST /api/health/admin/dump-to-json` |
| Database | Railway Postgres | `DATABASE_URL` | `DB_SSLMODE` (default `prefer`); the new tables are created by `CREATE TABLE IF NOT EXISTS` at boot |

New backend dependency: `httpx` (test client), `backend/requirements.txt`. New frontend scripts: `npm run test:parser`, `npm run test:wizard` (`frontend/package.json`). The forecaster adds environment variables `FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`, `FORECAST_DEFAULT_SALES`, `FORECAST_REDACTION_SALT` ([`security-and-nda.md`](security-and-nda.md#2-identity-and-personas)); the AI outage parser flag `OUTAGE_PARSER_ENABLED` and `VITE_ENABLE_OUTAGE_PARSER`, and `VITE_ENABLE_NLP`, were removed (the readers are rule-based and always on; `NLP_ENABLED=true` still mounts the unused `/api/nlp/parse`).

## 10. Configuration

`GET /api/config` returns the whole **config document** (one row, key `main`, or `config.json`); `PUT /api/config` (admin) writes only the keys it recognises and validates before writing (`backend/app/api/config.py`).

| Key | Type | Default | Meaning | Added by |
|---|---|---|---|---|
| `on_net_ownership` | list of ownership values | `["owned","consortium","iru"]` | which ownership tiers count as on-net for map styling and the on-net filter | core |
| `maps_provider` | `osm` \| `google` | — | basemap | core |
| `ship_tracking` | object | — | ShipTracker sources and limits (validated by `shiptracker/hub.py`) | core |
| **`our_owners`** | list of strings | `["Telstra"]` (`forecast/local_loops.DEFAULT_OWNERS`) | whose sites are "ours": a node whose `owner` starts with one of these names (case-insensitive) is ours; a node with no owner is ours unless off-net. Drives **assumed local loops** (BR-69) and the "landing is not ours" wizard warning | forecaster |

Forecast settings (bands, horizon, currency, stale days, CRM columns) are **not** in this document; they are `ForecastSettings` rows ([`../routeforecaster/data-model.md`](../routeforecaster/data-model.md#supporting-records)).

Feature flags that remain: `HAZARDS_ENABLED`, `SCM_ENABLED`, `CABLE_IMPORT_RESEARCH_ENABLED` (each `false` unmounts its router), `NLP_ENABLED` (opt-in). Security variables are catalogued in [`../../SECURITY_REVIEW.md`](../../SECURITY_REVIEW.md).

## 11. Performance notes

Route search is the one expensive operation, and the forecaster calls it **many times per solution** (the Option Finder runs a search per pairing of candidate nodes). The cost drivers, in order:

| Driver | Where | Effect |
|---|---|---|
| **Yen enumeration** | `pathfinder.find_routes` uses `networkx.shortest_simple_paths` to stream up to `candidate_pool` (default **1,000**) loopless paths, each checked against interconnect rules | the dominant cost; grows with the number of near-equal paths, which on a subsea network are mostly **backhaul variants of the same wet core** |
| `candidate_pool` | `RouteRequest.candidate_pool` (20–1000; `routes.py` passes `request.candidate_pool or 1000`) | the finder asks for **400** for stages 2–3 because it keeps one route per distinct wet core and never needs 1,000 variants |
| **`subsea_only`** | `routes.py` drops every terrestrial segment (and the assumed loops) before the graph is built | landing station to landing station, a city-pair question, with no backhaul variants; used for finder stage 1 at the full pool |
| `include_assumed_loops` | adds virtual `LOOP:` segments from each leased partner landing to each of our sites in the city | more edges, more variants; off by default; stage 1 leaves them out |
| Diversity pairing | for each selected primary a second search on a pruned graph | roughly doubles cost for protected solutions |
| Graph build | `build_graph` on every request, from the cached lists | linear in segments; small next to enumeration |
| Demand services | `_services_cached` | computed once per data version; a slider drag or tab change re-asks with identical inputs and hits the cache |

**Measured (recorded by the POC author on the POC dataset, 2026-12-04; not a benchmark suite):** one full node-pair search took about **2.2 s**; `candidate_pool = 400` plus a subsea-only first stage was **5–9× faster** for the same distinct wet-core options; the subsea stage is about **a second per pair**. The repository holds these only as comments (`frontend/src/components/forecast/finderSearch.ts`) and one coarse assertion: `test_subsea_only_routes_have_no_terrestrial_segment_and_are_faster` (`backend/tests/test_route_subsea_only.py`: subsea-only is not slower than 3× the full search). Staging and the finder's use of these switches: [`../routeforecaster/option-finder-and-parsers.md`](../routeforecaster/option-finder-and-parsers.md). A rebuild **must** re-measure on its own network.

Other scale notes: deal lists are one page of slim rows with server-side search and facets (BR-29); saving one deal rewrites its whole Project document; the demand engine recomputes on a cache miss — see [`../routeforecaster/deals-ingest-and-scale.md`](../routeforecaster/deals-ingest-and-scale.md#scale).

## 12. Code map

| Concern | Path (`symbol`) |
|---|---|
| App wiring, middleware, router registration | `backend/app/main.py` (`auth_guard`, `_EXEMPT_WRITE_PATHS`, `_persona_gated`, `_sso_auth_check`, `BodySizeLimitMiddleware`) |
| Storage and caches | `backend/app/data_loader.py` (`_use_db`, `_bust`, `_load_simple`, `_FORECAST_DOC_TABLES`, `_ALLOWED_IDENTIFIERS`, `_cache_project`); `backend/app/db.py` (`_CREATE_SQL`, migrations) |
| Route search | `backend/app/api/routes.py` (`search_routes`); `backend/app/graph.py` (`build_graph`); `backend/app/pathfinder.py` (`find_routes`) |
| Identity and NDA | `backend/app/forecast/access.py` (`viewer_from_request`); `backend/app/nda.py` |
| Config | `backend/app/api/config.py`; `backend/app/data_loader.py` (`load_config`) |
| Forecast caches | `backend/app/forecast/search.py` (`_reference`, `_derive`); `backend/app/api/forecast_analytics.py` (`_services_cached`) |
| Frontend entry points | `frontend/index.html`, `frontend/forecaster.html`, `frontend/public/demand.html`, `frontend/public/suite.html`, `frontend/vercel.json`, `frontend/vite.config.ts`, `frontend/src/main.tsx`, `frontend/src/demand/main.tsx` |
| API client and identity headers | `frontend/src/api/client.ts` (`authHeaders`, `forecastHeaders`, `setForecastIdentity`) |

## 13. Tests

| Concern | Test |
|---|---|
| Route search switches | `backend/tests/test_route_subsea_only.py`; `test_forecast_cables.py` (`test_route_search_uses_assumed_loops_only_when_asked_and_a_loop_is_a_terrestrial_hop`, `test_a_confidential_cable_is_never_routed_over_unless_infradev_nda_asks`); `test_forecast_phase1.py` (`test_route_search_excludes_target_cables_unless_asked`) |
| Auth guard and SSO | `test_oidc.py`, `test_okta_auth.py`, `test_entra_auth.py` (core); `test_forecast_phase1.py` (`test_sales_writes_need_a_name_but_not_the_admin_key`) |
| Storage round trips | `test_data_integrity.py`, `test_shiptracker_data_loader.py` (core); each forecast test file exercises the new tables in file mode |
| Wizard commit and cache refresh | `test_cable_wizard.py` (`test_commit_restores_the_snapshot_when_a_later_write_fails`, `test_a_failed_write_during_publish_leaves_the_network_as_it_was`) |

Run: `cd backend && python3 -m pytest tests/ -q`; browser logic: `cd frontend && npm run test:parser && npm run test:wizard`; types: `npx tsc --noEmit`.

## 14. Rebuild notes

- **Keep the layering**: one storage module, routers that never touch storage directly, and visibility decided in one place (`nda.py`, `forecast/access.py`). The POC's strength is that NDA and persona checks are *functions called by handlers*, not scattered conditions.
- **Replace the identity layer, keep its interface.** `viewer_from_request` returns `{user, roles, sees_all, sees_nda, app_admin}`; a rebuild supplies the same from its SSO. **SSO must be required**: the admin-key mode's self-declared name is advisory only.
- **Replace the process caches** with a data-version scheme if running more than one worker. The correctness rule is: any write bumps the version; a cached demand result is keyed on version and `sees_nda`.
- **Keep the persona-gated path split** (everything under `/api/forecast/` authorises per persona; everything that edits the network model needs the admin gate) or replace it with explicit per-endpoint permissions — but never let a persona endpoint write reference data.
- **Normalise storage** if desired ([`../routeforecaster/data-model.md`](../routeforecaster/data-model.md#storage)); the JSONB document pattern is a convenience, not a requirement. If you keep it, keep the identifier allow-list.
- **Exempt POSTs.** Route search is a POST for body size; keep it readable by any authenticated user and rate limited. Add `/api/forecast/solution-parse` and the wizard's `/estimate` and `/check` to the same class of "reads that use POST" if the internal gateway distinguishes methods (in the POC `/api/cable-wizard/*` POSTs sit behind the admin gate, so Sales cannot call them, which matches the page being shown to Forecasting and InfraDev only).
- **Re-measure the search budget** ([section 11](#11-performance-notes)).

## 15. Limitations

- Caches and the sample-data job status are per process; one worker is assumed.
- The single-record network endpoints are load-all / save-all (lost update under concurrent edits of different rows).
- `/api/city-pairs/*`, `/api/outages`, `/api/solution-notes`, `/api/rules`, `/api/health/checks`, `/api/kml/*` are not NDA-filtered ([`security-and-nda.md`](security-and-nda.md#known-gaps)).
- The rate limiter is in-memory and trusts `X-Forwarded-For` unless `TRUST_PROXY_HEADERS=false`.
- Nothing prevents `ALLOW_OPEN_WRITES=true` in a deployed environment (BACKLOG 4.4); in that mode every caller holds all three personas.
