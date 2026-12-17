/**
 * The two things the demand map can show — kept apart because they measure different things.
 *
 *   Demand          how much is wanted on each segment (SegmentWise, cumulative to the chosen quarter). Thickness = the amount;
 *                   one colour, no judgement about the network.
 *   Serviceability  whether the network can carry it: supply less demand, i.e. the segment's Free capacity less that demand
 *                   (headroom). Colour = the verdict (spare / tight / short / unknown); thickness = how much headroom or shortfall
 *                   (or, shown as a percentage, how much of Free is used).
 *
 * Pure functions: the core map layer and the Analytics map both draw from them, so the two always agree.
 */
// Where it sits: DemandMap (Analytics), and on the Map page MapPage, DemandMapControls and
// useDemandMapLayer all draw from this file. See BR-90 for the rules behind the two modes.
import type { DemandGroup } from '../../types'
import type { useTheme } from '../../theme'
import { fmtFp, fmtGbps } from './forecastUi'

type T = ReturnType<typeof useTheme>

export type MapMode = 'demand' | 'serviceability' | 'segmentuse' | 'networkvalue'
/** Network value mode (BR-101): which case is drawn, what the segments show, and whether the country-pair gap arcs are drawn. */
export interface NvMapOptions { which: 'perfect' | 'demand'; show: 'fill' | 'stranded' | 'value'; arcs: boolean }
export const NV_DEFAULTS: NvMapOptions = { which: 'demand', show: 'fill', arcs: true }
/** Segment use on the map: the circuits' end-to-end pairs that CONSUME the focus segment, or the other segments consumed WITH it (affinity). */
export type SegView = 'by' | 'with'
/** Serviceability as headroom in capacity (default) or as the percentage of Free capacity in use. */
export type ServiceAs = 'abs' | 'pct'

/** What one demand line stands for: a real segment (the default), or all the demand between two cities or two countries drawn as one
 *  aggregate line between them (RouteWise: a fictitious line, not a physical route). */
export type MapGrain = 'segment' | 'city_pair' | 'country_pair' | 'subregion_pair'
/** The TeleGeography market drawn under our demand on the sub-region map: its used capacity, or the growth it added that year. */
export type MarketOverlay = 'off' | 'used' | 'growth'
export const GRAIN_LABEL: Record<MapGrain, string> = { segment: 'Segments', city_pair: 'City pairs', country_pair: 'Country pairs', subregion_pair: 'Sub-region pairs' }
export const GRAIN_NOTE: Record<MapGrain, string> = {
  segment: '',
  city_pair: 'One thick line per city pair: the RouteWise capacity of every circuit between the two cities, drawn straight between them — an aggregate, not a physical route.',
  subregion_pair: 'One thick line per pair of TeleGeography sub-regions (East Asia, Oceania, U.S. & Canada …): the RouteWise capacity of every circuit between them, drawn between their centres — an aggregate, not a physical route. A circuit inside one sub-region is a circle at its centre.',
  country_pair: 'One thick line per country pair: the RouteWise capacity of every circuit between the two countries, drawn between their centres — an aggregate, not a physical route.',
}

export interface LineLook { color: string; weight: number; detail: string }

// Serviceability limits (BR-90): spare is under half of Free in use, tight is over half, short is
// demand over Free.
const TIGHT_FROM = 0.5     // above half of Free in use: tight
const SHORT_FROM = 1       // above Free: short

/** Demand in Gbps, to set against Free capacity (fibre pairs go through the cable's design capacity; none = cannot compare). */
// Fibre pairs have to be turned into Gbps to be set against Free. `design_t` is the design capacity
// of one fibre pair in Tbps, so pairs x design_t x 1000 is Gbps. With no design capacity we can't
// compare, so null.
function demandGbps(g: DemandGroup, v: number, fp: boolean): number | null {
  if (!fp) return v
  return g.design_t ? v * g.design_t * 1000 : null
}

/** Gbps written in the chosen unit (as fibre pairs when the cable has a design capacity per pair). */
// Writes a Gbps figure back in the unit the viewer picked: fibre pairs where we can convert,
// otherwise Gbps.
function writer(g: DemandGroup, fp: boolean): (gbps: number) => string {
  if (fp && g.design_t) return (x: number) => fmtFp(x / (g.design_t! * 1000))
  return fmtGbps
}

/** Demand colours, small to large: light blue → blue → indigo → violet → purple. None of them is a serviceability colour (green / yellow / red). */
const DEMAND_RAMP = ['#9bd8ff', '#3b8dff', '#5b5cf0', '#8a3fd6', '#b01fb0']

// Blends two #rrggbb colours. `k` is 0 for all of the first and 1 for all of the second.
function lerpHex(a: string, b: string, k: number): string {
  const n = (h: string, i: number) => parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16)
  const c = (i: number) => Math.round(n(a, i) + (n(b, i) - n(a, i)) * k).toString(16).padStart(2, '0')
  return `#${c(0)}${c(1)}${c(2)}`
}

/** The colour of a share (0–1) of the largest demand, stretched (square root) so the many smaller segments still show a difference. */
export function demandColor(share: number): string {
  const x = Math.sqrt(Math.max(0, Math.min(1, share))) * (DEMAND_RAMP.length - 1)
  const i = Math.min(DEMAND_RAMP.length - 2, Math.floor(x))
  return lerpHex(DEMAND_RAMP[i], DEMAND_RAMP[i + 1], x - i)
}

export const DEMAND_GRADIENT = `linear-gradient(90deg, ${DEMAND_RAMP.join(', ')})`

/** Demand: the biggest segment is about ten times as thick as the smallest, and the colour climbs the ramp with it. */
// The thickness is `floor + span * share^0.6`. The power flattens the curve a little.
export function demandLook(_t: T, v: number, max: number, fmt: (v: number) => string, grain: MapGrain = 'segment'): LineLook {
  const share = v / max
  const [floor, span] = grain === 'segment' ? [2, 22] : [4, 28]      // an aggregate line is bolder: it stands for many circuits
  return { color: demandColor(share), weight: floor + span * Math.pow(share, 0.6), detail: `${fmt(v)} demand` }
}

/** Free capacity on a segment at a quarter, in Gbps: today's Free plus the sellable part of every scheduled build due by the end of that quarter
 *  (Future Build Capacity). Without a quarter, or when the segment has no builds, it is today's Free. Null with no capacity record and no build. */
export function freeAt(g: DemandGroup, qi?: number): number | null {
  const later = qi != null ? g.free_gbps_by_quarter?.[qi] : undefined
  return later ?? g.free_gbps ?? null
}

/** The headroom of a segment in Gbps, or null when it cannot be worked out (no capacity record, a Prospective Cable, no design capacity). */
export function headroomGbps(g: DemandGroup, v: number, fp: boolean, qi?: number): number | null {
  const free = freeAt(g, qi)
  if (g.ownership === 'target' || free == null) return null
  const d = demandGbps(g, v, fp)
  return d === null ? null : free - d
}

/** Thickness of a serviceability line: how much headroom or shortfall (capacity view), or how full the segment is (percentage view). */
// In percentage view the line gets thicker the fuller the segment is, up to 200% used. In headroom
// view it follows how big the spare (or the shortfall) is, against the biggest one on screen.
function serviceWeight(as: ServiceAs, used: number, spare: number, maxHead: number): number {
  if (as === 'pct') return 3 + (11 * Math.min(used, 2)) / 2
  return 3 + 11 * Math.sqrt(Math.min(Math.abs(spare) / (maxHead || 1), 1))
}

// Used is infinite when Free is zero, so we print an infinity sign rather than a number.
const percent = (used: number): string => (Number.isFinite(used) ? `${Math.round(used * 100)}%` : '∞%')

function verdictOf(spare: number, write: (gbps: number) => string): string {
  return spare >= 0 ? `${write(spare)} spare` : `short by ${write(-spare)}`
}

// Steps: 1) no capacity record or a Prospective Cable: grey. 2) fibre pairs but no design capacity:
// grey, nothing to compare. 3) otherwise work out spare = Free minus demand, and how much of Free
// is used, and pick the colour from that.
export function serviceLook(t: T, g: DemandGroup, v: number, o: { fp: boolean; as: ServiceAs; maxHead: number; qi?: number }): LineLook {
  const free = freeAt(g, o.qi)
  if (g.ownership === 'target' || free == null) return { color: t.textFaint, weight: 3, detail: 'no capacity record, or a Prospective Cable' }
  const d = demandGbps(g, v, o.fp)
  if (d === null) return { color: t.textFaint, weight: 3, detail: 'no design capacity per fibre pair, so it cannot be compared with Free' }
  const write = writer(g, o.fp)
  const spare = free - d
  const used = free > 0 ? d / free : Number.POSITIVE_INFINITY
  let color = t.green
  if (used > SHORT_FROM) color = t.red
  else if (used > TIGHT_FROM) color = t.yellow
  const weight = serviceWeight(o.as, used, spare, o.maxHead)
  const head = o.as === 'pct' ? `${percent(used)} of Free used` : verdictOf(spare, write)
  // When a scheduled build is part of the capacity at this quarter, say so: Free now, and what the builds add by then.
  const now = g.free_gbps ?? 0
  const against = free - now > 1e-6 ? `${write(free)} by then (Free ${write(now)} now + ${write(free - now)} from scheduled builds)` : `Free ${write(free)}`
  return { color, weight, detail: `${head} · ${write(d)} demand against ${against}` }
}

/** The legend of each mode: what the colours and thickness mean. */
export function legendOf(t: T, mode: MapMode, view: SegView = 'by', nvShow: NvMapOptions['show'] = 'fill'): { key: string; label: string; color: string }[] {
  if (mode === 'networkvalue') {
    const arcs = { key: 'a', label: 'country pair with a gap to drive', color: t.pink }
    if (nvShow === 'stranded') return [{ key: 's', label: 'stranded capacity (left idle)', color: t.orange }, { key: 'n', label: 'fully used or no capacity left over', color: t.textFaint }, arcs]
    if (nvShow === 'value') return [{ key: 'l', label: 'low shadow value', color: demandColor(0.05) }, { key: 'h', label: 'high: one more Gbps earns most here', color: demandColor(1) }, arcs]
    return [{ key: 'f', label: 'full', color: t.green }, { key: 'p', label: 'well used', color: t.blue }, { key: 'i', label: 'mostly idle', color: t.orange }, arcs]
  }
  if (mode === 'segmentuse') {
    if (view === 'by') {
      return [
        { key: 'f', label: 'the segment', color: t.orange }, { key: 'e', label: 'end to end (demand for it)', color: t.green },
        { key: 'o', label: 'one end (onward)', color: t.blue }, { key: 't', label: 'through (transit)', color: t.textFaint },
      ]
    }
    return [
      { key: 'f', label: 'the segment', color: t.orange }, { key: 's', label: 'in series', color: t.blue },
      { key: 'p', label: 'protect pair', color: t.pink }, { key: 'r', label: 'same routes', color: t.yellow },
    ]
  }
  if (mode === 'demand') return [{ key: 'd', label: 'demand: small → large (thicker and further along the colour = more)', color: DEMAND_GRADIENT }]
  return [
    { key: 'g', label: 'spare (under half of Free used)', color: t.green },
    { key: 'y', label: 'tight (over half of Free)', color: t.yellow },
    { key: 'r', label: 'short (demand over Free)', color: t.red },
    { key: 'n', label: 'unknown / Prospective Cable', color: t.textFaint },
  ]
}

export const MODE_TITLE: Record<MapMode, string> = { demand: 'Demand on the map', serviceability: 'Serviceability on the map', segmentuse: 'Segment use on the map', networkvalue: 'Network value on the map' }
export const MODE_NOTE: Record<MapMode, string> = {
  networkvalue: 'The best way to consume the capacity we hold. Segments show how full each is under the chosen allocation (Perfectly optimal, or the Demand profile), where capacity is stranded, or its shadow value (what one more Gbps there would earn). Pink arcs join the country pairs with the biggest gap between the two, where to drive more demand. The slider sets the quarter: capacity is Free now plus builds by then.',
  demand: 'How much is wanted: line thickness is SegmentWise demand — the capacity on each segment (what we build and plan), not the end-to-end circuit (RouteWise). Colour carries no judgement.',
  serviceability: 'Can the network carry it: supply less demand. Colour is the verdict against each segment’s Free capacity; thickness is how much headroom (or shortfall) it has. Segments with no demand are not drawn.',
  segmentuse: 'Click a segment. “Consumed by” draws the end-to-end pairs of the circuits that use it, coloured end to end / one end / through. “Used with” draws the other segments the same circuits use, by how much demand they share — thick and ringed ones are planned together.',
}

/** The US West Coast market a place gets from where it is when none is set — the same rule as the backend (forecast/markets.py geo_market). */
// The latitude 42 split is the California-Oregon line (BR-91). Outside the box of the US Pacific
// coast we return null and the caller falls back to the node's own market or city.
export function geoMarket(country: string | undefined, lat: number | null | undefined, lng: number | null | undefined): string | null {
  if (country !== 'US' || lat == null || lng == null) return null
  if (lng < -125 || lng > -117 || lat < 32.3 || lat > 49.1) return null
  return lat >= 42 ? 'US West Coast North' : 'US West Coast South'
}
