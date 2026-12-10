/**
 * FacetPicker — a filter button that opens a searchable multi-select.
 *
 * Built for long lists (100 sellers, 50 architects, dozens of verticals): type
 * to narrow, tick any number of values, each shows how many deals it would
 * give with every OTHER filter applied (the server computes these counts, so
 * a value that would return nothing shows 0 and is dimmed). Values already
 * ticked stay in the list even when the other filters have emptied them, so
 * they can always be removed.
 */
// Used by: FilterBar, once per filter. It holds only its own open / search text. The ticked values
// and the counts belong to the parent. The one idea: counts are for 'what you would get if you ticked
// this, with every other filter kept', which is why some rows show 0.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FacetValue } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'

// Most rows drawn at once. The list can be hundreds long, so we draw the first 150 and ask the
// user to type to narrow. This keeps the dropdown quick.
const MAX_SHOWN = 150

// The tag ('CRM' or 'RB') says who owns the field. CRM fields are replaced by every weekly import,
// RB ones are kept (BR-27). The counts in `options` come from the server and already take every
// other filter into account. We only draw them, we do not work them out here.
export function FacetPicker({ label, options, selected, onChange, format, blankCount, disabled, hint, tag }: {
  label: string
  options: FacetValue[]
  selected: string[]
  onChange: (values: string[]) => void
  /** Display text for a stored value (e.g. title-case a seller). */
  format?: (value: string) => string
  /** Deals with no value for this field — shown as "(none)" information. */
  blankCount?: number
  disabled?: boolean
  hint?: string
  /** Where the values come from: 'CRM' (read-only, replaced weekly) or 'RB' (RouteBuilder's own). */
  tag?: 'CRM' | 'RB'
}) {
  const t = useTheme()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const ref = useRef<HTMLDivElement>(null)
  // Stored values (like a seller's login) can look ugly, so the caller may give a display function.
  const show = format ?? ((v: string) => v)

  // Close the dropdown on a click outside it, or on Escape. Escape is caught in the capture phase
  // and stopped, so it only closes this list and does not also close a panel behind it. The cleanup
  // removes both listeners when it closes, so nothing is left hanging.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true) }
  }, [open])

  // Build the visible rows. Anything ticked but missing from the server's options (because the other
  // filters now return nothing for it) is added back with a count of 0. If we dropped it, the user
  // could not untick it. Then apply the text search.
  const rows = useMemo(() => {
    const known = new Set(options.map(o => o.value))
    const merged = [...selected.filter(v => !known.has(v)).map(v => ({ value: v, count: 0 })), ...options]
    const q = text.trim().toLowerCase()
    return merged.filter(o => !q || show(o.value).toLowerCase().includes(q))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, selected, text])

  // Tick or untick a value.
  const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter(x => x !== v) : [...selected, v])
  const active = selected.length > 0

  return (
    <div ref={ref} style={{ position: 'relative', flex: '0 0 auto' }}>
      <button type="button" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} title={hint}
        onClick={() => { setOpen(!open); setText('') }}
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 6, fontSize: 12, fontFamily: 'inherit', cursor: disabled ? 'default' : 'pointer',
          border: `1px solid ${active ? t.blue : t.border}`, background: active ? t.blue + '1f' : t.bgInput, color: active ? t.blue : t.text, opacity: disabled ? 0.5 : 1,
        }}>
        {label}
        {tag && <span aria-label={tag === 'CRM' ? 'from the CRM' : 'RouteBuilder'} style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', opacity: 0.75 }}>{tag}</span>}
        {active && <span style={{ fontSize: 11, fontWeight: 800, background: t.blue, color: t.bgBase, borderRadius: 8, padding: '0 6px' }}>{selected.length}</span>}
        <span aria-hidden style={{ fontSize: 11, opacity: 0.7 }}>▾</span>
      </button>
      {open && (
        <div role="listbox" aria-multiselectable aria-label={label} style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 20, width: 280, maxWidth: '86vw', background: t.bgPanel, border: `1px solid ${t.border}`,
          borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column',
        }}>
          <div style={{ padding: 8, borderBottom: `1px solid ${t.border}`, display: 'flex', gap: 6 }}>
            <input autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={`Search ${label.toLowerCase()}…`} style={{ ...inputStyle(t), flex: 1 }} />
            {active && <button type="button" onClick={() => onChange([])} style={{ background: 'none', border: 'none', color: t.blue, fontSize: 12, cursor: 'pointer' }}>Clear</button>}
          </div>
          <div style={{ maxHeight: 300, overflowY: 'auto', padding: '4px 0' }}>
            {rows.length === 0 && <div style={{ padding: '10px 12px', fontSize: 12, color: t.textFaint }}>{options.length === 0 ? 'No values.' : 'Nothing matches.'}</div>}
            {rows.slice(0, MAX_SHOWN).map(o => (
              <label key={o.value} role="option" aria-selected={selected.includes(o.value)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 12px', fontSize: 12.5, color: o.count === 0 && !selected.includes(o.value) ? t.textFaint : t.text, cursor: 'pointer' }}>
                <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} />
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{show(o.value)}</span>
                <span style={{ fontSize: 11, color: t.textFaint, fontVariantNumeric: 'tabular-nums' }}>{o.count}</span>
              </label>
            ))}
            {rows.length > MAX_SHOWN && <div style={{ padding: '6px 12px', fontSize: 11, color: t.textFaint }}>Showing {MAX_SHOWN} of {rows.length} — type to narrow.</div>}
          </div>
          {blankCount ? <div style={{ padding: '6px 12px', fontSize: 11, color: t.textFaint, borderTop: `1px solid ${t.border}` }}>{blankCount} deal{blankCount === 1 ? '' : 's'} have no value for this.</div> : null}
        </div>
      )}
    </div>
  )
}
