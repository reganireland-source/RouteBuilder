/**
 * Shared helpers for the Demand Forecast workspace (components/forecast/*).
 * Formatting, quarter lists, end-point labels and route summaries — no React.
 * Spec: docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md.
 */
import type { CableNode, CableSystem, ForecastEndpoint, ForecastRole, Route, TargetSite } from '../../types'

export const ROLE_LABEL: Record<ForecastRole, string> = {
  sales: 'Sales / Solutions',
  forecasting: 'Forecasting',
  infradev_nda: 'InfraDev NDA',
}

/** 30 → "30 G", 1250 → "1.25 T". */
export function fmtGbps(gbps: number): string {
  if (gbps >= 1000) return `${Math.round(gbps / 10) / 100} T`
  return `${Math.round(gbps * 10) / 10} G`
}

export function pct(p: number | null | undefined): string {
  return p == null ? '—' : `${Math.round(p * 100)}%`
}

/** "2026-Q4" for a date. */
export function quarterOf(d: Date): string {
  return `${d.getFullYear()}-Q${Math.floor(d.getMonth() / 3) + 1}`
}

/** The current quarter and the next `count - 1`, for quarter pickers. */
export function quarterOptions(count = 16, from = new Date()): string[] {
  const start = from.getFullYear() * 4 + Math.floor(from.getMonth() / 3)
  return Array.from({ length: count }, (_, i) => {
    const n = start + i
    return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`
  })
}

/** "SIN2 · Singapore", "TGT-SG-SIN-001 · Equinix SG3", "Tokyo (city)". */
export function endpointLabel(ep: ForecastEndpoint | null | undefined,
  nodesById: Record<string, CableNode>, sitesById: Record<string, TargetSite>): string {
  if (!ep) return 'Not set'
  if (ep.level === 'city') return `${ep.city ?? '?'} (city)`
  if (ep.level === 'target_site') {
    const site = ep.target_site_id ? sitesById[ep.target_site_id] : undefined
    return site ? `${site.id} · ${site.name}` : (ep.target_site_id ?? '?')
  }
  const node = ep.node_id ? nodesById[ep.node_id] : undefined
  return node ? `${node.id} · ${node.name}` : (ep.node_id ?? '?')
}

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

export function routeUsesTargetCable(route: Route | null | undefined): boolean {
  return !!route?.segments.some(s => s.ownership === 'target')
}

function distKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = Math.PI / 180
  const h = Math.sin(((bLat - aLat) * r) / 2) ** 2
    + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLng - aLng) * r) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)))
}

const MAX_CANDIDATES = 8

/** Connected nodes in `country`, landing stations first, nearest to a point first. */
function nearbyConnected(nodes: CableNode[], connected: Set<string>, country: string, lat: number, lng: number): CableNode[] {
  return nodes
    .filter(n => connected.has(n.id) && n.country === country)
    .sort((a, b) => Number(b.type === 'landing_station') - Number(a.type === 'landing_station')
      || distKm(lat, lng, a.lat, a.lng) - distKm(lat, lng, b.lat, b.lng))
}

/** Graph nodes an end point can start a route search from, best first
 *  (`connected` = nodes that have at least one cable):
 *  - a PoP is itself;
 *  - a city offers its own connected nodes (landing stations first); when it
 *    has none on a cable — Tokyo's landing stations are outside Tokyo — the
 *    nearest connected landing stations in the same country, since a city end
 *    point terminates at the landing station serving it (spec BR-13);
 *  - a Target Site offers its nearest on-net PoP, then nearby connected nodes. */
export function candidateNodes(ep: ForecastEndpoint | null | undefined, nodes: CableNode[],
  sitesById: Record<string, TargetSite>, connected: Set<string>): CableNode[] {
  if (!ep) return []
  if (ep.level === 'pop') return nodes.filter(n => n.id === ep.node_id)
  if (ep.level === 'city') {
    const inCity = nodes.filter(n => (n.city ?? '').toLowerCase() === (ep.city ?? '').toLowerCase()
      && (!ep.country || n.country === ep.country))
    const own = inCity.filter(n => connected.has(n.id))
      .sort((a, b) => Number(b.type === 'landing_station') - Number(a.type === 'landing_station'))
    if (own.length || !inCity.length) return own.slice(0, MAX_CANDIDATES)
    const lat = inCity.reduce((t, n) => t + n.lat, 0) / inCity.length
    const lng = inCity.reduce((t, n) => t + n.lng, 0) / inCity.length
    return nearbyConnected(nodes, connected, inCity[0].country, lat, lng).slice(0, MAX_CANDIDATES)
  }
  const site = ep.target_site_id ? sitesById[ep.target_site_id] : undefined
  if (!site) return []
  const first = nodes.filter(n => n.id === site.nearest_on_net?.node_id)
  const rest = nearbyConnected(nodes, connected, site.country, site.lat, site.lng)
    .filter(n => n.id !== site.nearest_on_net?.node_id)
  return [...first, ...rest].slice(0, MAX_CANDIDATES)
}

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

export function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  // "PUT /api/x failed: 422: reason" → "reason"
  const parts = msg.split(/:\s(?=\D)/)
  return parts[parts.length - 1] ?? msg
}
