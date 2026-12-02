/**
 * SolutionsMap — a small, still picture of a deal: each solution in its own colour, each circuit option in
 * that colour with its own line pattern, and a legend at both levels. It does not pan, zoom or click — to
 * look into a circuit, "View in RouteBuilder" (on the circuit's row) opens it there.
 *
 * Routed options are drawn along the cables they use; a solution with no routed option yet shows a thin
 * end-to-end line between its end points.
 */
import { useMemo } from 'react'
import { CircleMarker, MapContainer, Polyline, TileLayer, Tooltip } from 'react-leaflet'
import { useTheme } from '../../theme'
import type { CableNode, CableSegment, CableSystem, ForecastOpportunity, ForecastSolution, ProjectCircuit, TargetSite } from '../../types'
import { geoLines, normalizeLng, normalizeLngPath } from '../../mapGeometry'
import { endpointPlace } from './useDemandMapLayer'
import { CIRCUIT_WEIGHT, LANE_PX, LineSample, patternFor, solutionColor, SolutionSwatch } from './SolutionStyle'
import { routeSystems, solutionSize } from './forecastUi'
import type { CircuitPattern } from './SolutionStyle'

interface Ctx {
  nodes: CableNode[]
  segments?: CableSegment[]
  sites: TargetSite[]
  nodesById: Record<string, CableNode>
  sitesById: Record<string, TargetSite>
  systemsById: Record<string, CableSystem>
}

interface DrawnCircuit { id: string; label: string; pattern: CircuitPattern; lane: number; paths: [number, number][][]; protect: [number, number][][] }
interface DrawnSolution {
  id: string; name: string; size: string; color: string
  a: Place | null; z: Place | null
  circuits: DrawnCircuit[]
}
type Place = { lat: number; lng: number; label: string; key: string }

type Snapshot = { segments?: { segment_id: string }[] } | null | undefined

function pathsOf(snap: Snapshot, segById: Record<string, CableSegment>, nodesById: Record<string, CableNode>): [number, number][][] {
  return (snap?.segments ?? []).flatMap(rs => {
    const seg = segById[rs.segment_id]
    const a = seg && nodesById[seg.start_node_id]
    const b = seg && nodesById[seg.end_node_id]
    return seg && a && b ? geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints) : []
  })
}

/**
 * A path moved sideways by `px` screen pixels (k = pixels per degree of longitude on this map), so options that
 * follow the same cables are drawn next to each other instead of on top of each other.
 */
function shifted(path: [number, number][], px: number, k: number): [number, number][] {
  if (px === 0 || path.length < 2) return path
  return path.map(([lat, lng], i) => {
    const [la0, ln0] = path[Math.max(0, i - 1)]
    const [la1, ln1] = path[Math.min(path.length - 1, i + 1)]
    const c = Math.max(0.2, Math.cos((lat * Math.PI) / 180))
    const dx = (ln1 - ln0) * k, dy = ((la1 - la0) * k) / c           // the direction in screen pixels
    const len = Math.hypot(dx, dy) || 1
    return [lat + ((dx / len) * px * c) / k, lng + ((-dy / len) * px) / k] as [number, number]
  })
}

function build(opp: ForecastOpportunity, ctx: Ctx, t: ReturnType<typeof useTheme>): DrawnSolution[] {
  const segById = Object.fromEntries((ctx.segments ?? []).map(s => [s.id, s]))
  return opp.solutions.map((s: ForecastSolution, i) => {
    const mine = opp.circuits.filter((c: ProjectCircuit) => c.solution_id === s.solution_id)
    return {
      id: s.solution_id, name: s.name, size: solutionSize(s), color: solutionColor(t, i),
      a: endpointPlace(s.a_end, ctx.nodes, ctx.nodesById, ctx.sitesById),
      z: endpointPlace(s.z_end, ctx.nodes, ctx.nodesById, ctx.sitesById),
      circuits: mine.map((c, j) => ({
        id: c.circuit_id,
        label: c.label || routeSystems(c.route_snapshot as never, ctx.systemsById) || c.search_label || `Option ${j + 1}`,
        pattern: patternFor(j), lane: j - (mine.length - 1) / 2,
        paths: pathsOf(c.route_snapshot as Snapshot, segById, ctx.nodesById),
        protect: pathsOf(c.protect_route_snapshot as Snapshot, segById, ctx.nodesById),
      })),
    }
  })
}

function boundsOf(sols: DrawnSolution[]): [[number, number], [number, number]] | null {
  const pts: [number, number][] = sols.flatMap(s => [
    ...[s.a, s.z].flatMap(p => (p ? [[p.lat, normalizeLng(p.lng)] as [number, number]] : [])),
    ...s.circuits.flatMap(c => [...c.paths, ...c.protect].flat()),
  ])
  if (pts.length === 0) return null
  const lats = pts.map(p => p[0]), lngs = pts.map(p => p[1])
  return [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]]
}

export function SolutionsMap({ opp, ctx }: { opp: ForecastOpportunity; ctx: Ctx }) {
  const t = useTheme()
  const sols = useMemo(() => build(opp, ctx, t), [opp, ctx, t])
  const bounds = boundsOf(sols)
  if (opp.redacted || sols.length === 0 || !bounds) return null

  // Pixels per degree of longitude on this map (it is about 800 px wide), for placing the lanes.
  const k = 800 / Math.max(0.5, bounds[1][1] - bounds[0][1])
  const lines = sols.flatMap(s => s.circuits.flatMap(c => [
    ...c.protect.map((p, n) => ({ key: `${c.id}:p${n}`, path: shifted(p, c.lane * LANE_PX, k), color: s.color, c, protect: true })),
    ...c.paths.map((p, n) => ({ key: `${c.id}:${n}`, path: shifted(p, c.lane * LANE_PX, k), color: s.color, c, protect: false })),
  ]))
  const unrouted = sols.filter(s => s.circuits.every(c => c.paths.length === 0) && s.a && s.z)
  const labelled = new Set<string>()

  return (
    <section aria-label="Map of this deal's solutions" style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
      <div style={{ height: 300, background: t.bgDeep }}>
        <MapContainer key={opp.id} bounds={bounds} boundsOptions={{ padding: [28, 28], maxZoom: 7 }} style={{ height: '100%', width: '100%', background: t.bgDeep }}
          zoomControl={false} attributionControl={false} dragging={false} scrollWheelZoom={false} doubleClickZoom={false} touchZoom={false} keyboard={false} boxZoom={false} worldCopyJump={false}>
          <TileLayer url={t.mapTileUrl} noWrap={false} />
          {t.mapLabelsUrl && <TileLayer url={t.mapLabelsUrl} noWrap={false} />}
          {unrouted.map(s => (
            <Polyline key={`az:${s.id}`} positions={normalizeLngPath([[s.a!.lat, s.a!.lng], [s.z!.lat, s.z!.lng]])} interactive={false}
              pathOptions={{ color: s.color, weight: 2.5, opacity: 0.9, dashArray: '2 6', lineCap: 'round' }} />
          ))}
          {/* Each circuit has its own lane; a thin white edge keeps neighbouring lanes apart. */}
          {lines.flatMap(l => [
            <Polyline key={l.key + ':edge'} positions={l.path} interactive={false} pathOptions={{ color: '#ffffff', weight: CIRCUIT_WEIGHT + 2, opacity: l.protect ? 0.3 : 0.75 }} />,
            <Polyline key={l.key} positions={l.path} interactive={false}
              pathOptions={{ color: l.color, weight: CIRCUIT_WEIGHT, opacity: l.protect ? 0.55 : 1, dashArray: l.c.pattern.dash, lineCap: l.c.pattern.round ? 'round' : 'butt' }} />,
          ])}
          {sols.flatMap((s, i) => [s.a, s.z].map((p, e) => {
            if (!p) return null
            const first = !labelled.has(p.key)
            labelled.add(p.key)
            return (
              <CircleMarker key={`${s.id}:${e}`} center={[p.lat, normalizeLng(p.lng)]} radius={Math.max(4, 9 - 1.8 * i)} interactive={false}
                pathOptions={{ color: '#ffffff', weight: 1.5, fillColor: s.color, fillOpacity: 1 }}>
                {first && <Tooltip permanent direction="top" offset={[0, -6]}>{p.label}</Tooltip>}
              </CircleMarker>
            )
          }))}
        </MapContainer>
      </div>
      <Legend sols={sols} />
      {/* The tile provider's credit, kept visible but out of the picture. */}
      <div style={{ padding: '0 12px 8px', fontSize: 11, color: t.textFaint }} dangerouslySetInnerHTML={{ __html: t.mapAttribution }} />
    </section>
  )
}

function Legend({ sols }: { sols: DrawnSolution[] }) {
  const t = useTheme()
  const anyProtect = sols.some(s => s.circuits.some(c => c.protect.length))
  return (
    <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 11, color: t.textFaint }}>
        Colour is the solution; the line pattern tells a solution's circuit options apart{anyProtect ? '; a lighter line is the protect path' : ''}. This map is a picture — use <b>View in RouteBuilder</b> on a circuit to explore it.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '10px 18px' }}>
        {sols.map(s => (
          <div key={s.id} style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, fontWeight: 700, color: t.text }}>
              <SolutionSwatch color={s.color} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</span>
              <span style={{ fontSize: 11, fontWeight: 500, color: t.textFaint, whiteSpace: 'nowrap' }}>{s.size}</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4, paddingLeft: 18 }}>
              {s.circuits.length === 0 && <span style={{ fontSize: 11, color: t.textFaint }}>no circuit option yet — thin dotted line is end to end</span>}
              {s.circuits.map(c => (
                <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: t.textMuted, minWidth: 0 }}>
                  <LineSample color={s.color} pattern={c.pattern} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}</span>
                  <span style={{ color: t.textFaint, whiteSpace: 'nowrap' }}>{c.pattern.name}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
