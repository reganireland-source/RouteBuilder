/**
 * Basis — RouteWise and SegmentWise demand, the two valid numbers behind every demand forecast (spec §30).
 *
 *   RouteWise    the capacity of the end-to-end circuit, counted once — what we SELL.
 *                A 100 G circuit over 2 terrestrial and 2 wet hops is 100 G RouteWise.
 *   SegmentWise  the capacity of every segment the circuit uses, summed — what we BUILD and PLAN.
 *                The same circuit is 400 G SegmentWise: 200 G wet and 200 G terrestrial.
 *
 * They are never merged or swapped silently: wherever a demand figure appears both are shown and named. These
 * pieces are shared by Analytics, the Dashboard and the map so they say it the same way.
 */
// Where it sits: Analytics, the Dashboard, CablesPanel and the pyramid all use these, so a demand
// figure is written the same way everywhere (BR-65).
// Idea: never show just one number. RouteWise is what we sell, SegmentWise is what we build, and
// they differ for the same circuit.
import type { useTheme } from '../../theme'
import type { DemandView, SegmentSplit } from '../../types'
import { fmtGbps, fmtSegTotal, fmtTotal } from './forecastUi'
import type { Totals, UnitMode } from './forecastUi'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

export type Basis = 'route' | 'segment'

export const BASIS_NAME: Record<Basis, string> = { route: 'RouteWise', segment: 'SegmentWise' }
export const BASIS_ROLE: Record<Basis, string> = { route: 'what we sell', segment: 'what we build and plan' }
export const BASIS_HINT: Record<Basis, string> = {
  route: 'The capacity of the end-to-end circuit, counted once.',
  segment: 'The capacity of every segment the circuit uses, summed (a protect path adds its own).',
}
// The worked example used in the tooltips and the footnote. The same circuit is 100 G one way and
// 400 G the other.
/** What to add to a SegmentWise explanation when part of it is assumed backhaul (BR-97): nothing when there is none. */
export function fuzzyNote(gbps: number | undefined): string {
  if (!gbps || gbps < 0.5) return ''
  return ` Includes ${fmtGbps(gbps)} of assumed backhaul: one leg in each city where a solution has no route yet, to our primary PoP there.`
}
export const BASIS_EXAMPLE = 'A 100 G circuit over 2 wet and 2 terrestrial hops is 100 G RouteWise and 400 G SegmentWise (200 G wet + 200 G terrestrial).'

/** The colour a basis is drawn in, so the two are told apart at a glance. */
export function basisColor(t: T, b: Basis): string {
  return b === 'route' ? t.blue : t.orange
}

/** "200 G wet · 200 G terrestrial" for a SegmentWise split, in the chosen unit. */
// The SegmentWise number cut into wet and terrestrial. Empty text if the server sent no split.
export function splitText(split: SegmentSplit | undefined, unit: UnitMode): string {
  if (!split) return ''
  return `${fmtSegTotal(split.wet, unit)} wet · ${fmtSegTotal(split.terrestrial, unit)} terrestrial`
}

/** One line carrying both numbers, named: "RouteWise 100 G · SegmentWise 400 G (200 G wet · 200 G terrestrial)". */
// The workhorse: both numbers on one line, each named and coloured. The wet / terrestrial bracket
// only appears when there is some SegmentWise demand to split.
export function BasisLine({ t, totals, split, unit, style }: { t: T; totals: Totals; split?: SegmentSplit; unit: UnitMode; style?: React.CSSProperties }) {
  const seg = fmtSegTotal(totals, unit)
  return (
    <span style={style}>
      <b style={{ color: basisColor(t, 'route') }}>RouteWise</b> {fmtTotal(totals, unit)}
      <span style={{ color: t.textFaint }}> · </span>
      <b style={{ color: basisColor(t, 'segment') }}>SegmentWise</b> {seg}
      {split && (totals.sw_gbps ?? 0) + (totals.sw_fp ?? 0) > 0 && <span style={{ color: t.textFaint }}> ({splitText(split, unit)})</span>}
    </span>
  )
}

/** The headline pair: the whole forecast in both bases, with the wet / terrestrial split and what is not routed yet. */
// The headline pair at the top of a view: the whole forecast in both bases.
export function BasisStrip({ t, view, unit, routeExtra }: { t: T; view: DemandView; unit: UnitMode; routeExtra?: React.ReactNode }) {
  const card = (b: Basis, value: string, sub: string, extra?: React.ReactNode) => (
    <div style={{ flex: '1 1 260px', minWidth: 0, padding: '8px 12px', borderRadius: 8, background: t.bgCard, border: `1px solid ${basisColor(t, b)}77` }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span aria-hidden style={{ width: 9, height: 9, borderRadius: 2, background: basisColor(t, b), display: 'inline-block' }} />
        <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: t.textMuted }}>{BASIS_NAME[b]}</span>
        <span style={{ fontSize: 11, color: t.textFaint }}>· {BASIS_ROLE[b]}</span>
        <Hint text={`${BASIS_HINT[b]} ${BASIS_EXAMPLE} You sell RouteWise; you build and plan SegmentWise. Both are valid and never interchangeable.${b === 'segment' ? fuzzyNote(view.overall.sw_fuzzy_gbps) : ''}`} style={{ marginLeft: 'auto' }} />
      </div>
      <div style={{ fontSize: 22, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: t.textFaint }}>{sub}</div>}
      {extra}
    </div>
  )
  const o = view.overall
  // Demand with no route yet has RouteWise but no SegmentWise (there are no segments to add up), so
  // we tell the reader the SegmentWise figure leaves it out.
  const unrouted = view.unrouted && (view.unrouted.gbps > 1e-9 || view.unrouted.fp > 1e-9) ? view.unrouted : null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {card('route', fmtTotal(o, unit), '', routeExtra)}
        {card('segment', fmtSegTotal(o, unit), splitText(view.overall_split, unit) + (unrouted ? ` · excludes ${fmtTotal(unrouted, unit)} not routed yet` : ''))}
      </div>
    </div>
  )
}
