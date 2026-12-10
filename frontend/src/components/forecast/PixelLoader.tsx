/**
 * PixelLoader — the small "working on it" animation used wherever RouteForecaster waits.
 *
 * A row of square pixels with a head that sweeps along (the animation itself is CSS, in
 * public/rb-global.css under "Pixel loader"). It says "this is thinking, not frozen" without
 * drawing a lot of attention.
 *
 * Three ways to use it:
 *   <PixelLoader label="Loading…" />      a panel that has nothing to show yet (first load)
 *   <PixelLoader size="sm" />             tiny, for the inside of a button or a line of text
 *   <BusyChip />                          a corner chip, shown by the shell while any request is slow
 */
import { useTheme } from '../../theme'
import { useBusy } from '../../utils/activity'

const COUNT = { sm: 5, md: 8 }
const PIXEL = { sm: 4, md: 6 }

export function PixelLoader({ label, size = 'md', pad = false }: { label?: string; size?: 'sm' | 'md'; pad?: boolean }) {
  const t = useTheme()
  return (
    // role="status" makes screen readers say the label once when it appears. With no label the
    // pixels alone would say nothing, so they get a name.
    <span role="status" aria-label={label ? undefined : 'Working'}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: t.textFaint, padding: pad ? '14px 4px' : undefined }}>
      <span className="rb-px" aria-hidden="true"
        style={{ ['--rb-px' as string]: t.blue, ['--rb-px-size' as string]: `${PIXEL[size]}px` }}>
        {Array.from({ length: COUNT[size] }, (_, i) => <i key={i} style={{ ['--i' as string]: i }} />)}
      </span>
      {label}
    </span>
  )
}

// The corner chip. The shell puts one on top of the page. useBusy() already waits a moment before
// saying yes, so quick requests never show it. pointer-events are off so it never blocks a click.
export function BusyChip() {
  const t = useTheme()
  const busy = useBusy()
  if (!busy) return null
  return (
    <div style={{ position: 'absolute', top: 8, right: 14, zIndex: 50, pointerEvents: 'none', padding: '4px 10px', borderRadius: 4,
      background: t.bgCard, border: `1px solid ${t.border}`, boxShadow: '0 2px 8px rgba(0,0,0,0.25)' }}>
      <PixelLoader label="Working…" size="sm" />
    </div>
  )
}
