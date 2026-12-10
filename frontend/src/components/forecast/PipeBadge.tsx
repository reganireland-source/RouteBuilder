/**
 * PipeBadge — where a deal is in the three-stage pipe, as three clearly different badges:
 *   ✎ PRE-OPP          orange  a hand-entered signal (read as entered)
 *   ◇ CRM OPP          blue    a CRM opportunity read from its name and description
 *   ◆ CRM OPP + FEAS.  green   a CRM opportunity with Engineering's feasibility, read from its PoP codes and cable path (filled: the strongest data)
 * Colour, symbol and fill all differ, so it reads at a glance even without colour. `large` writes the full name (the deal's own header).
 * The tooltip carries the full name and how it is read.
 *
 * Where it sits: a small shared piece. DealList puts a badge on each row, OpportunityEditor shows the large
 * one in the deal header, and DealsTab uses PipeChoice as a filter. It owns no state and no data. The labels, the "how it is read" text and the colours all
 * come from PIPE / pipeColor in forecastUi.ts, so changing a stage name is done there, not here.
 * The idea to hold: the stage tells you how much to trust the deal's routing. Pre-opp is entered by hand,
 * CRM opp is guessed from text by the rule-based reader, CRM opp + feasibility comes from Engineering's
 * structured data. The three badges differ in colour, symbol AND fill on purpose, so colour-blind users
 * can still tell them apart.
 */
import type { PipeStage } from '../../types'
import { useTheme } from '../../theme'
import { onFill } from '../../utils/contrast'
import { PIPE, PIPE_ORDER, pipeColor } from './forecastUi'

// One symbol per stage. The badge and the filter button both use these, so they always match.
const SYMBOL: Record<PipeStage, string> = { pre_opportunity: '✎', opp_no_feasibility: '◇', opp_with_feasibility: '◆' }

// The coloured label itself. Returns nothing when the stage is missing or not one we know, so a deal
// without a stage shows no badge instead of a broken one.
export function PipeBadge({ stage, large = false }: { stage?: PipeStage; large?: boolean }) {
  const t = useTheme()
  if (!stage || !(stage in PIPE)) return null
  const info = PIPE[stage]
  const color = pipeColor(t, stage)
  // Only the strongest stage gets a solid fill. The other two are an outline with a faint tint
  // (the '1f' on the colour is the alpha), so the green one stands out in a long list.
  const filled = stage === 'opp_with_feasibility'
  return (
    // onFill picks white or near-black text so the label stays readable on whatever fill the theme gives.
    <span title={`${info.label}. ${info.how}`} aria-label={`Pipe stage: ${info.label}`}
      style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: large ? 12 : 11, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase',
        padding: large ? '3px 10px' : '1px 7px', borderRadius: 4, whiteSpace: large ? 'normal' : 'nowrap', lineHeight: 1.25, color: filled ? onFill(color) : color, border: `1.5px solid ${color}`, background: filled ? color : color + '1f' }}>
      <span aria-hidden>{SYMBOL[stage]}</span>{large ? info.label : info.short}
    </span>
  )
}

/**
 * PipeChoice — pick which stage of the pipe to show: the same three colours and symbols as the badges (orange pre-opp, blue CRM opp, green CRM opp + feasibility).
 * Pick one or several; none picked means all three. Each carries how many deals are in it under the other filters.
 */
// The filter version of the badge: three toggle buttons. `selected` is the list of stage ids the parent
// holds (the parent owns the state, this just reports changes). An empty list means "no filter", so
// all three stages show.
// `counts` is how many deals sit in each stage once the OTHER filters are applied, or null while loading.
export function PipeChoice({ selected, counts, onChange }: { selected: string[]; counts: Record<string, number> | null; onChange: (next: string[]) => void }) {
  const t = useTheme()
  const toggle = (stage: PipeStage) => onChange(selected.includes(stage) ? selected.filter(x => x !== stage) : [...selected, stage])
  return (
    <div role="group" aria-label="Show deals from the pipe stage" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Pipe</span>
      {PIPE_ORDER.map(stage => {
        const color = pipeColor(t, stage)
        const on = selected.includes(stage)
        const n = counts ? (counts[stage] ?? 0) : undefined
        return (
          <button key={stage} type="button" aria-pressed={on} onClick={() => toggle(stage)} title={`${PIPE[stage].label}. ${PIPE[stage].how}`}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 12px', borderRadius: 16, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
              border: `1.5px solid ${color}`, background: on ? color : color + '14', color: on ? onFill(color) : color,
            }}>
            <span aria-hidden>{SYMBOL[stage]}</span>{PIPE[stage].short}
            {n !== undefined && <span style={{ fontWeight: 600, opacity: 0.85 }}>{n.toLocaleString()}</span>}
          </button>
        )
      })}
    </div>
  )
}
