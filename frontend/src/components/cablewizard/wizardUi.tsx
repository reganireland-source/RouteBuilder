/**
 * wizardUi.tsx — the small form pieces every Cable Wizard step is made of: labelled fields that keep half-typed numbers,
 * selects, a segmented choice, a disclosure, and the style helpers (theme tokens only; 16px text and 44px targets on a phone).
 */
import { useId, useState } from 'react'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle, useLayout } from '../fullViewChrome'
import { CODE_FONT } from '../forecast/SegmentChain'
import { parseOwners } from '../../utils/refData'

export const SR_ONLY: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

/** Control, label and button styles for the current theme and width (a phone gets 16px text and 44px targets). */
export function useWizStyles() {
  const t = useTheme()
  const { phone } = useLayout()
  const input: React.CSSProperties = { ...inputStyle(t, true), width: '100%', fontSize: phone ? 16 : 13, minHeight: phone ? 44 : 32, textTransform: 'none', fontWeight: 400, letterSpacing: 0 }
  const label: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em', minWidth: 0 }
  const btn = (color?: string): React.CSSProperties => ({ ...iconBtn(t, color), minHeight: phone ? 44 : 32, fontSize: phone ? 14 : 12, padding: phone ? '8px 14px' : '6px 11px' })
  return { t, phone, input, label, btn }
}

export const FORM_GRID: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 10 }

interface FieldShell { label: string; hint?: string; error?: string | null; wide?: boolean; children: (aria: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => React.ReactNode }

function Shell({ label, hint, error, wide, children }: FieldShell) {
  const { t, label: labelStyle } = useWizStyles()
  const id = useId()
  const noteId = `${id}-note`
  const note = error ?? hint
  return (
    <div style={{ ...labelStyle, gridColumn: wide ? '1 / -1' : undefined }}>
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-describedby': note ? noteId : undefined, 'aria-invalid': error ? true : undefined })}
      {note && <span id={noteId} style={{ fontSize: 11, fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: error ? t.red : t.textFaint }}>{note}</span>}
    </div>
  )
}

/** A text field. An error shows once the field has been left (or has something in it), so a blank form is not shouting. */
export function Field({ label, value, onChange, hint, error, mono, placeholder, maxLength, wide, disabled, autoFocus, inputMode }: {
  label: string; value: string; onChange: (v: string) => void; hint?: string; error?: string | null; mono?: boolean
  placeholder?: string; maxLength?: number; wide?: boolean; disabled?: boolean; autoFocus?: boolean; inputMode?: 'text' | 'decimal' | 'numeric'
}) {
  const { input } = useWizStyles()
  const [touched, setTouched] = useState(false)
  const shown = error && (touched || value !== '') ? error : null
  return (
    <Shell label={label} hint={hint} error={shown} wide={wide}>
      {aria => (
        <input {...aria} value={value} onChange={e => onChange(e.target.value)} onBlur={() => setTouched(true)} placeholder={placeholder} maxLength={maxLength}
          disabled={disabled} autoFocus={autoFocus} inputMode={inputMode} autoComplete="off" style={{ ...input, fontFamily: mono ? CODE_FONT : 'inherit' }} />
      )}
    </Shell>
  )
}

const show = (v: number | null | undefined): string => (v == null || !Number.isFinite(v) ? '' : String(v))

/** A number field that keeps what is being typed ("3." and "-" survive) and tells the form only when it is a real number (or blank, if nullable). */
export function NumField({ label, value, onChange, nullable, hint, error, placeholder, disabled, mono }: {
  label: string; value: number | null | undefined; onChange: (v: number | null) => void; nullable?: boolean
  hint?: string; error?: string | null; placeholder?: string; disabled?: boolean; mono?: boolean
}) {
  const { input } = useWizStyles()
  const [text, setText] = useState<string | null>(null)
  const edit = (v: string) => {
    setText(v)
    const blank = v.trim() === ''
    const n = blank ? null : Number(v)
    if (blank && nullable) onChange(null)
    else if (n !== null && Number.isFinite(n)) onChange(n)
  }
  return (
    <Shell label={label} hint={hint} error={error}>
      {aria => (
        <input {...aria} value={text ?? show(value)} onChange={e => edit(e.target.value)} onBlur={() => setText(null)} inputMode="decimal" placeholder={placeholder}
          disabled={disabled} autoComplete="off" style={{ ...input, fontFamily: mono ? CODE_FONT : 'inherit' }} />
      )}
    </Shell>
  )
}

/** Comma-separated names edited as text, kept as a list. */
export function ListField({ label, value, onChange, hint, placeholder, wide }: {
  label: string; value: string[]; onChange: (v: string[]) => void; hint?: string; placeholder?: string; wide?: boolean
}) {
  const { input } = useWizStyles()
  const [text, setText] = useState<string | null>(null)
  return (
    <Shell label={label} hint={hint} wide={wide}>
      {aria => (
        <input {...aria} value={text ?? value.join(', ')} onChange={e => { setText(e.target.value); onChange(parseOwners(e.target.value)) }} onBlur={() => setText(null)}
          placeholder={placeholder} autoComplete="off" style={input} />
      )}
    </Shell>
  )
}

export interface Opt<V extends string> { value: V; label: string }

export function SelectField<V extends string>({ label, value, options, onChange, hint, disabled, wide }: {
  label: string; value: V; options: Opt<V>[]; onChange: (v: V) => void; hint?: string; disabled?: boolean; wide?: boolean
}) {
  const { input } = useWizStyles()
  return (
    <Shell label={label} hint={hint} wide={wide}>
      {aria => (
        <select {...aria} value={value} onChange={e => onChange(e.target.value as V)} disabled={disabled} style={input}>
          {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
    </Shell>
  )
}

function edgeRadius(i: number, n: number): string | number {
  if (i === 0) return '5px 0 0 5px'
  return i === n - 1 ? '0 5px 5px 0' : 0
}

/** A two-or-three way choice shown as joined buttons (radio semantics, arrow-key friendly through native tab order). */
export function Segmented<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: Opt<V>[]; onChange: (v: V) => void }) {
  const { t, phone, label: labelStyle } = useWizStyles()
  return (
    <div role="radiogroup" aria-label={label} style={labelStyle}>
      <span>{label}</span>
      <div style={{ display: 'flex' }}>
        {options.map((o, i) => {
          const on = o.value === value
          return (
            <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
              style={{ flex: 1, minHeight: phone ? 44 : 32, padding: '0 10px', cursor: 'pointer', fontFamily: 'inherit', fontSize: phone ? 14 : 12, fontWeight: 700, textTransform: 'none', letterSpacing: 0,
                border: `1px solid ${on ? t.blue : t.border}`, borderLeftWidth: i === 0 ? 1 : 0, borderRadius: edgeRadius(i, options.length),
                background: on ? t.blue + '22' : t.bgInput, color: on ? t.blue : t.textMuted }}>
              {o.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** A checkbox with its label, a comfortable target on a phone. */
export function Check({ label, checked, onChange, disabled, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; hint?: string }) {
  const { t, phone } = useWizStyles()
  return (
    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: phone ? 14 : 12, color: t.text, minHeight: phone ? 44 : undefined, alignSelf: 'center' }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} style={{ width: 18, height: 18, marginTop: 1, flexShrink: 0 }} />
      <span>{label}{hint && <span style={{ display: 'block', fontSize: 11, color: t.textFaint }}>{hint}</span>}</span>
    </label>
  )
}

/** A "More" fold: closed by default, its toggle says what it holds. */
export function More({ title, children }: { title: string; children: React.ReactNode }) {
  const { t, btn } = useWizStyles()
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(o => !o)} style={{ ...btn(), color: t.textMuted }}>{open ? '▾' : '▸'} {title}</button>
      {open && <div id={id} style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>{children}</div>}
    </div>
  )
}

/** A small pill, tinted with a theme token. */
export function Tag({ color, children, title }: { color: string; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.04em', padding: '1px 6px', borderRadius: 3, color, border: `1px solid ${color}77`, background: `${color}18`, whiteSpace: 'nowrap' }}>{children}</span>
  )
}

export function Notice({ tone, children }: { tone: 'info' | 'warn' | 'error' | 'ok'; children: React.ReactNode }) {
  const t = useTheme()
  const color = { info: t.blue, warn: t.orange, error: t.red, ok: t.green }[tone]
  return <div role={tone === 'error' ? 'alert' : undefined} style={{ padding: '8px 10px', borderRadius: 6, fontSize: 12, lineHeight: 1.5, color: t.text, border: `1px solid ${color}66`, background: `${color}14` }}>{children}</div>
}

export function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  const t = useTheme()
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: t.textFaint, flex: 1 }}>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  )
}
