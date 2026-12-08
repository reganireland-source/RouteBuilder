/**
 * useDemandMapLayer — turns the demand view (and the deal open in the panel) into
 * what the core map draws in RouteForecaster mode (components/DemandMapLayer.tsx).
 *
 *   segments  /forecast/demand?group_by=segment  → a line per segment that carries demand
 *   sites     /forecast/demand?group_by=site     → a circle per Target Site with unmet demand
 *   deal      the open deal's A–Z legs and routed options, with its end points
 *
 * Lines use the SAME geometry as the network drawn underneath (geoLines), so a demand
 * line sits exactly on its cable. The quarter is the cumulative position on the slider.
 */
import { useMemo } from 'react'
import { api } from '../../api/client'
import type { CableNode, CableSegment, DemandGroup, DemandView, ForecastEndpoint, ForecastOpportunity, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import { geoLines, normalizeLng, normalizeLngPath } from '../../mapGeometry'
import type { DealLeg, DealPoint, DemandCircle, DemandLayerData, DemandLine } from '../DemandMapLayer'
import { demandQuery } from './demandView'
import type { DemandViewFilters } from './demandView'
import { fmtGbps, plural } from './forecastUi'
import { demandLook, geoMarket, headroomGbps, serviceLook } from './mapModes'
import type { MapGrain, MapMode, ServiceAs } from './mapModes'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

export const DEAL_COLOR = '#ff4fa3'

export interface MapLayerState {
  layer: DemandLayerData | null
  quarters: string[]
  /** The slider position actually used (clamped to the quarters available). */
  qi: number
  loading: boolean
  error: string | null
  segmentCount: number
  /** What a line stands for now (segments, or pairs when aggregated). */
  grain: MapGrain
  siteCount: number
}

function valueAt(g: DemandGroup, bands: string[], metric: 'eq_gbps' | 'eq_fp', qi: number): number {
  return bands.reduce((s, b) => s + (b === 'won' ? 0 : g.series.cumulative[metric][b as 'firm']?.[qi] ?? 0), 0)
}

/** Where an end point is: a PoP, a Target Site, or the middle of a city's nodes. */
export function endpointPlace(ep: ForecastEndpoint | null, nodes: CableNode[], nodesById: Record<string, CableNode>, sitesById: Record<string, TargetSite>):
  { lat: number; lng: number; label: string; key: string } | null {
  if (!ep) return null
  if (ep.level === 'pop' && ep.node_id && nodesById[ep.node_id]) {
    const n = nodesById[ep.node_id]; return { lat: n.lat, lng: n.lng, label: n.city ?? n.name, key: n.id }
  }
  if (ep.level === 'target_site' && ep.target_site_id && sitesById[ep.target_site_id]) {
    const s = sitesById[ep.target_site_id]; return { lat: s.lat, lng: s.lng, label: s.name, key: s.id }
  }
  if (ep.level === 'city' && ep.city) {
    const here = nodes.filter(n => (n.city ?? '').toLowerCase() === ep.city!.toLowerCase() && (!ep.country || n.country === ep.country))
    if (here.length === 0) return null
    return { lat: here.reduce((s, n) => s + n.lat, 0) / here.length, lng: here.reduce((s, n) => s + n.lng, 0) / here.length, label: ep.city, key: `city:${ep.city}` }
  }
  return null
}

/** The legs of a solution's routed options, drawn along the cables they use. */
function routedLegs(opp: ForecastOpportunity, solutionId: string, solutionName: string, nodesById: Record<string, CableNode>, segById: Record<string, CableSegment>): DealLeg[] {
  const legs: DealLeg[] = []
  for (const c of opp.circuits.filter(x => x.solution_id === solutionId)) {
    const paths = (c.route_snapshot?.segments ?? []).flatMap(rs => {
      const seg = segById[rs.segment_id]
      const sa = seg && nodesById[seg.start_node_id]
      const sb = seg && nodesById[seg.end_node_id]
      return seg && sa && sb ? geoLines(sa.lat, sa.lng, sb.lat, sb.lng, seg.waypoints) : []
    })
    if (paths.length) legs.push({ id: c.circuit_id, paths, label: `${solutionName} · ${c.label ?? c.search_label}`, endToEnd: false })
  }
  return legs
}

export function dealOverlay(opp: ForecastOpportunity, nodes: CableNode[], segments: CableSegment[], sites: TargetSite[]): DemandLayerData['deal'] {
  if (opp.redacted) return null
  const nodesById = Object.fromEntries(nodes.map(n => [n.id, n]))
  const sitesById = Object.fromEntries(sites.map(s => [s.id, s]))
  const segById = Object.fromEntries(segments.map(s => [s.id, s]))
  const legs: DealLeg[] = []
  const points = new Map<string, DealPoint>()
  for (const sol of opp.solutions) {
    const a = endpointPlace(sol.a_end, nodes, nodesById, sitesById)
    const z = endpointPlace(sol.z_end, nodes, nodesById, sitesById)
    for (const p of [a, z]) if (p) points.set(p.key, { id: p.key, lat: p.lat, lng: normalizeLng(p.lng), label: p.label })
    if (a && z) legs.push({ id: `${sol.solution_id}:az`, paths: [normalizeLngPath([[a.lat, a.lng], [z.lat, z.lng]])], label: `${sol.name} · ${a.label} → ${z.label}`, endToEnd: true })
    legs.push(...routedLegs(opp, sol.solution_id, sol.name, nodesById, segById))
  }
  return legs.length || points.size ? { name: opp.name, color: DEAL_COLOR, legs, points: [...points.values()] } : null
}

interface Fmt { fp: boolean; fmt: (v: number) => string }
interface Look { mode: MapMode; as: ServiceAs; grain: MapGrain }

function segmentLines(t: T, view: DemandView, qi: number, f: Fmt, look: Look, nodes: CableNode[], segments: CableSegment[], onPick?: (key: string) => void): DemandLine[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const nodesById = Object.fromEntries(nodes.map(n => [n.id, n]))
  const segById = Object.fromEntries(segments.map(s => [s.id, s]))
  const rows = view.groups.map(g => ({ g, v: valueAt(g, view.bands, metric, qi), seg: segById[g.key] })).filter(r => r.v > 1e-9 && r.seg)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  const maxHead = Math.max(...rows.map(r => Math.abs(headroomGbps(r.g, r.v, f.fp) ?? 0)), 1e-9)
  const lines: DemandLine[] = []
  for (const { g, v, seg } of rows) {
    const a = nodesById[seg.start_node_id]; const b = nodesById[seg.end_node_id]
    if (!a || !b) continue
    const l = look.mode === 'demand' ? demandLook(t, v, max, f.fmt) : serviceLook(t, g, v, { fp: f.fp, as: look.as, maxHead })
    lines.push({
      id: g.key, paths: geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints), weight: l.weight, color: l.color,
      dashed: g.ownership === 'target', label: g.label, detail: l.detail, onClick: onPick ? () => onPick(g.key) : undefined,
    })
  }
  return lines
}

/** Where a city or a country is: the middle of its nodes (longitudes taken in the map's Pacific-normalised space). */
function placesOf(nodes: CableNode[], grain: MapGrain): Map<string, { lat: number; lng: number }> {
  const sums = new Map<string, { lat: number; lng: number; n: number }>()
  for (const n of nodes) {
    const name = grain === 'country_pair' ? n.country : (n.market || geoMarket(n.country, n.lat, n.lng) || n.city)      // a city pair is a MARKET pair (Greater Tokyo, not Chikura)
    if (!name || n.lat == null || n.lng == null) continue
    const e = sums.get(name) ?? { lat: 0, lng: 0, n: 0 }
    sums.set(name, { lat: e.lat + n.lat, lng: e.lng + normalizeLng(n.lng), n: e.n + 1 })
  }
  return new Map([...sums].map(([k, e]) => [k, { lat: e.lat / e.n, lng: e.lng / e.n }]))
}

/** One aggregate line per city pair or country pair: the RouteWise capacity between the two places. */
function pairLines(t: T, view: DemandView, qi: number, f: Fmt, grain: MapGrain, nodes: CableNode[]): DemandLine[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const places = placesOf(nodes, grain)
  const rows = view.groups.map(g => {
    const [a, b] = g.key.split('|')
    return { g, v: valueAt(g, view.bands, metric, qi), a: places.get(a), b: places.get(b), same: a === b }
  }).filter(r => r.v > 1e-9 && r.a && r.b && !r.same)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  return rows.map(({ g, v, a, b }) => ({
    id: g.key, paths: geoLines(a!.lat, a!.lng, b!.lat, b!.lng), weight: demandLook(t, v, max, f.fmt, grain).weight,
    color: demandLook(t, v, max, f.fmt, grain).color, label: g.label,
    detail: `${f.fmt(v)} between the two (RouteWise) · ${plural(g.deals, 'deal')} · an aggregate line, not a physical route`,
  }))
}

function linesOf(t: T, view: DemandView | null, qi: number, f: Fmt, look: Look, nodes: CableNode[], segments: CableSegment[], onPick?: (key: string) => void): DemandLine[] {
  if (!view) return []
  if (look.grain !== 'segment') return pairLines(t, view, qi, f, look.grain, nodes)
  return segmentLines(t, view, qi, f, look, nodes, segments, onPick)
}

function siteCircles(t: T, view: DemandView, qi: number, f: Fmt): DemandCircle[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const rows = view.groups.filter(g => g.target_site && g.lat != null).map(g => ({ g, v: valueAt(g, view.bands, metric, qi) })).filter(r => r.v > 1e-9)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  return rows.map(({ g, v }) => ({
    id: g.key, lat: g.lat!, lng: normalizeLng(g.lng!), radius: 7 + 14 * Math.sqrt(v / max), color: t.green, label: g.label,
    detail: `${f.fmt(v)} unmet · ${plural(g.deals, 'deal')}`,
  }))
}

/** The box that holds a drawn deal (its end points and routes), for "zoom to the deal"; null if there is nothing to frame. */
export function dealBounds(deal: NonNullable<DemandLayerData['deal']>): [[number, number], [number, number]] | null {
  const pts: [number, number][] = [...deal.points.map(p => [p.lat, p.lng] as [number, number]), ...deal.legs.flatMap(l => l.paths.flat())]
  if (pts.length === 0) return null
  const lats = pts.map(p => p[0])
  const lngs = pts.map(p => p[1])
  return [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]]
}

export function useDemandMapLayer({ enabled, dv, qiWanted, nodes, segments, sites, selected, onPickSegment, mode = 'demand', serviceAs = 'abs', grain = 'segment' }: {
  enabled: boolean
  dv: DemandViewFilters
  qiWanted: number | null
  nodes: CableNode[]
  segments: CableSegment[]
  sites: TargetSite[]
  selected: ForecastOpportunity | null
  onPickSegment?: (key: string) => void
  /** What the lines show: how much is wanted (Demand), or whether the network can carry it (Serviceability). */
  mode?: MapMode
  serviceAs?: ServiceAs
  /** Segments (default), or the demand between city pairs or country pairs as one thick aggregate line each (Demand mode only). */
  grain?: MapGrain
}): MapLayerState {
  const shown: MapGrain = mode === 'demand' ? grain : 'segment'      // serviceability is judged per segment
  const t = useTheme()
  const load = enabled ? () => Promise.all([
    api.getDemand(demandQuery(dv, { group_by: shown, limit: 2000 })),
    api.getDemand(demandQuery(dv, { group_by: 'site', limit: 500 })),
  ]) : null
  const { data, error, loading } = useFetch<[DemandView, DemandView]>(load,
    [enabled, shown, dv.from, dv.to, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])

  const quarters = data?.[0].quarters ?? []
  const qi = quarters.length ? Math.max(0, Math.min(qiWanted ?? 3, quarters.length - 1)) : 0

  const layer = useMemo<DemandLayerData | null>(() => {
    if (!enabled) return null
    const fp = dv.unit === 'fp'
    const f: Fmt = { fp, fmt: (v: number) => (fp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v)) }
    return {
      lines: linesOf(t, data?.[0] ?? null, qi, f, { mode, as: serviceAs, grain: shown }, nodes, segments, onPickSegment),
      circles: data ? siteCircles(t, data[1], qi, f) : [],
      deal: selected ? dealOverlay(selected, nodes, segments, sites) : null,
    }
  }, [enabled, data, qi, dv.unit, mode, serviceAs, shown, nodes, segments, sites, selected, t, onPickSegment])

  return {
    layer, quarters, qi, loading, error,
    grain: shown, segmentCount: layer?.lines.length ?? 0, siteCount: layer?.circles.length ?? 0,
  }
}
