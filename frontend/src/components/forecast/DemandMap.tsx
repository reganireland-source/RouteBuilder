/**
 * DemandMap — where demand lands on the network (spec §6 "Demand map").
 *
 *   Segment line thickness  SegmentWise demand on the segment — the capacity on
 *                           that one segment (cumulative to the chosen quarter),
 *                           in the chosen unit. Not the end-to-end circuit
 *                           (RouteWise): a circuit is drawn on every segment it uses.
 *   Segment line colour     Demand mode: a blue-to-purple ramp, bigger is further along.
 *                           Serviceability mode: headroom against that segment's Free capacity:
 *                             green   under half of Free in use (spare)
 *                             yellow  over half of Free (tight)
 *                             red     over Free (short: augmentation needed)
 *                             grey    no capacity record, or a Prospective Cable
 *                           (In Serviceability mode the thickness is the headroom, not the demand.)
 *   Target Site circles     unmet demand into a place we are not present
 *
 * Lines are straight node-to-node (the map is a planning view, not the cable
 * route). Drag the quarter slider to watch the network fill.
 */
// Where it sits: the "Map" view of the Analytics tab. AnalyticsTab loads it lazily and hands it two
// demand views it has already fetched, plus the network (nodes and segments). It does no fetching
// itself.
// This is a separate little map from the one on the Map page. That one is RouteBuilder's own
// NetworkMap with a demand layer (MapPage, useDemandMapLayer). Both take their colours, thickness
// and legends from mapModes.ts, so the two agree (BR-90).
// Idea: every line is one real segment, as thick as the SegmentWise demand on it up to the quarter
// on the slider.
import { useMemo, useState } from 'react'
import { MapContainer, TileLayer, Polyline, CircleMarker, Tooltip } from 'react-leaflet'
import type { CableNode, CableSegment, DemandGroup, DemandView } from '../../types'
import { useTheme } from '../../theme'
import { Legend, shortQuarter } from './charts'
import { fmtGbps } from './forecastUi'
import { MODE_NOTE, MODE_TITLE, demandLook, headroomGbps, legendOf, serviceLook } from './mapModes'
import type { MapMode, ServiceAs } from './mapModes'

/** Segment geometry: start, its ocean waypoints (lat/lng), end — with
 *  longitudes unwrapped so a trans-Pacific line crosses the antimeridian the
 *  short way instead of cutting across Asia. */
function segmentPath(seg: CableSegment, a: CableNode, b: CableNode): [number, number][] {
  const pts: [number, number][] = [[a.lat, a.lng], ...((seg.waypoints ?? []) as [number, number][]), [b.lat, b.lng]]
  const out: [number, number][] = []
  // Walk along the points and keep each longitude within 180 degrees of the one before. Without
  // this a line from Japan to California would be drawn the long way back across Asia.
  let prev = pts[0][1]
  for (const [lat, lng] of pts) {
    let l = lng
    while (l - prev > 180) l -= 360
    while (l - prev < -180) l += 360
    out.push([lat, l])
    prev = l
  }
  return out
}

// The nodes and segments are the whole network. We only draw the segments that appear in `view`,
// i.e. the ones that carry demand.
export function DemandMap({ view, sites, nodes, segments, unit }: {
  /** group_by=segment view. */
  view: DemandView
  /** group_by=site view (Target Sites carry lat/lng). */
  sites: DemandView | null
  nodes: CableNode[]
  segments: CableSegment[]
  unit: 'gbps' | 'fp'
}) {
  const t = useTheme()
  // `qi` is the quarter the slider is on (an index into view.quarters). It starts at the fourth
  // quarter, or the last one if there are fewer.
  const [qi, setQi] = useState(Math.min(3, view.quarters.length - 1))
  const [mode, setMode] = useState<MapMode>('demand')
  const [serviceAs, setServiceAs] = useState<ServiceAs>('abs')
  // Lookups by id, so each segment can find its two end nodes without scanning the lists on every
  // render.
  const nodesById = useMemo(() => Object.fromEntries(nodes.map(n => [n.id, n])), [nodes])
  const segById = useMemo(() => Object.fromEntries(segments.map(s => [s.id, s])), [segments])
  const metric = unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  // Demand on one segment up to the chosen quarter: the cumulative series, added up over the bands
  // that are switched on. 'won' is skipped on purpose, because won deals must not change capacity
  // or headroom (BR-14).
  const valueAt = (g: DemandGroup) => view.bands.reduce((s, b) => s + (b === 'won' ? 0 : g.series.cumulative[metric][b][qi] ?? 0), 0)
  // Keep only segments that carry demand at this quarter and that we have geometry for.
  const rows = view.groups.map(g => ({ g, v: valueAt(g), seg: segById[g.key] })).filter(r => r.v > 1e-9 && r.seg)
  // The biggest value sets the scale for line thickness. The 1e-9 floor stops a divide by zero when
  // nothing carries demand.
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  // Target Sites with a position. They are places we are not present in, so their demand is the
  // unmet kind (BR-10: they never take part in routing, here they are just drawn).
  const siteRows = (sites?.groups ?? []).filter(g => g.target_site && g.lat != null)
    .map(g => ({ g, v: view.bands.reduce((s, b) => s + (b === 'won' ? 0 : g.series.cumulative[metric][b][qi] ?? 0), 0) })).filter(r => r.v > 1e-9)
  const siteMax = Math.max(...siteRows.map(r => r.v), 1e-9)
  const fmt = (v: number) => (unit === 'fp' ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v))

  // The largest headroom or shortfall on screen. Serviceability thickness is scaled against it.
  const maxHead = Math.max(...rows.map(r => Math.abs(headroomGbps(r.g, r.v, unit === 'fp', qi) ?? 0)), 1e-9)
  // The one place that decides how a line looks: demand mode (thickness and colour by amount) or
  // serviceability mode (colour by verdict against Free).
  const lookOf = (g: DemandGroup, v: number) => (mode === 'demand' ? demandLook(t, v, max, fmt) : serviceLook(t, g, v, { fp: unit === 'fp', as: serviceAs, maxHead, qi }))
  // A few notes on the drawing below:
  // The tile layer is keyed by its URL so the base map reloads when the theme changes.
  // Lines are drawn smallest first, so the thickest ones sit on top of the thin ones. A Prospective
  // Cable (ownership 'target') is dotted, because we hold no rights on it.
  // Target Site circles use the square root of demand for their radius, so it is the circle's area
  // that grows with demand.

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div role="group" aria-label="What the map shows" style={{ display: 'flex', border: `1px solid ${t.border}`, borderRadius: 16, overflow: 'hidden' }}>
          {([['demand', 'Demand'], ['serviceability', 'Serviceability']] as [MapMode, string][]).map(([m, label]) => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
              style={{ padding: '4px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: 'none', background: mode === m ? t.blue + '30' : 'transparent', color: mode === m ? t.blue : t.textMuted }}>{label}</button>
          ))}
        </div>
        {mode === 'serviceability' && (
          <select aria-label="Show serviceability as" value={serviceAs} onChange={e => setServiceAs(e.target.value as ServiceAs)} style={{ fontSize: 12 }}>
            <option value="abs">Headroom</option><option value="pct">% of Free used</option>
          </select>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: t.text, flex: '1 1 260px' }}>
          Cumulative demand to <b style={{ minWidth: 60 }}>{shortQuarter(view.quarters[qi])}</b>
          <input type="range" min={0} max={view.quarters.length - 1} value={qi} onChange={e => setQi(Number(e.target.value))} aria-label="Quarter" style={{ flex: 1 }} />
        </label>
        <Legend t={t} items={[...legendOf(t, mode), { key: 'e', label: 'Target Site demand', color: t.green }]} />
      </div>
      <div style={{ height: 460, borderRadius: 8, overflow: 'hidden', border: `1px solid ${t.border}` }}>
        <MapContainer center={[10, 130]} zoom={3} minZoom={2} style={{ height: '100%', width: '100%', background: t.bgDeep }} worldCopyJump>
          <TileLayer key={t.mapTileUrl} url={t.mapTileUrl} attribution={t.mapAttribution} />
          {rows.sort((a, b) => a.v - b.v).map(({ g, v, seg }) => {
            // If either end node is missing from the list we can't place the line, so we skip it.
            const a = nodesById[seg.start_node_id], b = nodesById[seg.end_node_id]
            if (!a || !b) return null
            const c = lookOf(g, v)
            return (
              <Polyline key={g.key} positions={segmentPath(seg, a, b)}
                pathOptions={{ color: c.color, weight: c.weight, opacity: 0.85, dashArray: g.ownership === 'target' ? '2 6' : undefined }}>
                <Tooltip sticky>
                  <b>{g.label}</b><br />{c.detail}
                </Tooltip>
              </Polyline>
            )
          })}
          {siteRows.map(({ g, v }) => (
            <CircleMarker key={g.key} center={[g.lat!, g.lng!]} radius={6 + 14 * Math.sqrt(v / siteMax)}
              pathOptions={{ color: t.green, fillColor: t.green, fillOpacity: 0.35, weight: 2 }}>
              <Tooltip><b>{g.label}</b><br />{fmt(v)} unmet · {g.deals} deal{g.deals === 1 ? '' : 's'}</Tooltip>
            </CircleMarker>
          ))}
        </MapContainer>
      </div>
      <div style={{ fontSize: 11, color: t.textFaint }}>
        <b>{MODE_TITLE[mode]}.</b> {MODE_NOTE[mode]}{' '}
        {rows.length} segments carry demand by {shortQuarter(view.quarters[qi])}. Lines follow each segment's ocean waypoints where they exist, otherwise run straight between nodes — a planning view.
      </div>
    </div>
  )
}
