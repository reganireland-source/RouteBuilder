/**
 * The map's Segment use mode, as pure drawing data (business-rules BR-93, BR-94).
 *
 * One segment is the focus. "Consumed by" draws the end-to-end city pairs of the circuits that use it, as lines between the two places,
 * coloured end to end / one end / through. "Used with" draws the other segments the same circuits use, as the segments themselves, coloured by
 * how they relate (in series, protect pair, same routes) and as thick as the demand they share — those that share half or more of either
 * one's demand are ringed: plan them together.
 */
// Used by: useDemandMapLayer, when the map is in Segment use mode. No React and no fetching here: the
// server has already worked out the use and the affinity (backend segment_use.py), and these functions
// only turn that into lines with a colour, a width and a hover text.
import type { CableNode, CableSegment, SegmentAffinity, SegmentUse, SegmentUseClass } from '../../types'
import type { useTheme } from '../../theme'
import { geoLines } from '../../mapGeometry'
import type { DemandLine } from '../DemandMapLayer'
import { fmtGbps, fmtFp } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Place = { lat: number; lng: number }

// How a circuit relates to the focus segment (BR-93). End to end: both its ends are the segment's ends. One end:
// one end is there and it goes on past. Through: neither end is there, it is transit.
export const CLASS_TEXT: Record<SegmentUseClass, string> = { end_to_end: 'end to end', one_end: 'one end (onward)', through: 'through (transit)' }
// A percentage for the hover text. Anything above zero but under 1% reads '<1%', not '0%'.
const pct = (v: number) => (v > 0 && v < 0.01 ? '<1%' : `${Math.round(v * 100)}%`)

// Picks how a number is written: fibre pairs or Gbps.
export function writer(fp: boolean): (v: number) => string {
  return fp ? fmtFp : fmtGbps
}

// The same three colours are used for the lines and the legend: green end to end, blue one end, grey through.
function classColor(t: T, c: SegmentUseClass): string {
  return { end_to_end: t.green, one_end: t.blue, through: t.textFaint }[c]
}

/** A segment's own line on the map, or null when its nodes are not known. */
// The line of a segment on the map: its two nodes plus any waypoints. null when a node is missing.
export function segmentPaths(seg: CableSegment | undefined, nodesById: Record<string, CableNode>): [number, number][][] | null {
  const a = seg && nodesById[seg.start_node_id]
  const b = seg && nodesById[seg.end_node_id]
  return seg && a && b ? geoLines(a.lat, a.lng, b.lat, b.lng, seg.waypoints) : null
}

/** Every other segment, faded: the map to click on. */
// In this mode every other segment is drawn almost invisible (a hairline at 8% opacity), so there is still something to click on but nothing takes
// attention from the focus. The wider hit area is left to the map, so a click still lands on a faint line.
export function fadeBackground(t: T, lines: DemandLine[]): DemandLine[] {
  return lines.map(l => ({ ...l, color: t.textFaint, weight: 1.5, opacity: 0.08, label: l.label, detail: 'Click to see how this segment is consumed' }))
}

/** The focus segment: a bold line with a halo, on top of everything. */
// The focus is two lines: a wider white one underneath (the halo) and an orange one on top, so it stands out on any background.
export function focusLines(t: T, key: string, label: string, seg: CableSegment | undefined, nodesById: Record<string, CableNode>): DemandLine[] {
  const paths = segmentPaths(seg, nodesById)
  if (!paths) return []
  return [
    { id: `focus-halo:${key}`, paths, weight: 20, color: '#ffffff', opacity: 0.75, under: true, label, detail: 'the segment being looked at' },
    { id: `focus:${key}`, paths, weight: 13, color: t.orange, opacity: 1, label, detail: 'the segment being looked at' },
  ]
}

/** "Consumed by": the end-to-end city pairs that use the segment, between their two places. */
// 'Consumed by': one straight line for each city pair whose circuits use the focus segment. A pair
// where both ends are the same city is skipped, as is one we can't place. The width follows the demand
// (the square root, so the small pairs don't disappear next to the biggest) and the colour the class.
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
// 'Used with' (segment affinity, BR-94): the other segments carried by the same circuits. A pair
// record names two segments, and either may be the focus, so we first work out which is which and
// which share belongs to whom. The width follows the demand the two share. If either side shares at
// least half of its demand with the other, a white ring is drawn underneath. That means plan the two
// together, or the capacity of one is stranded without the other.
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
