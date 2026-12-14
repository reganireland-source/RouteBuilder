/**
 * The route search of the Price tab: one box, and a floating list of the routes with demand, grouped under a heading when they have a parent
 * (city pairs and country pairs sit under their sub-region pair). Typing narrows the list; ↑ ↓ Enter Esc work. It replaces a plain dropdown
 * of every route, which was long, hard to search and not in the app's theme.
 */
// Used by: the Price tab in AnalyticsTab. It is the same kind of box as the segment search (SegmentPicker.tsx): written by hand so it matches
// the other searches, with the list drawn in the theme's panel colours. For routes with no parent (a cable, a segment, a PoP) the list is flat.
import { useId, useMemo, useRef, useState } from 'react'
import type { DemandGroup } from '../../types'
import type { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'
import { NavIcon } from './NavIcon'
import { plural } from './forecastUi'

type T = ReturnType<typeof useTheme>
const ellipsis: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

// A route matches when every word typed appears in its name or in the heading it is under, so "perth sing" or "oceania singapore" both work.
export function matchRoutes(options: DemandGroup[], query: string): DemandGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return options
  return options.filter(g => {
    const hay = `${g.label} ${g.parent ?? ''}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

// The list as rows: a heading row whenever the parent changes, then the routes. Routes keep the order they came in (biggest demand first), so
// the headings come out biggest first too. `index` is the position among the routes only, which is what the keyboard moves through.
type Item = { kind: 'head'; label: string } | { kind: 'route'; g: DemandGroup; index: number }
export function listItems(hits: DemandGroup[]): Item[] {
  const parents: string[] = []
  for (const g of hits) if (g.parent && !parents.includes(g.parent)) parents.push(g.parent)
  const items: Item[] = []
  let index = 0
  const add = (g: DemandGroup) => { items.push({ kind: 'route', g, index }); index += 1 }
  if (parents.length === 0) { hits.forEach(add); return items }
  for (const p of parents) {
    items.push({ kind: 'head', label: p })
    hits.filter(g => g.parent === p).forEach(add)
  }
  hits.filter(g => !g.parent).forEach(add)                       // any with no parent go last, with no heading
  return items
}

export function RoutePicker({ t, options, selected, noun, onPick }: { t: T; options: DemandGroup[]; selected: string; noun: string; onPick: (key: string) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [rawActive, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const uid = useId()
  const hits = useMemo(() => matchRoutes(options, query), [options, query])
  const items = useMemo(() => listItems(hits), [hits])
  const routes = useMemo(() => items.filter((i): i is Extract<Item, { kind: 'route' }> => i.kind === 'route').map(i => i.g), [items])
  const current = options.find(g => g.key === selected)
  const active = rawActive < routes.length ? rawActive : 0
  const typed = query.trim().length > 0

  const pick = (g: DemandGroup) => { onPick(g.key); setQuery(''); setOpen(false); setActive(0); inputRef.current?.blur() }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); return }
    if (!open || routes.length === 0) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, routes.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(routes[active]) }
  }
  const panel: React.CSSProperties = { position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 1300, background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 6, maxHeight: 380, overflowY: 'auto', boxShadow: '0 8px 24px rgba(0,0,0,0.25)' }

  return (
    <div style={{ position: 'relative', flex: '1 1 300px', minWidth: 240, maxWidth: 560 }}>
      <input ref={inputRef} role="combobox" aria-expanded={open} aria-controls={`route-list-${uid}`} aria-activedescendant={open && routes.length ? `route-opt-${uid}-${active}` : undefined} aria-autocomplete="list"
        aria-label="Find a route" placeholder={current ? `${current.label} — search to change` : `Search ${noun}…`}
        value={query} onChange={e => { setQuery(e.target.value); setOpen(true); setActive(0) }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
        style={{ ...inputStyle(t), width: '100%', boxSizing: 'border-box' }} />
      {open && (
        <div id={`route-list-${uid}`} role="listbox" aria-label="Routes" style={panel}>
          {routes.length === 0 && <div style={{ padding: '9px 12px', fontSize: 12, color: t.textFaint }}>{typed ? `No route matches “${query.trim()}”` : 'No demand on any route yet'}</div>}
          {items.map(it => it.kind === 'head' ? (
            <div key={`h-${it.label}`} style={{ position: 'sticky', top: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px', fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: t.textMuted, background: t.bgDeep, borderBottom: `1px solid ${t.border}` }}>
              <NavIcon id="market" size={12} />{it.label}
            </div>
          ) : (
            // mousedown, not click: the input's blur would otherwise close the list before the click landed.
            <div key={it.g.key} id={`route-opt-${uid}-${it.index}`} role="option" aria-selected={it.g.key === selected} onMouseDown={e => { e.preventDefault(); pick(it.g) }} onMouseEnter={() => setActive(it.index)}
              style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px 6px 16px', cursor: 'pointer', background: it.index === active ? t.bgDeep : 'transparent', borderBottom: `1px solid ${t.border}` }}>
              <span style={{ ...ellipsis, flex: 1, fontSize: 13, fontWeight: it.g.key === selected ? 800 : 600, color: t.text }}>{it.g.label}</span>
              <span style={{ flexShrink: 0, fontSize: 11, color: t.textFaint }}>{plural(it.g.deals, 'deal')}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
