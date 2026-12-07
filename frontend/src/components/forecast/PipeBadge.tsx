/**
 * PipeBadge — where a deal is in the three-stage pipe, as three clearly different badges:
 *   ✎ PRE-OPP          orange  a hand-entered signal (read as entered)
 *   ◇ CRM OPP          blue    a CRM opportunity read from its name and description
 *   ◆ CRM OPP + FEAS.  green   a CRM opportunity with Engineering's feasibility, read from its PoP codes and cable path (filled: the strongest data)
 * Colour, symbol and fill all differ, so it reads at a glance even without colour. `large` writes the full name (the deal's own header).
 * The tooltip carries the full name and how it is read.
 */
import type { PipeStage } from '../../types'
import { useTheme } from '../../theme'
import { PIPE, pipeColor } from './forecastUi'

const SYMBOL: Record<PipeStage, string> = { pre_opportunity: '✎', opp_no_feasibility: '◇', opp_with_feasibility: '◆' }

export function PipeBadge({ stage, large = false }: { stage?: PipeStage; large?: boolean }) {
  const t = useTheme()
  if (!stage || !(stage in PIPE)) return null
  const info = PIPE[stage]
  const color = pipeColor(t, stage)
  const filled = stage === 'opp_with_feasibility'
  return (
    <span title={`${info.label}. ${info.how}`} aria-label={`Pipe stage: ${info.label}`}
      style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: large ? 12 : 11, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase',
        padding: large ? '3px 10px' : '1px 7px', borderRadius: 4, whiteSpace: large ? 'normal' : 'nowrap', lineHeight: 1.25, color: filled ? '#04121f' : color, border: `1.5px solid ${color}`, background: filled ? color : color + '1f' }}>
      <span aria-hidden>{SYMBOL[stage]}</span>{large ? info.label : info.short}
    </span>
  )
}
