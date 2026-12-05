# RouteBuilder — Security Review & Uplift Report

**Date:** 2026-07-08
**Scope:** Full repository (backend FastAPI service, React frontend, Docker/deploy config)
**Purpose:** Pre-emptive review ahead of enterprise IT hosting assessment.

---

## Methodology

| Check | Tool / Method | Result after uplift |
|---|---|---|
| Python dependency CVEs | `pip-audit` | **0 known vulnerabilities** |
| Python SAST | `bandit -r backend/app` | **0 medium/high findings** (8 informational lows, triaged below) |
| JS dependency CVEs | `npm audit` | 2 advisories, **dev-server only** (see Accepted Risks) |
| Secret scanning | pattern sweep across repo + git index | **No secrets committed** (`.env.example` templates only) |
| Manual pentest-style review | auth flow, all write endpoints, SQL construction, CORS, headers, Docker | Findings fixed or documented below |
| Test suite | `pytest` (29 tests) | **29/29 passing** on the upgraded dependency stack |
| Live behaviour verification | in-process HTTP client against hardened app | 403 on unauthenticated writes, 422 on oversized input, security headers present |

---

## Issues Found & Fixed in This Uplift

### 1. Vulnerable dependencies (High priority)
`starlette 0.46.2` carried multiple published vulnerabilities, including two
unauthenticated denial-of-service vectors (crafted `Range` header quadratic
processing, multipart spool exhaustion) and Host-header URL-reconstruction
issues. `python-dotenv 1.1.0` had a symlink-following CVE.

**Fix:** Upgraded `fastapi 0.115 → 0.139.0`, `starlette → 1.3.1`,
`pydantic 2.7.1 → 2.13.4`, `python-dotenv → 1.2.2`. Full test suite passes on
the new stack; `pip-audit` is clean.

### 2. Non-constant-time admin token comparison (CWE-208)
Admin tokens were compared with `==` in both the write-guard middleware and
`/api/auth/verify`, theoretically enabling timing side-channel attacks.

**Fix:** Both comparisons now use `secrets.compare_digest`.

### 3. Database error detail leaked to clients (CWE-209)
`GET /api/health` returned raw exception text (potentially containing DB
host/user fragments) in `db_detail` on connection failure.

**Fix:** Client now receives a generic message; full detail goes to server logs.

### 4. No rate limiting on unauthenticated endpoints
The deliberately open POST endpoints (route search, NLP parse, city-pair
search, feature requests) had no throttling — the NLP endpoint in particular
proxies to a paid LLM API.

**Fix:** Per-IP sliding-window rate limiter (default 120 req/min, tunable via
`RATE_LIMIT_PER_MINUTE`) returning 429.

### 5. No request body size cap
No payload size limit ahead of handlers.

**Fix:** Requests with `Content-Length` over 10 MB (tunable via
`MAX_BODY_BYTES`) are rejected with 413.

### 6. Unbounded input on public feedback endpoint
`POST /api/feature-requests` (intentionally unauthenticated) accepted
arbitrarily large strings.

**Fix:** Pydantic field caps — title 200, description 5 000, category 50 chars.

### 7. Dynamic SQL identifier construction (SAST findings, CWE-89)
Several helpers interpolated table/column names into SQL f-strings. All call
sites were traced: identifiers come exclusively from internal constants or
Pydantic model field names (`extra` fields are ignored), so **none were
exploitable** — but the pattern was fragile against future changes.

**Fix:** Central `_safe_ident()` allowlist now validates every interpolated
identifier; constant-table sites are annotated. Values were already
parameterized everywhere.

### 8. Docker container ran as root
**Fix:** Backend image now creates and runs as unprivileged `appuser`
(UID 10001), with write access limited to the data directory.

### 9. Missing HSTS / deprecated header
**Fix:** Added `Strict-Transport-Security` (2-year, includeSubDomains);
removed the deprecated `X-XSS-Protection` header. `X-Content-Type-Options`,
`X-Frame-Options: DENY` and `Referrer-Policy` were already present.

### 10. Silent insecure-default configuration
Nothing warned when the service started with open write access.

**Fix:** Startup now logs explicit warnings when `ADMIN_KEY` is unset (writes
open) or `ALLOWED_ORIGINS` is `*` (CORS open).

### 11. Data integrity failure in test suite
Three JUNO segments had no capacity records, failing one integrity test.

**Fix:** Capacity rows added; suite fully green.

---

## Accepted Risks & Recommendations for Hosting Team

These items are documented decisions rather than code fixes — most need an
infrastructure-level control that the hosting environment should provide.

| # | Item | Risk | Recommendation |
|---|---|---|---|
| R1 | **Client-side app password (default mode only).** The frontend password gate (`VITE_APP_PASSWORD`) is compiled into the JS bundle — it deters casual access only. In the default `admin_key` auth mode, all GET/read API endpoints are unauthenticated by design; write endpoints require `ADMIN_KEY`. | Anyone who discovers the API URL can read network reference data and solution projects. Customer PII has already been stripped from the data model (names removed; only technical/site data and opportunity IDs remain). | **Now available natively**: set `AUTH_MODE=okta` / `VITE_AUTH_MODE=okta` (see `docs/okta-setup.md`) or `AUTH_MODE=entra` / `VITE_AUTH_MODE=entra` (see `docs/entra-setup.md`) to gate the entire app (reads included) behind your organisation's own Okta or Microsoft Entra ID tenant — pick whichever your organisation already runs. This supersedes the external-gateway recommendation for orgs on either; an external SSO/zero-trust gateway (Azure AD App Proxy, Cloudflare Access) remains a valid alternative for orgs on neither. |
| R2 | **CORS default is `*`.** | Cross-origin reads of the (unauthenticated) API. | Set `ALLOWED_ORIGINS=https://<frontend-domain>` in the deployment environment. The app logs a startup warning if unset. |
| R3 | **`ADMIN_KEY` must be set in production.** Without it all writes are open (dev mode). | Full data mutation by anonymous users. | Already set in the current Railway deployment; ensure it is set (and rotated periodically) in enterprise hosting. |
| R4 | **Vite/esbuild dev-server advisories** (`npm audit`: 2 findings, both affect the *development server only*). Production is a static build — the dev server never runs in production. | None in production; source-read risk on a developer's machine while `npm run dev` is active. | Upgrade to Vite 8 during the next planned frontend maintenance window (major-version migration). |
| R5 | **Rate limiter is in-memory per process.** | Resets on restart; not shared across replicas. | Adequate for single-instance hosting. If scaled horizontally, enforce rate limits at the gateway/WAF instead. |
| R6 | **No audit logging of admin mutations.** | Reduced forensic traceability. | Add structured audit logs (who/what/when on write endpoints) or capture at the reverse proxy. |
| R7 | **Bandit informational lows.** 6× `try/except/continue` in bulk import (intentional per-row error tolerance), 2× `assert` in data loading (dev-time invariants, not security controls). | Negligible. | No action required. |
| R8 | **Google Maps browser key** is a public client-side key by design. | Quota abuse if unrestricted. | Keep HTTP-referrer restriction limited to the production frontend domain(s) and restrict the key to the Maps JavaScript API (already advised during setup). |

---

## Environment Variables (security-relevant)

| Variable | Where | Purpose |
|---|---|---|
| `ADMIN_KEY` | backend | Required token for all write (POST/PUT/DELETE/PATCH) endpoints — `admin_key` auth mode only |
| `AUTH_MODE` | backend | `admin_key` (default), `okta` or `entra`. See `docs/okta-setup.md` / `docs/entra-setup.md`. |
| `OKTA_ISSUER` / `OKTA_CLIENT_ID` / `OKTA_AUDIENCE` / `OKTA_ADMIN_GROUP` | backend | Okta auth mode config — required when `AUTH_MODE=okta`. Not secrets: a public OIDC client (SPA + PKCE) holds no client_secret. |
| `ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` / `ENTRA_AUDIENCE` / `ENTRA_ADMIN_ROLE` | backend | Entra ID auth mode config — required when `AUTH_MODE=entra`. Not secrets, same reasoning as the Okta variables above. |
| `ALLOWED_ORIGINS` | backend | Comma-separated CORS allowlist; **set in production** |
| `RATE_LIMIT_PER_MINUTE` | backend | Per-IP limit for open POST endpoints (default 120) |
| `MAX_BODY_BYTES` | backend | Request body cap (default 10 MB) |
| `DATABASE_URL` | backend | Postgres DSN; falls back to bundled JSON files if unset |
| `DB_SSLMODE` | backend | TLS enforcement for the Postgres connection (default `prefer` — encrypted only if the server offers it, not enforced). Set `require`/`verify-full` for a non-local database; ignored if `DATABASE_URL` already has its own `?sslmode=`. |
| `OUTBOUND_UA_CONTACT` | backend | Optional contact URL/email in the User-Agent sent to Wikipedia/submarinecablemap.com/bushfire.io/USGS. Not a secret; see `.env.example`'s own comment for why this isn't defaulted to a fixed value. |
| `ANTHROPIC_API_KEY` / `NLP_ENABLED` | backend | Optional NLP feature; endpoint absent unless enabled |
| `VITE_APP_PASSWORD` | frontend build | Client-side access gate (obfuscation only — see R1); `admin_key` auth mode only |
| `VITE_AUTH_MODE` / `VITE_OKTA_ISSUER` / `VITE_OKTA_CLIENT_ID` / `VITE_OKTA_ADMIN_GROUP` | frontend build | Must mirror the backend's `AUTH_MODE`/`OKTA_*` — see `docs/okta-setup.md` |
| `VITE_ENTRA_TENANT_ID` / `VITE_ENTRA_CLIENT_ID` / `VITE_ENTRA_ADMIN_ROLE` / `VITE_ENTRA_SCOPE` | frontend build | Must mirror the backend's `AUTH_MODE`/`ENTRA_*` — see `docs/entra-setup.md` |
| `VITE_GMAPS_API_KEY` | frontend build | Public browser key, referrer-restricted |

---

## Verification Evidence

- `pip-audit -r backend/requirements.txt` → *No known vulnerabilities found*
- `bandit -r backend/app` → 0 medium/high severity findings
- `pytest backend/tests` → 29 passed
- Live checks against the hardened app: unauthenticated `POST /api/nodes` → **403**; wrong token → **403**; valid token → **200**; 300-char feature-request title → **422**; response carries `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.

**Okta SSO feature (added later):** `docs/okta-security-scan.md` re-ran this
same evidence set (`pip-audit`, `bandit`, plus `ruff`/`mypy`/`eslint-plugin-sonarjs`
and a manual OIDC-specific review) against just the new auth code —
385 backend tests passing, zero vulnerabilities after bumping `PyJWT` off a
version with six disclosed CVEs (found and fixed as part of that scan, not
left outstanding).

**Entra ID SSO feature (added later still):** `docs/entra-security-scan.md`
re-ran the same evidence set again against the Entra ID addition — the
backend verification code is shared with Okta's (see `app/auth/oidc.py`,
already covered above), so this scan's own scope is the new
`@azure/msal-browser` frontend dependency and the Entra-specific settings
loading in `app/auth/entra.py`.

**Full-repo hardcoded-secret / PII / encryption review (2026-09-28):** this
review predates the KML/Chop-Import pipeline, Cable Import, the mobile
work and the deploy-time feature-flag pass, so it was re-run against
everything current: a pattern sweep for hardcoded API keys/tokens/private
keys/connection-string credentials across the whole tree (none found —
every credential is env-sourced, matching the original review's own
finding), the same sweep replayed against the FULL git history via `git
log --all -p` rather than just the current tree (clean — no secret was
ever committed and later removed), and a dedicated pass over every
git-tracked seed/demo data file (`backend/data/*.json` — nodes, segments,
outages, solution notes, feature requests) for emails, phone numbers or
personal names (none found; node "owner" values are carrier/company names,
matching the original review's note that customer PII was already
stripped from the data model). Two real findings, both fixed:

- **Three outbound User-Agent strings embedded the original repo's GitHub
  URL** (`app/hazards/sources.py`, `app/kml/submarinecablemap.py`,
  `app/cableimport/research.py`) — sent on every request this backend
  makes to Wikipedia, submarinecablemap.com and bushfire.io/USGS. Not a
  credential, but a personal GitHub handle baked into a value every fork
  of this app would have shipped unchanged. **Fix:** the contact portion
  is now sourced from `OUTBOUND_UA_CONTACT` (optional, unset by default)
  instead of a fixed URL — see that variable's own `.env.example` entry.
- **Postgres connections had no explicit `sslmode`** — `_connect_kwargs()`
  never set one, so encryption in transit depended entirely on whether
  `DATABASE_URL` happened to include `?sslmode=require` itself; the
  implicit libpq default (`prefer`) encrypts opportunistically but never
  enforces it. **Fix:** `DB_SSLMODE` (default `prefer`, unchanged
  behaviour unless set) is now explicit and validated in `app/db.py`, and
  `main.py`'s startup logging warns when it looks like a genuinely remote
  `DATABASE_URL` host is running without `require`/`verify-full` — the
  same "warn loudly, never silently break" pattern the `ADMIN_KEY`/
  `ALLOWED_ORIGINS` checks already use. Local/Docker-internal hosts
  (`localhost`, `127.0.0.1`, an unqualified Compose service name like
  `db`) are deliberately exempted from the warning.

At-rest encryption of the underlying Postgres volume itself is a hosting-
provider control (Railway/RDS/etc. encrypt storage by default) rather than
something this application layer can enforce — nothing found here works
against that; see R3 in Accepted Risks for the adjacent `ADMIN_KEY`
control this doesn't replace.

---

## Addendum 2026-12-05 — RouteSuite: forecaster, NDA, Cable Wizard, bulk tools

This review (above) covers the RouteBuilder platform as it stood at the 2026-09
uplift. Since then the application gained a large new surface. It has **not**
been through a full security review like the one above; the design, the
hardening done and the known gaps are in
[`docs/platform/security-and-nda.md`](docs/platform/security-and-nda.md). The
new surface:

| Surface | What it is | Where to read |
|---|---|---|
| **Forecast API** | `/api/forecast/*` (68 endpoints in ten routers): opportunities, CRM import (CSV / XLSX upload, 10 MB), analytics, queue, pipeline, linked deals, leads and intel, master export, sample data | `docs/routeforecaster/api.md` |
| **Persona authorisation** | writes under `/api/forecast/` skip the admin-only gate and authorise per persona (Sales, Forecasting Management, InfraDev NDA) inside the handlers; SSO mode still requires a session. In the default admin-key mode the caller's name is self-declared (advisory) and the key holder holds all three personas | `backend/app/forecast/access.py`, `main.py` (`_persona_gated`) |
| **InfraDev NDA regime** | confidential cables, landings, deals, intel and wizard drafts hidden server-side; redaction of deals; opaque ids; anonymised cable names; caches keyed on the viewer's NDA flag | `docs/platform/security-and-nda.md` |
| **Cable Wizard** | `/api/cable-wizard/*`: drafts stored server-side, checks, one all-or-nothing publish with snapshot restore, review of live cables; behind the admin gate | `docs/platform/cable-wizard.md` |
| **Bulk CSV tools** | export / validate / import for nodes, segments, systems, capacity, coverage, now with lifecycle, design-capacity and NDA columns; hardened so a viewer without InfraDev NDA cannot read, create or change confidential rows; a segment of a confidential cable must be ownership `target` | `backend/app/api/bulk.py` |
| **NDA write guards** (second hardening pass, 2026-12-05) | for a viewer without InfraDev NDA: `DELETE` of a confidential system or node and every capacity write on a confidential cable's segment answer **404** (as an unknown id; a 403 would confirm existence); a route over a confidential cable saved into a Project is **403**, and InfraDev NDA saving one flags the project `nda`; `PUT` on nodes, segments and systems re-validates the merged record (422); segments of a confidential cable must carry ownership `target` (API, Cable Wizard, bulk). 14 tests | `backend/app/nda.py` (`require_visible`, `snapshots_use_nda_cable`, `nda_ownership_error`), `id_utils.py` (`merge_validated`), `api/projects.py`, `api/capacity.py`; `backend/tests/test_nda_write_guards.py` |
| **Route search switches** | `include_target_cables`, `include_nda_cables` (honoured only for InfraDev NDA), `include_assumed_loops`, `candidate_pool`, `subsea_only` on the exempt, rate-limited `POST /api/routes` | `docs/platform/core-changes.md` |
| **New environment variables** | `FORECAST_GROUP_SALES`, `FORECAST_GROUP_FORECASTING`, `FORECAST_GROUP_INFRADEV`, `FORECAST_DEFAULT_SALES`, `FORECAST_REDACTION_SALT` (falls back to `ADMIN_KEY`, then to a constant) | `backend/.env.example` |
| **AI removed from parsers** | the Outage Parser, Solution Parser and TSABuddy no longer call an LLM (`OUTAGE_PARSER_ENABLED` and `VITE_ENABLE_NLP` removed); `NLP_ENABLED` and Cable Import "Research" remain the only model calls | `docs/platform/core-changes.md` section 8 |

**Closed on 2026-12-05** (G2, G8, the Prospective half of G7): the capacity writes
and the `DELETE` of systems and nodes now hide a confidential target (404), and a
route over a confidential cable can no longer be saved into a Project by a viewer
without InfraDev NDA.

**Open findings from this addendum** (all listed with fixes in
`security-and-nda.md`, section "Known gaps"): real ids of confidential cables
appear in forecast views and in a redacted deal's route snapshots; several
read endpoints (`/api/city-pairs/*` — `/search` now drops Prospective cables but
lists no other filter — `/api/outages`, `/api/solution-notes`,
`/api/rules`, `/api/kml/*`, `/api/health/checks`) do not filter confidential
records; an existing cable can be made confidential while it still has
non-`target` segments (G14); `POST /api/capacity` answers 201 for an unknown
segment but 404 for a hidden one, an existence oracle (G9); the bulk-export download cannot send identity headers; the redaction
salt falls back to a constant when neither `FORECAST_REDACTION_SALT` nor
`ADMIN_KEY` is set; and `ALLOW_OPEN_WRITES=true` would give every caller all
three personas (backlog item 4.4). **Recommended before real
deployment:** SSO only (never admin-key mode), the redaction salt set, the gaps
above closed, and a repeat of this review over the new surface.
