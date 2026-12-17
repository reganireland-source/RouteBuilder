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
// Where this sits: RouteForecaster's map mode in the core map. DemandShell holds the demand view
// (bands, unit, dates, slice) and calls this hook. The hook fetches the numbers from the server and
// returns plain drawing data (lines, circles, the open deal). components/DemandMapLayer.tsx then
// draws it. Nothing here touches the map itself.
// There are three modes. Demand = how much is wanted per segment. Serviceability = can the network
// carry it (headroom). Segment use = how one chosen segment is consumed. The mode and the grain
// (segment, city pair, country pair, sub-region pair) decide which fetches happen and which lines
// come out.
// Two things to remember when reading. The map always shows a cumulative figure up to the quarter
// on the slider. And a pair line (city, country, sub-region) is RouteWise and is only an aggregate
// drawn between two centres, it is not a cable. Segment lines are SegmentWise and sit on a real
// cable.
import { useMemo } from 'react'
import { api } from '../../api/client'
import type { CableNode, CableSegment, DemandGroup, DemandView, MarketRow, NetworkValue, NvSegment, MarketShare, SegmentAffinity, SegmentUse, ForecastEndpoint, ForecastOpportunity, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import { geoLines, normalizeLng, normalizeLngPath } from '../../mapGeometry'
import type { DealLeg, DealPoint, DemandCircle, DemandLayerData, DemandLine } from '../DemandMapLayer'
import { demandQuery } from './demandView'
import type { DemandViewFilters } from './demandView'
import { fmtUsd } from './Asv'
import { fmtGbps, plural } from './forecastUi'
import { demandColor, demandLook, geoMarket, headroomGbps, serviceLook } from './mapModes'
import type { MapGrain, MapMode, MarketOverlay, NvMapOptions, SegView, ServiceAs } from './mapModes'
import { NV_DEFAULTS } from './mapModes'
import { segmentRows as segRows } from '../../utils/segmentSearch'
import type { DemandRow } from '../../utils/segmentSearch'
import { consumedByLines, fadeBackground, focusLines, usedWithLines } from './segmentUseLayer'
import { useFetch } from './useFetch'
import { codeLabel } from '../../utils/nodeLabel'

type T = ReturnType<typeof useTheme>

// The pink used for the deal that is open in the side panel, so it stands out from the demand
// colours.
export const DEAL_COLOR = '#ff4fa3'

// What the hook hands back to the page. Most fields are only there so the page can show counts, a
// loading state, and the slider range.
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
  /** Segment use mode: the segment being looked at. */
  focus: { key: string; label: string } | null
  /** Segment use mode: every segment carrying demand, for the segment search. */
  segmentRows: DemandRow[]
  siteCount: number
}

// The demand of one group at slider position `qi`, added up over the chosen bands. `metric` is
// eq_gbps (everything converted to Gbps) or eq_fp (everything converted to fibre pairs), so the
// unit is the same for every line. The series is cumulative, so no summing over quarters is needed.
// Won is skipped on purpose: a won deal is not forecast demand and must not make a line thicker
// (BR-14).
function valueAt(g: DemandGroup, bands: string[], metric: 'eq_gbps' | 'eq_fp', qi: number): number {
  return bands.reduce((s, b) => s + (b === 'won' ? 0 : g.series.cumulative[metric][b as 'firm']?.[qi] ?? 0), 0)
}

/** Where an end point is: a PoP, a Target Site, or the middle of a city's nodes. */
// Turns one end of a circuit into a point on the map. A PoP and a Target Site have their own
// coordinates. A city has none, so we take the middle of all our nodes in that city (matched by
// name, case ignored, and by country if the end names one). Returns null when we can't place it,
// and the caller just skips it.
export function endpointPlace(ep: ForecastEndpoint | null, nodes: CableNode[], nodesById: Record<string, CableNode>, sitesById: Record<string, TargetSite>):
  { lat: number; lng: number; label: string; key: string } | null {
  if (!ep) return null
  if (ep.level === 'pop' && ep.node_id && nodesById[ep.node_id]) {
    const n = nodesById[ep.node_id]; return { lat: n.lat, lng: n.lng, label: codeLabel(n.id, n.city ?? n.name), key: n.id }
  }
  if (ep.level === 'target_site' && ep.target_site_id && sitesById[ep.target_site_id]) {
    const s = sitesById[ep.target_site_id]; return { lat: s.lat, lng: s.lng, label: codeLabel(s.id, s.name), key: s.id }
  }
  if (ep.level === 'city' && ep.city) {
    const here = nodes.filter(n => (n.city ?? '').toLowerCase() === ep.city!.toLowerCase() && (!ep.country || n.country === ep.country))
    if (here.length === 0) return null
    return { lat: here.reduce((s, n) => s + n.lat, 0) / here.length, lng: here.reduce((s, n) => s + n.lng, 0) / here.length, label: ep.city, key: `city:${ep.city}` }
  }
  return null
}

/** The legs of a solution's routed options, drawn along the cables they use. */
// The routed part of a deal: for every circuit option of one solution, follow its saved route
// (route_snapshot) segment by segment and draw each segment along its real geometry. A circuit
// whose segments are all unknown to us gets no leg at all, so nothing odd is drawn.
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

// Builds the pink overlay for the deal open in the panel. Per solution there are two kinds of line.
// One is a straight A to Z line (endToEnd: true), which is what the customer asked for. The others
// are the routed options along real cables. Plus a dot for each end point. A deal the viewer isn't
// allowed to see (opp.redacted, NDA) draws nothing. Returns null if there is nothing to draw.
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

// Fmt is how to write a number on a tooltip: `fp` says the unit is fibre pairs, otherwise Gbps.
// Look is the map mode, the serviceability style and the grain, passed around together.
interface Fmt { fp: boolean; fmt: (v: number) => string }
interface Look { mode: MapMode; as: ServiceAs; grain: MapGrain }

// One line per segment that carries demand (SegmentWise). Step 1: pick the segments with a value
// above a tiny threshold that we also know the geometry of. Step 2: find the biggest value (and the
// biggest headroom) so thickness is scaled to the busiest segment. Step 3: ask demandLook or
// serviceLook for the colour and width. Prospective cables (ownership 'target') are drawn dashed
// because we don't have rights on them yet.
function segmentLines(t: T, view: DemandView, qi: number, f: Fmt, look: Look, nodes: CableNode[], segments: CableSegment[], onPick?: (key: string) => void): DemandLine[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const nodesById = Object.fromEntries(nodes.map(n => [n.id, n]))
  const segById = Object.fromEntries(segments.map(s => [s.id, s]))
  const rows = view.groups.map(g => ({ g, v: valueAt(g, view.bands, metric, qi), seg: segById[g.key] })).filter(r => r.v > 1e-9 && r.seg)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  const maxHead = Math.max(...rows.map(r => Math.abs(headroomGbps(r.g, r.v, f.fp, qi) ?? 0)), 1e-9)
  const lines: DemandLine[] = []
  for (const { g, v, seg } of rows) {
    const a = nodesById[seg.start_node_id]; const b = nodesById[seg.end_node_id]
    if (!a || !b) continue
    const l = look.mode === 'demand' ? demandLook(t, v, max, f.fmt) : serviceLook(t, g, v, { fp: f.fp, as: look.as, maxHead, qi })
    lines.push({
      id: g.key, paths: geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints), weight: l.weight, color: l.color,
      dashed: g.ownership === 'target', label: g.label, detail: l.detail, onClick: onPick ? () => onPick(g.key) : undefined,
    })
  }
  return lines
}

/** Where a city or a country is: the middle of its nodes (longitudes taken in the map's Pacific-normalised space). */
// The centre point of every city (market) or country, used as the two ends of an aggregate pair
// line. We take the plain average of the nodes. Longitudes are first pushed through normalizeLng,
// so a place that straddles the date line (Pacific) doesn't average out to the wrong side of the
// world.
function placesOf(nodes: CableNode[], grain: MapGrain): Map<string, { lat: number; lng: number }> {
  const sums = new Map<string, { lat: number; lng: number; n: number }>()
  for (const n of nodes) {
    // The name we group by is a market (BR-91) for the city grain, then a guess from the
    // coordinates, then the plain city. So Greater Tokyo is one point rather than Chikura and
    // friends being separate.
    const name = grain === 'country_pair' ? n.country : (n.market || geoMarket(n.country, n.lat, n.lng) || n.city)      // a city pair is a MARKET pair (Greater Tokyo, not Chikura)
    if (!name || n.lat == null || n.lng == null) continue
    const e = sums.get(name) ?? { lat: 0, lng: 0, n: 0 }
    sums.set(name, { lat: e.lat + n.lat, lng: e.lng + normalizeLng(n.lng), n: e.n + 1 })
  }
  return new Map([...sums].map(([k, e]) => [k, { lat: e.lat / e.n, lng: e.lng / e.n }]))
}

type Place = { lat: number; lng: number }

/** One aggregate line per city pair, country pair or sub-region pair: the RouteWise capacity between the two places. */
// One line per pair of places, between their two centres. The group key is "A|B". A pair with both
// ends in the same place has no line to draw (the sub-region view handles that with a circle, see
// insideCircles). The label says it is an aggregate so nobody reads it as a cable.
function pairLines(t: T, view: DemandView, qi: number, f: Fmt, grain: MapGrain, places: Map<string, Place>): DemandLine[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const rows = view.groups.map(g => {
    const [a, b] = g.key.split('|')
    return { g, v: valueAt(g, view.bands, metric, qi), a: places.get(a), b: places.get(b), same: a === b }
  }).filter(r => r.v > 1e-9 && r.a && r.b && !r.same)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  return rows.map(({ g, v, a, b }) => {
    const look = demandLook(t, v, max, f.fmt, grain)
    return {
      id: g.key, paths: geoLines(a!.lat, a!.lng, b!.lat, b!.lng), weight: look.weight, color: look.color, label: g.label,
      detail: `${f.fmt(v)} between the two (RouteWise) · ${plural(g.deals, 'deal')} · an aggregate line, not a physical route`,
    }
  })
}

/** Sub-region pairs inside ONE sub-region (East Asia ↔ East Asia) have no line: a circle at its centre, sized by our demand. */
// The same-place pairs from pairLines, drawn as a circle at the centre, sized by the square root of
// demand so area (not radius) follows the amount. 8 plus up to 16 is just a pixel size range that
// looked right.
function insideCircles(t: T, view: DemandView, qi: number, f: Fmt, places: Map<string, Place>): DemandCircle[] {
  const metric = f.fp ? 'eq_fp' : 'eq_gbps'
  const rows = view.groups.map(g => ({ g, v: valueAt(g, view.bands, metric, qi), p: places.get(g.key.split('|')[0]), same: g.key.split('|')[0] === g.key.split('|')[1] }))
    .filter(r => r.v > 1e-9 && r.same && r.p)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  return rows.map(({ g, v, p }) => ({
    id: `in:${g.key}`, lat: p!.lat, lng: p!.lng, radius: 8 + 16 * Math.sqrt(v / max), color: demandLook(t, v, max, f.fmt, 'subregion_pair').color, label: g.label,
    detail: `${f.fmt(v)} inside the sub-region (RouteWise) · ${plural(g.deals, 'deal')}`,
  }))
}

/** TeleGeography's market under our demand: a wide faint line per sub-region pair (a circle for a pair inside one sub-region), sized by its
 *  used capacity or its growth that year. The tooltip puts our new demand and share beside it. */
// The market file's numbers drawn faintly under our own demand: used capacity at the end of the
// year, or the growth added that year. Wide, pale lines (opacity 0.3, `under: true`) so our lines
// sit on top. The tooltip adds our new lit demand and our share of the market growth when we have
// any. This data is only loaded for Forecasting and InfraDev NDA, see useMarketRows.
function marketLayer(t: T, rows: MarketRow[], overlay: MarketOverlay, year: number, places: Map<string, Place>): { lines: DemandLine[]; circles: DemandCircle[] } {
  const val = (r: MarketRow) => (overlay === 'growth' ? r.market_growth_gbps : r.market_end_gbps) ?? 0
  const usable = rows.filter(r => r.sub1 && r.sub2 && val(r) > 0 && places.get(r.sub1) && places.get(r.sub2))
  const max = Math.max(...usable.map(val), 1e-9)
  const what = overlay === 'growth' ? `growth added in ${year}` : `used capacity, end ${year}`
  const ours = (r: MarketRow): string => {
    if (r.ours_new_gbps <= 0) return ''
    // Share is stored as a fraction. This turns it into a percent with one decimal.
    const share = r.share === null ? '' : ` (${Math.round(r.share * 1000) / 10}% of the market’s growth)`
    return ` · our new lit demand ${fmtGbps(r.ours_new_gbps)}${share}`
  }
  const detail = (r: MarketRow) => `TeleGeography ${what}: ${fmtGbps(val(r))}${ours(r)}`
  const lines: DemandLine[] = []
  const circles: DemandCircle[] = []
  for (const r of usable) {
    const a = places.get(r.sub1!)!, b = places.get(r.sub2!)!
    const size = Math.sqrt(val(r) / max)
    if (r.sub1 === r.sub2) circles.push({ id: `mkt:${r.key}`, lat: a.lat, lng: a.lng, radius: 14 + 34 * size, color: t.textFaint, label: `${r.label} · market`, detail: detail(r) })
    else lines.push({ id: `mkt:${r.key}`, paths: geoLines(a.lat, a.lng, b.lat, b.lng), weight: 5 + 38 * size, color: t.textFaint, opacity: 0.3, under: true, label: `${r.label} · market`, detail: detail(r) })
  }
  return { lines, circles }
}

// Pick the right line builder: pair lines for any grain above segment, otherwise real segments.
function linesOf(t: T, view: DemandView | null, qi: number, f: Fmt, look: Look, nodes: CableNode[], segments: CableSegment[], places: Map<string, Place>, onPick?: (key: string) => void): DemandLine[] {
  if (!view) return []
  if (look.grain !== 'segment') return pairLines(t, view, qi, f, look.grain, places)
  return segmentLines(t, view, qi, f, look, nodes, segments, onPick)
}

// A circle for each Target Site (a place we are not at yet) that has demand. Target Sites are not
// in the network, so they can't be a line on a cable. They show as green circles with the unmet
// demand.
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
// The box around everything the deal draws, so the map can zoom to it. Returns [[south, west],
// [north, east]].
export function dealBounds(deal: NonNullable<DemandLayerData['deal']>): [[number, number], [number, number]] | null {
  const pts: [number, number][] = [...deal.points.map(p => [p.lat, p.lng] as [number, number]), ...deal.legs.flatMap(l => l.paths.flat())]
  if (pts.length === 0) return null
  const lats = pts.map(p => p[0])
  const lngs = pts.map(p => p[1])
  return [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]]
}

// Network value mode: the optimiser's answer for the chosen quarter, fetched only while that mode is on.
function useNetworkValueMap(on: boolean, quarter: string | undefined, dv: Query): { nv: NetworkValue | null; loading: boolean } {
  const { data, loading } = useFetch<NetworkValue>(on && quarter ? () => api.getNetworkValue(demandQuery(dv, { quarter })) : null,
    [on, quarter, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])
  return { nv: data, loading }
}

// Everything the two builders below need, bundled so we don't pass ten arguments. Built once inside
// the memo.
interface Ctx {
  t: T
  view: DemandView | null
  sites: DemandView | null
  qi: number
  f: Fmt
  mode: MapMode
  serviceAs: ServiceAs
  shown: MapGrain
  nodes: CableNode[]
  segments: CableSegment[]
  places: Map<string, Place>
  onPickSegment?: (key: string) => void
}
type Drawn = { lines: DemandLine[]; circles: DemandCircle[] }

/** Network value mode: every on-net segment with capacity, coloured by how full / stranded / valuable it is under the chosen case, and (optionally) pink
 *  arcs between the countries of the pairs with the biggest gap between Perfect and Demand profile. */
// The segment colours: `fill` goes green (full) through blue to orange (mostly idle); `stranded` shows only the segments the best allocation leaves
// idle, in orange, thicker for more stranded Gbps; `value` shades by shadow price, so the segments where one more Gbps earns most stand out. Width
// follows capacity, so the big cables read as big. The arcs use the country centres and are sized by the gap in money.
// The look of one segment in the chosen view: its colour and thickness.
function nvLook(c: Ctx, s: NvSegment, o: NvMapOptions, max: { cap: number; shadow: number; stranded: number }): { color: string; weight: number } {
  const k = s[o.which]
  if (o.show === 'stranded') {
    const idle = k.stranded > 0.5
    return { color: idle ? c.t.orange : c.t.textFaint, weight: idle ? 2.5 + 7 * Math.sqrt(k.stranded / max.stranded) : 1.2 }
  }
  if (o.show === 'value') {
    return k.shadow > 0 ? { color: demandColor(k.shadow / max.shadow), weight: 2.5 + 7 * Math.sqrt(k.shadow / max.shadow) } : { color: c.t.textFaint, weight: 1.2 }
  }
  const fill = s.capacity_gbps > 0 ? k.used / s.capacity_gbps : 0
  let color = c.t.orange
  if (fill > 0.98) color = c.t.green
  else if (fill > 0.4) color = c.t.blue
  return { color, weight: 1.5 + 5.5 * Math.sqrt(s.capacity_gbps / max.cap) }
}

// One line per segment that has capacity, coloured by the chosen view.
function nvSegmentLines(c: Ctx, nv: NetworkValue, o: NvMapOptions): DemandLine[] {
  const nodesById = Object.fromEntries(c.nodes.map(n => [n.id, n]))
  const segById = Object.fromEntries(c.segments.map(x => [x.id, x]))
  const max = { cap: Math.max(...nv.segments.map(s => s.capacity_gbps), 1e-9), shadow: Math.max(...nv.segments.map(s => s[o.which].shadow), 1e-9), stranded: Math.max(...nv.segments.map(s => s[o.which].stranded), 1e-9) }
  const lines: DemandLine[] = []
  for (const s of nv.segments) {
    const seg = segById[s.id]
    const a = seg && nodesById[seg.start_node_id]
    const b = seg && nodesById[seg.end_node_id]
    if (!seg || !a || !b) continue
    const k = s[o.which]
    const worth = k.shadow > 0 ? ' · one more Gbps earns ' + fmtUsd(k.shadow) + ' a year' : ''
    lines.push({ id: s.id, paths: geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints), ...nvLook(c, s, o, max), dashed: seg.ownership === 'target', label: s.name,
      detail: fmtGbps(k.used) + ' of ' + fmtGbps(s.capacity_gbps) + ' used · ' + fmtGbps(k.stranded) + ' stranded' + worth, onClick: c.onPickSegment ? () => c.onPickSegment!(s.id) : undefined })
  }
  return lines
}

// Pink arcs between the countries of the twelve pairs with the biggest gap in money, thicker for a bigger gap.
function nvArcLines(c: Ctx, nv: NetworkValue): DemandLine[] {
  const top = [...nv.pairs].filter(p => p.gap_value > 0).sort((x, y) => y.gap_value - x.gap_value).slice(0, 12)
  const maxGap = Math.max(...top.map(p => p.gap_value), 1e-9)
  const centres = placesOf(c.nodes, 'country_pair')
  const lines: DemandLine[] = []
  for (const p of top) {
    const [x, y] = p.pair.split('|')
    const a = centres.get(x)
    const b = centres.get(y)
    if (!a || !b) continue
    lines.push({ id: 'gap:' + p.pair, paths: geoLines(a.lat, a.lng, b.lat, b.lng), weight: 2.5 + 8 * Math.sqrt(p.gap_value / maxGap), color: c.t.pink, opacity: 0.6, label: p.label,
      detail: 'gap ' + fmtGbps(p.gap_gbps) + ' · ' + fmtUsd(p.gap_value) + ' a year between the perfect and the demand-profile allocation' })
  }
  return lines
}

function networkValueData(c: Ctx, nv: NetworkValue | null, o: NvMapOptions): Drawn {
  if (!nv || !nv.ready) return { lines: [], circles: [] }
  return { lines: [...nvSegmentLines(c, nv, o), ...(o.arcs ? nvArcLines(c, nv) : [])], circles: [] }
}

/** Segment use mode: every other segment faded (to click on), the focus's pairs or partners, and the focus on top. */
// Segment use mode. Layers from the bottom: every other segment faded (so you can still click one
// to change the focus), then either the pairs that consume the focus segment ('by') or the segments
// used together with it ('with'), then the focus segment on top.
function segmentUseData(c: Ctx, o: { focusKey: string | null; segView: SegView; use: SegmentUse | null; aff: SegmentAffinity | null }): Drawn {
  const nodesById = Object.fromEntries(c.nodes.map(n => [n.id, n]))
  const segById = Object.fromEntries(c.segments.map(x => [x.id, x]))
  const bg = fadeBackground(c.t, linesOf(c.t, c.view, c.qi, c.f, { mode: 'demand', as: c.serviceAs, grain: 'segment' }, c.nodes, c.segments, c.places, c.onPickSegment))
  let over: DemandLine[] = []
  if (o.focusKey && o.segView === 'by' && o.use) over = consumedByLines(c.t, o.use, c.places, c.f.fp)
  if (o.focusKey && o.segView === 'with' && o.aff) over = usedWithLines(c.t, o.aff, o.focusKey, segById, nodesById, c.f.fp)
  const top = o.focusKey ? focusLines(c.t, o.focusKey, segById[o.focusKey]?.name ?? o.focusKey, segById[o.focusKey], nodesById) : []
  return { lines: [...bg, ...over, ...top], circles: [] }
}

/** Demand and Serviceability modes: the lines, the sub-region circles and the market under them. */
// Demand and Serviceability modes. Bottom to top: the market under-layer (sub-region view only),
// the demand lines, and on top the circles (inside-a-sub-region circles and Target Sites).
function demandData(c: Ctx, o: { overlay: MarketOverlay; market: MarketShare | null; year: number }): Drawn {
  const under = o.overlay !== 'off' && o.market ? marketLayer(c.t, o.market.rows, o.overlay, o.year, c.places) : { lines: [], circles: [] }
  const inside = c.shown === 'subregion_pair' && c.view ? insideCircles(c.t, c.view, c.qi, c.f, c.places) : []
  return {
    lines: [...under.lines, ...linesOf(c.t, c.view, c.qi, c.f, { mode: c.mode, as: c.serviceAs, grain: c.shown }, c.nodes, c.segments, c.places, c.onPickSegment)],
    circles: [...under.circles, ...inside, ...(c.sites ? siteCircles(c.t, c.sites, c.qi, c.f) : [])],
  }
}

// Just a shorter name for the filters the shell holds.
type Query = DemandViewFilters

/** The sub-region centres, only while the sub-region map is showing. */
// The centres of the sub-regions come from the server. We only ask when the sub-region map is
// actually showing. null means not loaded yet.
function useSubregionPlaces(enabled: boolean, shown: MapGrain): Map<string, Place> | null {
  const subs = useFetch<{ subregions: { name: string; lat: number; lng: number }[] }>(enabled && shown === 'subregion_pair' ? () => api.getSubregions() : null, [enabled, shown])
  return subs.data ? new Map(subs.data.subregions.map(x => [x.name, { lat: x.lat, lng: x.lng }])) : null
}

/** TeleGeography's market for the year of the slider, only while the overlay is on. */
// The market file for ONE year (from_year = to_year), the year the slider is on. The dependency
// list names the filter fields one by one, not the `dv` object, so a new object with the same
// values doesn't refetch.
function useMarketRows(enabled: boolean, overlay: MarketOverlay, year: number, dv: Query): MarketShare | null {
  const market = useFetch<MarketShare>(enabled && overlay !== 'off' ? () => api.getMarketShare(demandQuery(dv, { from_year: year, to_year: year })) : null,
    [enabled, overlay, year, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])
  return market.data
}

/** Where Segment use starts: the wet segment with the most demand (a subsea one is the usual question), else the busiest of all. */
// If no segment was picked, start on the wet (subsea) segment with the most demand, since that is
// the usual question. The server ranks groups biggest first, so `find` gives the busiest. Falls back
// to the busiest of any type.
function defaultFocus(view: DemandView | null, segments: CableSegment[]): string | null {
  const wet = new Set(segments.filter(x => String(x.type) === 'wet').map(x => x.id))
  return view?.groups.find(g => wet.has(g.key))?.key ?? view?.groups[0]?.key ?? null
}

/** The consumption or the affinity of the focus segment, whichever view is on. */
// Fetches either 'consumed by' (who uses the focus segment) or 'affinity' (what is used together
// with it), depending on the view. Only one of the two fetches runs, the other gets null and stays
// idle. Affinity asks for wet segments only, at most 40, and ignores partners under 5% share,
// otherwise the map fills with noise.
function useSegmentUse(focusKey: string | null, segView: SegView, dv: Query): { use: SegmentUse | null; aff: SegmentAffinity | null; loading: boolean } {
  const metric = dv.unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  const deps = [focusKey, segView, metric, dv.from, dv.to, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey]
  const use = useFetch<SegmentUse>(focusKey && segView === 'by' ? () => api.getSegmentUse(demandQuery(dv, { segment_id: focusKey, metric })) : null, deps)
  const aff = useFetch<SegmentAffinity>(focusKey && segView === 'with' ? () => api.getSegmentAffinity(demandQuery(dv, { segment_id: focusKey, metric, wet_only: 'true', limit: 40, min_share: 0.05 })) : null, deps)
  return { use: use.data, aff: aff.data, loading: use.loading || aff.loading }
}

// The hook the page calls. Inputs: `enabled` (is the map in forecast mode at all), `dv` (the shared
// demand view), `qiWanted` (slider position, may be null), the network (nodes, segments, sites),
// the deal open in the panel (`selected`), and the mode options. Output: see MapLayerState.
export function useDemandMapLayer({ enabled, dv, qiWanted, nodes, segments, sites, selected, onPickSegment, mode = 'demand', serviceAs = 'abs', grain = 'segment', marketOverlay = 'off', segFocus = null, segView = 'by', nvOptions = NV_DEFAULTS }: {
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
  /** On the sub-region map, TeleGeography's market drawn under our demand (the data must be loaded; Forecasting / InfraDev NDA only). */
  marketOverlay?: MarketOverlay
  /** Segment use mode: the segment being looked at (default: the one with the most demand) and what is drawn for it. */
  segFocus?: string | null
  segView?: SegView
  /** Network value mode: the case, what the segments show, and the gap arcs. */
  nvOptions?: NvMapOptions
}): MapLayerState {
  // Serviceability and Segment use are judged per segment, so they ignore the grain the user
  // picked.
  const shown: MapGrain = mode === 'demand' ? grain : 'segment'      // serviceability and segment use are judged per segment
  const t = useTheme()
  // Two fetches in parallel: the groups at the shown grain, and the Target Site groups. `limit` is
  // how many groups we ask for. When not enabled we pass null and nothing is fetched.
  const load = enabled ? () => Promise.all([
    api.getDemand(demandQuery(dv, { group_by: shown, limit: 2000 })),
    api.getDemand(demandQuery(dv, { group_by: 'site', limit: 500 })),
  ]) : null
  const { data, error, loading } = useFetch<[DemandView, DemandView]>(load,
    [enabled, shown, dv.from, dv.to, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])

  // The slider position is clamped to the quarters we really have, because the list can change when
  // filters change. Default is index 3 when the page hasn't picked one. The year is the year of
  // that quarter and is only used for the market overlay.
  const quarters = data?.[0].quarters ?? []
  const qi = quarters.length ? Math.max(0, Math.min(qiWanted ?? 3, quarters.length - 1)) : 0
  const year = Number((quarters[qi] ?? '').slice(0, 4)) || new Date().getFullYear()
  const subPlaces = useSubregionPlaces(enabled, shown)
  // The market overlay only makes sense on the sub-region map, so it is forced off everywhere else.
  const overlay = shown === 'subregion_pair' ? marketOverlay : 'off'
  const market = useMarketRows(enabled, overlay, year, dv)
  const focusKey = mode === 'segmentuse' ? (segFocus ?? defaultFocus(data?.[0] ?? null, segments)) : null
  const segUse = useSegmentUse(focusKey, segView, dv)
  const nvMap = useNetworkValueMap(enabled && mode === 'networkvalue', quarters[qi], dv)

  // Build the drawing data. It is memoised because the map redraws everything when this object
  // changes, so it must only change when an input really changed. Remember to add any new input to
  // the dependency list or the map goes stale. The deal overlay is added last, on top of whichever
  // mode is on.
  const layer = useMemo<DemandLayerData | null>(() => {
    if (!enabled) return null
    const fp = dv.unit === 'fp'
    const f: Fmt = { fp, fmt: (v: number) => (fp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v)) }
    const places: Map<string, Place> = subPlaces ?? placesOf(nodes, shown)
    const c: Ctx = { t, view: data?.[0] ?? null, sites: data?.[1] ?? null, qi, f, mode, serviceAs, shown, nodes, segments, places, onPickSegment }
    let base: Drawn
    if (mode === 'segmentuse') base = segmentUseData(c, { focusKey, segView, use: segUse.use, aff: segUse.aff })
    else if (mode === 'networkvalue') base = networkValueData(c, nvMap.nv, nvOptions)
    else base = demandData(c, { overlay, market, year })
    return { ...base, deal: selected ? dealOverlay(selected, nodes, segments, sites) : null }
  }, [enabled, data, qi, dv.unit, mode, serviceAs, shown, nodes, segments, sites, selected, t, onPickSegment, subPlaces, market, overlay, year, focusKey, segView, segUse.use, segUse.aff, nvMap.nv, nvOptions])

  // The list for the segment search box in Segment use mode. Empty in other modes so we don't build
  // it for nothing.
  const segmentRows = useMemo(() => (mode === 'segmentuse' && shown === 'segment' ? segRows(data?.[0].groups ?? [], dv.unit) : []), [mode, shown, data, dv.unit])
  const focus = focusKey ? { key: focusKey, label: segments.find(x => x.id === focusKey)?.name ?? focusKey } : null
  return {
    layer, quarters, qi, loading: loading || segUse.loading || nvMap.loading, error, focus, segmentRows,
    grain: shown, segmentCount: layer?.lines.length ?? 0, siteCount: layer?.circles.length ?? 0,
  }
}
