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
  siteCount: number
}

function valueAt(g: DemandGroup, bands: string[], metric: 'eq_gbps' | 'eq_fp', qi: number): number {
  return bands.reduce((s, b) => s + (b === 'won' ? 0 : g.series.cumulative[metric][b as 'firm']?.[qi] ?? 0), 0)
}

function headroom(t: T, g: DemandGroup, v: number, fp: boolean): { color: string; note: string } {
  if (g.ownership === 'target' || g.free_gbps == null) return { color: t.textFaint, note: 'no capacity record, or a Prospective Cable' }
  let demandG = v
  if (fp) demandG = g.design_t ? v * g.design_t * 1000 : 0
  if (demandG > g.free_gbps) return { color: t.red, note: 'over Free capacity' }
  if (demandG > g.free_gbps / 2) return { color: t.orange, note: 'over half of Free' }
  return { color: t.blue, note: 'within Free capacity' }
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

function segmentLines(t: T, view: DemandView, qi: number, f: Fmt, nodes: CableNode[], segments: CableSegment[], onPick?: (key: string) => void): DemandLine[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const nodesById = Object.fromEntries(nodes.map(n => [n.id, n]))
  const segById = Object.fromEntries(segments.map(s => [s.id, s]))
  const rows = view.groups.map(g => ({ g, v: valueAt(g, view.bands, metric, qi), seg: segById[g.key] })).filter(r => r.v > 1e-9 && r.seg)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  const lines: DemandLine[] = []
  for (const { g, v, seg } of rows) {
    const a = nodesById[seg.start_node_id]; const b = nodesById[seg.end_node_id]
    if (!a || !b) continue
    const h = headroom(t, g, v, f.fp)
    const free = g.free_gbps == null ? '' : ` · Free ${fmtGbps(g.free_gbps)}`
    lines.push({
      id: g.key, paths: geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints), weight: 3 + 11 * Math.sqrt(v / max), color: h.color,
      dashed: g.ownership === 'target', label: g.label, detail: `${f.fmt(v)} demand · ${h.note}${free}`,
      onClick: onPick ? () => onPick(g.key) : undefined,
    })
  }
  return lines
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

export function useDemandMapLayer({ enabled, dv, qiWanted, nodes, segments, sites, selected, onPickSegment }: {
  enabled: boolean
  dv: DemandViewFilters
  qiWanted: number | null
  nodes: CableNode[]
  segments: CableSegment[]
  sites: TargetSite[]
  selected: ForecastOpportunity | null
  onPickSegment?: (key: string) => void
}): MapLayerState {
  const t = useTheme()
  const load = enabled ? () => Promise.all([
    api.getDemand(demandQuery(dv, { group_by: 'segment', limit: 2000 })),
    api.getDemand(demandQuery(dv, { group_by: 'site', limit: 500 })),
  ]) : null
  const { data, error, loading } = useFetch<[DemandView, DemandView]>(load,
    [enabled, dv.from, dv.to, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])

  const quarters = data?.[0].quarters ?? []
  const qi = quarters.length ? Math.max(0, Math.min(qiWanted ?? 3, quarters.length - 1)) : 0

  const layer = useMemo<DemandLayerData | null>(() => {
    if (!enabled) return null
    const fp = dv.unit === 'fp'
    const f: Fmt = { fp, fmt: (v: number) => (fp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v)) }
    return {
      lines: data ? segmentLines(t, data[0], qi, f, nodes, segments, onPickSegment) : [],
      circles: data ? siteCircles(t, data[1], qi, f) : [],
      deal: selected ? dealOverlay(selected, nodes, segments, sites) : null,
    }
  }, [enabled, data, qi, dv.unit, nodes, segments, sites, selected, t, onPickSegment])

  return {
    layer, quarters, qi, loading, error,
    segmentCount: layer?.lines.length ?? 0, siteCount: layer?.circles.length ?? 0,
  }
}
