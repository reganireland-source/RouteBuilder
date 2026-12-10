# RouteForecaster — code quality, security and speed sweep

**Date:** 2026-12-10 · **Scope:** the RouteForecaster backend (`backend/app/forecast/`, `backend/app/api/forecast*.py`, `backend/app/node_rename.py`, `backend/app/nda.py`) and frontend (`frontend/src/components/forecast/`, `frontend/src/demand/`, the guide, the node-code dialog, the text-reader utilities) — about 12,300 backend and 13,600 frontend lines. Earlier sweeps (July 2026: `SONARQUBE_PEDANTIC_REPORT.md`, `SECURITY_REVIEW.md`) pre-date RouteForecaster.

## Result in one line

**No bugs, no vulnerabilities in our code, and no authorization gaps found.** Two dependency advisories fixed (PyJWT, DOMPurify), a real performance defect fixed (deal search and the pipeline were 6–60× slower than they should be where no Target Sites file exists, i.e. local runs, tests and CI), 20+ lint findings fixed, and an automated authorization matrix added.

## What was run

| Tool | Covers | Result |
|---|---|---|
| `ruff` (F, B, S, PERF, C901) | bugs, bugbear, security lint, perf, complexity | 66 → **40** (all remaining are complexity or micro-perf, see below) |
| `bandit` | Python SAST | **0 medium / high**; 11 low (all `random` in the seeded simulation and Monte Carlo — not security) |
| `pip-audit` | Python dependency CVEs | 2 (PyJWT) → **0** |
| `npm audit` (prod) | JS dependency CVEs | 1 high (DOMPurify via jsPDF) → **0** |
| `eslint` + sonarjs + react-hooks | frontend bugs and smells | **0** errors in scope |
| `tsc` | types | clean |
| `mypy` | types (backend) | 111 notes — triaged: annotation noise (methods attached to `Gazetteer` after definition, loose dict types); **no real bug** found |
| `vulture` | dead code | 1 at 80% (an unused parameter, kept — it is part of a call signature) |
| `radon` | complexity | 35 functions over the limit (list below) |
| `jscpd` | duplication | **0.16%** (2 small clones) |
| `knip` | unused exports / dependencies | 98 unused exports repo-wide (not bugs), 2 unused dev dependencies |
| Endpoint matrix (new test) | all 86 `/api/forecast*` route/method pairs | no 5xx, no unprivileged write, persona rules enforced |
| Profiling (`cProfile`) | 3,000-deal dataset | see Speed |

## Fixed

**Dependencies**
* `PyJWT` 2.14.0 → **2.15.0** (two advisories, PYSEC-2026-4141 / 4183). SSO tests (Okta, Entra, OIDC) pass on 2.15.0.
* `dompurify` → fixed version via `npm audit fix` (high; pulled in by `jspdf`). Lockfile only; build, type check and all frontend tests pass.

**Backend lint and small defects**
* Unused imports removed (4); an unused lambda and an unused `random.Random` in the sample-data generator removed; unused loop variables renamed.
* `zip()` calls now say what they mean: `strict=True` where the two sides are equal by construction (cable rights, redaction, end-place pairs), `strict=False` where a short CRM row is legitimate (header/row zips, primary/diverse route pairs).
* `md5` used to pick a stable pseudo-random sample is marked `usedforsecurity=False`.
* A swallowed exception when clearing a half-loaded sample simulation is now logged.
* `node_rename.py` builds its SQL with `psycopg2.sql` identifiers instead of f-strings (clears four SQL-injection lint hits; the names were always fixed constants). Re-verified on a real Postgres: dry run changes nothing, apply moves the node, its segments, project routes, target sites, rules, notes, adds the alias.

**Security (new test)** — `tests/test_forecast_endpoint_matrix.py`: every forecast route is called as an anonymous caller and as a plain Sales user with empty input; none may answer 5xx and no write may succeed. Persona-restricted endpoints (settings, import history, audit, enrichment runs, CRM snapshot, sample data, auto-enrich, market upload/delete) must refuse a Sales user with **403**; the InfraDev-NDA-only ones must refuse a Forecasting user. All pass — the access rules in `docs/routeforecaster/api.md` hold. (Writes under `/api/forecast/` are not behind the admin gate by design; each handler applies the persona rules, which is what the matrix checks.)

## Speed

Measured on 3,000 deals (the dataset used by `test_search_stays_fast_with_thousands_of_deals`), file-data mode, seconds, second call:

| Request | Before | After |
|---|---|---|
| Deal search, filtered, with facets | 3.4 | **0.18** |
| Deal search, page 2 | 3.1 | **0.05** |
| Pipeline | 2.6 | **0.03** |
| Demand by system / Pyramid / Projection (2,000 runs) | 0.16 / 0.30 / 0.22 | 0.13 / 0.25 / 0.16 |

Two causes, both fixed:
1. **A cache that never hit.** Search's reference tables (nodes, segments, Target Sites, markets) are cached on the *identity* of the loaders' lists. With no `target_sites.json` the loader returned a fresh empty list every call, so the cache was rebuilt 7 times per deal on every search (8.7 s of an 11.8 s profile). The loader now caches the empty answer too. In Postgres mode the list was already cached, so production was unaffected — local runs, the test suite and CI were. This also cured the failing `test_search_stays_fast_with_thousands_of_deals` (it was 5.8 s against a 5 s limit).
2. **Facet counting re-ran every filter for every dimension** (23 times per deal). Each deal is now judged once: a deal that fails no dimension counts everywhere, one that fails exactly one counts only there, one that fails two or more counts nowhere — the same counts, computed once.

Frontend: the RouteForecaster entry is 222 KB; Analytics, the map, Reference Data and the guide are lazy chunks. No change needed.

## Left as is (with reasons)

* **Complexity (35 functions).** The worst: `PathParser.read_cable_part` (54), `market.parse` (51), `Importer.read_feasibility` (48), `Gazetteer.__init__` (49), `search._pred_other` (44), `feasibility.read_profile` (43), `candidate_nodes` (34), `crm_import.read_rows` / `plan` (35 / 33). These are the rule-based readers, where the branching *is* the rules and a golden-case suite (`tests/fixtures/*_cases.json`, 130+ cases, shared with the browser) pins behaviour. Splitting them is safe only with that suite as the net, one function at a time; it is a refactor, not a defect. Recommended order: `read_cable_part`, `market.parse`, `Importer.read_feasibility`.
* **5 micro-perf hints** (`PERF401`) — style only.
* **`random` (bandit B311, ×11)** — seeded sampling for the simulation and the Monte Carlo; not security.
* **mypy notes** — would need real type work on `Gazetteer` (methods are attached after the class) to be worth fixing.
* **98 unused exports (knip)** — most are exported for tests or used in the same file; removing them is churn. `semgrep` and `@types/jszip` are listed as dev dependencies but unused, and `esbuild` is used by the test scripts without being listed.
* **`npm audit` (dev tooling only)** — 3 advisories (1 moderate, 2 high) in dev-server / build tooling, fixable only with `--force` (breaking upgrades); not shipped to users.

## Reproduce

```
cd backend
ruff check --select E9,F,B,S,PERF,C901 --ignore S101,S311 app/forecast app/api/forecast*.py app/node_rename.py
bandit -r app/forecast app/api/forecast*.py app/node_rename.py app/nda.py
pip-audit -r requirements.txt
vulture app/forecast --min-confidence 80 ; radon cc -n D -s app/forecast app/api/forecast*.py
pytest tests/test_forecast_endpoint_matrix.py tests/test_forecast_search.py
cd ../frontend
npx eslint src && npx tsc -b && npm audit --omit=dev && npx jscpd src/components/forecast --min-lines 12 && npx knip
```

SonarQube Community (Docker) is configured in `sonar-project.properties`; run it on a machine with Docker for the independent second view and the maintainability trend (`docker run … sonarsource/sonar-scanner-cli`, see the file header).
