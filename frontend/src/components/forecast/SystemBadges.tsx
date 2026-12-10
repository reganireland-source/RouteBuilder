/**
 * SystemBadges — the cable systems a deal drives, as small badges (the deal list's "Top systems" column).
 * A short name stands as it is; a long one gives way to the system's own code (SXNEXT, not "Southern Cross NEXT"), and the tooltip
 * always carries the full name and how many circuits go over it.
 */
// Used by: DealList, in the Top systems column.
import { useTheme } from '../../theme'
import type { DealSystem } from '../../types'
import { CODE_FONT } from './SegmentChain'

// Names up to 10 characters are shown whole. Longer ones would not fit in a table cell.
const SHORT = 10

// A long name is replaced by the system's id (written with dashes), which is its short code. The full name stays in the tooltip.
export const systemLabel = (s: DealSystem): string => (s.name.length <= SHORT ? s.name : s.id.replace(/_/g, '-'))

// systems comes from the deal row's top_systems (BR-74): up to three, picked by the server. Wet
// systems count first, because backhaul is on nearly every route and would say nothing. The number
// in the tooltip is circuits over that system: each solution's quantity split over its options, so
// it can be a fraction (that is why it is shown with one decimal at most).
export function SystemBadges({ systems }: { systems: DealSystem[] | undefined }) {
  const t = useTheme()
  if (!systems?.length) return <span style={{ color: t.textFaint }}>—</span>
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'nowrap', overflow: 'hidden', minWidth: 0 }}>
      {systems.map(s => (
        <span key={s.id} title={`${s.name} · ${s.circuits.toLocaleString(undefined, { maximumFractionDigits: 1 })} circuits`}
          style={{ fontFamily: CODE_FONT, fontSize: 11, fontWeight: 700, color: t.blue, border: `1px solid ${t.blue}66`, background: t.blue + '14', borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>
          {systemLabel(s)}
        </span>
      ))}
    </span>
  )
}
