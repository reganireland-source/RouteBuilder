// Small hand-drawn SVG charts used by the analytics screens (Dashboard, segment and city-pair views).
// We draw them ourselves instead of pulling in a chart library: there are only three shapes
// (stacked bars over quarters, a price staircase, ranked bars) and we want full control of colour,
// the table view and the tooltip. The callers pass in plain numbers and a `format` function, so these
// components never know whether a number is Gbps, fibre pairs or money.
// The idea to hold: every chart gets the same two things, a legend with values and a "Show as table"
// switch, so no one has to rely on colour alone to read it.
/**
 * Chart primitives for the Demand Forecast analytics (plain SVG, no library).
 *
 * Colour follows the validated data-viz palette (dataviz skill), checked with
 * its validator against this app's chart surfaces:
 *   • confidence bands are ORDINAL — one blue hue, three steps. Firm is the
 *     strongest step in each theme; speculative the faintest.
 *   • unmet-demand reasons are CATEGORICAL — the first four slots, fixed order.
 *   • won deals take categorical orange so they never read as a band.
 * Every colour is paired with a legend entry and a value (in the tooltip and
 * the "table" view), so identity never rests on colour alone; the light-theme
 * orange/aqua/yellow slots sit under 3:1 on the surface, which the table view
 * and visible legend values relieve.
 *
 * Marks: bars share a 2px surface gap, axes and gridlines are hairlines, one
 * y-axis only. Each chart has a hover tooltip and a data table alternative.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTheme } from '../../theme'
import type { DemandBand } from '../../types'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

// ── Colour ───────────────────────────────────────────────────────────────────

// One entry per theme. Firm / likely / speculative are the probability bands: one blue hue in three
// steps. In the light theme firm is the darkest, in the dark theme it is the lightest, because "strongest"
// has to mean "stands out most" against whichever background we are on. Won and watchlist are not bands
// but share the lookup so a chart can colour them the same way.
const BAND_RAMP = {
  light: { firm: '#0f4a96', likely: '#257de0', speculative: '#519ced', won: '#f47230', watchlist: '#9aa5b5' },
  dark: { firm: '#84b9f3', likely: '#338ced', speculative: '#1757ac', won: '#e76624', watchlist: '#667389' },
}
// Colours for the unmet-demand reasons, in the same order as REASON_ORDER below. Keep that order fixed,
// the colour is picked by position.
const REASON_SLOTS = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05'],
}
// Why a piece of demand is not on our network yet. The labels say it in plain words:
// serviceable = we can serve it, unrouted = no route found yet, no_presence = the end is a Target Site
// (a place with no PoP of ours), not_on_system = it would need a Prospective Cable.
export const REASON_ORDER = ['serviceable', 'unrouted', 'no_presence', 'not_on_system'] as const
export const REASON_LABEL: Record<string, string> = {
  serviceable: 'Serviceable', unrouted: 'No route yet', no_presence: 'No presence (Target Site)', not_on_system: 'Not on our system (Prospective Cable)',
}

export function isLight(t: T): boolean { return t.themeId === 'light' }

/** The Projection overlay (a Monte Carlo band): one violet that no band, reason or won colour uses. */
export const projectionColor = (t: T): string => (isLight(t) ? '#7a3fd1' : '#c4a5f5')

export function bandColor(t: T, band: DemandBand): string {
  return BAND_RAMP[isLight(t) ? 'light' : 'dark'][band]
}
// An unknown reason falls back to the first colour (indexOf gives -1, which Math.max lifts to 0).
export function reasonColor(t: T, reason: string): string {
  const i = Math.max(0, REASON_ORDER.indexOf(reason as typeof REASON_ORDER[number]))
  return REASON_SLOTS[isLight(t) ? 'light' : 'dark'][i]
}
export const BAND_LABEL: Record<DemandBand, string> = { firm: 'Firm', likely: 'Likely', speculative: 'Speculative', won: 'Won', watchlist: 'Watchlist' }

// ── Helpers ──────────────────────────────────────────────────────────────────

// "2027-Q3" becomes "Q3 '27" to fit under a narrow bar.
export function shortQuarter(q: string): string {
  const [y, n] = q.split('-Q')
  return `Q${n} '${y.slice(2)}`
}

// Picks a tidy top for an axis so the tick labels are round numbers (for example 0, 250, 500, 750, 1000)
// instead of 0, 213, 426... We always draw four steps. We try steps of 1, 2, 2.5, 5 and 10 times a power
// of ten and take the first one whose four steps cover the biggest value. Empty or bad data gives a
// 0 to 1 axis so the chart still draws.
/** A round axis maximum at or above `max`, with four even steps. */
export function niceMax(max: number): { top: number; ticks: number[] } {
  if (max <= 0 || Number.isNaN(max)) return { top: 1, ticks: [0, 0.25, 0.5, 0.75, 1] }
  const exp = Math.pow(10, Math.floor(Math.log10(max / 4)))      // a step is a quarter of the axis: sized from max / 4, or the top overshoots by up to 4×
  const step = [1, 2, 2.5, 5, 10].map(m => m * exp).find(s => s * 4 >= max) ?? 10 * exp
  const top = step * 4
  return { top, ticks: [0, 1, 2, 3, 4].map(i => (top / 4) * i) }
}

// The reference line can be one flat number (same every quarter) or one number per quarter. We turn
// both into one value per quarter so the drawing code only has to deal with a list.
function lineValues(line: { value: number | number[] } | null | undefined, n: number): number[] {
  if (!line) return []
  const v = line.value
  return Array.isArray(v) ? v : Array.from({ length: n }, () => v)
}

// Measures how wide the chart's box is, so the SVG can be drawn at exactly that width and redrawn when the
// window or a side panel resizes. It is a layout effect so the first real width lands before the browser
// paints, which avoids a flash at the wrong size. Before we have measured, we assume 560. The 260 floor
// stops a squeezed container from making the bars and labels collapse.
function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(560)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setW(Math.max(260, el.clientWidth))
    const ro = new ResizeObserver(() => setW(Math.max(260, el.clientWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

// One stack layer: `values` has one number per quarter, in the same order as the `quarters` list.
export interface Series { key: string; label: string; color: string; values: number[] }

/** The Projection drawn over the bars: the expected line and the shaded band from the low to the high percentile. */
export interface ProjectionOverlay { label: string; lowLabel: string; highLabel: string; low: number[]; mean: number[]; high: number[] }

// The row of colour swatches under a chart. The optional `value` is bolded after the label, which is how
// we put real numbers next to colours.
export function Legend({ t, items }: { t: T; items: { key: string; label: string; color: string; value?: string }[] }) {
  return (
    <ul style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', margin: 0, padding: 0, listStyle: 'none', fontSize: 11, color: t.textMuted }}>
      {items.map(i => (
        <li key={i.key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: i.color, display: 'inline-block' }} />
          {i.label}{i.value ? <b style={{ color: t.text, fontWeight: 700 }}> {i.value}</b> : null}
        </li>
      ))}
    </ul>
  )
}

// ── Stacked bars over quarters ───────────────────────────────────────────────

// A column chart where each column is one quarter and is stacked by series (for example by probability
// band). Extras it can draw on top:
//   - `line`: a reference line, such as a segment's free capacity, to compare demand against;
//   - `projection`: the Monte Carlo result as a shaded band (low to high percentile) with a mean line;
//   - `selected` / `onSelect`: lets the parent mark a quarter and show its top deals when it is clicked.
// The y axis is shared by everything, so it is sized from the biggest of the stack totals, the line and
// the projection's high value. Otherwise a tall projection band would run off the top.
export function StackedBars({ title, quarters, series, format, line, projection, selected, onSelect, height = 220, unitLabel, info, xLabel }: {
  title: string
  quarters: string[]
  series: Series[]
  format: (v: number) => string
  /** A reference line, e.g. a segment's Free capacity. */
  line?: { label: string; value: number | number[]; color?: string } | null
  /** The Projection overlay (expected line and low–high band), when it is switched on. */
  projection?: ProjectionOverlay | null
  selected?: number | null
  onSelect?: (index: number) => void
  height?: number
  unitLabel?: string
  /** What the chart means, behind a small ⓘ next to the title (hover it), so the explanation is not printed on the screen. */
  info?: string
  /** How an x value is written on the axis; default is a quarter ("Q3 '27"). */
  xLabel?: (x: string) => string
}) {
  const t = useTheme()
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const [asTable, setAsTable] = useState(false)
  // Step 1: the geometry. `m` is the margin around the plot area (room for axis labels on the left and
  // quarter labels below). `band` is the width given to one quarter, and each bar fills 66% of it, up to 56px.
  const m = { l: 56, r: 10, t: 22, b: 26 }
  const iw = width - m.l - m.r
  const ih = height - m.t - m.b
  const n = quarters.length
  // Step 2: the numbers. A stack total per quarter, then the axis top, then the y() function that turns a
  // value into a pixel row (SVG's y runs downwards, hence the subtraction).
  const totals = quarters.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0))
  const lineVals = lineValues(line, quarters.length)
  const { top, ticks } = niceMax(Math.max(...totals, ...lineVals, ...(projection?.high ?? []), 0))
  const pColor = projectionColor(t)
  const y = (v: number) => m.t + ih - (v / top) * ih
  const band = iw / Math.max(1, n)
  const barW = Math.min(56, band * 0.66)
  // When the columns get too narrow (under 46px) we only label every second quarter so the text does not overlap.
  const stride = band < 46 ? 2 : 1
  const surface = t.bgCard
  // Only series that have some real value get a legend entry or a table column. The 1e-9 is there to
  // ignore floating point dust like 0.0000000001 that should count as zero.
  const shown = series.filter(s => s.values.some(v => v > 1e-9))

  return (
    // Step 3: draw. The title row and the chart/table switch first, then either the table or the SVG.
    <figure ref={ref as React.RefObject<HTMLElement> as never} style={{ margin: 0, position: 'relative' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <figcaption style={{ fontSize: 12, fontWeight: 700, color: t.text, flex: 1 }}>{title}{unitLabel ? <span style={{ color: t.textFaint, fontWeight: 500 }}> · {unitLabel}</span> : null}{info ? <Hint text={info} style={{ marginLeft: 6 }} /> : null}</figcaption>
        <button type="button" onClick={() => setAsTable(!asTable)} style={{ background: 'none', border: 'none', color: t.blue, fontSize: 12, cursor: 'pointer', padding: '4px 2px', fontFamily: 'inherit' }}>
          {asTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {asTable ? (
        // The table view shows exactly the same numbers as the chart, for anyone who cannot read colours.
        <div style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 11.5, color: t.text, minWidth: 360 }}>
            <thead><tr>
              <th style={th(t)}>Quarter</th>{shown.map(s => <th key={s.key} style={{ ...th(t), textAlign: 'right' }}>{s.label}</th>)}<th style={{ ...th(t), textAlign: 'right' }}>Total</th>
              {line && <th style={{ ...th(t), textAlign: 'right' }}>{line.label}</th>}
              {projection && [projection.lowLabel, projection.label, projection.highLabel].map(h => <th key={h} style={{ ...th(t), textAlign: 'right', color: pColor }}>{h}</th>)}
            </tr></thead>
            <tbody>{quarters.map((q, i) => (
              <tr key={q}>
                <td style={td(t)}>{q}</td>{shown.map(s => <td key={s.key} style={{ ...td(t), textAlign: 'right' }}>{format(s.values[i] ?? 0)}</td>)}
                <td style={{ ...td(t), textAlign: 'right', fontWeight: 700 }}>{format(totals[i])}</td>
                {line && <td style={{ ...td(t), textAlign: 'right' }}>{format(lineVals[i])}</td>}
                {projection && [projection.low[i], projection.mean[i], projection.high[i]].map((v, k) => <td key={k} style={{ ...td(t), textAlign: 'right' }}>{format(v ?? 0)}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <svg width={width} height={height} role="img" aria-label={title + ': ' + quarters.map((q, i) => q + ' ' + format(totals[i])).join(', ')} style={{ display: 'block' }}
          onMouseLeave={() => setHover(null)}>
          {ticks.map(v => (
            // Gridlines and y axis labels. The zero line is drawn solid, the others a bit faded.
            <g key={v}>
              <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} stroke={t.border} strokeWidth={1} opacity={v === 0 ? 1 : 0.6} />
              <text x={m.l - 6} y={y(v) + 4} fontSize={11} textAnchor="end" fill={t.textFaint}>{format(v)}</text>
            </g>
          ))}
          {quarters.map((q, i) => {
            // One column per quarter. Inside it we draw, in this order: the stack layers, the total above the bar
            // (only when the column is at least 44px wide), the quarter label, a dashed outline when this quarter
            // is the selected one, and last an invisible full-height rect that catches the hover and the click.
            const cx = m.l + band * i + band / 2
            // `acc` is how much stack is already below the layer we are about to draw.
            let acc = 0
            return (
              <g key={q}>
                {series.map(s => {
                  const v = s.values[i] ?? 0
                  if (v <= 1e-9) return null
                  // Each layer is a rect from the top of what is below it to the top of this value. The stroke is
                  // the card colour, which leaves a thin gap between layers.
                  const y1 = y(acc + v), y0 = y(acc)
                  acc += v
                  return <rect key={s.key} x={cx - barW / 2} y={y1} width={barW} height={Math.max(0, y0 - y1)} fill={s.color} stroke={surface} strokeWidth={1} />
                })}
                {totals[i] > 1e-9 && band >= 44 && <text x={cx} y={y(totals[i]) - 5} fontSize={11} textAnchor="middle" fill={t.text} fontWeight={600} style={{ fontVariantNumeric: 'tabular-nums' }} pointerEvents="none">{format(totals[i])}</text>}
                {i % stride === 0 && <text x={cx} y={height - 8} fontSize={11} textAnchor="middle" fill={selected === i ? t.text : t.textFaint} fontWeight={selected === i ? 700 : 400}>{(xLabel ?? shortQuarter)(q)}</text>}
                {selected === i && <rect x={cx - barW / 2 - 2} y={m.t} width={barW + 4} height={ih} fill="none" stroke={t.text} strokeWidth={1.5} strokeDasharray="3 3" rx={2} />}
                <rect x={cx - band / 2} y={m.t} width={band} height={ih + m.b} fill="transparent" style={{ cursor: onSelect ? 'pointer' : 'default' }}
                  onMouseEnter={() => setHover(i)} onClick={() => onSelect?.(i)} />
              </g>
            )
          })}
          {projection && n > 0 && (
            // The Projection overlay. The shaded area walks along the high values left to right, then back along
            // the low ones right to left, so the polygon closes into a band. Dashed lines mark the ends of the
            // band, with a short tick at each quarter, and the mean is a solid line with a circle at every quarter.
            // The thicker line in the card colour under the mean is a halo, so the mean stays readable over bars.
            <g pointerEvents="none" aria-hidden>
              {n > 1 && <polygon fill={pColor} fillOpacity={0.16}
                points={[...quarters.map((_, i) => `${m.l + band * i + band / 2},${y(projection.high[i] ?? 0)}`), ...quarters.map((_, i) => n - 1 - i).map(i => `${m.l + band * i + band / 2},${y(projection.low[i] ?? 0)}`)].join(' ')} />}
              {[projection.high, projection.low].map((vals, k) => (
                <g key={k}>
                  {n > 1 && <polyline fill="none" stroke={pColor} strokeWidth={1.25} strokeDasharray="3 3" points={quarters.map((_, i) => `${m.l + band * i + band / 2},${y(vals[i] ?? 0)}`).join(' ')} />}
                  {quarters.map((q, i) => <line key={q} x1={m.l + band * i + band / 2 - 5} x2={m.l + band * i + band / 2 + 5} y1={y(vals[i] ?? 0)} y2={y(vals[i] ?? 0)} stroke={pColor} strokeWidth={1.5} />)}
                </g>
              ))}
              {n > 1 && <polyline fill="none" stroke={surface} strokeWidth={5} strokeLinejoin="round" points={quarters.map((_, i) => `${m.l + band * i + band / 2},${y(projection.mean[i] ?? 0)}`).join(' ')} />}
              {n > 1 && <polyline fill="none" stroke={pColor} strokeWidth={2.25} strokeLinejoin="round" points={quarters.map((_, i) => `${m.l + band * i + band / 2},${y(projection.mean[i] ?? 0)}`).join(' ')} />}
              {quarters.map((q, i) => <circle key={q} cx={m.l + band * i + band / 2} cy={y(projection.mean[i] ?? 0)} r={3.5} fill={pColor} stroke={surface} strokeWidth={1.5} />)}
            </g>
          )}
          {line && lineVals.length > 0 && (
            // The dashed reference line, labelled at its right-hand end. It is drawn as steps, one level across each quarter, so a capacity that
            // jumps when a build lands shows as a step (a flat line looks the same as before).
            <g pointerEvents="none">
              <polyline fill="none" stroke={line.color ?? t.text} strokeWidth={2} strokeDasharray="6 4"
                points={quarters.map((_, i) => `${m.l + band * i + 2},${y(lineVals[i])} ${m.l + band * (i + 1) - 2},${y(lineVals[i])}`).join(' ')} />
              <text x={width - m.r - 2} y={y(lineVals[n - 1]) - 5} fontSize={11} textAnchor="end" fill={t.text} fontWeight={700}>{line.label}</text>
            </g>
          )}
        </svg>
      )}
      {!asTable && hover != null && (
        // The hover tooltip. It sits over the hovered column but is kept inside the chart's width. The layers
        // are listed in reverse so the order matches the stack, top layer first.
        <div role="tooltip" style={{
          position: 'absolute', top: 28, left: Math.min(width - 190, Math.max(0, m.l + band * hover + band / 2 - 90)), width: 180, pointerEvents: 'none',
          background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 6, padding: '6px 8px', fontSize: 11, color: t.text, boxShadow: '0 4px 14px rgba(0,0,0,0.25)', zIndex: 2,
        }}>
          <div style={{ fontWeight: 700, marginBottom: 3 }}>{quarters[hover]}</div>
          {series.filter(s => (s.values[hover] ?? 0) > 1e-9).reverse().map(s => (
            <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
              <span style={{ flex: 1, color: t.textMuted }}>{s.label}</span><b>{format(s.values[hover])}</b>
            </div>
          ))}
          <div style={{ display: 'flex', borderTop: `1px solid ${t.border}`, marginTop: 3, paddingTop: 3 }}>
            <span style={{ flex: 1, color: t.textMuted }}>Total</span><b>{format(totals[hover])}</b>
          </div>
          {line && <div style={{ display: 'flex' }}><span style={{ flex: 1, color: t.textMuted }}>{line.label}</span><b>{format(lineVals[hover])}</b></div>}
          {projection && (
            <div style={{ borderTop: `1px solid ${t.border}`, marginTop: 3, paddingTop: 3, color: pColor }}>
              {([[projection.highLabel, projection.high], [projection.label, projection.mean], [projection.lowLabel, projection.low]] as const).map(([lab, vals]) => (
                <div key={lab} style={{ display: 'flex' }}><span style={{ flex: 1 }}>{lab}</span><b>{format(vals[hover] ?? 0)}</b></div>
              ))}
            </div>
          )}
          {onSelect && <div style={{ color: t.textFaint, marginTop: 3 }}>Click for the top deals</div>}
        </div>
      )}
      {!asTable && (shown.length >= 2 || projection) && (
        // A legend is only worth showing when there is more than one layer, or a projection to explain.
        <div style={{ marginTop: 6 }}>
          <Legend t={t} items={[...(shown.length >= 2 ? shown.map(s => ({ key: s.key, label: s.label, color: s.color })) : []),
            ...(projection ? [{ key: 'projection', label: `${projection.label} · band ${projection.lowLabel}–${projection.highLabel}`, color: pColor }] : [])]} />
        </div>
      )}
    </figure>
  )
}

// Cell styles for the table view. They are functions because the colours come from the theme.
const th = (t: T): React.CSSProperties => ({ textAlign: 'left', padding: '3px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontWeight: 700 })
const td = (t: T): React.CSSProperties => ({ padding: '3px 8px', borderBottom: `1px solid ${t.border}` })

// ── Demand by price (supply / demand curve) ──────────────────────────────────

// One deal on the price staircase. `quantity` is its weighted size, `cumulative` is the running total
// including this deal, `price` is what the customer is willing to pay (their target price).
export interface CurvePoint { price: number; quantity: number; cumulative: number; color: string; label: string; detail: string; bandLabel: string }

// What this answers: if we only have `supply` free capacity on a route, which deals do we serve first
// if we go by price? Points come from the price-curve API already ordered by price, highest first, with
// `cumulative` filled in. This component does not sort them.
// Quantities are weighted (capacity x probability), the same as everywhere else. `supply` is null when
// we do not know the free capacity, and then no supply line is drawn.
// The price below which `share` of the quantity sits (a quantity-weighted percentile): sort by price, add up the quantity, stop at the share.
function weightedPercentile(points: CurvePoint[], share: number): number {
  const total = points.reduce((sum, p) => sum + p.quantity, 0)
  if (total <= 0) return 0
  let run = 0
  for (const p of [...points].sort((a, b) => a.price - b.price)) {
    run += p.quantity
    if (run >= total * share) return p.price
  }
  return 0
}

/** Demand curve as a staircase: deals ordered by price, highest first; each
 *  deal is a block as wide as its (weighted) quantity and as tall as its
 *  price. The area under the stairs to the left of the supply line is the
 *  demand that can be served at that price; the dashed line is what we have
 *  free. Where the supply line cuts the stairs is the price that clears it. */
export function PriceStaircase({ points, supply, formatQty, formatPrice, height = 260, supplyName = 'Free capacity' }: {
  points: CurvePoint[]
  supply: number | null
  formatQty: (v: number) => string
  formatPrice: (v: number) => string
  height?: number
  /** What the supply line is called: "Free capacity", or with a quarter chosen "Free capacity by 2027-Q3 (with scheduled builds)". */
  supplyName?: string
}) {
  const t = useTheme()
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const m = { l: 64, r: 12, t: 14, b: 30 }
  const iw = width - m.l - m.r
  const ih = height - m.t - m.b
  // Step 1: the scale. The x axis is cumulative demand. If one huge deal would squash everything else to a
  // sliver, we cut the axis at four times the free capacity and say so under the chart.
  const totalQty = points.length ? points[points.length - 1].cumulative : 0
  // One huge deal can dwarf everything else; cut the axis at 4× Free capacity.
  const cut = supply != null && supply > 0 && totalQty > supply * 4
  const xMax = niceMax(cut ? supply * 4 : Math.max(totalQty, supply ?? 0)).top
  // The price axis is fitted to each route. It follows where most of the demand is, not the single highest price: a handful of narrow, very
  // expensive blocks (a 1G circuit priced per 100G, say) would otherwise stretch the axis and squash everything else flat. So the top of the axis
  // is the quantity-weighted 95th percentile price of the deals that are on screen, with a little headroom. Blocks above it run off the top (a ▲
  // marks them, hovering gives the real price) and a note says so. When the highest price is not far above that, the axis just fits the highest.
  const onScreen = points.filter(p => p.cumulative - p.quantity < xMax)
  const topPrice = Math.max(...onScreen.map(p => p.price), 0)
  const bulkPrice = weightedPercentile(onScreen, 0.95)
  const squash = topPrice > bulkPrice * 2.5 && bulkPrice > 0
  const yAxis = niceMax(squash ? bulkPrice * 1.1 : topPrice)
  const clipped = squash ? onScreen.filter(p => p.price > yAxis.top) : []
  const x = (v: number) => m.l + Math.min(1, v / xMax) * iw
  const y = (v: number) => m.t + ih - (Math.min(v, yAxis.top) / yAxis.top) * ih
  const xTicks = [0, 1, 2, 3, 4].map(i => (xMax / 4) * i)
  // The deal at which demand first reaches our free capacity. Its price is the "clearing price": deals
  // paying less than that would not be served. Null when demand never reaches supply, or supply is unknown.
  // Under the chart we then print a plain-words note: why the axis was cut, where free capacity runs out,
  // or that all priced demand fits.
  const clearing = useMemo(() => {
    if (supply == null) return null
    return points.find(p => p.cumulative >= supply) ?? null
  }, [points, supply])

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <svg width={width} height={height} role="img" aria-label="Demand by customer target price" style={{ display: 'block' }} onMouseLeave={() => setHover(null)}>
        {yAxis.ticks.map(v => (
          // Price gridlines on the left, quantity labels along the bottom.
          <g key={v}>
            <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} stroke={t.border} strokeWidth={1} opacity={v === 0 ? 1 : 0.6} />
            <text x={m.l - 6} y={y(v) + 4} fontSize={11} textAnchor="end" fill={t.textFaint}>{formatPrice(v)}</text>
          </g>
        ))}
        {xTicks.map(v => <text key={v} x={x(v)} y={height - 10} fontSize={11} textAnchor="middle" fill={t.textFaint}>{formatQty(v)}</text>)}
        {points.map((p, i) => {
          // One block per deal: as wide as its quantity, as tall as its price, placed after the deals above it.
          // A block that starts past the right edge (because of the axis cut) is skipped. The second, invisible
          // rect is the hover target, and the other blocks fade a little while one is hovered.
          const x0 = x(p.cumulative - p.quantity), x1 = x(p.cumulative)
          if (x0 >= m.l + iw) return null
          return (
            <g key={i}>
              <rect x={x0} y={y(p.price)} width={Math.max(1, x1 - x0)} height={Math.max(0, y(0) - y(p.price))} fill={p.color} stroke={t.bgCard} strokeWidth={1}
                opacity={hover == null || hover === i ? 1 : 0.55} />
              {p.price > yAxis.top && <path d={`M${(x0 + x1) / 2 - 3} ${m.t - 1} l3 -5 l3 5 z`} fill={t.text} pointerEvents="none" />}
              <rect x={x0} y={m.t} width={Math.max(1, x1 - x0)} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          )
        })}
        {supply != null && (
          // The supply line. Where it cuts the staircase is the price that clears our free capacity.
          <g pointerEvents="none">
            <line x1={x(supply)} x2={x(supply)} y1={m.t} y2={m.t + ih} stroke={t.text} strokeWidth={2} strokeDasharray="6 4" />
            <text x={Math.min(x(supply) + 5, width - 90)} y={m.t + 11} fontSize={11} fontWeight={700} fill={t.text}>{supplyName === 'Free capacity' ? 'Free' : 'Supply'} {formatQty(supply)}</text>
          </g>
        )}
        <text x={m.l + iw / 2} y={height - 0} fontSize={11} textAnchor="middle" fill={t.textFaint}>cumulative demand, highest price first</text>
      </svg>
      {hover != null && points[hover] && (
        <div role="tooltip" style={{
          position: 'absolute', top: 18, left: Math.min(width - 220, Math.max(0, x(points[hover].cumulative - points[hover].quantity / 2) - 100)), width: 210, pointerEvents: 'none',
          background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 6, padding: '6px 8px', fontSize: 11, color: t.text, boxShadow: '0 4px 14px rgba(0,0,0,0.25)', zIndex: 2,
        }}>
          <div style={{ fontWeight: 700 }}>{points[hover].label}</div>
          <div style={{ color: t.textMuted }}>{points[hover].detail}</div>
          <div>{points[hover].bandLabel} · {formatPrice(points[hover].price)} · {formatQty(points[hover].quantity)} weighted</div>
        </div>
      )}
      {clipped.length > 0 && <div style={{ fontSize: 11.5, color: t.textFaint, marginTop: 4 }}>Price axis fitted to the bulk of the demand: {clipped.length === 1 ? '1 deal is' : `${clipped.length} deals are`} priced above {formatPrice(yAxis.top)} (up to {formatPrice(topPrice)}) and run off the top, marked ▲. Hover one for its price.</div>}
      {cut && <div style={{ fontSize: 11.5, color: t.textFaint, marginTop: 4 }}>Axis cut at 4× {supplyName.toLowerCase()} so smaller deals stay visible; total demand on this route is {formatQty(totalQty)}.</div>}
      {clearing && (
        <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 4 }}>
          Our {supplyName.toLowerCase()} ({formatQty(supply ?? 0)}) is used up by demand paying {formatPrice(clearing.price)} or more — below that price, demand is unserved.
        </div>
      )}
      {supply != null && !clearing && totalQty > 0 && (
        <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 4 }}>All priced demand ({formatQty(totalQty)}) fits within {supplyName.toLowerCase()} ({formatQty(supply)}).</div>
      )}
    </div>
  )
}

// ── Ranked bars ──────────────────────────────────────────────────────────────

// One row in a ranked list: a name, the value as text, and a thin bar showing its share of the biggest
// (0 to 1, with a 1% minimum so a tiny item still shows). The whole row is a button so it can be selected.
// `badge` is a small red tag next to the name.
export function RankBar({ t, label, sub, value, share, color, selected, onClick, badge }: {
  t: T; label: string; sub?: string; value: string; share: number; color: string; selected?: boolean; onClick?: () => void; badge?: string
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected}
      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', borderBottom: `1px solid ${t.border}`, cursor: onClick ? 'pointer' : 'default',
        background: selected ? t.bgCardSelected : 'transparent', fontFamily: 'inherit' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        {badge && <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.04em', color: t.red, border: `1px solid ${t.red}88`, borderRadius: 3, padding: '0 4px' }}>{badge}</span>}
        <span style={{ fontSize: 12, fontWeight: 700, color: t.text, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</span>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 3 }}>
        <div style={{ flex: 1, height: 5, borderRadius: 3, background: t.bgDeep, overflow: 'hidden' }}>
          <div style={{ width: `${Math.max(1, Math.min(100, share * 100))}%`, height: '100%', background: color }} />
        </div>
        {sub && <span style={{ fontSize: 11, color: t.textFaint, whiteSpace: 'nowrap' }}>{sub}</span>}
      </div>
    </button>
  )
}
