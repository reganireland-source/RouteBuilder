/**
 * SegmentChain — a route as the segments it runs over, end to end: `SEG | SEG | SEG`, in a code face at 11 px.
 * Demand is mapped to segments, so that is how a circuit is named wherever it is listed. Hover a code for the
 * segment's full name. Long routes wrap.
 */
import type { useTheme } from '../../theme'

type T = ReturnType<typeof useTheme>

/** The code typeface for ids and segment names. */
export const CODE_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/** How a segment code is shown: a terrestrial backhaul is just "JP06", not "TERRESTRIAL_JP06" (display only — the id itself is unchanged). */
export const shortSegmentId = (id: string): string => id.replace(/^TERRESTRIAL[_-]/i, '')

export function SegmentChain({ t, ids, names, protect = false }: { t: T; ids: string[]; names?: Record<string, string>; protect?: boolean }) {
  if (ids.length === 0) return <div style={{ color: t.textFaint, fontSize: 11 }}>no segments</div>
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6, rowGap: 1, fontFamily: CODE_FONT, fontSize: 11, lineHeight: 1.45, color: protect ? t.textMuted : t.text }}>
      {protect && <span style={{ color: t.textFaint }}>protect:</span>}
      {ids.map((id, i) => (
        <span key={`${id}:${i}`} style={{ whiteSpace: 'nowrap' }}>
          <span title={names?.[id] ?? id}>{shortSegmentId(id)}</span>
          {i < ids.length - 1 && <span aria-hidden style={{ color: t.textFaint, marginLeft: 6 }}>|</span>}
        </span>
      ))}
    </div>
  )
}

