/**
 * The map's Segment use mode, as pure drawing data (business-rules BR-93, BR-94).
 *
 * One segment is the focus. "Consumed by" draws the end-to-end city pairs of the circuits that use it, as lines between the two places,
 * coloured end to end / one end / through. "Used with" draws the other segments the same circuits use, as the segments themselves, coloured by
 * how they relate (in series, protect pair, same routes) and as thick as the demand they share — those that share half or more of either
 * one's demand are ringed: plan them together.
 */
import type { CableNode, CableSegment, SegmentAffinity, SegmentUse, SegmentUseClass } from '../../types'
import type { useTheme } from '../../theme'
import { geoLines } from '../../mapGeometry'
import type { DemandLine } from '../DemandMapLayer'
import { fmtGbps, fmtFp } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Place = { lat: number; lng: number }

export const CLASS_TEXT: Record<SegmentUseClass, string> = { end_to_end: 'end to end', one_end: 'one end (onward)', through: 'through (transit)' }
const pct = (v: number) => (v > 0 && v < 0.01 ? '<1%' : `${Math.round(v * 100)}%`)

export function writer(fp: boolean): (v: number) => string {
  return fp ? fmtFp : fmtGbps
}

function classColor(t: T, c: SegmentUseClass): string {
  return { end_to_end: t.green, one_end: t.blue, through: t.textFaint }[c]
}

/** A segment's own line on the map, or null when its nodes are not known. */
export function segmentPaths(seg: CableSegment | undefined, nodesById: Record<string, CableNode>): [number, number][][] | null {
  const a = seg && nodesById[seg.start_node_id]
  const b = seg && nodesById[seg.end_node_id]
  return seg && a && b ? geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints) : null
}

/** Every other segment, faded: the map to click on. */
export function fadeBackground(t: T, lines: DemandLine[]): DemandLine[] {
  return lines.map(l => ({ ...l, color: t.textFaint, weight: Math.max(2, l.weight * 0.3), opacity: 0.35, label: l.label, detail: 'Click to see how this segment is consumed' }))
}

/** The focus segment: a bold line with a halo, on top of everything. */
export function focusLines(t: T, key: string, label: string, seg: CableSegment | undefined, nodesById: Record<string, CableNode>): DemandLine[] {
  const paths = segmentPaths(seg, nodesById)
  if (!paths) return []
  return [
    { id: `focus-halo:${key}`, paths, weight: 20, color: '#ffffff', opacity: 0.75, under: true, label, detail: 'the segment being looked at' },
    { id: `focus:${key}`, paths, weight: 13, color: t.orange, opacity: 1, label, detail: 'the segment being looked at' },
  ]
}

/** "Consumed by": the end-to-end city pairs that use the segment, between their two places. */
export function consumedByLines(t: T, use: SegmentUse, places: Map<string, Place>, fp: boolean): DemandLine[] {
  const fmt = writer(fp)
  const rows = use.levels.city_pair.map(r => {
    const [a, b] = r.key.split('|')
    return { r, a: places.get(a), b: places.get(b), same: a === b }
  }).filter(x => x.a && x.b && !x.same && x.r.value > 0)
  const max = Math.max(...rows.map(x => x.r.value), 1e-9)
  return rows.map(({ r, a, b }) => ({
    id: `by:${r.key}`, paths: geoLines(a!.lat, a!.lng, b!.lat, b!.lng), weight: 3 + 20 * Math.sqrt(r.value / max), color: classColor(t, r.class), opacity: 0.8,
    label: r.label, detail: `${CLASS_TEXT[r.class]} · ${fmt(r.value)} (${pct(r.share)} of this segment) · ${r.deals} deal${r.deals === 1 ? '' : 's'}`,
  }))
}

/** "Used with": the segments consumed together with the focus, as themselves, ringed when they have to be planned together. */
export function usedWithLines(t: T, aff: SegmentAffinity, focus: string, segById: Record<string, CableSegment>, nodesById: Record<string, CableNode>, fp: boolean): DemandLine[] {
  const fmt = writer(fp)
  const color = { 'in series': t.blue, 'protect pair': t.pink, 'same routes': t.yellow }
  const max = Math.max(...aff.pairs.map(p => p.shared), 1e-9)
  const out: DemandLine[] = []
  for (const p of aff.pairs) {
    const [self, other, shareSelf, shareOther] = p.a.id === focus ? [p.a, p.b, p.share_a, p.share_b] : [p.b, p.a, p.share_b, p.share_a]
    const paths = segmentPaths(segById[other.id], nodesById)
    if (!paths) continue
    const weight = 4 + 16 * Math.sqrt(p.shared / max)
    const why = p.why.map(w => w.label).join(' · ')
    const tail = why ? ` · ${why}` : ''
    const detail = `${p.relation} · shares ${fmt(p.shared)} · ${pct(shareSelf)} of ${self.name}’s demand, ${pct(shareOther)} of this one’s${tail}`
    if (Math.max(shareSelf, shareOther) >= 0.5) out.push({ id: `ring:${other.id}`, paths, weight: weight + 8, color: '#ffffff', opacity: 0.7, under: true, label: other.name, detail })
    out.push({ id: `with:${other.id}`, paths, weight, color: color[p.relation], opacity: 0.9, label: other.name, detail })
  }
  return out
}
