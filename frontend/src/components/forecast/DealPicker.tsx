/**
 * DealPicker — find one deal among thousands by typing. Used where a deal has
 * to be chosen (merge a pre-opportunity into its CRM opportunity, link deals).
 * It asks the server for the best 12 matches as you type (same search language
 * as the Deals list), never the whole list. Deals under NDA the viewer cannot
 * read do not appear.
 */
// Where it sits: a small reusable piece. LinkedTab uses it to add deals to a linked group, and
// OpportunityEditor uses it to pick the CRM deal to merge a pre-opportunity into.
// It calls api.searchDeals, the same search the Deals list uses (BR-29: the browser never loads the
// whole book, only a page).
// Idea: the search runs on the server and we only ask for 12 rows, so it stays fast with thousands
// of deals.
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { DealRow } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'
import { errText, titleCase } from './forecastUi'

// `extra` adds server filters (for example only CRM deals that are not linked yet). `exclude` hides
// deals already chosen, so you can't pick the same one twice.
export function DealPicker({ onPick, extra, placeholder, exclude }: {
  onPick: (deal: DealRow) => void
  /** Extra server filters, e.g. { source: 'crm', linked: false }. */
  extra?: Record<string, string | boolean>
  placeholder?: string
  /** Ids to leave out (already chosen). */
  exclude?: string[]
}) {
  const t = useTheme()
  const [text, setText] = useState('')
  const [rows, setRows] = useState<DealRow[]>([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // `extra` is a new object on every render. We turn it into a string so the search below only re-
  // runs when its contents really change.
  const extraKey = JSON.stringify(extra ?? {})
  // Redacted rows are NDA deals the viewer may not read. Picking one would be useless, so we drop
  // them.
  const accept = (items: DealRow[]) => { setRows(items.filter(d => !d.redacted)); setError(null) }

  useEffect(() => {
    if (!open) return
    let alive = true
    // Wait 220 ms after the last keystroke before asking the server, so we don't fire a request per
    // letter. With nothing typed we show the most recently updated deals; once there is text, the
    // biggest demand first.
    const timer = setTimeout(() => {
      const p = new URLSearchParams({ q: text.trim(), limit: '12', facets: 'false', sort: text.trim() ? 'demand' : 'updated', dir: 'desc' })
      for (const [k, v] of Object.entries(JSON.parse(extraKey) as Record<string, string | boolean>)) p.set(k, String(v))
      api.searchDeals(p.toString())
        .then(r => { if (alive) accept(r.items) })
        .catch(e => { if (alive) setError(errText(e)) })
    }, 220)
    // `alive` stops an old, slow answer from overwriting a newer one after the text has moved on.
    return () => { alive = false; clearTimeout(timer) }
  }, [text, open, extraKey])

  useEffect(() => {
    if (!open) return
    // Click anywhere outside the box closes the list.
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const shown = rows.filter(r => !(exclude ?? []).includes(r.id))
  return (
    <div ref={box} style={{ position: 'relative', flex: 1, minWidth: 200 }}>
      <input value={text} onFocus={() => setOpen(true)} onChange={e => { setText(e.target.value); setOpen(true) }}
        placeholder={placeholder ?? 'Search deals by name, customer, ID, seller…'} aria-label="Find a deal" style={{ ...inputStyle(t), width: '100%' }} />
      {open && (
        <div role="listbox" style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 20, background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.35)', maxHeight: 320, overflowY: 'auto' }}>
          {error && <div style={{ padding: 10, fontSize: 12, color: t.red }}>⚠ {error}</div>}
          {!error && shown.length === 0 && <div style={{ padding: 10, fontSize: 12, color: t.textFaint }}>No matching deals.</div>}
          {shown.map(d => (
            <button key={d.id} type="button" role="option" aria-selected={false} onClick={() => { onPick(d); setText(''); setOpen(false) }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', borderBottom: `1px solid ${t.border}`, background: 'transparent', cursor: 'pointer', fontFamily: 'inherit' }}>
              <div style={{ fontSize: 12.5, fontWeight: 600, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</div>
              <div style={{ fontSize: 11, color: t.textFaint }}>{[d.code, d.customer, d.owner ? titleCase(d.owner) : null, d.stage].filter(Boolean).join(' · ')}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
