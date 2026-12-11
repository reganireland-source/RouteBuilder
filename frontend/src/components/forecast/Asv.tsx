/**
 * Asv — Annual Sales Value, the rough "what is this capacity worth" figure shown beside RouteWise capacity (BR-96).
 *
 * ASV is 12 x the market monthly price (TeleGeography, by country pair and circuit size) x the circuits we expect to sell, weighted by
 * probability like the capacity itself. It is a way to put capacity next to revenue, not a quote, so it is always a quiet second line
 * under the capacity number, never the headline. It is shown only to Forecasting / InfraDev NDA, only when the Settings switch is on, and
 * only once a price file has been uploaded; the server already returns zeros otherwise, and this file hides it.
 */
// Used by: the Dashboard tiles, the Analytics demand view, the Pyramid, the Market page's price upload and the Settings switch. DemandShell
// loads the price status once and provides it here, so every screen asks the same question ("may I show money?") the same way.
import { createContext, useContext } from 'react'
import type { useTheme } from '../../theme'
import type { PriceStatus } from '../../types'

type T = ReturnType<typeof useTheme>

// What the shell tells every screen: the price status (null until it has loaded), and a way to ask for it again after an upload or a
// change of the Settings switch.
interface AsvState { status: PriceStatus | null; refresh: () => void }
export const AsvContext = createContext<AsvState>({ status: null, refresh: () => undefined })
export const useAsv = () => useContext(AsvContext)

/** True when this viewer should be shown ASV at all. */
export const useAsvVisible = () => !!useContext(AsvContext).status?.visible

/** A value that changes whenever ASV is switched on or off, or a new price file is loaded. Screens put it in their fetch dependencies, so the
 *  figures are asked for again (the server computes ASV per viewer and per price file, so the old answer would be stale). */
export const useAsvKey = (): string => {
  const s = useContext(AsvContext).status
  return s?.visible ? (s.uploaded_at ?? 'on') : 'off'
}

// 1,234 -> "$1.2k", 12,400,000 -> "$12.4M". Rough on purpose: ASV is a rough view, so we never show cents or more than three digits.
const UNITS: [number, string][] = [[1e9, 'B'], [1e6, 'M'], [1e3, 'k'], [1, '']]
export function fmtUsd(v: number): string {
  const a = Math.abs(v)
  const [size, suffix] = UNITS.find(([n]) => a >= n) ?? UNITS[UNITS.length - 1]
  const n = a / size
  // Three significant digits at most: 123M, 12.4M, 1.24M. Dollars under a thousand are whole.
  let digits = 2
  if (n >= 100 || suffix === '') digits = 0
  else if (n >= 10) digits = 1
  const sign = v < 0 ? '-' : ''
  return `${sign}$${Number(n.toFixed(digits))}${suffix}`
}

const EXPLAIN = 'Annual Sales Value: 12 x the TeleGeography monthly price for the country pair and circuit size, for the circuits we expect to sell '
  + '(weighted by probability). A rough view of capacity against revenue, not a quote. Lit leases only.'

/** The quiet second line: "≈ $12.4M ASV · P10–P90 $6.1M–$19.6M · 12% estimated · 4% thin · 40 G not priced".
 *  `low` and `high` come from the Projection (Monte Carlo) when the screen has it. Renders nothing when ASV is not for this viewer. */
export function AsvLine({ t, asv, est = 0, thin = 0, unpricedGbps = 0, low, high, style }: {
  t: T; asv: number | null | undefined; est?: number; thin?: number; unpricedGbps?: number; low?: number | null; high?: number | null; style?: React.CSSProperties
}) {
  const visible = useAsvVisible()
  if (!visible || asv == null) return null
  const share = (x: number) => `${Math.max(1, Math.round((x / asv) * 100))}%`
  const notes = [
    low != null && high != null && asv > 0 ? `P10–P90 ${fmtUsd(low)}–${fmtUsd(high)}` : null,
    est > 0 && asv > 0 ? `${share(est)} estimated` : null,
    thin > 0 && asv > 0 ? `${share(thin)} thin` : null,
    unpricedGbps > 0.5 ? `${Math.round(unpricedGbps).toLocaleString()} G not priced` : null,
  ].filter(Boolean)
  return (
    <span title={EXPLAIN} style={{ fontSize: 11.5, color: t.textMuted, fontVariantNumeric: 'tabular-nums', ...style }}>
      ≈ <b style={{ fontWeight: 600, color: t.text }}>{fmtUsd(asv)}</b> ASV{notes.length ? ` · ${notes.join(' · ')}` : ''}
    </span>
  )
}

/** For the people who may see ASV: a quiet nudge when it is on in Settings but no price file has been uploaded yet, so the missing figure is not a mystery.
 *  Everyone else (and anyone who has switched ASV off) sees nothing. `loaded` only comes back for those who may see ASV, so for others it is undefined. */
export function AsvHint({ t, style }: { t: T; style?: React.CSSProperties }) {
  const status = useContext(AsvContext).status
  if (!status || !status.enabled || status.loaded !== false) return null
  return <span style={{ fontSize: 11.5, color: t.textFaint, ...style }}>ASV needs a price file: upload one on Analytics › Market.</span>
}
