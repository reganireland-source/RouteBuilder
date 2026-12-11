/**
 * Hint — a small ⓘ that explains something when you hover it (or tab to it), so the explanation does not have to sit on the screen all the
 * time. RouteForecaster used to print these explanations as grey lines under titles and tiles; they now live here.
 *
 * It is the app's own themed Tooltip (components/Tooltip.tsx: a small pill in the theme's colours, switched off by the Controls menu's
 * Tooltips setting) around a tiny round icon, with a shorter delay than a normal tooltip because hovering the icon is its whole purpose.
 */
// Used by: the Dashboard, Analytics and the shared chart and basis pieces. The icon is a real focusable element with a label, so a keyboard or
// screen reader user gets the same text.
import { useTheme } from '../../theme'
import { Tooltip } from '../Tooltip'

const HINT_DELAY_MS = 250

export function Hint({ text, style }: { text: string; style?: React.CSSProperties }) {
  const t = useTheme()
  return (
    <Tooltip label={text} delay={HINT_DELAY_MS}>
      <span tabIndex={0} role="img" aria-label={text}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 14, height: 14, borderRadius: '50%', border: `1px solid ${t.border}`,
          color: t.textFaint, fontSize: 9.5, fontWeight: 700, fontStyle: 'italic', fontFamily: 'Georgia, serif', lineHeight: 1, cursor: 'help', flexShrink: 0, verticalAlign: 'middle', ...style }}>
        i
      </span>
    </Tooltip>
  )
}
