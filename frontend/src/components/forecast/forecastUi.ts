// This is the grab bag of small helpers that the forecast screens share. There is no React in here and
// nothing calls the server, so everything is a plain function or a constant and easy to test.
// Roughly, it holds four kinds of thing:
//   - number and label formatting (Gbps, fibre pairs, money, ASV, percentages, quarters);
//   - the city / PoP / Target Site candidate search the Option Finder uses to pick route end points;
//   - the labels for the pipe stages and enrichment levels (the same words appear on every screen);
//   - the deal filter helpers (empty filters, filters turned into a query string).
// The one idea to hold: demand comes in two units. "Lit" is capacity in Gbps. "Dark" fibre is counted in
// fibre pairs (FP). A lot of the code here exists so the two can be shown together or converted.
/**
 * Shared helpers for the Demand Forecast workspace (components/forecast/*).
 * Formatting, quarter lists, end-point labels and route summaries — no React.
 * Spec: docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md.
 */
import type { CableNode, CableSystem, DemandMetric, ForecastEndpoint, ForecastRole, PipeStage, Route, TargetSite } from '../../types'
import { readable } from '../../utils/contrast'

// The three roles a signed-in person can have. The keys are what the backend sends, the values are what we
// show. Only infradev_nda is allowed to see customer and cable names under NDA (see cables-and-nda.md).
export const ROLE_LABEL: Record<ForecastRole, string> = {
  sales: 'Sales / Solutions',
  forecasting: 'Forecasting',
  infradev_nda: 'InfraDev NDA',
}

// Capacity is stored in Gbps everywhere. At 1000 or more we switch to Tbps ("T") so the numbers stay short.
// T is rounded to 2 decimals and G to 1. Turning the number into text drops a trailing zero, so 30 shows as "30 G".
/** 30 → "30 G", 1250 → "1.25 T". */
export function fmtGbps(gbps: number): string {
  if (gbps >= 1000) return `${Math.round(gbps / 10) / 100} T`
  return `${Math.round(gbps * 10) / 10} G`
}

// Returns a fraction, not a percent: "50" gives 0.5. Anything over 100 is clamped to 100 and below 0 to 0.
// A comma is accepted as the decimal mark because some people type "12,5".
/** A percentage as a person types it — "50", "50%", " 7.5 % ", "12,5" — as a fraction 0–1 (clamped), or null
 *  when it is empty or not a number. (Reading "50%" as not-a-number and storing 0 silently was a real bug.) */
export function parsePercent(v: string): number | null {
  const s = v.replace(/[%\s]/g, '').replace(',', '.')
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) / 100 : null
}

/** Is what was typed an acceptable percentage — or left empty? */
export const percentOk = (v: string): boolean => v.trim() === '' || parsePercent(v) !== null

// Fraction in, whole-percent text out. Null or undefined shows a dash, which is different from "0%":
// a dash means "no figure", 0% means somebody really entered zero.
export function pct(p: number | null | undefined): string {
  return p == null ? '—' : `${Math.round(p * 100)}%`
}

/** "2026-Q4" for a date. */
export function quarterOf(d: Date): string {
  return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`
}

// Builds the list by counting quarters as one running number (year * 4 + quarter index) and splitting it
// back up. That way the list rolls over a year end without any special case.
/** The current quarter and the next `count - 1`, for quarter pickers. */
export function quarterOptions(count = 16, from = new Date()): string[] {
  const start = from.getFullYear() * 4 + Math.floor(from.getMonth() / 3)
  return Array.from({ length: count }, (_, i) => {
    const n = start + i
    return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`
  })
}

// An end point can be set at three levels: a city, a Target Site (a place we might build to) or a PoP
// (a node we already have). Each level has its own label. If the id is unknown we show the raw id rather
// than hide it, so a broken reference is visible.
/** "SIN2 - Singapore", "TGT-SG-SIN-001 - Equinix SG3", "Tokyo (city)". */
export function endpointLabel(ep: ForecastEndpoint | null | undefined,
  nodesById: Record<string, CableNode>, sitesById: Record<string, TargetSite>): string {
  if (!ep) return 'Not set'
  if (ep.level === 'city') return `${ep.city ?? '?'} (city)`
  if (ep.level === 'target_site') {
    const site = ep.target_site_id ? sitesById[ep.target_site_id] : undefined
    return site ? codeLabel(site.id, site.name) : (ep.target_site_id ?? '?')
  }
  const node = ep.node_id ? nodesById[ep.node_id] : undefined
  return node ? codeLabel(node.id, node.name) : (ep.node_id ?? '?')
}

// Only adds a name when it differs from the last one, so a route that uses the same cable on three
// segments in a row reads as one cable, not three.
/** Systems in order, deduplicated: "APRICOT → C2C". */
export function routeSystems(route: Route | null | undefined, systemsById: Record<string, CableSystem>): string {
  if (!route) return ''
  const names: string[] = []
  for (const s of route.segments) {
    const name = systemsById[s.system_id]?.name ?? s.system_id
    if (names[names.length - 1] !== name) names.push(name)
  }
  return names.join(' → ')
}

/** The segment ids a route runs over, end to end, in order. */
export function routeSegmentIds(route: Route | null | undefined): string[] {
  return (route?.segments ?? []).map(s => s.segment_id)
}

/** Assumed local loops (spec §32) are virtual segments with ids "LOOP:A>B": a terrestrial hop we do not own. */
export const isAssumedLoop = (segmentId: string): boolean => segmentId.startsWith('LOOP:')

export function routeUsesAssumedLoop(route: Route | null | undefined): boolean {
  return !!route?.segments.some(s => isAssumedLoop(s.segment_id))
}

export function routeUsesTargetCable(route: Route | null | undefined): boolean {
  return !!route?.segments.some(s => s.ownership === 'target')
}

// Haversine formula: straight-line distance over the earth's surface, in km (6371 is the earth's radius).
// The Math.min(1, ...) guards against a tiny floating point overshoot that would make asin return NaN.
function distKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = Math.PI / 180
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2
    + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLng - aLng) * r) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

// The most nodes we offer for one end point. It keeps the route search from fanning out to dozens of
// pairs for a big city.
const MAX_CANDIDATES = 8

// "Connected" means the node has at least one cable on it. We sort landing stations to the top, then
// nearest first. The subtraction trick works because Number(true) is 1: a landing station sorts before
// anything else.
/** Connected nodes in `country`, landing stations first, nearest to a point first. */
function nearbyConnected(nodes: CableNode[], connected: Set<string>, country: string, lat: number, lng: number): CableNode[] {
  return nodes
    .filter(n => connected.has(n.id) && n.country === country)
    .sort((a, b) => Number(b.type === 'landing_station') - Number(a.type === 'landing_station')
      || distKm(lat, lng, a.lat, a.lng) - distKm(lat, lng, b.lat, b.lng))
}

// Builds a lookup: node id -> the set of cable systems that touch it. A node is touched by a system when
// one of that system's segments starts or ends there.
/** Which cable systems land at (touch) each node: the first choice of landing station when a system is named. */
export function nodeSystemsOf(segments: { start_node_id: string; end_node_id: string; system_id: string }[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const s of segments) for (const x of [s.start_node_id, s.end_node_id]) out.set(x, (out.get(x) ?? new Set<string>()).add(s.system_id))
  return out
}

// This is the front half of the Option Finder. It decides which nodes a route search may start from at
// one end. The rules come from BR-62 and BR-13 in business-rules.md. The backend has the same idea in
// forecast/wizard.py (candidate_nodes), so if you change the order here, check that file too.
/** Graph nodes an end point can start a route search from, best first
 *  (`connected` = nodes that have at least one cable):
 *  - a PoP is itself;
 *  - a city with no PoP named ends at a cable landing station (CLS): its own landing stations come first and are the only
 *    ones offered when it has any. When it has none — Tokyo's landing stations are outside Tokyo — the nearest connected
 *    landing stations in the same country, then the city's own connected nodes as a fallback (spec BR-13);
 *  - naming cable systems (`systems`, with `nodeSystems` saying where each lands) puts the CLS those systems land at first;
 *  - a Target Site offers its nearest on-net PoP, then nearby connected nodes. */
export function candidateNodes(ep: ForecastEndpoint | null | undefined, nodes: CableNode[],
  sitesById: Record<string, TargetSite>, connected: Set<string>,
  systems: string[] = [], nodeSystems: Map<string, Set<string>> = new Map()): CableNode[] {
  if (!ep) return []
  if (ep.level === 'pop') return nodes.filter(n => n.id === ep.node_id)
  if (ep.level === 'city') return cityCandidates(ep, nodes, connected, new Set(systems), nodeSystems)
  const site = ep.target_site_id ? sitesById[ep.target_site_id] : undefined
  if (!site) return []
  const first = nodes.filter(n => n.id === site.nearest_on_net?.node_id)
  const rest = nearbyConnected(nodes, connected, site.country, site.lat, site.lng)
    .filter(n => n.id !== site.nearest_on_net?.node_id)
  return [...first, ...rest].slice(0, MAX_CANDIDATES)
}

// The city case of candidateNodes, in the order we prefer:
//   1. landing stations in the city on a cable system the deal names;
//   2. any connected landing station in the city;
//   3. the city has none (Tokyo's are outside Tokyo): take the nearest ones in the same country,
//      measured from the middle of the city's own nodes, then the city's own nodes as a last resort.
// Landing stations come first because BR-62 says a city with no PoP named ends at a landing station.
function cityCandidates(ep: ForecastEndpoint, nodes: CableNode[], connected: Set<string>, systems: Set<string>, nodeSystems: Map<string, Set<string>>): CableNode[] {
  // Step 1: set up the little tests we use below. CLS = cable landing station.
  // "overlap" counts how many of the named cable systems land at a node, so more matches rank higher.
  // "onSystems" keeps only nodes that match at least one named system. With no system named it returns an
  // empty list on purpose, which makes the "if (onSystems(...).length)" checks below fall through.
  const isCls = (n: CableNode) => n.type === 'landing_station'
  const overlap = (n: CableNode) => [...(nodeSystems.get(n.id) ?? [])].filter(x => systems.has(x)).length
  const onSystems = (pool: CableNode[]) => (systems.size ? pool.filter(n => overlap(n) > 0).sort((a, b) => overlap(b) - overlap(a)) : [])
  // Step 2: the city's own nodes. We match the city name ignoring case. The country only counts when the
  // end point has one, because two countries can have a city with the same name.
  const inCity = nodes.filter(n => (n.city ?? '').toLowerCase() === (ep.city ?? '').toLowerCase() && (!ep.country || n.country === ep.country))
  // Only nodes that actually have a cable are useful, so unconnected ones are dropped. Landing stations
  // sort to the front.
  const own = inCity.filter(n => connected.has(n.id)).sort((a, b) => Number(isCls(b)) - Number(isCls(a)))
  const landing = own.filter(isCls)
  if (onSystems(landing).length) return onSystems(landing).slice(0, MAX_CANDIDATES)
  if (landing.length) return landing.slice(0, MAX_CANDIDATES)
  if (!inCity.length) return []
  // Step 3: the city has no landing station. We take the middle of its own nodes (a plain average of
  // lat and lng, fine at city scale) and look for connected landing stations around that point.
  const lat = inCity.reduce((t, n) => t + n.lat, 0) / inCity.length
  const lng = inCity.reduce((t, n) => t + n.lng, 0) / inCity.length
  const near = nearbyConnected(nodes, connected, inCity[0].country, lat, lng).filter(isCls)
  // If a named cable lands at one of the nearby stations, use only those. Otherwise take them all.
  const best = onSystems(near).length ? onSystems(near) : near
  return [...best, ...own.filter(n => !best.some(b => b.id === n.id))].slice(0, MAX_CANDIDATES)
}

// ── What the Option Finder searches, stage by stage ──────────────────────────

/** The nodes an end point offers at each depth of the Option Finder's search. A city pair is a question about subsea cable, so the
 *  first stage is landing station to landing station with no terrestrial at all; the second adds the city's primary PoP (and so the
 *  backhaul to it); the third is every candidate node. A PoP or Target Site end has no landing station to start from. */
export interface EndStages { subsea: CableNode[]; backhaul: CableNode[]; deep: CableNode[] }

const STAGE_LANDINGS = 6          // landing stations offered per end in the subsea-only stage: enough for a whole metro (Greater Tokyo has six within 115 km)
const METRO_KM = 150              // a city with no landing station of its own: those within this distance count as its landings (Tokyo Bay)
const POP_RANK: Partial<Record<CableNode['type'], number>> = { primary_pop: 0, secondary_pop: 1, extension_pop: 2 }

// The Option Finder does not search everything at once. It widens in three steps, narrowest first
// (see stagePlans in finderSearch.ts, which makes sure a pairing is not searched twice). This function
// hands it the node list for each step at one end:
//   subsea:   landing stations only, so the first search is pure cable, no terrestrial backhaul;
//   backhaul: the same plus the city's main PoP, so a short land leg to that PoP is allowed;
//   deep:     every candidate node (what candidateNodes returns).
// A PoP or Target Site end has no landing station to start from, so its subsea step is empty and its
// backhaul step is just its best two candidates.
export function endStages(ep: ForecastEndpoint | null | undefined, nodes: CableNode[], sitesById: Record<string, TargetSite>, connected: Set<string>,
  systems: string[] = [], nodeSystems: Map<string, Set<string>> = new Map()): EndStages {
  const deep = candidateNodes(ep, nodes, sitesById, connected, systems, nodeSystems)
  if (!ep || ep.level !== 'city') return { subsea: [], backhaul: deep.slice(0, 2), deep }
  const subsea = cityLandings(ep, nodes, connected, new Set(systems), nodeSystems).slice(0, STAGE_LANDINGS)
  const pop = primaryPopOf(ep, nodes, connected)
  return { subsea, backhaul: pop && !subsea.some(n => n.id === pop.id) ? [...subsea, pop] : subsea, deep }
}

// Like cityCandidates but landing stations only, for the subsea-only step. Same order of preference:
// named cable first, then the city's own, then the ones around it.
/** A city's landing stations: its own, else those around it (a few nearest in the country when none is near). Named cable systems first. */
function cityLandings(ep: ForecastEndpoint, nodes: CableNode[], connected: Set<string>, systems: Set<string>, nodeSystems: Map<string, Set<string>>): CableNode[] {
  const overlap = (n: CableNode) => [...(nodeSystems.get(n.id) ?? [])].filter(x => systems.has(x)).length
  const onSystems = (pool: CableNode[]) => (systems.size ? pool.filter(n => overlap(n) > 0).sort((a, b) => overlap(b) - overlap(a)) : [])
  const inCity = nodes.filter(n => (n.city ?? '').toLowerCase() === (ep.city ?? '').toLowerCase() && (!ep.country || n.country === ep.country))
  const own = inCity.filter(n => connected.has(n.id) && n.type === 'landing_station')
  if (onSystems(own).length) return onSystems(own)
  if (own.length) return own
  if (!inCity.length) return []
  const lat = inCity.reduce((t, n) => t + n.lat, 0) / inCity.length
  const lng = inCity.reduce((t, n) => t + n.lng, 0) / inCity.length
  const near = nearbyConnected(nodes, connected, inCity[0].country, lat, lng).filter(n => n.type === 'landing_station')
  // "metro" = landing stations within METRO_KM of the city centre. We only trust it if there are at least
  // two. With one, the search would have a single option, so we fall back to the nearest few in the country.
  const metro = near.filter(n => distKm(lat, lng, n.lat, n.lng) <= METRO_KM)
  const named = onSystems(near)
  if (named.length) return named
  return metro.length >= 2 ? metro : near
}

// Picks our best PoP in the city. Off-net nodes are skipped because they are not on our network.
// The POP_RANK table above gives the order, lowest wins.
/** The city's primary PoP: our best connected PoP there (primary, then secondary, then extension). */
function primaryPopOf(ep: ForecastEndpoint, nodes: CableNode[], connected: Set<string>): CableNode | null {
  const city = (ep.city ?? '').toLowerCase()
  const ours = nodes.filter(n => connected.has(n.id) && (n.city ?? '').toLowerCase() === city && (!ep.country || n.country === ep.country)
    && n.on_net !== 'off_net' && POP_RANK[n.type] != null)
  return ours.sort((a, b) => (POP_RANK[a.type] ?? 9) - (POP_RANK[b.type] ?? 9))[0] ?? null
}

// One entry per city and country pair (the key is lower-cased so "Tokyo" and "tokyo" do not double up).
/** Distinct cities that have at least one node, for the city picker. */
export function cityList(nodes: CableNode[]): { city: string; country: string }[] {
  const seen = new Map<string, { city: string; country: string }>()
  for (const n of nodes) {
    if (!n.city) continue
    const key = `${n.city.toLowerCase()}|${n.country}`
    if (!seen.has(key)) seen.set(key, { city: n.city, country: n.country })
  }
  return [...seen.values()].sort((a, b) => a.city.localeCompare(b.city))
}

// The API wraps errors like "PUT /api/x failed: 422: reason". People only want the reason, so we keep
// whatever follows the last ": " that is followed by a non-digit (the regex skips the "422" part).
export function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  // "PUT /api/x failed: 422: reason" → "reason"
  const parts = msg.split(/:\s(?=\D)/)
  return parts[parts.length - 1] ?? msg
}

// ── Demand units (spec §8.9) ─────────────────────────────────────────────────

/** How mixed demand is shown: lit and fibre pairs side by side, or all of it
 *  in one unit using each cable's design capacity per fibre pair. */
export type UnitMode = 'separate' | 'gbps' | 'fp'

export const UNIT_LABEL: Record<UnitMode, string> = {
  separate: 'Lit + fibre pairs',
  gbps: 'All as capacity',
  fp: 'All as fibre pairs',
}

// Shows the sum behind a weighted number, so nobody has to ask "where did 140 G come from?".
// Weighted demand is capacity x probability. There are up to three probabilities stacked here:
// the deal's own, then this solution's share of it, then the channel share (when a circuit is only
// partly ours). A factor of exactly 1 is left out to keep the line short.
/** How a solution's weighted demand is worked out: "2 × 100 G × 35%" (size × quantity, then each probability that applies). */
export function weightedWorking(s: { service_type?: string; bandwidth_gbps?: number | null; spectrum_fraction?: number | null; quantity: number; probability: number; channel_share: number }, oppProb: number): string {
  const parts = [solutionSize(s), `${pct(oppProb)} probability`]
  if (s.probability !== 1) parts.push(`${pct(s.probability)} this solution`)
  if (s.channel_share !== 1) parts.push(`${pct(s.channel_share)} channel share`)
  return parts.join(' × ')
}

/** 1.5 → "1.5 FP", 0.25 → "0.25 FP". */
export function fmtFp(fp: number): string {
  return `${Math.round(fp * 100) / 100} FP`
}

/** "1.5 FP + 2 T lit", "400 G", "0.5 FP". */
export function fmtDemand(gbps: number, fp: number): string {
  const lit = gbps > 1e-9, pairs = fp > 1e-9
  if (lit && pairs) return `${fmtFp(fp)} + ${fmtGbps(gbps)} lit`
  if (pairs) return fmtFp(fp)
  return fmtGbps(gbps)
}

// The numbers the backend sends per row. Keys with no prefix are RouteWise (a circuit counted once),
// "sw_" ones are SegmentWise (every segment it uses). "eq_" means converted into the other unit.
// "unconv_" means it could not be converted (the cable has no design capacity per fibre pair).
export type Totals = Partial<Record<DemandMetric, number>>

// The star after a number means "plus this much that we could not convert". It stops a total looking
// complete when some fibre pairs have no Gbps equivalent (or the other way round).
/** A total in the chosen unit, flagging what could not convert (no design
 *  capacity per fibre pair on that cable). */
export function fmtTotal(v: Totals, unit: UnitMode): string {
  if (unit === 'separate') return fmtDemand(v.gbps ?? 0, v.fp ?? 0)
  if (unit === 'gbps') {
    const rest = (v.unconv_fp ?? 0) > 1e-9 ? ` + ${fmtFp(v.unconv_fp ?? 0)}*` : ''
    return fmtGbps(v.eq_gbps ?? 0) + rest
  }
  const rest = (v.unconv_gbps ?? 0) > 1e-9 ? ` + ${fmtGbps(v.unconv_gbps ?? 0)}*` : ''
  return fmtFp(v.eq_fp ?? 0) + rest
}

export type Commercial = 'lease' | 'iru'
export const COMMERCIAL_LABEL: Record<Commercial, string> = { lease: 'Lease', iru: 'IRU' }
export const COMMERCIAL_HINT: Record<Commercial, string> = {
  lease: 'Lease — paid monthly.',
  iru: 'IRU — indefeasible right of use: the customer pays up front (one-off).',
}
/** What a parser reading with no word on it means: a lease. */
export const commercialOf = (v: Commercial | 'unknown'): Commercial => (v === 'iru' ? 'iru' : 'lease')
export const SERVICE_LABEL: Record<string, string> = { fibre: 'Dark', spectrum: 'Spectrum', lit: 'Lit' }

/** A SegmentWise total in the chosen unit. No "cannot convert" note: each segment converts with its own design capacity. */
export function fmtSegTotal(v: Totals, unit: UnitMode): string {
  if (unit === 'separate') return fmtDemand(v.sw_gbps ?? 0, v.sw_fp ?? 0)
  if (unit === 'gbps') return fmtGbps(v.sw_eq_gbps ?? 0)
  return fmtFp(v.sw_eq_fp ?? 0)
}

/** The SegmentWise metric that matches a RouteWise one (eq_gbps → sw_eq_gbps). */
export function swMetric(m: DemandMetric): DemandMetric {
  return m.startsWith('sw_') || m.startsWith('unconv_') ? m : (`sw_${m}` as DemandMetric)
}

// "separate" mode cannot rank lit and fibre together, so the caller says which one to rank by (`kind`).
/** The number to chart/rank by for a unit mode (separate ranks by lit). */
export function unitMetric(unit: UnitMode, kind: 'lit' | 'fp' = 'lit'): 'gbps' | 'fp' | 'eq_gbps' | 'eq_fp' {
  if (unit === 'gbps') return 'eq_gbps'
  if (unit === 'fp') return 'eq_fp'
  return kind === 'lit' ? 'gbps' : 'fp'
}

// The slices of a fibre pair we sell as spectrum. The label text up to the first space is the short
// form that spectrumLabel() shows, so keep a space after the symbol when adding one.
export const SPECTRUM_FRACTIONS: { value: number; label: string }[] = [
  { value: 0.125, label: '⅛ (12.5%)' },
  { value: 0.25, label: '¼ quarter' },
  { value: 1 / 3, label: '⅓ third' },
  { value: 0.5, label: '½ half' },
  { value: 0.75, label: '¾ three quarters' },
  { value: 1, label: 'Full fibre pair' },
]

export function spectrumLabel(f: number | null | undefined): string {
  const hit = SPECTRUM_FRACTIONS.find(x => Math.abs(x.value - (f ?? 0)) < 1e-6)
  return hit ? hit.label.split(' ')[0] : `${Math.round((f ?? 0) * 100)}%`
}

/** "2 × 100 G", "2 × dark fibre pair", "1 × ½ FP spectrum". */
export function solutionSize(s: { service_type?: string; bandwidth_gbps?: number | null; spectrum_fraction?: number | null; quantity: number }): string {
  if (s.service_type === 'fibre') return `${s.quantity} × dark fibre pair`
  if (s.service_type === 'spectrum') return `${s.quantity} × ${spectrumLabel(s.spectrum_fraction)} FP spectrum`
  return s.bandwidth_gbps ? `${s.quantity} × ${fmtGbps(s.bandwidth_gbps)}` : 'bandwidth not set'
}

export function fmtMoney(v: number | null | undefined, currency = 'USD'): string {
  if (v == null) return '—'
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: v < 100 ? 2 : 0 }).format(v)
  } catch {
    return `${currency} ${Math.round(v).toLocaleString()}`
  }
}

// ASV is Annual Sales Value, shown short. The rounding is in tenths of a million so we get "1.2M"
// and not "1.23M". The check for 1000 uses the rounded thousands so 999.6k tips over to "1M".
/** Annual Sales Value, compact: 600000 → "600k", 1200000 → "1.2M", 850 → "850". */
export function fmtAsv(v: number | null | undefined): string {
  if (v == null) return '—'
  const a = Math.abs(v)
  const k = Math.round(a / 1e3)
  const sign = v < 0 ? '-' : ''
  if (k >= 1000) return `${sign}${Math.round(a / 1e5) / 10}M`
  if (a >= 1e3) return `${sign}${k}k`
  return `${sign}${Math.round(a)}`
}

/** The tooltip for an ASV figure: the exact amount and its currency. */
export function asvTitle(d: { asv?: number | null; asv_currency?: string | null }): string {
  if (d.asv == null) return 'No ASV in the CRM'
  return `CRM ASV (Annual Sales Value from the CRM, never changed here) ${Math.round(d.asv).toLocaleString()}${d.asv_currency ? ' ' + d.asv_currency : ''}`
}

// ── The three-stage pipe (docs/routeforecaster/feasibility-import.md §1) ────

// The three stages of a deal on its way in, left to right: a hand-entered lead (orange), a CRM
// opportunity (blue), a CRM opportunity with a feasibility study done (green).
export const PIPE_ORDER: PipeStage[] = ['pre_opportunity', 'opp_no_feasibility', 'opp_with_feasibility']

/** `short` is the badge in the deals list, `label` the full name (tooltip, facet, filter chip), `line` the one-line way it is read, `how` the longer one. */
export const PIPE: Record<PipeStage, { short: string; label: string; line: string; how: string }> = {
  pre_opportunity: {
    short: 'Pre-opp', label: 'Pre-opportunity', line: 'Hand-entered signal — read as entered.',
    how: 'A hand-entered signal: read as entered (lead families, evidence, watchlist).',
  },
  opp_no_feasibility: {
    short: 'CRM opp', label: 'CRM opportunity — no feasibility', line: 'Text path — name and description read by the rule-based engine.',
    how: 'Text path: the name and description are read by the rule-based engine — cities to landing stations, cables, constraints. Counts at the city pair when it cannot be routed.',
  },
  opp_with_feasibility: {
    short: 'CRM opp + feas.', label: 'CRM opportunity — with feasibility', line: 'Structured path — PoP codes and cable path mapped to our nodes, systems and segments.',
    how: 'Structured path: PoP node codes and the cable path are mapped to our nodes, systems and segments, starting at high confidence. Anything that does not resolve goes to a queue instead of being guessed.',
  },
}

/** Where a deal is in auto-enrichment (`enrich_status`): queued, read, skipped or failed. */
export const ENRICH_RUN: Record<string, string> = { pending: 'Queued', done: 'Read by auto-enrichment', skipped: 'Skipped', failed: 'Failed' }
export function enrichRunLabel(v: string): string {
  return ENRICH_RUN[v] ?? v
}

/** The facet / chip text for a stored `pipe` value. */
export function pipeLabel(v: string): string {
  return v in PIPE ? PIPE[v as PipeStage].label : v
}

/** Theme colour per stage, lifted until it reads on the card surface (it is used for small text). */
export function pipeColor(t: { orange: string; blue: string; green: string; bgCard: string }, stage: PipeStage): string {
  const c = { pre_opportunity: t.orange, opp_no_feasibility: t.blue, opp_with_feasibility: t.green }[stage]
  return readable(c, t.bgCard)
}

// ── Enrichment levels (spec §4a) ─────────────────────────────────────────────

// How far a deal has been read into proper solutions. Only the last two count in any total (BR-18).
// Low confidence guesses are shown but never added up, so a bad reading cannot inflate the forecast.
// "counts" is the flag the UI uses for that.
export const ENRICHMENT: Record<'unenriched' | 'auto_low' | 'auto_high' | 'verified', { icon: string; label: string; counts: boolean; hint: string }> = {
  unenriched: { icon: '○', label: 'Unenriched', counts: false, hint: 'No solutions yet — not counted in the forecast.' },
  auto_low: { icon: '◔', label: 'Auto · low confidence', counts: false, hint: 'Read from CRM text but unsure — not counted until an architect completes and verifies it.' },
  auto_high: { icon: '◕', label: 'Auto · high confidence', counts: true, hint: 'Read from CRM text with exact matches — counted, waiting for an architect to verify.' },
  verified: { icon: '●', label: 'Verified', counts: true, hint: 'Entered or confirmed by a solution architect.' },
}

/** Theme colour per level (always shown with its icon and label). */
export function enrichmentColor(t: { red: string; orange: string; blue: string; green: string; bgCard?: string }, level: keyof typeof ENRICHMENT): string {
  const c = { unenriched: t.red, auto_low: t.orange, auto_high: t.blue, verified: t.green }[level]
  // Used for small text as well as dots and bars, so it is lifted until it reads on the card surface.
  return t.bgCard ? readable(c, t.bgCard) : c
}

/** "1 solution", "3 solutions". */
export function plural(n: number, word: string): string {
  return n + ' ' + word + (n === 1 ? '' : 's')
}

// ── Deal search and filters (shared by the Deals list and Analytics slices) ──

// (This import sits here, next to the thing that uses it, instead of with the others at the top.)
import type { DealFilters } from '../../types'
import { codeLabel } from '../../utils/nodeLabel'

// The "nothing selected" filter state. Lists are empty arrays, the tri-state ones are empty strings
// ('' = don't care, 'yes', 'no'). activeFilterCount() relies on empty meaning "not set".
export const EMPTY_FILTERS: DealFilters = {
  q: '', scope: 'all', owner: [], architect: [], stage: [], commit: [], status: [], level: [], source: [], segment: [],
  vertical: [], quarter: [], service: [], probMin: '', probMax: '', nda: '', linked: '', inForecast: '', protectedOnly: '',
  leadFamily: [], leadType: [], evidence: [], watchlist: '', stale: '', onSegment: [], onSystem: [], customer: [], place: [], cityPair: [], countryPair: [], subregionPair: [], pop: [], popRoute: [], pipe: [], enrich: [],
}

// Careful: this is a module-level map, shared by every component, not React state. Changing it does
// not re-render anything. It is filled by rememberPops() when the filter bar gets its facets, and read
// later by popLabel(), so a PoP chip can still show a name when the list it came from isn't loaded.
/** "SGCH - Singapore Changi" for a PoP's node id, as the facets and the PoP suggestions name them (the bare id until one is known). */
export const popLabels = new Map<string, string>()

/** Remember the readable name of every PoP the filter bar has been told about, so a PoP chip can show id and name. */
export function rememberPops(facet: { value: string; label?: string }[] | undefined, refs: { id: string; name: string }[] | undefined): void {
  for (const n of refs ?? []) popLabels.set(n.id, codeLabel(n.id, n.name))
  for (const f of facet ?? []) if (f.label) popLabels.set(f.value, f.label)
}

export const popLabel = (id: string): string => popLabels.get(id) ?? id

// Same idea as popLabels: a plain shared map that the demand map and the search box fill in, and the
// filter chips read. Keys are segment or system ids.
/** Readable names for cable segments / systems picked on the map (ids alone mean nothing on a filter chip). */
export const cableLabels = new Map<string, string>()

// Filters that hold a list and are sent as repeated params (?owner=a&owner=b). The rest are handled
// by hand in dealQuery because their query names differ from the filter names.
const MULTI = ['owner', 'architect', 'stage', 'commit', 'status', 'level', 'source', 'segment', 'vertical', 'service', 'evidence', 'customer', 'pipe', 'enrich'] as const

// Yes/no filters. Each pair is [filter key, query param name]. Only set ones are sent, and 'yes'
// becomes true, anything else false.
const TRI = [['nda', 'nda'], ['linked', 'linked'], ['inForecast', 'in_forecast'], ['protectedOnly', 'protected'], ['watchlist', 'watchlist'], ['stale', 'stale']] as const

function appendTriState(p: URLSearchParams, f: DealFilters): void {
  for (const [key, param] of TRI) {
    if (f[key]) p.set(param, f[key] === 'yes' ? 'true' : 'false')
  }
}

// The cable and place filters. They are kept apart from the rest only to keep dealQuery short.
/** Filters → query string. `quarter` travels as `close` (the close quarter). */
function appendCables(p: URLSearchParams, f: DealFilters) {
  for (const v of f.place) p.append('place', v)
  for (const v of f.cityPair) p.append('city_pair', v)
  for (const v of f.countryPair) p.append('country_pair', v)
  for (const v of f.subregionPair) p.append('subregion_pair', v)
  for (const v of f.pop) p.append('pop', v)
  for (const v of f.popRoute) p.append('pop_route', v)
  for (const v of f.onSegment) p.append('on_segment', v)
  for (const v of f.onSystem) p.append('on_system', v)
}

// Turns the filter object into the query string the deals API reads (/forecast/deals and the analytics
// views). Same string is used for the list, the facets and the exports, so they always agree.
// `extra` is for one-off params like paging.
export function dealQuery(f: DealFilters, extra: Record<string, string | number | boolean | undefined> = {}): string {
  const p = new URLSearchParams()
  if (f.q.trim()) p.set('q', f.q.trim())
  if (f.scope === 'mine') p.set('scope', 'mine')
  for (const k of MULTI) for (const v of f[k]) p.append(k, v)
  for (const v of f.quarter) p.append('close', v)
  for (const v of f.leadFamily) p.append('lead_family', v)
  for (const v of f.leadType) p.append('lead_type', v)
  appendCables(p, f)
  if (f.probMin.trim() !== '') p.set('prob_min', f.probMin.trim())
  if (f.probMax.trim() !== '') p.set('prob_max', f.probMax.trim())
  appendTriState(p, f)
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') p.set(k, String(v))
  return p.toString()
}

// Counts each selected value as one, so three owners picked is 3. The search box is left out on
// purpose; filtersActive() below adds it back when we just need a yes/no.
/** How many filters (not counting the search box) are active. */
export function activeFilterCount(f: DealFilters): number {
  const lists = MULTI.reduce((n, k) => n + f[k].length, 0) + f.quarter.length + f.leadFamily.length + f.leadType.length + f.onSegment.length + f.onSystem.length + f.place.length + f.cityPair.length + f.countryPair.length + f.subregionPair.length + f.pop.length + f.popRoute.length
  return lists + [f.probMin, f.probMax, f.nda, f.linked, f.inForecast, f.protectedOnly, f.watchlist, f.stale].filter(Boolean).length + (f.scope === 'mine' ? 1 : 0)
}

export function filtersActive(f: DealFilters): boolean {
  return !!f.q.trim() || activeFilterCount(f) > 0
}

/** "priya nair" → "Priya Nair" (sellers and architects are stored lower-case). */
export function titleCase(v: string): string {
  return v.replace(/\b\w/g, c => c.toUpperCase())
}

/** For a failed file upload: the real message when the server gave one, and a plain explanation when the browser only says "Failed to fetch" (no
 *  answer came back at all: the server restarted, timed out while reading the file, or crashed before it could reply). */
export function uploadErrText(e: unknown): string {
  const msg = errText(e)
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
    return 'The server did not answer. It may have restarted or timed out while reading the file. Try once more; if it keeps happening, the server log will say why.'
  }
  return msg
}
