/**
 * WizardChrome — the frame the wizard's views share: header (title, back, close), stepper, scrolling body and footer.
 */
import { useEffect, useRef } from 'react'
import type { WizardStepId } from '../../types'
import { STEPS, type StepCounts } from '../../utils/cableWizard'
import { closeBtnStyle } from '../fullViewChrome'
import type { DraftSync } from './useDraftSync'
import { useWizStyles } from './wizardUi'

export function ViewHeader({ title, subtitle, onBack, onClose }: { title: string; subtitle?: string; onBack?: () => void; onClose?: () => void }) {
  const { t, phone, btn } = useWizStyles()
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: 10, padding: phone ? '8px 10px' : '10px 16px', background: t.bgDeep, borderBottom: `1px solid ${t.border}`, flexShrink: 0 }}>
      {onBack && <button type="button" onClick={onBack} style={btn()}>← Drafts</button>}
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2 style={{ margin: 0, fontSize: phone ? 15 : 16, fontWeight: 700, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h2>
        {subtitle && !phone && <div style={{ fontSize: 11, color: t.textFaint }}>{subtitle}</div>}
      </div>
      {onClose && <button type="button" onClick={onClose} aria-label="Close the cable wizard" style={closeBtnStyle(t, phone)}>×</button>}
    </header>
  )
}

/** The four steps with the number of problems in each; earlier steps can always be reopened, later ones once what is before them is sound. */
export function Stepper({ step, counts, canGo, onGo }: { step: WizardStepId; counts: StepCounts; canGo: (s: WizardStepId) => boolean; onGo: (s: WizardStepId) => void }) {
  const { t, phone } = useWizStyles()
  return (
    <nav aria-label="Cable wizard steps" style={{ flexShrink: 0, borderBottom: `1px solid ${t.border}`, background: t.bgPanel }}>
      <ol style={{ listStyle: 'none', margin: 0, padding: phone ? '6px 6px' : '8px 16px', display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: phone ? 4 : 8 }}>
        {STEPS.map((s, i) => {
          const on = s.id === step
          const n = counts[s.id]
          const ok = canGo(s.id)
          return (
            <li key={s.id} style={{ minWidth: 0 }}>
              <button type="button" onClick={() => onGo(s.id)} disabled={!ok} aria-current={on ? 'step' : undefined}
                style={{ width: '100%', minHeight: phone ? 44 : 36, display: 'flex', flexDirection: phone ? 'column' : 'row', alignItems: 'center', justifyContent: 'center', gap: phone ? 1 : 8, padding: '4px 6px', borderRadius: 6, cursor: ok ? 'pointer' : 'not-allowed',
                  fontFamily: 'inherit', border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted, opacity: ok ? 1 : 0.55 }}>
                <span style={{ fontSize: phone ? 12 : 13, fontWeight: 700, whiteSpace: 'nowrap' }}>{i + 1}{phone ? '' : '.'} {s.label}</span>
                {n > 0 && <span title={`${n} problem${n === 1 ? '' : 's'} to fix`} style={{ fontSize: 10.5, fontWeight: 800, padding: '0 6px', borderRadius: 8, background: t.red + '22', color: t.red, border: `1px solid ${t.red}66` }}>{n} to fix</span>}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

/** The scrolling body. When `focusKey` changes it scrolls to the top and puts focus on the first field (not on a touch screen, where it would raise the keyboard). */
export function Body({ focusKey, children }: { focusKey: string; children: React.ReactNode }) {
  const { phone } = useWizStyles()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.scrollTo({ top: 0 })
    const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
    if (!touch) el.querySelector<HTMLElement>('[data-autofocus]:not(:disabled), input:not([type=checkbox]):not(:disabled), select:not(:disabled), textarea:not(:disabled)')?.focus({ preventScroll: true })
  }, [focusKey])
  return <div ref={ref} style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: phone ? 10 : 16, WebkitOverflowScrolling: 'touch' }}>{children}</div>
}

const time = (d: Date): string => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function SaveLine({ sync }: { sync: DraftSync }) {
  const { t } = useWizStyles()
  let text = 'Not saved yet'
  let color: string = t.textFaint
  if (sync.state === 'saving') text = 'Saving draft…'
  else if (sync.state === 'error') { text = `Draft not saved: ${sync.error ?? 'something went wrong'}`; color = t.red }
  else if (sync.savedAt) { text = `Draft saved · ${time(sync.savedAt)}`; color = t.green }
  else if (sync.draftId) text = 'Draft stored on the server'
  return <span role="status" aria-live="polite" style={{ fontSize: 12, color, minWidth: 0 }}>{text}</span>
}

export function Footer({ children, problem }: { children: React.ReactNode; problem?: string | null }) {
  const { t, phone } = useWizStyles()
  return (
    <footer style={{ flexShrink: 0, padding: phone ? '8px 10px' : '10px 16px', borderTop: `1px solid ${t.border}`, background: t.bgDeep, display: 'flex', flexDirection: 'column', gap: 6 }}>
      {problem && <div role="status" style={{ fontSize: 12, color: t.orange }}>{problem}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>{children}</div>
    </footer>
  )
}
