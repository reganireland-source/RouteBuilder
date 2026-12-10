/**
 * utils/segmentSearch.ts — the index and ranking behind the Segment use picker.
 *
 * A segment-only search: every result is a segment, shown with its details (system, the two places it joins, wet or terrestrial and
 * the demand on it). What you can TYPE is much wider than what is shown — the system's name or id, and the id, name, city, market,
 * country and owner of both end nodes are matched invisibly — so "SG1", "Perth", "Indigo" and "Greater Tokyo" all find the segments
 * that touch them without those words having to be in the segment's name.
 *
 * Ranking, strongest first (same spirit as utils/assetSearch.ts):
 *   1 exact segment id · 2 exact name · 3 id prefix · 4 name prefix · 5 word-start in the name · 6 inside the name
 *   7 in what is shown (system, places) · 8 in the hidden text (nodes, cities, countries…) · 9 every word found somewhere
 * Ties go to the segment with MORE demand on it, then alphabetically — so a broad word like "Singapore" lists the busiest first.
 * With nothing typed the list is the busiest segments.
 *
 * Pure functions, no React — the picker above it is only presentation.
 *
 * Where it sits: components/forecast/SegmentPicker.tsx builds the options once (memoised) with buildSegmentOptions and calls
 * searchSegments on each keystroke. SegmentUsePanel.tsx turns the demand view into rows with segmentRows. The demand is
 * SegmentWise (the sw_ metrics): what each segment carries, summed over every circuit that uses it.
 * Segment ids can be the opaque ones a viewer without InfraDev NDA gets for an NDA cable, which is why a segment can show up
 * from the demand rows alone (see buildSegmentOptions).
 */
import type { CableNode, CableSegment, CableSystem, DemandGroup, DemandMetric, SegmentType } from '../types'

export interface SegmentOption {
  id: string
  label: string
  /** Shown under the name: system · place ↔ place · wet|terrestrial. */
  detail: string
  kind: SegmentType | null
  /** Demand carried in the current window, in the picker's unit (0 when none). */
  demand: number
  /** Hidden, lower-cased: everything else this segment can be found by. */
  hidden: string
}

export interface DemandRow { key: string; label: string; demand: number }

// Same word separators as assetSearch.ts, so "word-start" means the same thing in both boxes.
const WORD_SPLIT = /[\s\-–—/(),.]+/
const MID_DOT = ' · '
const BOTH_WAYS = ' ↔ '

// How an end of a segment is named in the detail line: its market first (a named city group like
// Greater Tokyo), then its city, then the node name, then the bare code if the node is not known.
const place = (n: CableNode | undefined, fallback: string) => n?.market || n?.city || n?.name || fallback

// All the ways a node can be found, joined into one string. This goes into the hidden search text.
function nodeText(n: CableNode | undefined, countries: Record<string, string>): string {
  return n ? [n.id, n.name, n.city, n.market, n.country, countries[n.country], n.owner, n.trading_name].filter(Boolean).join(' ') : ''
}

// Builds one picker row. `row` is this segment's line from the demand view, if it has demand.
// The label is the demand row's label first, then the segment name, then its id.
function optionFor(seg: CableSegment, nodeBy: Map<string, CableNode>, systemBy: Map<string, CableSystem>, row: DemandRow | undefined, countries: Record<string, string>): SegmentOption {
  const a = nodeBy.get(seg.start_node_id)
  const b = nodeBy.get(seg.end_node_id)
  const system = systemBy.get(seg.system_id)
  const systemName = system?.name || seg.system_id
  const label = row?.label || seg.name || seg.id
  const ends = `${place(a, seg.start_node_id)}${BOTH_WAYS}${place(b, seg.end_node_id)}`
  return {
    id: seg.id,
    label,
    detail: [systemName, ends, seg.type].join(MID_DOT),
    kind: seg.type,
    demand: row?.demand ?? 0,
    hidden: [seg.id, seg.name, seg.system_id, system?.name, nodeText(a, countries), nodeText(b, countries)].filter(Boolean).join(' ').toLowerCase(),
  }
}

/**
 * Every segment we can describe, with its demand. Segments the viewer cannot see in the network lists (redacted ids) still appear
 * from the demand rows alone, so the picker never loses a segment that carries demand.
 */
export function buildSegmentOptions(segments: CableSegment[], nodes: CableNode[], systems: CableSystem[], rows: DemandRow[], countries: Record<string, string> = {}): SegmentOption[] {
  const nodeBy = new Map(nodes.map(n => [n.id, n]))
  const systemBy = new Map(systems.map(s => [s.id, s]))
  const rowBy = new Map(rows.map(r => [r.key, r]))
  const out = segments.map(seg => optionFor(seg, nodeBy, systemBy, rowBy.get(seg.id), countries))
  const known = new Set(segments.map(s => s.id))
  for (const r of rows) {
    if (!known.has(r.key)) out.push({ id: r.key, label: r.label, detail: '', kind: null, demand: r.demand, hidden: `${r.key} ${r.label}`.toLowerCase() })
  }
  return out
}

// Scores one option. Tiers 1 to 6 look at the segment's own id and name, tier 7 at the visible
// detail line, tier 8 at the hidden text, and tier 9 needs every word of a multi-word query to be
// somewhere in all of that. Lower is better. A single word that matches nothing returns null.
function scoreOne(o: SegmentOption, q: string, tokens: string[]): number | null {
  const id = o.id.toLowerCase()
  const label = o.label.toLowerCase()
  if (id === q) return 1
  if (label === q) return 2
  if (id.startsWith(q)) return 3
  if (label.startsWith(q)) return 4
  if (label.split(WORD_SPLIT).some(w => w.startsWith(q))) return 5
  if (label.includes(q)) return 6
  if (o.detail.toLowerCase().includes(q)) return 7
  if (o.hidden.includes(q)) return 8
  if (tokens.length < 2) return null
  const all = `${label} ${o.detail.toLowerCase()} ${o.hidden}`
  return tokens.every(tok => all.includes(tok)) ? 9 : null
}

// Best score first. At the same score the segment with more demand comes first, then by name.
const byBest = (a: { score: number; o: SegmentOption }, b: { score: number; o: SegmentOption }) =>
  a.score - b.score || b.o.demand - a.o.demand || a.o.label.localeCompare(b.o.label)

/** Rank the options against what was typed; with nothing typed, the segments carrying the most demand. */
export function searchSegments(options: SegmentOption[], query: string, limit = 12): SegmentOption[] {
  const q = query.trim().toLowerCase()
  // Nothing typed yet: list the segments that carry the most demand, and leave out ones with none.
  if (!q) return [...options].filter(o => o.demand > 0).sort((a, b) => b.demand - a.demand || a.label.localeCompare(b.label)).slice(0, limit)
  const tokens = q.split(/\s+/).filter(Boolean)
  const hits: { score: number; o: SegmentOption }[] = []
  for (const o of options) {
    const score = scoreOne(o, q, tokens)
    if (score !== null) hits.push({ score, o })
  }
  return hits.sort(byBest).slice(0, limit).map(h => h.o)
}

// Which SegmentWise metric to read for each unit the screen can be in. "separate" shows lit Gbps and
// fibre pairs side by side, and here it uses the lit Gbps figure. "fp" is fibre pairs and "gbps"
// is Gbps (both converted, hence eq). An unknown unit falls back to equivalent Gbps.
const SW_METRIC: Record<string, DemandMetric> = { fp: 'sw_eq_fp', separate: 'sw_gbps', gbps: 'sw_eq_gbps' }

/** A segment-grouped demand view as picker rows: each segment's SegmentWise total in the unit being shown. */
export function segmentRows(groups: DemandGroup[], unit: string): DemandRow[] {
  const metric = SW_METRIC[unit] ?? 'sw_eq_gbps'
  return groups.map(g => ({ key: g.key, label: g.label, demand: g.total[metric] ?? 0 }))
}
