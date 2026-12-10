/**
 * Pure layout for the Demand Pyramid: where every block sits (as a share of the full width), which blocks a click fades, and the
 * zoom window. No React, so the rules can be read in one place.
 */
// Where it sits: PyramidPanel draws what this file works out. The server sends the blocks for each
// tier (BR-89), this file decides where each one sits.
// Idea: every position is a share of the full width (0 to 1), and a tier's blocks are laid inside
// the span of the block they break down. That is what keeps the picture to scale: a city pair sits
// directly under its country pair.
import type { PyramidBlock } from '../../types'

export interface Laid {
  key: string
  label: string
  value: number
  kind?: string
  /** The block this one breaks down (a city pair's country pair); null at the top. */
  parent: string | null
  selectable: boolean
  /** Position and size as shares of the whole width (0–1). */
  left: number
  width: number
  /** 1 = full strength; lower = faded because a click picked something else. */
  strength: number
}

export interface Pick { sub: string | null; country: string | null; city: string | null }
/** 0 = the whole pyramid; 1 = zoomed to the chosen sub-region pair; 2 = to the chosen country pair; 3 = to the chosen city pair. */
export type Zoom = 0 | 1 | 2 | 3

// Total of a list of blocks.
export const sumOf = (rows: PyramidBlock[]) => rows.reduce((s, r) => s + r.value, 0)

interface Plain { key: string; label: string; value: number; kind?: string; parent: string | null; selectable: boolean }

/** The largest few blocks, the rest folded into one "Other" block (kept in proportion, last). */
// Only the largest `limit` blocks get their own box. The rest are folded into one "Other" block at
// the end, which can't be clicked.
function topPlain(rows: PyramidBlock[], limit: number): Plain[] {
  const head: Plain[] = rows.slice(0, limit).map(r => ({ key: r.key, label: r.label, value: r.value, kind: r.kind, parent: r.parent, selectable: true }))
  const rest = rows.slice(limit)
  if (rest.length === 0) return head
  const parent = rest[0].parent
  return [...head, { key: `~other:${parent ?? ''}`, label: `Other (${rest.length})`, value: sumOf(rest), parent, selectable: false }]
}

/** Blocks laid side by side inside the span [start, start + span], each as wide as its share of `denom`. */
// Place blocks side by side inside [start, start + span]. `denom` is what 100% of that span means.
// By default it is the rows' own total, but the top tier is given the grand total so a block's
// width is its true share of everything.
export function lay(rows: PyramidBlock[], limit: number, start: number, span: number, denom = sumOf(rows)): Laid[] {
  let before = 0
  return topPlain(rows, limit).map(b => {
    const left = denom > 0 ? start + (before / denom) * span : start
    before += b.value
    return { ...b, left, width: denom > 0 ? (b.value / denom) * span : 0, strength: 1 }
  })
}

/** The children of every block shown in a tier (country pairs of each sub-region pair, city pairs of each country pair), each under its parent. */
// Each child is laid inside the span of its parent, so it sits right under it. The folded "Other"
// blocks can't be selected, so they get no children.
export function layChildren(parents: Laid[], children: PyramidBlock[], limit: number): Laid[] {
  return parents.filter(c => c.selectable).flatMap(c => lay(children.filter(x => x.parent === c.key), limit, c.left, c.width))
}

/** Fade what a click did not pick: other sub-region pairs a little; everything under them, and the siblings of a picked block, a lot. */
// Strength 1 is full colour. After a click, other sub-region pairs go to 0.55, and anything not
// under the picked block goes to 0.28.
export function fade(tier: 1 | 2 | 3, blocks: Laid[], pick: Pick, subOfCountry: Map<string, string | null>): Laid[] {
  if (!pick.sub) return blocks
  return blocks.map(b => {
    let off = false
    if (tier === 1) return { ...b, strength: b.key === pick.sub ? 1 : 0.55 }
    if (tier === 2) off = b.parent !== pick.sub || (pick.country !== null && b.key !== pick.country)
    if (tier === 3) off = pick.country ? b.parent !== pick.country || (pick.city !== null && b.key !== pick.city) : subOfCountry.get(b.parent ?? '') !== pick.sub
    return { ...b, strength: off ? 0.28 : 1 }
  })
}

/** Zoom: stretch the window [start, start + span] to the full width and drop what lies outside it. */
// Zoom stretches the picked window to the full width and drops blocks outside it. `eps` forgives
// tiny rounding errors in the edges.
export function zoomed(blocks: Laid[], start: number, span: number): Laid[] {
  if (span >= 1 || span <= 0) return blocks
  const eps = 1e-6
  return blocks
    .filter(b => b.left >= start - eps && b.left + b.width <= start + span + eps)
    .map(b => ({ ...b, left: (b.left - start) / span, width: b.width / span }))
}

/** The span of the block a click picked, within `blocks` (zero when nothing is picked). */
export function spanOfKey(blocks: Laid[], key: string | null): { start: number; span: number } {
  const b = blocks.find(x => x.key === key)
  return b ? { start: b.left, span: b.width } : { start: 0, span: 0 }
}

/** Zoom only to something that is picked: each level needs the one at that level picked. */
// You can only be zoomed to a level that has something picked, otherwise we show the whole pyramid.
export function effectiveZoom(wanted: Zoom, pick: Pick): Zoom {
  if (wanted >= 3 && pick.city) return 3
  if (wanted >= 2 && pick.country) return 2
  if (wanted >= 1 && pick.sub) return 1
  return 0
}

/** The window the zoom stretches across the full width. */
export function windowOf(zoom: Zoom, tiers: { subs: Laid[]; countries: Laid[]; cities: Laid[] }, pick: Pick): { start: number; span: number } {
  if (zoom === 3) return spanOfKey(tiers.cities, pick.city)
  if (zoom === 2) return spanOfKey(tiers.countries, pick.country)
  if (zoom === 1) return spanOfKey(tiers.subs, pick.sub)
  return { start: 0, span: 1 }
}

/** What the bottom tier covers: everything, or the picked sub-region pair, country pair or city pair. */
export interface Scope { kind: 'all' | 'sub' | 'country' | 'city'; key: string | null }
export interface Tiers { subs: Laid[]; countries: Laid[]; cities: Laid[]; blocks: Laid[]; scope: Scope; blockTotal: number; zoom: Zoom }

interface Rows { subregions: PyramidBlock[]; countries: PyramidBlock[]; cities: PyramidBlock[]; blocks: PyramidBlock[]; total: number }
export interface Shape { phone: boolean; route: boolean; pick: Pick; zoomWanted: Zoom; showBackhaul: boolean }

/** The deepest block picked; nothing picked means all demand (the bottom tier is not quietly narrowed to one pair). */
export function scopeOf(pick: Pick): Scope {
  if (pick.city) return { kind: 'city', key: pick.city }
  if (pick.country) return { kind: 'country', key: pick.country }
  if (pick.sub) return { kind: 'sub', key: pick.sub }
  return { kind: 'all', key: null }
}

const countryOfBlock = (b: PyramidBlock) => (b.parent ?? '').split('>')[0]

/** The segment / backhaul blocks that belong to the scope. A block's parent is its city pair ("country pair>city pair"). */
// A segment block's parent is "country pair>city pair", so the country pair is the part before the
// first ">".
function inScope(b: PyramidBlock, scope: Scope, subOfCountry: Map<string, string | null>): boolean {
  if (scope.kind === 'city') return b.parent === scope.key
  if (scope.kind === 'country') return countryOfBlock(b) === scope.key
  if (scope.kind === 'sub') return subOfCountry.get(countryOfBlock(b)) === scope.key
  return true
}

/** The same segment (or the same country's backhaul) under several city pairs becomes one block, so a wide scope reads as one row. */
// When the scope covers many city pairs, the same segment appears once under each. We add them into
// one block so a wide scope reads as one row. The key without its first two parts is the segment
// (or the country's backhaul).
function merged(rows: PyramidBlock[], parent: string | null): PyramidBlock[] {
  const by = new Map<string, PyramidBlock>()
  for (const b of rows) {
    const id = b.key.split('>').slice(2).join('>')
    const cur = by.get(id)
    if (cur) by.set(id, { ...cur, value: cur.value + b.value, deals: cur.deals + b.deals })
    else by.set(id, { ...b, key: id, parent })
  }
  return [...by.values()].sort((x, y) => y.value - x.value)
}

/** All four tiers, laid out, faded by the pick and zoomed. `blocks` are the SegmentWise segment / backhaul blocks. */
// Does the layout in this order. 1) The top tiers, each inside its parent. 2) Work out the bottom
// tier's scope from what is picked. 3) Lay the bottom tier out. 4) Fade by the pick, then zoom.
export function tiersOf({ subregions, countries, cities, blocks, total }: Rows, { phone, route, pick, zoomWanted, showBackhaul }: Shape): Tiers {
  // Fewer blocks on a phone, so each one is wide enough to read.
  const limit = phone ? 4 : 7
  const subs = lay(subregions, limit, 0, 1, total)
  const cts = layChildren(subs, countries, phone ? 3 : 5)
  const cys = layChildren(cts, cities, phone ? 2 : 4)
  const subOfCountry = new Map(countries.map(c => [c.key, c.parent]))
  // The bottom tier covers what is picked — a city pair, a country pair, a sub-region pair — and with nothing picked, all demand.
  // Backhaul can dwarf the subsea in SegmentWise; hiding it rescales the wet segments across the whole row so they can be read
  const scope = scopeOf(pick)
  const visible = blocks.filter(b => (showBackhaul || b.kind !== 'backhaul') && inScope(b, scope, subOfCountry))
  const under = scope.kind === 'city' ? visible : merged(visible, scope.key)
  // The span of the block the bottom tier hangs under.
  const above = { all: { start: 0, span: 1 }, sub: spanOfKey(subs, scope.key), country: spanOfKey(cts, scope.key), city: spanOfKey(cys, scope.key) }[scope.kind]
  // The bottom tier is always SegmentWise, so in RouteWise it can't line up under its city pair.
  // There it takes the full width (0 to 1) and is not zoomed. In SegmentWise it sits under the
  // picked block (BR-89).
  const bottom = lay(under, limit, route ? 0 : above.start, route ? 1 : above.span)
  const zoom = effectiveZoom(zoomWanted, pick)
  const win = windowOf(zoom, { subs, countries: cts, cities: cys }, pick)
  const z = (b: Laid[]) => zoomed(b, win.start, win.span)
  return {
    subs: z(fade(1, subs, pick, subOfCountry)), countries: z(fade(2, cts, pick, subOfCountry)), cities: z(fade(3, cys, pick, subOfCountry)),
    blocks: route ? bottom : z(bottom), scope, blockTotal: sumOf(under), zoom,
  }
}
