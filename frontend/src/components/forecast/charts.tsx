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

type T = ReturnType<typeof useTheme>

// ── Colour ───────────────────────────────────────────────────────────────────

const BAND_RAMP = {
  light: { firm: '#0f4a96', likely: '#257de0', speculative: '#519ced', won: '#f47230', watchlist: '#9aa5b5' },
  dark: { firm: '#84b9f3', likely: '#338ced', speculative: '#1757ac', won: '#e76624', watchlist: '#667389' },
}
const REASON_SLOTS = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05'],
}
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
export function reasonColor(t: T, reason: string): string {
  const i = Math.max(0, REASON_ORDER.indexOf(reason as typeof REASON_ORDER[number]))
  return REASON_SLOTS[isLight(t) ? 'light' : 'dark'][i]
}
export const BAND_LABEL: Record<DemandBand, string> = { firm: 'Firm', likely: 'Likely', speculative: 'Speculative', won: 'Won', watchlist: 'Watchlist' }

// ── Helpers ──────────────────────────────────────────────────────────────────

export function shortQuarter(q: string): string {
  const [y, n] = q.split('-Q')
  return `Q${n} '${y.slice(2)}`
}

/** A round axis maximum at or above `max`, with four even steps. */
export function niceMax(max: number): { top: number; ticks: number[] } {
  if (max <= 0 || Number.isNaN(max)) return { top: 1, ticks: [0, 0.25, 0.5, 0.75, 1] }
  const exp = Math.pow(10, Math.floor(Math.log10(max / 4)))      // a step is a quarter of the axis: sized from max / 4, or the top overshoots by up to 4×
  const step = [1, 2, 2.5, 5, 10].map(m => m * exp).find(s => s * 4 >= max) ?? 10 * exp
  const top = step * 4
  return { top, ticks: [0, 1, 2, 3, 4].map(i => (top / 4) * i) }
}

function lineValues(line: { value: number | number[] } | null | undefined, n: number): number[] {
  if (!line) return []
  const v = line.value
  return Array.isArray(v) ? v : Array.from({ length: n }, () => v)
}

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

export interface Series { key: string; label: string; color: string; values: number[] }

/** The Projection drawn over the bars: the expected line and the shaded band from the low to the high percentile. */
export interface ProjectionOverlay { label: string; lowLabel: string; highLabel: string; low: number[]; mean: number[]; high: number[] }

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

export function StackedBars({ title, quarters, series, format, line, projection, selected, onSelect, height = 220, unitLabel, xLabel }: {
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
  /** How an x value is written on the axis; default is a quarter ("Q3 '27"). */
  xLabel?: (x: string) => string
}) {
  const t = useTheme()
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const [asTable, setAsTable] = useState(false)
  const m = { l: 56, r: 10, t: 22, b: 26 }
  const iw = width - m.l - m.r
  const ih = height - m.t - m.b
  const n = quarters.length
  const totals = quarters.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0))
  const lineVals = lineValues(line, quarters.length)
  const { top, ticks } = niceMax(Math.max(...totals, ...lineVals, ...(projection?.high ?? []), 0))
  const pColor = projectionColor(t)
  const y = (v: number) => m.t + ih - (v / top) * ih
  const band = iw / Math.max(1, n)
  const barW = Math.min(56, band * 0.66)
  const stride = band < 46 ? 2 : 1
  const surface = t.bgCard
  const shown = series.filter(s => s.values.some(v => v > 1e-9))

  return (
    <figure ref={ref as React.RefObject<HTMLElement> as never} style={{ margin: 0, position: 'relative' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <figcaption style={{ fontSize: 12, fontWeight: 700, color: t.text, flex: 1 }}>{title}{unitLabel ? <span style={{ color: t.textFaint, fontWeight: 500 }}> · {unitLabel}</span> : null}</figcaption>
        <button type="button" onClick={() => setAsTable(!asTable)} style={{ background: 'none', border: 'none', color: t.blue, fontSize: 12, cursor: 'pointer', padding: '4px 2px', fontFamily: 'inherit' }}>
          {asTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {asTable ? (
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
            <g key={v}>
              <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} stroke={t.border} strokeWidth={1} opacity={v === 0 ? 1 : 0.6} />
              <text x={m.l - 6} y={y(v) + 4} fontSize={11} textAnchor="end" fill={t.textFaint}>{format(v)}</text>
            </g>
          ))}
          {quarters.map((q, i) => {
            const cx = m.l + band * i + band / 2
            let acc = 0
            return (
              <g key={q}>
                {series.map(s => {
                  const v = s.values[i] ?? 0
                  if (v <= 1e-9) return null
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
            <g pointerEvents="none">
              <polyline fill="none" stroke={line.color ?? t.text} strokeWidth={2} strokeDasharray="6 4"
                points={quarters.map((_, i) => `${m.l + band * i + band / 2},${y(lineVals[i])}`).join(' ')} />
              <text x={width - m.r - 2} y={y(lineVals[n - 1]) - 5} fontSize={11} textAnchor="end" fill={t.text} fontWeight={700}>{line.label}</text>
            </g>
          )}
        </svg>
      )}
      {!asTable && hover != null && (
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
        <div style={{ marginTop: 6 }}>
          <Legend t={t} items={[...(shown.length >= 2 ? shown.map(s => ({ key: s.key, label: s.label, color: s.color })) : []),
            ...(projection ? [{ key: 'projection', label: `${projection.label} · band ${projection.lowLabel}–${projection.highLabel}`, color: pColor }] : [])]} />
        </div>
      )}
    </figure>
  )
}

const th = (t: T): React.CSSProperties => ({ textAlign: 'left', padding: '3px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontWeight: 700 })
const td = (t: T): React.CSSProperties => ({ padding: '3px 8px', borderBottom: `1px solid ${t.border}` })

// ── Demand by price (supply / demand curve) ──────────────────────────────────

export interface CurvePoint { price: number; quantity: number; cumulative: number; color: string; label: string; detail: string; bandLabel: string }

/** Demand curve as a staircase: deals ordered by price, highest first; each
 *  deal is a block as wide as its (weighted) quantity and as tall as its
 *  price. The area under the stairs to the left of the supply line is the
 *  demand that can be served at that price; the dashed line is what we have
 *  free. Where the supply line cuts the stairs is the price that clears it. */
export function PriceStaircase({ points, supply, formatQty, formatPrice, height = 260 }: {
  points: CurvePoint[]
  supply: number | null
  formatQty: (v: number) => string
  formatPrice: (v: number) => string
  height?: number
}) {
  const t = useTheme()
  const [ref, width] = useWidth()
  const [hover, setHover] = useState<number | null>(null)
  const m = { l: 64, r: 12, t: 14, b: 30 }
  const iw = width - m.l - m.r
  const ih = height - m.t - m.b
  const totalQty = points.length ? points[points.length - 1].cumulative : 0
  // One huge deal can dwarf everything else; cut the axis at 4× Free capacity.
  const cut = supply != null && supply > 0 && totalQty > supply * 4
  const xMax = niceMax(cut ? supply * 4 : Math.max(totalQty, supply ?? 0)).top
  const yAxis = niceMax(Math.max(...points.map(p => p.price), 0))
  const x = (v: number) => m.l + Math.min(1, v / xMax) * iw
  const y = (v: number) => m.t + ih - (v / yAxis.top) * ih
  const xTicks = [0, 1, 2, 3, 4].map(i => (xMax / 4) * i)
  const clearing = useMemo(() => {
    if (supply == null) return null
    return points.find(p => p.cumulative >= supply) ?? null
  }, [points, supply])

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <svg width={width} height={height} role="img" aria-label="Demand by customer target price" style={{ display: 'block' }} onMouseLeave={() => setHover(null)}>
        {yAxis.ticks.map(v => (
          <g key={v}>
            <line x1={m.l} x2={width - m.r} y1={y(v)} y2={y(v)} stroke={t.border} strokeWidth={1} opacity={v === 0 ? 1 : 0.6} />
            <text x={m.l - 6} y={y(v) + 4} fontSize={11} textAnchor="end" fill={t.textFaint}>{formatPrice(v)}</text>
          </g>
        ))}
        {xTicks.map(v => <text key={v} x={x(v)} y={height - 10} fontSize={11} textAnchor="middle" fill={t.textFaint}>{formatQty(v)}</text>)}
        {points.map((p, i) => {
          const x0 = x(p.cumulative - p.quantity), x1 = x(p.cumulative)
          if (x0 >= m.l + iw) return null
          return (
            <g key={i}>
              <rect x={x0} y={y(p.price)} width={Math.max(1, x1 - x0)} height={Math.max(0, y(0) - y(p.price))} fill={p.color} stroke={t.bgCard} strokeWidth={1}
                opacity={hover == null || hover === i ? 1 : 0.55} />
              <rect x={x0} y={m.t} width={Math.max(1, x1 - x0)} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} />
            </g>
          )
        })}
        {supply != null && (
          <g pointerEvents="none">
            <line x1={x(supply)} x2={x(supply)} y1={m.t} y2={m.t + ih} stroke={t.text} strokeWidth={2} strokeDasharray="6 4" />
            <text x={Math.min(x(supply) + 5, width - 90)} y={m.t + 11} fontSize={11} fontWeight={700} fill={t.text}>Free {formatQty(supply)}</text>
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
      {cut && <div style={{ fontSize: 11.5, color: t.textFaint, marginTop: 4 }}>Axis cut at 4× Free capacity so smaller deals stay visible; total demand on this route is {formatQty(totalQty)}.</div>}
      {clearing && (
        <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 4 }}>
          Our Free capacity ({formatQty(supply ?? 0)}) is used up by demand paying {formatPrice(clearing.price)} or more — below that price, demand is unserved.
        </div>
      )}
      {supply != null && !clearing && totalQty > 0 && (
        <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 4 }}>All priced demand ({formatQty(totalQty)}) fits within Free capacity ({formatQty(supply)}).</div>
      )}
    </div>
  )
}

// ── Ranked bars ──────────────────────────────────────────────────────────────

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
