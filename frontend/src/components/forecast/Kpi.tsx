/**
 * Kpi — one headline figure: a label with its colour key, the number (tabular, with its unit set smaller and
 * quieter), and a line of context. Used by the Dashboard, Pipeline and Signals pages so a figure always looks
 * the same. Tiles in a row share a height; the colour is a small key square, not a side stripe.
 */
// Used by: the Dashboard, Pipeline, Signals and Enrichment status pages. The caller formats the value
// as a string (units and all), so this file only decides how it looks.
import type { useTheme } from '../../theme'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

/** "34.38 T" → ["34.38", "T"]. Anything with more than one number ("2.5 FP + 9.6 T lit") stays whole (null). */
// Splits "34.38 T" into the number and its unit, so the unit can be drawn small and quiet next to a
// big number. If the text holds more than one number (like "2.5 FP + 9.6 T lit") we leave it whole
// and draw it as it is, because there is no single unit to shrink. Returns null in that case.
function splitValue(value: string): [string, string] | null {
  let i = value.startsWith('-') || value.startsWith('−') ? 1 : 0
  while (i < value.length && '0123456789.,'.includes(value[i])) i++
  const rest = value.slice(i).trim()
  return i === 0 || /\d/.test(rest) ? null : [value.slice(0, i), rest]
}

// When onClick is given, the tile is a real button (for tiles that jump to a page). Otherwise
// it's a plain box. tone is the colour of the small key square, for example a band colour.
// `info` is the explanation of the figure. It sits behind a small ⓘ in the label row (hover or tab to it) instead of on the tile, so the tile stays
// to the number and its data.
export function Kpi({ t, label, value, sub, tone, onClick, info }: {
  t: T; label: string; value: string; sub?: React.ReactNode; tone?: string; onClick?: () => void; info?: string
}) {
  const m = splitValue(value)
  const body = (
    <>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span aria-hidden style={{ width: 8, height: 8, borderRadius: 2, background: tone ?? t.textFaint, flexShrink: 0 }} />
        <span style={{ fontSize: 11, fontWeight: 700, color: t.textMuted, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
        {info && <Hint text={info} style={{ marginLeft: 'auto' }} />}
      </span>
      <span style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.15, letterSpacing: '-0.01em', margin: '3px 0 2px', color: t.text, fontVariantNumeric: 'tabular-nums' }}>
        {m ? <>{m[0]}{m[1] && <span style={{ fontSize: '0.5em', fontWeight: 600, color: t.textMuted, marginLeft: 4, letterSpacing: 0 }}>{m[1]}</span>}</> : value}
      </span>
      {sub && <span style={{ fontSize: 11.5, color: t.textMuted, lineHeight: 1.35 }}>{sub}</span>}
    </>
  )
  const box: React.CSSProperties = {
    flex: '1 1 150px', minWidth: 140, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', alignItems: 'flex-start', textAlign: 'left',
    padding: '10px 13px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, color: t.text, fontFamily: 'inherit',
  }
  return onClick
    ? <button type="button" onClick={onClick} style={{ ...box, cursor: 'pointer' }}>{body}</button>
    : <div style={box}>{body}</div>
}
