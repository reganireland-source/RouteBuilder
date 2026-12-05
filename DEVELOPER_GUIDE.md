# RouteBuilder — Developer Guide

Plain-English handover documentation for human developers and AI coding
assistants. Read this first; every source file also carries a header comment
explaining its own role.

> **Update 2026-12-05 — RouteSuite is now three parts.** This guide still
> describes **RouteBuilder** (route finding and the network model). The same
> repository now also holds **RouteForecaster** (demand forecasting on that
> network, `forecaster.html`) and the **Cable Wizard / reference-data
> tooling**, on one backend, one storage layer and one sign-in. The map of
> all the documentation, its conventions and the reading order are in
> [`docs/README.md`](docs/README.md); what changed in the shared core is in
> [`docs/platform/core-changes.md`](docs/platform/core-changes.md) (read it
> before touching `models.py`, `graph.py`, `main.py` or the network CRUD
> endpoints). Section 8 below is the short version of what you need to know.

---

## 1. What this application is

RouteBuilder is an internal tool for designing and solutioning circuits over a
global submarine (subsea) and terrestrial telecom network. Users pick two
endpoints, and the app finds ranked, physically-plausible routes over the cable
network, including *diverse* (physically separate) backup paths. Solutions are
saved as **projects** and exported as diagrams (PDF SLD, DrawIO, Visio).

### Domain glossary

| Term | Meaning |
|---|---|
| **Node** | A physical location: Cable Landing Station (CLS), Point of Presence (PoP), branching unit, or off-net site |
| **CLS** | Cable Landing Station — where a submarine cable comes ashore |
| **Segment** | One hop of cable between two nodes. `wet` = submarine, `terrestrial` = land backhaul |
| **System** | A named submarine cable system (e.g. EAC, C2C, SJC2) made up of many segments |
| **Waypoints** | Extra lat/lng points on a wet segment so the map draws it around landmasses instead of straight through them |
| **Diversity** | A second route sharing no physical infrastructure with the first (node-, segment-, or wet-path-disjoint) |
| **IRU** | Indefeasible Right of Use — a long-term lease of capacity on someone else's cable |
| **On-net / Off-net** | Whether we control the infrastructure (configurable by ownership type) |
| **Pinned route** | A search result the user keeps on the map for comparison |
| **Project / Circuit** | A saved solution; each circuit snapshots a route (+ optional protect route) plus technical config (bandwidth, interfaces, A/Z end details) |
| **SLD** | Straight Line Diagram — the exported schematic of a circuit |

---

## 2. Architecture at a glance

```
┌─────────────────────┐         ┌──────────────────────┐        ┌──────────┐
│  React SPA (Vite)   │  HTTPS  │  FastAPI backend     │  SQL   │ Postgres │
│  Vercel             │────────▶│  Railway             │───────▶│ Railway  │
│  frontend/          │  /api/* │  backend/            │        │ (JSONB)  │
└─────────────────────┘         └──────────────────────┘        └──────────┘
        │                                │
        │ static /suite.html             │ falls back to bundled JSON files
        │ (RouteSuite portal)            │ in backend/data/ when DATABASE_URL
        ▼                                ▼ is unset (local dev without DB)
```

- **Frontend**: React 18 + TypeScript + Vite. Map is Leaflet (react-leaflet),
  with optional Google Maps tiles. Deployed on **Vercel**. No server-side code.
- **Backend**: FastAPI + networkx (route computation) + psycopg2. Deployed on
  **Railway**. Every deploy runs pending DB migrations on startup.
- **Database**: Postgres used as a **document store** — every table is
  `(primary_key TEXT, data JSONB)`. Pydantic models in
  `backend/app/models.py` define the document shapes.
- **Storage fallback**: with no `DATABASE_URL`, the backend reads/writes the
  JSON seed files in `backend/data/` directly. Handy for local dev and tests.

### Repository layout

```
backend/
  app/
    main.py            FastAPI app: CORS, security middleware, router registry
    models.py          Pydantic models = API contract + JSONB document shapes
    db.py              Postgres schema, seeding, and the m001..m0NN migrations
    data_loader.py     Storage abstraction: Postgres or JSON files
    pathfinder.py      Route-finding algorithms (the core IP of the app)
    graph.py           networkx graph construction from nodes+segments
    city_pair_finder.py City-to-city high-level route summaries
    data_checks.py     Data integrity checks (surfaced in UI + tests)
    nda.py             InfraDev NDA visibility helpers (what a viewer may see)
    cable_wizard.py    Cable Wizard logic: document, checks, build, all-or-nothing commit
    id_utils.py        Id normalisation (upper-case, allowed characters, max length)
    rfs.py             RFS / EOL date resolution for route search
    api/               One module per REST resource (nodes, segments, ...);
                       cable_wizard.py = /api/cable-wizard; forecast*.py = /api/forecast/*
    forecast/          RouteForecaster engine (personas, demand, search, import,
                       parsers, cable types, assumed loops) — see docs/routeforecaster/
    outage_reader/     Rule-based Outage Parser (replaced the AI one; no model, no network)
    nlp/               Optional LLM provider layer — now used only by Cable Import
                       "Research" (and POST /api/nlp/parse if NLP_ENABLED=true; nothing calls it)
  data/                JSON seed data (source of truth for fresh databases)
  tests/               pytest suite (data integrity, forecast, wizard, NDA)
  add_waypoints.py     Ops script: push map waypoints via the API
  dump_postgres_to_json.py  Ops script: export DB back to JSON seeds
frontend/
  src/
    App.tsx            Root component: all top-level state, mode switching
    api/client.ts      Typed fetch wrapper for every backend endpoint
    types/index.ts     TypeScript mirror of backend models
    components/        UI panels/modals (see file headers)
    utils/generateDiagram.ts  PDF/DrawIO/Visio exporters
  index.html           RouteBuilder page  → src/main.tsx → App.tsx
  forecaster.html      RouteForecaster page → src/demand/main.tsx → DemandApp.tsx
                       (public/demand.html just redirects to it)
  src/components/forecast/   RouteForecaster screens (Dashboard, Deals, Analytics, Map…)
  src/components/cablewizard/ Cable Wizard (new cable / Cable Review)
  src/utils/solutionText.ts, tsaBuddy.ts, cableWizard*.ts, refData.ts   shared logic
  scripts/             Node tests: test-solution-text.mjs, test-cable-wizard.mjs
  public/suite.html    RouteSuite landing portal (static page)
docs/                  Suite documentation (README.md = map; platform/, routeforecaster/)
SECURITY_REVIEW.md     Security posture, accepted risks, env var reference
DEVELOPER_GUIDE.md     This file
```

---

## 3. Data flow — one worked example

**User searches Hong Kong → Tokyo with wet diversity:**

1. `SearchForm.tsx` builds a `RouteRequest` and calls `api.findRoutes()`
   (`frontend/src/api/client.ts`) → `POST /api/routes`.
2. `backend/app/api/routes.py` validates via Pydantic and calls
   `pathfinder.find_routes()`.
3. `pathfinder.py` builds a networkx graph from all nodes/segments
   (`graph.py`), applies constraints (avoid/include lists, interconnect
   rules, max hops), finds candidate paths, scores them (latency, cost,
   reliability), then finds disjoint alternates for the requested diversity.
4. Response (`RouteResponse`) returns primary + diverse route lists.
5. `App.tsx` stores it in `response` state; `RouteList.tsx` renders ranked
   results; selecting routes highlights them on `Map.tsx`.
6. User pins a route, opens Projects, and saves it into a circuit —
   `POST /api/projects` persists the whole project document as JSONB.

---

## 4. How-to recipes

### Add a new API endpoint
1. Define request/response models in `backend/app/models.py` (or module-local
   for one-offs).
2. Create/extend a router module in `backend/app/api/`.
3. Register it in `backend/app/main.py` (`app.include_router(...)`).
4. Add the typed call in `frontend/src/api/client.ts`.
5. Remember: **writes are auth-guarded centrally** by middleware in `main.py`.
   If your new POST endpoint is a *read disguised as POST* (a search), add its
   path to `_EXEMPT_WRITE_PATHS` — it then gets rate limiting instead.

### Add a database migration
Migrations live at the bottom of `backend/app/db.py` and run **exactly once**
per database, in order, on backend startup (the `_once()` pattern records
applied IDs in the `migrations` table).

1. Write `def _run_migration_060(cur) -> None:` following the existing ones.
   Use parameterized SQL only.
2. Append `_once(cur, 'm060', _run_migration_060)` at the END of the list in
   `init_db()` — never renumber or edit an already-shipped migration.
3. If the change also affects fresh installs, update the JSON seeds in
   `backend/data/` to match (fresh DBs seed from JSON *then* run migrations).
4. Deploying to Railway applies it automatically on boot.

### Fix a cable drawing through land on the map
The map draws each wet segment as a smooth spline between its endpoints,
threaded through the segment's `waypoints` array (lat/lng pairs). If a cable
crosses land: pick 3–7 sea coordinates routing around the landmass, then ship
them BOTH ways:
- a migration in `db.py` (updates existing production DBs), and
- the `WAYPOINTS` dict in `backend/add_waypoints.py` (documentation + API
  re-push tooling).
Longitudes: the map is Pacific-centered; anything west of -30° renders
shifted +360, so use e.g. `135` not `-225`. See `normalizeLng` in `Map.tsx`.

### Add a field to Projects (or any stored document)
1. Add the field to the Pydantic model(s) in `backend/app/models.py` —
   optional with a default, so old JSONB documents still parse.
2. Mirror it in `frontend/src/types/index.ts`.
3. Wire the UI (e.g. `ProjectsModal.tsx`) and any exports
   (`generateDiagram.ts`).
No migration needed — JSONB documents are schemaless; old rows simply lack
the key and Pydantic fills the default.

### Add a reference-data admin control
`RefDataModal.tsx` hosts the admin UI (tabs: nodes, segments, systems,
capacity, outages, rules, checks, config, coverage, bulk, tech, notes).
App-level settings live in the generic config document —
`GET/PUT /api/config` (`backend/app/api/config.py`) — see `maps_provider`
for a worked example of an admin toggle end to end
(`our_owners`, added for the forecaster, is a second one). For a whole new
cable use the **Cable Wizard**, not the generic tabs — see section 8.

---

## 5. Running it locally

```bash
# Backend (JSON-file mode — no database needed)
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8001

# Backend against local Postgres instead
export DATABASE_URL=postgresql://routebuilder:routebuilder@localhost:5432/routebuilder

# Frontend
cd frontend
npm ci
npm run dev          # http://localhost:5173, proxies /api to the backend

# Tests / checks
cd backend && python3 -m pytest tests/ -q
cd frontend && npx tsc --noEmit
cd frontend && npm run test:parser   # the shared rule-based reading engine (Solution Parser, TSABuddy)
cd frontend && npm run test:wizard   # the Cable Wizard's pure helpers
```

Useful pytest groups (all run in JSON-file mode against a temp copy of the data):

```bash
cd backend
python3 -m pytest tests/test_forecast_*.py -q          # RouteForecaster (deals, demand, search, export, cables)
python3 -m pytest tests/test_cable_wizard.py -q        # Cable Wizard: checks, drafts, publish, review
python3 -m pytest tests/test_nda_hardening.py tests/test_nda_write_guards.py tests/test_forecast_cables.py -q   # InfraDev NDA (reads, writes) and cable types
python3 -m pytest tests/test_outage_reader.py -q       # rule-based Outage Parser
python3 -m pytest tests/test_route_subsea_only.py -q   # route-search subsea_only switch
```

The forecast tests need `httpx` (listed in `requirements.txt`) for the FastAPI
test client.

---

## 6. Deployment & environments

| Piece | Where | Trigger |
|---|---|---|
| Frontend | Vercel | push to `main` |
| Backend | Railway | push to `main` (runs migrations on boot) |
| Database | Railway Postgres | reached via `DATABASE_URL` |

Security-relevant environment variables are catalogued in
`SECURITY_REVIEW.md` §Environment Variables. The important ones:
`ADMIN_KEY` (write auth), `ALLOWED_ORIGINS` (CORS), `VITE_APP_PASSWORD`
(client-side gate), `VITE_GMAPS_API_KEY` (browser maps key, referrer-locked).

**Auth mode**: `AUTH_MODE` (backend) / `VITE_AUTH_MODE` (frontend build) pick
between the default shared-secret model above, Okta SSO, and Microsoft
Entra ID SSO — either gates the whole app (not just writes) behind your
organisation's own tenant. See `docs/okta-setup.md` / `docs/entra-setup.md`
for the full IT setup checklist and env var list for each.

**Note:** `VITE_*` variables are baked into the frontend bundle at **build
time** — set them in Vercel, and redeploy for changes to take effect.

---

## 7. Conventions

- **Comments**: every file starts with a plain-English header saying what it
  does and how it connects; non-obvious logic gets a WHY comment.
- **SQL**: values always parameterized; any dynamic identifier must pass the
  `_safe_ident()` allowlist in `data_loader.py`.
- **Auth**: never per-endpoint checks — the guard in `main.py` (`auth_guard`)
  covers every POST/PUT/DELETE/PATCH centrally (and, in Okta/Entra mode,
  every GET too). The one deliberate exception: `/api/forecast/*` writes skip
  the admin-only gate (`_persona_gated`) because those handlers authorise per
  persona themselves (`app/forecast/access.py`). The generic OIDC JWT/JWKS verification shared by both SSO
  providers lives in `app/auth/oidc.py`; each provider's own settings
  loading lives in `app/auth/okta.py` / `app/auth/entra.py`. Never inline in
  `main.py` or in individual routers.
- **Migrations**: append-only, numbered, idempotent-safe (`_once`).
- **Frontend styling**: inline style objects with theme tokens from
  `theme.ts` (`useTheme()`); no CSS framework.
- **Data model changes**: backend model + frontend type + UI + exporters, in
  the same commit.
- **JSON seeds**: keep `backend/data/*.json` consistent with production after
  data migrations (use `dump_postgres_to_json.py` or the
  `POST /api/health/admin/dump-to-json` admin endpoint).

---

## 8. RouteSuite additions: forecaster, Cable Wizard, NDA (short version)

The full documents are under `docs/`; this is what a RouteBuilder developer
needs in their head.

**Three parts, one platform.** RouteBuilder (this guide), RouteForecaster
(`forecaster.html`, `backend/app/forecast/`, `backend/app/api/forecast*.py`,
`frontend/src/components/forecast/`) and the Cable Wizard / reference-data
editors. Architecture, storage, caches, deployment:
[`docs/platform/architecture.md`](docs/platform/architecture.md).

**New backend modules you will meet in the core.** `nda.py` (what a viewer may
see), `forecast/access.py` (who the viewer is), `cable_wizard.py` +
`api/cable_wizard.py`, `forecast/cable_types.py` and `forecast/local_loops.py`
(cable kinds and assumed local loops, used by route search), `outage_reader/`.
`models.py` gained: ownership values `leasable` and `target`; `confidential`
on nodes and systems, `code_name` and `design_capacity_per_fp_t` on systems,
`design_capacity_per_fp_t` on segments; `RouteRequest` switches
`include_target_cables`, `include_nda_cables`, `include_assumed_loops`,
`candidate_pool`, `subsea_only`; and `Project` *is* a forecast opportunity
(many optional fields, so old projects still load). Every change, with the
reason and the test: [`docs/platform/core-changes.md`](docs/platform/core-changes.md).

**Editing the network model — which tool.** Reference Data modal for tabular
edits and the forecast properties; Network Editor for geographic and minor
edits; Cable Import Wizard for public cables from submarinecablemap.com data;
**Cable Wizard** (Reference Data → Systems → "New cable wizard", Network Editor
create mode, or RouteForecaster → Reference) to build a new cable or *review* a
live one — it keeps a draft outside the network and publishes cable, landings
and segments in one all-or-nothing write; Bulk CSV for many rows (now with
lifecycle, design-capacity and NDA columns). See
[`docs/platform/reference-data.md`](docs/platform/reference-data.md) and
[`docs/platform/cable-wizard.md`](docs/platform/cable-wizard.md).

**InfraDev NDA basics.** A cable system flagged `confidential` (and landings
flagged `confidential`) must be invisible to anyone without the *InfraDev NDA*
persona: the network lists, bulk exports and route search leave them out, the
forecast views show them only as "NDA cable N". The check is `nda.sees_nda(request)`,
which reads the caller's identity headers — so **every request must carry them**
(`api/client.ts` does it for you; a plain anchor download does not). When you add
an endpoint that returns or changes nodes, segments, systems or capacity, call
the `nda.visible_*` / `nda.require_nda_to_set` helpers. Known holes and the
design: [`docs/platform/security-and-nda.md`](docs/platform/security-and-nda.md).

**Rule-based parsers, no AI.** The Outage Parser (`backend/app/outage_reader/`),
the Solution Parser, TSABuddy and the Enrichment Wizard read text by rule
(`frontend/src/utils/solutionText.ts` in the browser, `forecast/wizard.py` on the
server; one word list, generated). Do not put a language model behind them. The
old `app/nlp/` layer is still there, used only by Cable Import "Research";
removing the dead parts is on the backlog.

**Tests to run after touching these areas:** the commands in section 5.

