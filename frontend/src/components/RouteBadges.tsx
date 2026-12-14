// The two small route badges RouteBuilder puts on every route: OWNERSHIP (On-Net / Off-Net / Mixed n%) and MARGIN (a score out of 10).
// They live in one place so the route list in RouteBuilder and the circuit options in RouteForecaster show exactly the same badges.
//   Ownership  comes from how much of the route's wet (subsea) distance runs over an ownership type the Config lists as on-net.
//   Margin     is the distance-weighted average of the cable systems' margin scores along the wet segments.
// Both are green when good, orange in the middle and red when poor. Pure functions plus two tiny components, nothing is fetched here.
import { useTheme } from '../theme'
import type { CableSystem, Route } from '../types'

/** Result classes for classifyRoute(): fully on our own network, fully off
 *  it, or a blend of both. */
export type NetClass = 'on_net' | 'off_net' | 'mixed'

/** Classify a route as On-Net / Off-Net / Mixed by what fraction of its wet
 *  (submarine) distance runs over ownership types configured as On-Net. Returns
 *  the class plus the on-net percentage (used for the badge and ownership sort). */
export function classifyRoute(route: Route, onNetOwnership: Set<string>): { type: NetClass; onNetPct: number } {
  const wetSegs = route.segments.filter(s => s.type === 'wet')
  if (wetSegs.length === 0) return { type: 'on_net', onNetPct: 100 }
  const totalKm  = wetSegs.reduce((sum, s) => sum + s.length_km, 0)
  const onNetKm  = wetSegs.filter(s => onNetOwnership.has(s.ownership)).reduce((sum, s) => sum + s.length_km, 0)
  const pct = totalKm > 0 ? Math.round((onNetKm / totalKm) * 100) : 0
  if (pct === 100) return { type: 'on_net',  onNetPct: 100 }
  if (pct === 0)   return { type: 'off_net', onNetPct: 0 }
  return { type: 'mixed', onNetPct: pct }
}

/** Distance-weighted average of the per-system margin across a route's wet
 *  segments — the route's overall commercial "margin" score (null if unknown). */
export function computeRouteMargin(route: Route, systemsById: Record<string, CableSystem>): number | null {
  const wetSegs = route.segments.filter(s => s.type === 'wet')
  if (wetSegs.length === 0) return null
  let totalKm = 0, weightedSum = 0
  for (const s of wetSegs) {
    const margin = systemsById[s.system_id]?.margin
    if (margin == null) continue
    totalKm += s.length_km
    weightedSum += s.length_km * margin
  }
  if (totalKm === 0) return null
  return weightedSum / totalKm
}

/** Small pill showing the route's weighted-average margin score, coloured
 *  green (>=7.5), orange (>=4.5) or red (below). Renders nothing when margin
 *  data is unavailable for the route's systems. */
export function MarginBadge({ margin }: { margin: number | null }) {
  const t = useTheme()
  if (margin == null) return null
  let color = t.red
  if (margin >= 7.5) color = t.green
  else if (margin >= 4.5) color = t.orange
  return (
    <span title="Margin score out of 10: the distance-weighted average of the cable systems' margins along the wet segments. Green 7.5 and over, orange 4.5 and over, red below." style={{
      fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 3,
      letterSpacing: '0.04em', whiteSpace: 'nowrap', textTransform: 'uppercase',
      background: color + '22',
      color,
      border: `1px solid ${color + '55'}`,
    }}>
      Margin {margin.toFixed(1)}
    </span>
  )
}

/** ON-NET / OFF-NET / MIXED n% pill for a route, derived via classifyRoute().
 *  Green for fully on-net, red for fully off-net, orange with the on-net
 *  percentage for anything in between. */
export function NetBadge({ route, onNetSet }: { route: Route; onNetSet: Set<string> }) {
  const t = useTheme()
  const { type, onNetPct } = classifyRoute(route, onNetSet)
  // One entry per class: its colour, its label and what it means.
  const meta = {
    on_net: { color: t.green, label: 'ON-NET', tip: 'All of the wet (subsea) distance runs over ownership we count as on-net.' },
    off_net: { color: t.red, label: 'OFF-NET', tip: 'None of the wet (subsea) distance runs over ownership we count as on-net.' },
    mixed: { color: t.orange, label: `MIXED ${onNetPct}%`, tip: `${onNetPct}% of the wet (subsea) distance runs over ownership we count as on-net, the rest does not.` },
  }[type]
  const badgeColor = meta.color
  const label = meta.label
  const tip = meta.tip
  return (
    <span title={tip} style={{
      fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 3,
      letterSpacing: '0.04em', whiteSpace: 'nowrap',
      background: badgeColor + '22',
      color: badgeColor,
      border: `1px solid ${badgeColor + '55'}`,
    }}>
      {label}
    </span>
  )
}
