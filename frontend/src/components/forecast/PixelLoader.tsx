/**
 * PixelLoader — the "it is working, it has not frozen" signal for RouteForecaster.
 *
 * One small icon, in the middle of the screen: the classic terminal spinner of six dots (two
 * across, three down) where a lit pair of dots races round the edge. While it shows, the rest of
 * the page is faded and blurred a little. The animation itself is CSS, in public/rb-global.css under
 * "Pixel loader".
 *
 *   <BusyVeil />      what the shell mounts once. It appears while the server is slow to answer
 *                     (see utils/activity.ts) and goes away when everything has come back.
 *   <PixelVeil />     the same veil with no waiting, for places that already know they are loading
 *                     (the page code being fetched)
 *   <PixelIcon />     just the dots, for a spot where a veil would be too much
 */
import { useTheme } from '../../theme'
import { useBusy } from '../../utils/activity'

// The six dots in grid order (top-left, top-right, middle-left, middle-right, bottom-left,
// bottom-right). Each number is that dot's place on the loop the bright dot runs round: 0 is
// top-left, 1 top-right, 2 middle-right, 3 bottom-right, 4 bottom-left, 5 middle-left.
const LOOP_ORDER = [0, 1, 5, 2, 4, 3]

export function PixelIcon({ size = 4 }: { size?: number }) {
  const t = useTheme()
  return (
    <span className="rb-px" aria-hidden="true" style={{ ['--rb-px' as string]: t.text, ['--rb-px-size' as string]: `${size}px`, ['--rb-px-gap' as string]: `${Math.max(2, Math.round(size * 0.75))}px` }}>
      {LOOP_ORDER.map(i => <i key={i} style={{ ['--i' as string]: i }} />)}
    </span>
  )
}

// The veil. The page behind is dimmed towards its own background colour, so it works in dark, dusk
// and light themes alike. role="status" lets a screen reader say "Working" once when it appears.
export function PixelVeil() {
  const t = useTheme()
  return (
    <div className="rb-veil" role="status" aria-label="Working"
      style={{ background: `color-mix(in srgb, ${t.bgBase} 45%, transparent)` }}>
      <PixelIcon size={5} />
    </div>
  )
}

// useBusy() already waits a moment before saying yes, so quick requests never show the veil.
export function BusyVeil() {
  return useBusy() ? <PixelVeil /> : null
}
