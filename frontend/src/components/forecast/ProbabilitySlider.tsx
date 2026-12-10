/**
 * ProbabilitySlider — how a probability is entered, everywhere in RouteForecaster.
 *
 * Never a free-typed box: a slider in steps of 5% with the value shown beside it, the confidence band it
 * would land in (Firm / Likely / Speculative — the colour of the slider follows it), and quick-pick chips
 * for the usual answers. Dragging, the arrow keys, Home/End and a tap on a chip all work; the value is
 * always a clean 0–100 in steps of 5, so "50%" typos and out-of-range numbers cannot happen.
 *
 * `value` is a fraction (0–1) or null for "not set" (where a probability is optional): the slider then
 * rests at zero, greyed, with "Not set" beside it, and moving it (or a chip) sets a value; "Clear" unsets.
 */
// Used by: the deal list, the Deals tab, the intel panel, the opportunity editor and the solution card.
// It is the only way a probability is entered (BR-52).
import { useTheme } from '../../theme'
import { BAND_LABEL, bandColor } from './charts'

// The quick-pick values. They are all multiples of 5, so the slider can land on them (BR-52).
const CHIPS = [10, 25, 50, 75, 90]

/** Where a probability lands: the same thresholds the forecast uses by default (Settings can change them). */
// The band thresholds: 70% and up is firm, 40% and up is likely, below that speculative. These
// are the defaults, and the settings can change them. The slider itself always calls this with the
// defaults, so the colour it shows may differ from a band set to other thresholds.
export function bandOf(p: number, firm = 0.7, likely = 0.4): 'firm' | 'likely' | 'speculative' {
  if (p >= firm) return 'firm'
  if (p >= likely) return 'likely'
  return 'speculative'
}

// value is a fraction (0.5 = 50%), but the slider works in whole percent, so we convert both ways.
// When allowUnset is on, null means 'no probability given' and the slider rests at zero, greyed.
export function ProbabilitySlider({ value, onChange, allowUnset = false, disabled = false, chips = true, label = 'Probability', unsetText = 'Not set' }: {
  value: number | null
  onChange: (v: number | null) => void
  /** The probability is optional: show "Not set" and offer Clear. */
  allowUnset?: boolean
  disabled?: boolean
  /** Quick-pick chips under the slider. */
  chips?: boolean
  label?: string
  unsetText?: string
}) {
  const t = useTheme()
  const unset = value == null
  const pct = unset ? 0 : Math.round(value * 100)
  const band = bandOf(pct / 100)
  const fill = unset ? t.textFaint : bandColor(t, band)
  // Round to the nearest 5, keep it between 0 and 100, and hand back a fraction. Chips go through the same function.
  const set = (n: number) => onChange(Math.max(0, Math.min(100, Math.round(n / 5) * 5)) / 100)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <input type="range" className="rb-range" min={0} max={100} step={5} value={pct} disabled={disabled} aria-label={label}
          aria-valuetext={unset ? unsetText : `${pct}% — ${BAND_LABEL[band]}`}
          onChange={e => set(Number(e.target.value))}
          style={{ ['--rb-pct' as string]: `${pct}%`, ['--rb-fill' as string]: fill, ['--rb-track' as string]: t.bgDeep, ['--rb-thumb' as string]: t.bgCard, flex: 1, minWidth: 90 }} />
        <span style={{ minWidth: 92, display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
          <b style={{ fontSize: 17, color: unset ? t.textFaint : t.text, fontVariantNumeric: 'tabular-nums' }}>{unset ? unsetText : `${pct}%`}</b>
          {!unset && <span style={{ fontSize: 11, fontWeight: 700, color: fill, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{BAND_LABEL[band]}</span>}
        </span>
      </div>
      {chips && !disabled && (
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
          {CHIPS.map(n => (
            <button key={n} type="button" onClick={() => set(n)} aria-pressed={pct === n && !unset}
              style={{ padding: '1px 9px', borderRadius: 12, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
                border: `1px solid ${pct === n && !unset ? fill : t.border}`, background: pct === n && !unset ? fill + '22' : 'transparent', color: pct === n && !unset ? fill : t.textMuted }}>{n}%</button>
          ))}
          {allowUnset && !unset && <button type="button" onClick={() => onChange(null)} style={{ background: 'none', border: 'none', color: t.blue, cursor: 'pointer', fontSize: 11.5, fontFamily: 'inherit' }}>Clear</button>}
        </div>
      )}
    </div>
  )
}
