/**
 * ============================================================================
 * api/client.ts — The single HTTP client for the entire frontend
 * ============================================================================
 *
 * Every backend call in the app goes through the `api` object exported at the
 * bottom of this file; components never call fetch() directly. It is a thin,
 * dependency-free wrapper around the browser fetch API with:
 *
 *  - Base URL resolution: `BASE_URL` comes from the VITE_API_URL build-time
 *    env var (the deployed FastAPI backend, e.g. a Railway URL). In local dev
 *    it is left empty so requests hit the same origin and are proxied by
 *    Vite's dev server. A loud console.error fires in production builds if
 *    the variable was forgotten, because every request would 404 otherwise.
 *
 *  - Verb helpers (get/post/put/del/delJson/uploadFile): each throws a plain
 *    `Error` on any non-2xx status. Write helpers try to extract FastAPI's
 *    JSON `detail` field and append it to the error message so callers can
 *    surface a meaningful reason in the UI; callers are expected to
 *    try/catch and display `err.message`. `delJson` exists for DELETEs whose
 *    response body matters (e.g. removing a circuit returns the updated
 *    Project). `uploadFile` posts multipart/form-data for bulk CSV import.
 *
 *  - Auth header injection (see authHeaders()), one of two shapes depending
 *    on VITE_AUTH_MODE:
 *      admin_key (default) — AuthContext calls setAdminToken() after the
 *      user unlocks admin mode (verified against POST /api/auth/verify).
 *      From then on every mutating request carries an `X-Admin-Token`
 *      header; plain GETs stay public and send nothing. The token is a
 *      module-level variable here; AuthContext also mirrors it into
 *      sessionStorage ('rb_admin_token') so admin mode survives a refresh.
 *      okta / entra — AuthContext calls setOidcAccessTokenSource() once,
 *      registering a getter into whichever SSO provider's own token cache is
 *      active. EVERY request, including GETs, carries an `Authorization:
 *      Bearer <token>` header, because either SSO mode gates the whole app,
 *      not just writes.
 *
 * The `api` object itself is a flat catalogue of typed endpoint wrappers,
 * grouped by resource (nodes, segments, systems, capacity, outages, config,
 * health, city pairs, NLP, bulk import/export, interconnect rules, interface
 * types, projects, tech lookups, solution notes, note categories, feature
 * requests). Request/response shapes are the interfaces in ../types.
 */

import type { AppConfig, CableNode, NodeCodeChangeRequest, NodeCodeChangeResult, NodeCountryFill, LimitFreeResult, CableResearchResult, KmlChain, KmlChopCommitResponse, KmlFlattenResponse, KmlFullPath, KmlLibrary, KmlPathsResponse, KmlSource, KmlUnusedFiles, KmlUploadResult, KmlVersion, ScmCablesResponse, CableSegment, CableSystem, CityInfo, CityPairResponse, FeatureRequest, InterfaceType, InterconnectRule, HazardFeed, NlpParseResponse, NoteCategory, OutageEventType, OutageMapping, OutageParseResponse, Project, ProjectCircuit, RouteRequest, RouteResponse, SegmentCapacity, SegmentOutage, SldConfig, SolutionNote, TechLookupItem, TechLookupTable, TrackedShip, ShipSourcesResponse, ShipTrackingSettings , ForecastViewer, ForecastOpportunity, ForecastOpportunityInput, ForecastSolutionInput, ForecastOptionInput, TargetSite, TargetSiteInput, TargetSiteCheck, ForecastSettings, ImportPreview, ImportBatch, ImportJob, ImportJobStart, UnmappedCodesResult, ResolveCodeInput, ResolveCodeResult, ReloadCodesResult, EnrichRun, EnrichmentStatus, StartEnrichmentInput, WizardProposal, SolutionParseResult, AliasRule, DemandView, DemandProjection, DemandPyramid, MarketStatus, MarketShare, PriceStatus, FillTargetPricesResult, SegmentSupply, NetworkValue, FutureBuild, FutureBuildInput, FutureBuildImportResult, SegmentUse, SegmentAffinity, Drilldown, UnmetView, CableExposure, PriceCurve, LinkedGroupView, LinkedGroupInput, ForecastAuditEvent, ForecastRoleRecord, ForecastEndpoint, SampleDataStatus, DealSearch, QueueResult, WorkloadResult, BulkVerifyResult, PipelineResult, LeadCatalogue, LeadAnalytics, IntelList, MarketIntel, MarketIntelInput, WizardDoc, WizardStepId, Issue, CheckResult, DraftSummary, Draft, PublishResult, Estimate, SegmentType } from '../types'
import { trackedFetch } from '../utils/activity'

/** One external feed's status from GET /api/health/sources. The AIS entry also
 *  carries the facts behind its detail line (see AisFeedLine.tsx). */
export interface SourceHealth {
  id: string
  label: string
  status: 'ok' | 'error' | 'checking' | 'disabled'
  detail: string
  connected_since?: string | null
  ships_heard?: number
  ships_tracked?: number
  last_ping_utc?: string | null
}

// Backend origin baked in at build time. Empty string = same-origin (dev proxy).
const BASE_URL = import.meta.env.VITE_API_URL ?? ''

if (import.meta.env.PROD && !import.meta.env.VITE_API_URL) {
  console.error(
    '[RouteBuilder] VITE_API_URL is not set. ' +
    'Add it as a build-time environment variable in the Vercel dashboard ' +
    'pointing to your Railway backend URL (e.g. https://your-app.up.railway.app). ' +
    'All API calls will fail until this is configured.'
  )
}

// Admin token — set by AuthContext when user unlocks admin mode
// (verified against POST /api/auth/verify) or re-hydrated by AuthContext from
// sessionStorage on page load. clearAdminToken() is called on admin logout.
// Only meaningful in admin_key mode (VITE_AUTH_MODE unset/"admin_key").
let _adminToken = ''
/** Store the verified admin token; all subsequent write requests will send it. */
export function setAdminToken(t: string) { _adminToken = t }
/** Forget the admin token (admin logout); write requests become anonymous again. */
export function clearAdminToken() { _adminToken = '' }

// SSO access token SOURCE — a function, not a value, registered once by
// AuthContext when VITE_AUTH_MODE is "okta" or "entra". A function rather
// than a plain setter (contrast setAdminToken above) because both SDKs'
// token stores are read fresh rather than pushed: okta-auth-js's
// TokenManager renews the access token on its own schedule in the
// background; MSAL has no such timer, so auth/entra.ts maintains its own
// small cache instead (see that module's own docstring) — either way,
// reading it fresh on every single request via this indirection is what
// keeps every request using a current token without this module ever
// needing to know about renewal, or importing either SSO SDK itself (which
// would pull it into the bundle's critical path even for admin_key
// deploys). Only ONE provider is ever active per build (see auth/mode.ts),
// so a single slot — not one per provider — is all this needs.
let _getOidcAccessToken: (() => string | null) | null = null
/** Register the getter used to read a fresh SSO access token on every
 *  request (see the block comment above for why a getter, not a value). */
export function setOidcAccessTokenSource(fn: () => string | null) { _getOidcAccessToken = fn }

/** Header fragment merged into EVERY request (see get() below — unlike the
 *  admin-key model, okta/entra mode gates reads too, not just writes): the
 *  SSO bearer token when running in either SSO mode, X-Admin-Token when
 *  unlocked in admin_key mode, nothing in any mode's default/logged-out
 *  state. */
function authHeaders(): Record<string, string> {
  const oidcToken = _getOidcAccessToken?.()
  let base: Record<string, string> = {}
  if (oidcToken) base = { Authorization: `Bearer ${oidcToken}` }
  else if (_adminToken) base = { 'X-Admin-Token': _adminToken }
  return { ...base, ...forecastHeaders() }
}

// Demand Forecasting identity (backend app/forecast/access.py). In admin-key
// mode there is no per-user sign-in, so a salesperson types their name once
// (kept in localStorage) to own the deals they enter; "view as" lets someone
// check what a lesser persona sees (the server only ever REMOVES roles).
// Sent on every request so the Projects API also hides NDA deals correctly.
let _forecastUser = ''
let _forecastViewAs = ''
/** Set who is entering forecast data and which personas to view as. */
export function setForecastIdentity(user: string, viewAs: string) {
  _forecastUser = user.trim()
  _forecastViewAs = viewAs
}
function forecastHeaders(): Record<string, string> {
  const h: Record<string, string> = {}
  // URL-encoded: header values must be Latin-1, names may not be.
  if (_forecastUser) h['X-Forecast-User'] = encodeURIComponent(_forecastUser)
  if (_forecastViewAs) h['X-Forecast-View-As'] = _forecastViewAs
  return h
}

/**
 * Percent-encode one value for use as a URL PATH SEGMENT.
 *
 * Every id below that comes from the dataset goes through this. Ids are allowed
 * to contain `&` (real station codes do — see backend/app/id_utils.py), and
 * while `&` happens to be legal in a path segment, an id must not have to be
 * lucky about that: the moment a character that isn't (`#`, `?`, `%`, a space)
 * reaches a path unencoded, the request silently addresses something else
 * rather than failing loudly. Encoding here makes the id opaque to the URL
 * whatever the allow-list grows to accept, and FastAPI decodes the path
 * parameter back to the original string on the other side.
 */
const enc = encodeURIComponent

/** GET a JSON resource. Carries the same auth header every other verb does
 *  (see authHeaders()) — a no-op in admin_key mode's default state (GETs
 *  were always public there), but REQUIRED in okta mode, where the whole
 *  app is gated, not just writes. Throws Error with the HTTP status on failure. */
async function get<T>(path: string): Promise<T> {
  const res = await trackedFetch(`${BASE_URL}${path}`, { headers: authHeaders() })
  if (!res.ok) throw new Error(`GET ${path} failed: ${res.status}`)
  return res.json()
}

/**
 * POST a JSON body. Sends the admin token header when unlocked. On failure,
 * tries to pull FastAPI's `detail` message out of the error response so the
 * thrown Error reads like "409: segment already exists" for UI display.
 * (Note: unlike put/del, the message deliberately omits the path — POST
 * callers show it directly to users, e.g. route-search validation errors.)
 */
async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await trackedFetch(`${BASE_URL}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify(body),
  })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    throw new Error(`${res.status}${detail ? ': ' + detail : ''}`)
  }
  return res.json()
}

/** PUT a JSON body (update). Admin header + FastAPI `detail` extraction, as for post(). */
async function put<T>(path: string, body: unknown): Promise<T> {
  const res = await trackedFetch(`${BASE_URL}${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify(body),
  })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    throw new Error(`PUT ${path} failed: ${res.status}${detail ? ': ' + detail : ''}`)
  }
  return res.json()
}

/** DELETE with no response body expected. Admin header + FastAPI `detail` extraction. */
async function del(path: string): Promise<void> {
  const res = await trackedFetch(`${BASE_URL}${path}`, { method: 'DELETE', headers: authHeaders() })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    throw new Error(`DELETE ${path} failed: ${res.status}${detail ? ': ' + detail : ''}`)
  }
}

/**
 * DELETE that parses and returns a JSON response body — used where the
 * backend replies with updated state (e.g. removing a circuit returns the
 * whole updated Project document).
 */
async function delJson<T>(path: string): Promise<T> {
  const res = await trackedFetch(`${BASE_URL}${path}`, { method: 'DELETE', headers: authHeaders() })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    throw new Error(`DELETE ${path} failed: ${res.status}${detail ? ': ' + detail : ''}`)
  }
  return res.json()
}

/**
 * DELETE that sends a JSON body and parses a JSON response — for the rare
 * bulk-delete endpoint where the thing to remove is a list, not one id in
 * the URL (e.g. deleting several segments' KML at once). Same shape as
 * post(), just with the DELETE method.
 */
async function delJsonWithBody<T>(path: string, body: unknown): Promise<T> {
  const res = await trackedFetch(`${BASE_URL}${path}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: JSON.stringify(body),
  })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    const suffix = detail ? `: ${detail}` : ''
    throw new Error(`DELETE ${path} failed: ${res.status}${suffix}`)
  }
  return res.json()
}

/** POST a prepared FormData. Like uploadFile but for requests carrying extra
 *  fields alongside the file (KML upload sends segment_id and placemark too). */
async function uploadForm<T>(path: string, form: FormData): Promise<T> {
  const res = await trackedFetch(`${BASE_URL}${path}`, { method: 'POST', headers: authHeaders(), body: form })
  if (!res.ok) {
    let detail: unknown = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    const text = typeof detail === 'string' ? detail : JSON.stringify(detail)
    const suffix = text ? `: ${text}` : ''
    throw new Error(`${res.status}${suffix}`)
  }
  return res.json()
}

/**
 * POST a single file as multipart/form-data (field name "file") — used by the
 * bulk CSV validate/import endpoints. No Content-Type header is set manually
 * so the browser adds the correct multipart boundary itself.
 */
async function uploadFile<T>(path: string, file: File): Promise<T> {
  const form = new FormData()
  form.append('file', file)
  const res = await trackedFetch(`${BASE_URL}${path}`, { method: 'POST', headers: authHeaders(), body: form })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    throw new Error(`${res.status}${detail ? ': ' + detail : ''}`)
  }
  return res.json()
}

/**
 * Outage Parser: POST the pasted text and / or files as multipart. The server reads the table by rule (no AI) and
 * answers with proposals plus how the columns were mapped. `mappings` ({table #: corrections}) re-reads the same
 * input with the person's column choices. `eventType` ('outage' | 'planned_event') picks which date fields are
 * read and scopes `existing_count` to that type.
 */
async function parseOutagesTable(text: string, files: File[], eventType: OutageEventType, mappings?: Record<string, OutageMapping>): Promise<OutageParseResponse> {
  const form = new FormData()
  if (text) form.append('text', text)
  for (const f of files) form.append('files', f)
  form.append('event_type', eventType)
  if (mappings && Object.keys(mappings).length) form.append('mappings', JSON.stringify(mappings))
  const res = await trackedFetch(`${BASE_URL}/api/outages/parse`, { method: 'POST', headers: authHeaders(), body: form })
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json()).detail ?? '' } catch { /* ignore */ }
    throw new Error(detail || `Request failed (${res.status})`)
  }
  return res.json()
}

/** POST /api/cable-wizard/drafts/{id}/publish refused the cable: the server's 422 carries the checks that failed. */
export class WizardPublishError extends Error {
  errors: Issue[]
  warnings: Issue[]
  constructor(errors: Issue[], warnings: Issue[]) {
    super(`The cable cannot be published: ${errors.length} error${errors.length === 1 ? '' : 's'}`)
    this.name = 'WizardPublishError'
    this.errors = errors
    this.warnings = warnings
  }
}

/** The publish POST. Unlike post(), a 422 is a result, not a failure: its body (`{errors, warnings}`, or the same under FastAPI's `detail`) becomes a WizardPublishError. */
async function publishDraft(id: string): Promise<PublishResult> {
  const path = `/api/cable-wizard/drafts/${enc(id)}/publish`
  const res = await trackedFetch(`${BASE_URL}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() }, body: '{}' })
  if (res.ok) return res.json()
  const body = await res.json().catch(() => null) as { errors?: Issue[]; warnings?: Issue[]; detail?: unknown } | null
  const found = Array.isArray(body?.errors) ? body : (body?.detail as { errors?: Issue[]; warnings?: Issue[] } | undefined)
  if (res.status === 422 && Array.isArray(found?.errors)) throw new WizardPublishError(found.errors, found.warnings ?? [])
  const detail = typeof body?.detail === 'string' ? body.detail : ''
  throw new Error(detail ? `${res.status}: ${detail}` : String(res.status))
}

/**
 * The typed endpoint catalogue used by every component. Each entry is a
 * one-line wrapper mapping a method to a backend REST path; see the header
 * comment of this file for cross-cutting behaviour (base URL, errors, admin
 * token). Reads are public; creates/updates/deletes require admin mode.
 */
export const api = {
  // Reads
  getNodes:     () => get<CableNode[]>('/api/nodes'),
  getSegments:  () => get<CableSegment[]>('/api/segments'),
  getSystems:   () => get<CableSystem[]>('/api/systems'),
  getCapacity:  () => get<SegmentCapacity[]>('/api/capacity'),
  getFutureBuilds:    () => get<FutureBuild[]>('/api/future-builds'),
  addFutureBuild:     (b: FutureBuildInput) => post<FutureBuild>('/api/future-builds', b),
  changeFutureBuild:  (id: string, b: FutureBuildInput) => put<FutureBuild>(`/api/future-builds/${enc(id)}`, b),
  deleteFutureBuild:  (id: string) => delJson<{ deleted: string }>(`/api/future-builds/${enc(id)}`),
  getSampleBuilds:    () => get<{ loaded: number }>('/api/future-builds/sample'),
  loadSampleBuilds:   () => post<{ loaded: number }>('/api/future-builds/sample', {}),
  removeSampleBuilds: () => delJson<{ loaded: number; removed: number }>('/api/future-builds/sample'),
  importFutureBuilds: (file: File) => uploadFile<FutureBuildImportResult>('/api/future-builds/import', file),
  searchRoutes: (req: RouteRequest) => post<RouteResponse>('/api/routes', req),

  // Nodes
  createNode:   (data: CableNode)                          => post<CableNode>('/api/nodes', data),
  updateNode:   (id: string, data: Partial<CableNode>)     => put<CableNode>(`/api/nodes/${enc(id)}`, data),
  deleteNode:   (id: string)                               => del(`/api/nodes/${enc(id)}`),
  limitFreeCapacity: (systemId: string, maxT: number, apply: boolean) => post<LimitFreeResult>(`/api/capacity/limit-free?system_id=${enc(systemId)}&max_t=${maxT}&apply=${apply}`, {}),
  fillNodeCountries: (apply: boolean)                      => post<NodeCountryFill>(`/api/nodes/fill-countries?apply=${apply}`, {}),
  renameNode:   (id: string, data: NodeCodeChangeRequest)  => post<NodeCodeChangeResult>(`/api/nodes/${enc(id)}/rename`, data),

  // Segments
  createSegment:  (data: CableSegment)                       => post<CableSegment>('/api/segments', data),
  updateSegment:  (id: string, data: Partial<CableSegment>)  => put<CableSegment>(`/api/segments/${enc(id)}`, data),
  deleteSegment:  (id: string)                               => del(`/api/segments/${enc(id)}`),

  // Systems
  createSystem:   (data: CableSystem)                        => post<CableSystem>('/api/systems', data),
  updateSystem:   (id: string, data: Partial<CableSystem>)   => put<CableSystem>(`/api/systems/${enc(id)}`, data),
  deleteSystem:   (id: string)                               => del(`/api/systems/${enc(id)}`),

  // Capacity
  createCapacity: (data: SegmentCapacity)                           => post<SegmentCapacity>('/api/capacity', data),
  updateCapacity: (segId: string, data: Partial<SegmentCapacity>)   => put<SegmentCapacity>(`/api/capacity/${enc(segId)}`, data),
  deleteCapacity: (segId: string)                                   => del(`/api/capacity/${enc(segId)}`),

  // ShipTracker — getShips is public (live-position read), add/remove are
  // admin-gated by the backend's auth_guard middleware same as every other
  // write below. createShip's `name`/`imo`/`sprite` are all optional: the
  // backend resolves a name from AIS when the ship is currently transmitting
  // and falls back to the bare MMSI otherwise, so this is never nameless.
  getShips:    ()                                                                      => get<TrackedShip[]>('/api/ships'),
  createShip:  (data: { mmsi: string; name?: string; imo?: string; sprite?: string })  => post<TrackedShip>('/api/ships', data),
  deleteShip:  (mmsi: string)                                                          => del(`/api/ships/${enc(mmsi)}`),
  getShipSources:      () => get<ShipSourcesResponse>('/api/ships/sources'),
  /** Admin-only: ShipTracker's source order, mode, call limits and busy hours. */
  updateShipTracking:  (settings: ShipTrackingSettings) => put<AppConfig>('/api/config', { ship_tracking: settings }),

  // Outages
  getOutages:     ()                                                   => get<SegmentOutage[]>('/api/outages'),
  createOutage:   (data: SegmentOutage)                                => post<SegmentOutage>('/api/outages', data),
  updateOutage:   (faultId: string, data: Partial<SegmentOutage>)      => put<SegmentOutage>(`/api/outages/${enc(faultId)}`, data),
  deleteOutage:   (faultId: string)                                    => del(`/api/outages/${enc(faultId)}`),
  // Outage Parser: send pasted text and/or CSV / XLSX files; the server reads the table by rule (no AI) and
  // returns proposed rows plus how the columns were mapped. Does not save. `mappings` re-reads the same input with
  // the person's column corrections. `replaceAllOutages` is the destructive "Accept All" commit. `eventType`
  // selects Outage vs Planned Event reading/review mode (see OutageEventType).
  parseOutages:   (text: string, files: File[], eventType: OutageEventType, mappings?: Record<string, OutageMapping>) =>
    parseOutagesTable(text, files, eventType, mappings),
  // TYPE-SCOPED replace: wipes and reinserts only the rows of `eventType`,
  // leaving the other type's records (outage vs planned_event) untouched.
  replaceAllOutages: (data: SegmentOutage[], eventType: OutageEventType)  => put<SegmentOutage[]>(`/api/outages?event_type=${eventType}`, data),

  // Config
  getConfig:    ()                    => get<AppConfig>('/api/config'),
  updateConfig: (data: Partial<AppConfig>) => put<AppConfig>('/api/config', data),

  // Health
  getHealth:    () => get<{ status: string; nodes: number; segments: number; systems: number; storage: string; db_ok: boolean; db_detail: string }>('/api/health'),
  getChecks:    () => get<{ all_passed: boolean; error_count: number; warning_count: number; checks: { name: string; passed: boolean; severity: string; message: string }[] }>('/api/health/checks'),
  /** External live-data feeds (ShipTracker AIS, Bushfire.io, USGS) — read
   *  from state the backend already holds, so cheap to poll. */
  getSourceHealth: () => get<{ sources: SourceHealth[] }>('/api/health/sources'),
  getNlpHealth: () => get<{ status: 'ok' | 'disabled' | 'error'; provider: string | null; detail: string }>('/api/health/nlp'),
  adminReseed:  () => post<{ status: string; reason?: string; reseeded?: Record<string, number> }>('/api/health/admin/reseed', {}),

  // City Pair
  getCities:        ()                                                   => get<CityInfo[]>('/api/city-pairs/cities'),
  searchCityPairs:  (origin: string, dest: string, max?: number)         => post<CityPairResponse>('/api/city-pairs/search', { origin_city: origin, destination_city: dest, max_results: max ?? 15 }),

  // NLP
  parseNlp: (text: string) => post<NlpParseResponse>('/api/nlp/parse', { text }),

  // Cable Import Phase 3 research
  researchCable: (cableName: string) =>
    post<CableResearchResult>('/api/cableimport/research', { cable_name: cableName }),

  // Bulk import / export
  bulkExportUrl: (table: string) => `${BASE_URL}/api/bulk/export/${enc(table)}`,
  bulkValidate: <T>(table: string, file: File, mode: string) =>
    uploadFile<T>(`/api/bulk/validate/${enc(table)}?mode=${enc(mode)}`, file),
  bulkImport: <T>(table: string, file: File, mode: string) =>
    uploadFile<T>(`/api/bulk/import/${enc(table)}?mode=${enc(mode)}`, file),

  // Rules
  getRules:     ()                                                  => get<InterconnectRule[]>('/api/rules'),
  createRule:   (data: InterconnectRule)                            => post<InterconnectRule>('/api/rules', data),
  updateRule:   (nodeId: string, data: Partial<InterconnectRule>)   => put<InterconnectRule>(`/api/rules/${enc(nodeId)}`, data),
  deleteRule:   (nodeId: string)                                    => del(`/api/rules/${enc(nodeId)}`),

  // Interface Types
  getInterfaces:    ()                                                    => get<InterfaceType[]>('/api/interfaces'),
  createInterface:  (data: InterfaceType)                                 => post<InterfaceType>('/api/interfaces', data),
  updateInterface:  (id: string, data: Partial<InterfaceType>)            => put<InterfaceType>(`/api/interfaces/${enc(id)}`, data),
  deleteInterface:  (id: string)                                          => del(`/api/interfaces/${enc(id)}`),

  // Projects
  getProjects:      ()                                                    => get<Project[]>('/api/projects'),
  createProject:    (data: Project)                                       => post<Project>('/api/projects', data),
  updateProject:    (id: string, data: Partial<Project>)                  => put<Project>(`/api/projects/${enc(id)}`, data),
  deleteProject:    (id: string)                                          => del(`/api/projects/${enc(id)}`),
  addCircuit:       (projectId: string, circuit: ProjectCircuit)          => post<Project>(`/api/projects/${enc(projectId)}/circuits`, circuit),
  updateCircuit:    (projectId: string, circuitId: string, c: ProjectCircuit) => put<Project>(`/api/projects/${enc(projectId)}/circuits/${enc(circuitId)}`, c),
  removeCircuit:    (projectId: string, circuitId: string)                => delJson<Project>(`/api/projects/${enc(projectId)}/circuits/${enc(circuitId)}`),
  updateSldConfig:  (projectId: string, config: SldConfig)                => put<Project>(`/api/projects/${enc(projectId)}/sld-config`, config),

  // Technical Enrichment Lookups
  getTechLookup:    (table: TechLookupTable)                              => get<TechLookupItem[]>(`/api/tech-lookups/${enc(table)}`),
  createTechItem:   (table: TechLookupTable, item: TechLookupItem)        => post<TechLookupItem>(`/api/tech-lookups/${enc(table)}`, item),
  updateTechItem:   (table: TechLookupTable, id: string, data: Partial<TechLookupItem>) => put<TechLookupItem>(`/api/tech-lookups/${enc(table)}/${enc(id)}`, data),
  deleteTechItem:   (table: TechLookupTable, id: string)                  => del(`/api/tech-lookups/${enc(table)}/${enc(id)}`),

  // Solution Notes
  getSolutionNotes:     ()                                                   => get<SolutionNote[]>('/api/solution-notes'),

  // ── Hazards ── Server-side proxy over bushfire.io + USGS; the API key never
  // reaches the browser and the response is cached backend-side, so calling
  // this from every tab costs one upstream fetch per TTL window.
  getHazards:     (force = false) => get<HazardFeed>(`/api/hazards${force ? '?force=true' : ''}`),

  // ── KML / KMZ route geometry ── Two resolutions on purpose: getKmlPaths is
  // the SIMPLIFIED path for every segment (~1MB for the whole network, fetched
  // once), getKmlFullPath is one segment's surveyed detail, fetched only when
  // that segment is opened. Shipping full resolution for all 322 would be
  // ~39MB per page load to draw detail finer than a pixel.
  getKmlPaths:    () => get<KmlPathsResponse>('/api/kml/paths'),
  getKmlFullPath: (segmentId: string) => get<KmlFullPath>(`/api/kml/paths/${enc(segmentId)}`),
  getKmlLibrary:  () => get<KmlLibrary>('/api/kml/library'),
  getKmlVersions: (segmentId: string) => get<{ segment_id: string; versions: KmlVersion[] }>(`/api/kml/versions/${enc(segmentId)}`),
  /** Blobs no version points at — abandoned reviews leave these behind. */
  getKmlUnusedFiles: () => get<KmlUnusedFiles>('/api/kml/unused-files'),
  deleteKmlUnusedFile: (fileId: string) => del(`/api/kml/unused-files/${enc(fileId)}`),
  /** Clear every unused blob in one call, not one at a time. */
  clearKmlUnusedFiles: () => delJson<{ deleted: string[]; count: number }>('/api/kml/unused-files'),
  /** Attach one KMZ/KML to one segment. Always creates a new version. A file
   *  holding several paths returns 409 with the candidates rather than guessing
   *  — guessing would attach a neighbouring cable and look entirely plausible. */
  uploadKml:      (segmentId: string, file: File, placemark?: string) => {
    const form = new FormData()
    form.append('file', file)
    form.append('segment_id', segmentId)
    if (placemark) form.append('placemark', placemark)
    return uploadForm<KmlUploadResult>('/api/kml/upload', form)
  },
  /** Search submarinecablemap.com's cable list for the sync picker. */
  searchScmCables: (q: string) => {
    const query = q ? `?q=${encodeURIComponent(q)}` : ''
    return get<ScmCablesResponse>(`/api/kml/scm/cables${query}`)
  },
  /** Parse a batch (or fetch a sync) and re-chop it into our own chains —
   *  see backend/app/kml/flatten.py. Writes NOTHING; the chop tool decides.
   *  Exactly one of `files`/`cableId` is given, matching the two import
   *  sources KmlChopImport offers. `system`/`segmentIds` are optional — a
   *  reviewer usually cannot say what an import covers until they have seen
   *  its shape, so this plots on geometry alone when they are omitted; call
   *  suggestKmlCuts once the reviewer has an answer instead of re-flattening. */
  flattenKmlImport: (
    source: { files: File[] } | { cableId: string },
    systemId?: string, segmentIds?: string[],
  ) => {
    const form = new FormData()
    if ('files' in source) {
      for (const f of source.files) form.append('files', f)
    } else {
      form.append('cable_id', source.cableId)
    }
    if (systemId) form.append('system_id', systemId)
    for (const sid of segmentIds ?? []) form.append('segment_ids', sid)
    return uploadForm<KmlFlattenResponse>('/api/kml/flatten', form)
  },
  /** Re-suggest cuts for an already-flattened import once the reviewer has
   *  picked (or changed) which system/segments it covers — re-derives the
   *  same chains from `fileIds` alone, no re-fetching or re-uploading. */
  suggestKmlCuts: (fileIds: string[], systemId: string, segmentIds: string[]) =>
    post<{ chains: { index: number; suggested_cuts: KmlChain['suggested_cuts'] }[] }>(
      '/api/kml/suggest-cuts', { file_ids: fileIds, system_id: systemId, segment_ids: segmentIds },
    ),
  /** Attach the human-chopped stretches. Each becomes a new version on its
   *  segment. `source` is recorded on every link this creates. */
  commitKmlChop: (
    fileIds: string[], source: KmlSource,
    cuts: { chain_index: number; start_idx: number; end_idx: number; segment_id: string }[],
  ) =>
    post<KmlChopCommitResponse>('/api/kml/commit-chop', { file_ids: fileIds, source, cuts }),
  activateKml:    (linkId: string) => post<{ segment_id: string }>(`/api/kml/activate/${enc(linkId)}`, {}),
  deleteKml:      (linkId: string) => del(`/api/kml/link/${enc(linkId)}`),
  /** Remove EVERY version for each of several segments in one call — a
   *  segment with no KML on file is simply a no-op, not an error. */
  deleteSegmentsKml: (segmentIds: string[]) =>
    delJsonWithBody<{ removed: Record<string, number>; segments_cleared: number; versions_deleted: number }>(
      '/api/kml/segments', { segment_ids: segmentIds },
    ),
  kmlDownloadUrl: (linkId: string) => `${BASE_URL}/api/kml/download/${enc(linkId)}`,
  createSolutionNote:   (data: SolutionNote)                                 => post<SolutionNote>('/api/solution-notes', data),
  updateSolutionNote:   (id: string, data: Partial<SolutionNote>)            => put<SolutionNote>(`/api/solution-notes/${enc(id)}`, data),
  deleteSolutionNote:   (id: string)                                         => del(`/api/solution-notes/${enc(id)}`),

  // Note Categories
  getNoteCategories:    ()                                                   => get<NoteCategory[]>('/api/note-categories'),
  createNoteCategory:   (data: NoteCategory)                                 => post<NoteCategory>('/api/note-categories', data),
  updateNoteCategory:   (id: string, data: Partial<NoteCategory>)            => put<NoteCategory>(`/api/note-categories/${enc(id)}`, data),
  deleteNoteCategory:   (id: string)                                         => del(`/api/note-categories/${enc(id)}`),

  // Demand Forecasting (backend app/api/forecast.py)
  forecastMe:              () => get<ForecastViewer>('/api/forecast/me'),
  getForecastOpportunities: (scope: 'mine' | 'all') => get<ForecastOpportunity[]>(`/api/forecast/opportunities?scope=${scope}`),
  getForecastOpportunity:  (id: string) => get<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}`),
  createForecastOpportunity: (body: ForecastOpportunityInput & { name: string }) => post<ForecastOpportunity>('/api/forecast/opportunities', body),
  updateForecastOpportunity: (id: string, body: ForecastOpportunityInput) => put<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}`, body),
  deleteForecastOpportunity: (id: string) => del(`/api/forecast/opportunities/${enc(id)}`),
  addForecastSolution:     (id: string, body: ForecastSolutionInput) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/solutions`, body),
  updateForecastSolution:  (id: string, sid: string, body: ForecastSolutionInput) => put<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/solutions/${enc(sid)}`, body),
  deleteForecastSolution:  (id: string, sid: string) => delJson<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/solutions/${enc(sid)}`),
  addForecastOption:       (id: string, sid: string, body: ForecastOptionInput) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/solutions/${enc(sid)}/options`, body),
  updateForecastOption:    (id: string, sid: string, cid: string, body: ForecastOptionInput) => put<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/solutions/${enc(sid)}/options/${enc(cid)}`, body),
  deleteForecastOption:    (id: string, sid: string, cid: string) => delJson<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/solutions/${enc(sid)}/options/${enc(cid)}`),
  getTargetSites:          () => get<TargetSite[]>('/api/forecast/target-sites'),
  checkTargetSite:         (body: TargetSiteInput) => post<TargetSiteCheck>('/api/forecast/target-sites/check', body),
  createTargetSite:        (body: TargetSiteInput) => post<TargetSite & TargetSiteCheck>('/api/forecast/target-sites', body),
  updateTargetSite:        (id: string, body: TargetSiteInput) => put<TargetSite>(`/api/forecast/target-sites/${enc(id)}`, body),
  deleteTargetSite:        (id: string) => del(`/api/forecast/target-sites/${enc(id)}`),
  promoteTargetSite:       (id: string, nodeId: string) => post<TargetSite>(`/api/forecast/target-sites/${enc(id)}/promote`, { node_id: nodeId }),
  promoteTargetCable:      (body: { system_id?: string | null; segment_ids?: string[]; ownership?: string }) => post<{ promoted: string[] }>('/api/forecast/target-cables/promote', body),
  // Phase 2 (backend app/api/forecast_crm.py)
  getForecastSettings:     () => get<ForecastSettings>('/api/forecast/settings'),
  saveForecastSettings:    (body: ForecastSettings) => put<ForecastSettings>('/api/forecast/settings', body),
  validateCrmImport:       (file: File) => uploadFile<ImportPreview>('/api/forecast/import/validate', file),
  /** A small file is applied at once (the batch); a big one starts a background job ({job_id}) to poll with getImportJob. */
  applyCrmImport:          (file: File, merges: Record<string, string>) => {
    const form = new FormData()
    form.append('file', file)
    form.append('merges', JSON.stringify(merges))
    return uploadForm<ImportBatch | ImportJobStart>('/api/forecast/import/apply', form)
  },
  getImportJob:            (id: string) => get<ImportJob>(`/api/forecast/import/jobs/${enc(id)}`),
  getImportHistory:        () => get<ImportBatch[]>('/api/forecast/import/history'),
  /** The Unmapped Node Codes list. `limit` is a courtesy for the navigation badge (only the counts are wanted). */
  getUnmappedCodes:        (status: 'open' | 'resolved' | 'all', q = '', limit?: number) => {
    const p = new URLSearchParams({ status })
    if (q.trim()) p.set('q', q.trim())
    if (limit != null) p.set('limit', String(limit))
    return get<UnmappedCodesResult>(`/api/forecast/unmapped-codes?${p.toString()}`)
  },
  resolveUnmappedCode:     (code: string, body: ResolveCodeInput) => post<ResolveCodeResult>(`/api/forecast/unmapped-codes/${enc(code)}/resolve`, body),
  // Auto-enrichment: a resumable background run over the opportunities the flat import queued (feasibility-import.md §9).
  getEnrichmentStatus:     () => get<EnrichmentStatus>('/api/forecast/enrichment/status'),
  reloadUnmappedCodes:     (run = true) => post<ReloadCodesResult>('/api/forecast/unmapped-codes/reload', { run }),
  startEnrichment:         (body: StartEnrichmentInput) => post<EnrichRun>('/api/forecast/enrichment/start', body),
  pauseEnrichment:         (id: string) => post<EnrichRun>(`/api/forecast/enrichment/runs/${enc(id)}/pause`, {}),
  resumeEnrichment:        (id: string) => post<EnrichRun>(`/api/forecast/enrichment/runs/${enc(id)}/resume`, {}),
  cancelEnrichment:        (id: string) => post<EnrichRun>(`/api/forecast/enrichment/runs/${enc(id)}/cancel`, {}),
  getEnrichmentRuns:       () => get<EnrichRun[]>('/api/forecast/enrichment/runs'),
  verifyForecastSolutions: (id: string, solutionIds: string[] = []) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/verify`, { solution_ids: solutionIds }),
  autoEnrichOpportunity:   (id: string) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/auto-enrich`, {}),
  autoEnrichAll:           (ids: string[] = []) => post<Record<string, number>>('/api/forecast/auto-enrich', { ids }),
  mergePreOpportunity:     (preId: string, crmId: string) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(preId)}/merge`, { crm_opportunity: crmId }),
  /** The Solution Parser: read typed text with the CRM import's rule-based engine; nothing is saved. */
  parseSolution:           (text: string, defaultQuarter?: string | null) => post<SolutionParseResult>('/api/forecast/solution-parse', { text, default_quarter: defaultQuarter ?? null }),
  wizardProposals:         (id: string) => post<{ proposals: WizardProposal[] }>(`/api/forecast/wizard/${enc(id)}`, {}),
  wizardApply:             (id: string, proposals: unknown[]) => post<ForecastOpportunity>(`/api/forecast/wizard/${enc(id)}/apply`, { proposals }),
  getAliasRules:           () => get<AliasRule[]>('/api/forecast/alias-rules'),
  createAliasRule:         (body: { pattern: string; kind: AliasRule['kind']; endpoint?: ForecastEndpoint | null; system_id?: string | null }) => post<AliasRule>('/api/forecast/alias-rules', body),
  deleteAliasRule:         (id: string) => del(`/api/forecast/alias-rules/${enc(id)}`),
  // Phase 3 (backend app/api/forecast_analytics.py) — `query` is a prepared query string
  getDemand:               (query: string) => get<DemandView>(`/api/forecast/demand?${query}`),
  getDrilldown:            (query: string) => get<Drilldown>(`/api/forecast/demand/drilldown?${query}`),
  getProjection:           (query: string) => get<DemandProjection>(`/api/forecast/demand/projection?${query}`),
  getPyramid:              (query: string) => get<DemandPyramid>(`/api/forecast/demand/pyramid?${query}`),
  getSubregions:           () => get<{ subregions: { name: string; region: string; lat: number; lng: number; nodes: number }[] }>('/api/forecast/subregions'),
  getSegmentUse:           (query: string) => get<SegmentUse>(`/api/forecast/demand/segment-use?${query}`),
  getNetworkValue:         (query: string) => get<NetworkValue>(`/api/forecast/network-value?${query}`),
  getSegmentSupply:        (query: string) => get<SegmentSupply>(`/api/forecast/demand/segment-supply?${query}`),
  getSegmentAffinity:      (query: string) => get<SegmentAffinity>(`/api/forecast/demand/segment-affinity?${query}`),
  getMarket:               () => get<MarketStatus>('/api/forecast/market'),
  uploadMarket:            (file: File) => uploadFile<MarketStatus>('/api/forecast/market', file),
  deleteMarket:            () => delJson<MarketStatus>('/api/forecast/market'),
  getPrices:               () => get<PriceStatus>('/api/forecast/prices'),
  uploadPrices:            (file: File) => uploadFile<PriceStatus>('/api/forecast/prices', file),
  deletePrices:            () => delJson<PriceStatus>('/api/forecast/prices'),
  fillTargetPrices:        (replace: boolean) => post<FillTargetPricesResult>(`/api/forecast/prices/target-prices?replace=${replace}`, {}),
  getMarketShare:          (query: string) => get<MarketShare>(`/api/forecast/demand/market-share?${query}`),
  getUnmet:                (query: string) => get<UnmetView>(`/api/forecast/unmet?${query}`),
  getCableExposure:        (query: string) => get<CableExposure>(`/api/forecast/cable-exposure?${query}`),
  getPriceCurve:           (query: string) => get<PriceCurve>(`/api/forecast/price-curve?${query}`),
  getForecastAudit:        (entityId?: string) => get<ForecastAuditEvent[]>('/api/forecast/audit' + (entityId ? '?entity_id=' + enc(entityId) : '')),
  // Phase 4 (backend app/api/forecast_groups.py)
  getLinkedGroups:         () => get<LinkedGroupView[]>('/api/forecast/linked-groups'),
  createLinkedGroup:       (body: LinkedGroupInput) => post<LinkedGroupView>('/api/forecast/linked-groups', body),
  updateLinkedGroup:       (id: string, body: LinkedGroupInput) => put<LinkedGroupView>(`/api/forecast/linked-groups/${enc(id)}`, body),
  setLinkedShares:         (id: string, items: { opportunity_id: string; solution_id: string; channel_share: number; duplicates_solution?: string | null }[]) => put<LinkedGroupView>(`/api/forecast/linked-groups/${enc(id)}/shares`, { items }),
  deleteLinkedGroup:       (id: string) => del(`/api/forecast/linked-groups/${enc(id)}`),
  getLeadClasses:          () => get<LeadCatalogue>('/api/forecast/lead-classes'),
  getLeadAnalytics:        (query: string) => get<LeadAnalytics>(`/api/forecast/lead-analytics?${query}`),
  getIntel:                (query: string) => get<IntelList>(`/api/forecast/intel?${query}`),
  getRelatedIntel:         (query: string) => get<MarketIntel[]>(`/api/forecast/intel/related?${query}`),
  createIntel:             (body: MarketIntelInput) => post<MarketIntel>('/api/forecast/intel', body),
  updateIntel:             (id: string, body: MarketIntelInput) => put<MarketIntel>(`/api/forecast/intel/${enc(id)}`, body),
  deleteIntel:             (id: string) => del(`/api/forecast/intel/${enc(id)}`),
  spawnFromIntel:          (id: string, body: { name: string; lead_type: string; customer?: string | null; decision_date?: string | null; date_basis?: string | null; crm_probability?: number | null; notes?: string | null }) => post<ForecastOpportunity>(`/api/forecast/intel/${enc(id)}/spawn`, body),
  closeOutOpportunity:     (id: string, body: { outcome: 'lost' | 'retired'; reason: string; note?: string | null }) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/close-out`, body),
  reopenOpportunity:       (id: string) => post<ForecastOpportunity>(`/api/forecast/opportunities/${enc(id)}/reopen`, {}),
  getPipeline:             (query: string) => get<PipelineResult>(`/api/forecast/pipeline?${query}`),
  getQueue:                (query: string) => get<QueueResult>(`/api/forecast/queue?${query}`),
  getQueueWorkload:        () => get<WorkloadResult>('/api/forecast/queue/architects'),
  bulkVerify:              (ids: string[]) => post<BulkVerifyResult>('/api/forecast/queue/verify', { ids }),
  getSampleData:           () => get<SampleDataStatus>('/api/forecast/sample-data'),
  loadSampleData:          (reset: boolean, scale = false) => post<SampleDataStatus['job']>('/api/forecast/sample-data?' + new URLSearchParams({ reset: String(reset), scale: String(scale) }).toString(), {}),
  /** One page of deals matching a prepared query string (see forecastUi.dealQuery). */
  searchDeals:             (query: string) => get<DealSearch>(`/api/forecast/deals?${query}`),
  removeSampleData:        () => delJson<Record<string, number>>('/api/forecast/sample-data'),
  /** The simulated weekly CRM export as a file the browser saves. */
  downloadSampleSnapshot:  async (week: 1 | 2) => {
    const res = await trackedFetch(`${BASE_URL}/api/forecast/sample-data/crm-snapshot?week=${week}`, { headers: authHeaders() })
    if (!res.ok) throw new Error(`${res.status}`)
    const url = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = `sample-crm-snapshot-week${week}.csv`
    a.click()
    URL.revokeObjectURL(url)
  },
  /** The Master Export (spec §28.19): the workbook or CSV zip, saved by the browser. Returns what was saved. */
  downloadMasterExport:    async (query: string) => {
    const res = await trackedFetch(`${BASE_URL}/api/forecast/export/master?${query}`, { headers: authHeaders() })
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { detail?: string } | null
      throw new Error(body?.detail ?? `Export failed (${res.status})`)
    }
    const filename = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'RouteForecaster-Master-Export'
    const url = URL.createObjectURL(await res.blob())
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
    return { filename, tabs: res.headers.get('X-Export-Tabs') ?? '?', rows: res.headers.get('X-Export-Rows') ?? '0' }
  },
  getForecastRoles:        () => get<ForecastRoleRecord[]>('/api/forecast/roles'),
  setForecastRoles:        (user: string, roles: ForecastRoleRecord['roles']) => put<ForecastRoleRecord>(`/api/forecast/roles/${enc(user)}`, { user, roles }),
  deleteForecastRoles:     (user: string) => del(`/api/forecast/roles/${enc(user)}`),

  // Cable Wizard (backend app/api/cable_wizard.py). publishCableDraft rejects with a WizardPublishError on a 422.
  cableWizardCheck:        (doc: WizardDoc) => post<CheckResult>('/api/cable-wizard/check', doc),
  cableWizardDrafts:       () => get<DraftSummary[]>('/api/cable-wizard/drafts'),
  createCableDraft:        (doc: WizardDoc, step: WizardStepId) => post<Draft>('/api/cable-wizard/drafts', { doc, step }),
  getCableDraft:           (id: string) => get<Draft>(`/api/cable-wizard/drafts/${enc(id)}`),
  saveCableDraft:          (id: string, doc: WizardDoc, step: WizardStepId) => put<Draft>(`/api/cable-wizard/drafts/${enc(id)}`, { doc, step }),
  deleteCableDraft:        (id: string) => del(`/api/cable-wizard/drafts/${enc(id)}`),
  publishCableDraft:       (id: string) => publishDraft(id),
  cableWizardFromSystem:   (systemId: string) => get<WizardDoc>(`/api/cable-wizard/from-system/${enc(systemId)}`),
  startCableReview:        (systemId: string, doc: WizardDoc, step: WizardStepId) => post<Draft>(`/api/cable-wizard/review/${enc(systemId)}`, { doc, step }),
  cableWizardEstimate:     (start: { lat: number; lng: number }, end: { lat: number; lng: number }, type: SegmentType) => post<Estimate>('/api/cable-wizard/estimate', { start, end, type }),

  // Feature Requests
  getFeatureRequests:    ()                                                         => get<FeatureRequest[]>('/api/feature-requests'),
  createFeatureRequest:  (data: { title: string; description: string; category: string }) => post<FeatureRequest>('/api/feature-requests', data),
}
