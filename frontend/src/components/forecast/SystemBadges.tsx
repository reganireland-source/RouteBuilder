/**
 * SystemBadges — the cable systems a deal drives, as small badges (the deal list's "Top systems" column).
 * A short name stands as it is; a long one gives way to the system's own code (SXNEXT, not "Southern Cross NEXT"), and the tooltip
 * always carries the full name and how many circuits go over it.
 */
import { useTheme } from '../../theme'
import type { DealSystem } from '../../types'
import { CODE_FONT } from './SegmentChain'

const SHORT = 10

export const systemLabel = (s: DealSystem): string => (s.name.length <= SHORT ? s.name : s.id.replace(/_/g, '-'))

export function SystemBadges({ systems }: { systems: DealSystem[] | undefined }) {
  const t = useTheme()
  if (!systems?.length) return <span style={{ color: t.textFaint }}>—</span>
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'nowrap', overflow: 'hidden', minWidth: 0 }}>
      {systems.map(s => (
        <span key={s.id} title={`${s.name} · ${s.circuits.toLocaleString(undefined, { maximumFractionDigits: 1 })} circuits`}
          style={{ fontFamily: CODE_FONT, fontSize: 10.5, fontWeight: 700, color: t.blue, border: `1px solid ${t.blue}66`, background: t.blue + '14', borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>
          {systemLabel(s)}
        </span>
      ))}
    </span>
  )
}
