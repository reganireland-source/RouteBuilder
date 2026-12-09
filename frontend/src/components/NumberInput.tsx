/**
 * NumberInput — a number you can TYPE.
 *
 * A controlled number field that coerces on every keystroke (`Number(text) || 1`) fights the person typing: clearing the box snaps it to
 * the minimum, "2." loses its point, "-" vanishes. This keeps what is typed as text, tells the parent only when it is a valid number in
 * range, shows what is wrong while it is not, and settles the box on blur (empty or invalid → the last good value; out of range → the
 * nearest limit). Arrow Up / Down step it. Use it for every quantity, price, percentage and count.
 */
import { useEffect, useRef, useState } from 'react'

export interface NumberInputProps {
  value: number | null | undefined
  /** Called with a valid number in range, or null when the box is cleared and `allowEmpty` is set. Never with a partial or invalid entry. */
  onChange: (n: number | null) => void
  min?: number
  max?: number
  /** Whole numbers only. */
  integer?: boolean
  /** Arrow-key step (default 1; 0.1 with `decimals={1}`). */
  step?: number
  /** At most this many decimal places (ignored with `integer`). Default: any. */
  decimals?: number
  /** An empty box is a valid answer (the value is "none"). Otherwise it is an error and settles back on blur. */
  allowEmpty?: boolean
  placeholder?: string
  style?: React.CSSProperties
  disabled?: boolean
  id?: string
  'aria-label'?: string
  title?: string
  /** Say what is wrong under the box (default: the box turns red and the reason is its tooltip). */
  hint?: boolean
  className?: string
}

const fmt = (n: number | null | undefined): string => (n === null || n === undefined || Number.isNaN(n) ? '' : String(n))

/** Digits with an optional leading minus and at most one point (a partial entry such as "-" or "2." is not yet a number). */
function looksNumeric(s: string): boolean {
  const body = s.startsWith('-') ? s.slice(1) : s
  let points = 0
  for (const ch of body) {
    if (ch === '.') points += 1
    else if (ch < '0' || ch > '9') return false
  }
  return points <= 1 && body.replace('.', '') !== ''
}

/** What is wrong with `text`, or null when it is a valid entry (empty counts as valid only when allowed). */
export function numberProblem(text: string, o: Pick<NumberInputProps, 'min' | 'max' | 'integer' | 'decimals' | 'allowEmpty'>): string | null {
  const s = text.trim().replace(/,/g, '')
  if (s === '') return o.allowEmpty ? null : 'Enter a number'
  if (!looksNumeric(s)) return 'Enter a number'
  const n = Number(s)
  if (!Number.isFinite(n)) return 'Enter a number'
  if (o.integer && !Number.isInteger(n)) return 'Whole numbers only'
  if (!o.integer && o.decimals !== undefined && (s.split('.')[1]?.length ?? 0) > o.decimals) return `At most ${o.decimals} decimal place${o.decimals === 1 ? '' : 's'}`
  if (o.min !== undefined && n < o.min) return `At least ${o.min}`
  if (o.max !== undefined && n > o.max) return `At most ${o.max}`
  return null
}

const parse = (text: string): number | null => {
  const s = text.trim().replace(/,/g, '')
  return s === '' ? null : Number(s)
}

export function NumberInput({ value, onChange, min, max, integer, step, decimals, allowEmpty, placeholder, style, disabled, id, title, hint, className, ...rest }: NumberInputProps) {
  const [text, setText] = useState(fmt(value))
  const [touched, setTouched] = useState(false)
  const focused = useRef(false)
  const opts = { min, max, integer, decimals, allowEmpty }
  // Follow the value from outside (a different record, a reload, a button elsewhere) unless the person is typing a number that already means it.
  useEffect(() => {
    if (!focused.current || parse(text) !== (value ?? null)) setText(fmt(value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])
  const problem = numberProblem(text, opts)

  function type(next: string) {
    setText(next)
    setTouched(true)
    if (numberProblem(next, opts) === null) onChange(parse(next))
  }
  function settle() {
    focused.current = false
    if (problem === null) return
    const n = parse(text)
    if (n !== null && Number.isFinite(n) && looksNumeric(text.trim().replace(/,/g, ''))) {
      // a number, but out of range or too fine: the nearest allowed value
      let c = n
      if (min !== undefined) c = Math.max(min, c)
      if (max !== undefined) c = Math.min(max, c)
      if (integer) c = Math.round(c)
      else if (decimals !== undefined) c = Number(c.toFixed(decimals))
      setText(fmt(c))
      onChange(c)
    } else setText(fmt(value))                       // nothing usable: back to the last good value
    setTouched(false)
  }
  function key(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
    e.preventDefault()
    const st = step ?? (decimals === 1 ? 0.1 : 1)
    const base = parse(text) ?? value ?? min ?? 0
    let n = Math.round((base + (e.key === 'ArrowUp' ? st : -st)) * 1e6) / 1e6
    if (min !== undefined) n = Math.max(min, n)
    if (max !== undefined) n = Math.min(max, n)
    type(fmt(n))
  }
  const bad = touched && problem !== null
  return (
    <>
      <input id={id} className={className} type="text" inputMode={integer ? 'numeric' : 'decimal'} autoComplete="off" disabled={disabled} placeholder={placeholder}
        value={text} aria-label={rest['aria-label']} aria-invalid={bad || undefined} title={bad ? problem ?? undefined : title}
        onFocus={() => { focused.current = true }} onChange={e => type(e.target.value)} onBlur={settle} onKeyDown={key}
        style={{ ...style, ...(bad ? { borderColor: '#e5484d', outline: '1px solid #e5484d' } : null) }} />
      {hint && bad && <span role="alert" style={{ fontSize: 10.5, color: '#e5484d', textTransform: 'none', letterSpacing: 0, fontWeight: 600 }}>{problem}</span>}
    </>
  )
}
