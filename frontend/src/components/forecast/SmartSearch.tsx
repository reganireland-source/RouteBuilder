/**
 * SmartSearch — the one search box, with a picker that resolves what you type.
 *
 * Typing still searches every field live (names, customers, solutions, cities, countries, cables, routes…).
 * As you type, a picker offers what the text could BE, grouped, and picking one turns it into a proper filter
 * chip — so "C2C" can become the cable system C2C rather than every deal that mentions it, "acme" the customer
 * Acme, "los angeles" the place. Pick as many as you like; each becomes a removable chip and they combine.
 *
 *   Customer · Seller · Architect · Segment · Vertical · Stage    from the deals' own values (with counts)
 *   Cable system · Cable segment                                  from the network
 *   Place                                                         a city or country in the network
 *   Search everything                                             keep it as free text (the default)
 *
 * Keyboard: ↑ ↓ to move, Enter to pick, Esc to close. The query language (owner:priya, prob>=50 …) still works.
 */
import { useContext, useMemo, useRef, useState } from 'react'
import type { DealFilters, FacetDim, FacetValue } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'
import { cableLabels, titleCase } from './forecastUi'
import { SearchRefsContext } from './searchRefs'
import type { SearchRefs } from './searchRefs'

type Facets = Record<FacetDim, FacetValue[]> | null

interface Suggestion { key: string; group: string; label: string; sub?: string; apply: Partial<DealFilters> }

const PER_GROUP = 4

function cutAt(s: string, token: string): string {
  const i = s.indexOf(token)
  return i >= 0 ? s.slice(0, i) : s
}

/** A country's usual name, trimmed so it matches the way the network data spells it. */
function countryName(code: string): string | null {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code)
    return name ? cutAt(cutAt(name, ' ('), ' SAR').trim() : null
  } catch { return null }
}

function has(hay: string, needle: string): boolean { return hay.toLowerCase().includes(needle) }

/** Values of one facet that contain the text, minus the ones already picked. */
function fromFacet(group: string, key: keyof DealFilters, facet: FacetValue[] | undefined, text: string, picked: string[], label = (v: string) => v): Suggestion[] {
  return (facet ?? []).filter(f => has(f.value, text) && !picked.includes(f.value)).slice(0, PER_GROUP)
    .map(f => ({ key: `${String(key)}:${f.value}`, group, label: label(f.value), sub: `${f.count} deal${f.count === 1 ? '' : 's'}`, apply: { [key]: [...picked, f.value] } as Partial<DealFilters> }))
}

function fromCables(refs: SearchRefs, text: string, f: DealFilters): Suggestion[] {
  const systems = refs.systems.filter(s => (has(s.name, text) || has(s.id, text)) && !f.onSystem.includes(s.id)).slice(0, PER_GROUP)
    .map(s => ({ key: `sys:${s.id}`, group: 'Cable system', label: s.name, sub: s.id, apply: { onSystem: [...f.onSystem, s.id] } }))
  const segments = refs.segments.filter(s => (has(s.name, text) || has(s.id, text)) && !f.onSegment.includes(s.id)).slice(0, PER_GROUP)
    .map(s => ({ key: `seg:${s.id}`, group: 'Cable segment', label: s.name, sub: s.system_id, apply: { onSegment: [...f.onSegment, s.id] } }))
  for (const s of [...systems, ...segments]) cableLabels.set(s.key.slice(4), s.label)
  return [...systems, ...segments]
}

function fromPlaces(refs: SearchRefs, text: string, picked: string[]): Suggestion[] {
  const cities = [...new Map(refs.cities.map(c => [c.city.toLowerCase(), c])).values()]
    .filter(c => has(c.city, text) && !picked.includes(c.city)).slice(0, PER_GROUP)
    .map(c => ({ key: `city:${c.city}`, group: 'Place', label: c.city, sub: `${countryName(c.country) ?? c.country} · city`, apply: { place: [...picked, c.city] } }))
  const countries = [...new Set(refs.cities.map(c => c.country))].map(code => ({ code, name: countryName(code) })).filter(c => c.name && has(c.name, text) && !picked.includes(c.name))
    .slice(0, 2).map(c => ({ key: `country:${c.code}`, group: 'Place', label: c.name!, sub: 'country', apply: { place: [...picked, c.name!] } }))
  return [...cities, ...countries]
}

/** `owner:priya`, `-stage:lost` — a field term of the query language, typed on purpose. */
function isQueryTerm(q: string): boolean {
  const colon = q.indexOf(':')
  return colon > 0 && /^-?[a-z]+$/.test(q.slice(0, colon))
}

export function suggestionsFor(text: string, f: DealFilters, facets: Facets, refs: SearchRefs): Suggestion[] {
  const q = text.trim().toLowerCase()
  if (q.length < 1 || isQueryTerm(q)) return []                // empty, or a query-language term (owner:priya) typed on purpose
  return [
    ...fromFacet('Customer', 'customer', facets?.customer, q, f.customer),
    ...fromCables(refs, q, f),
    ...fromPlaces(refs, q, f.place),
    ...fromFacet('Seller', 'owner', facets?.owner, q, f.owner, titleCase),
    ...fromFacet('Architect', 'architect', facets?.architect, q, f.architect, titleCase),
    ...fromFacet('Segment', 'segment', facets?.segment, q, f.segment),
    ...fromFacet('Vertical', 'vertical', facets?.vertical, q, f.vertical),
    ...fromFacet('Stage', 'stage', facets?.stage, q, f.stage),
  ]
}

export function SmartSearch({ filters, onChange, facets }: {
  filters: DealFilters
  onChange: (patch: Partial<DealFilters>) => void
  facets: Facets
}) {
  const t = useTheme()
  const refs = useContext(SearchRefsContext)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const items = useMemo(() => suggestionsFor(filters.q, filters, facets, refs), [filters, facets, refs])
  const show = open && filters.q.trim() !== '' && items.length > 0

  // The typed text becomes the picked filter, so the box is ready for the next thing.
  const pick = (s: Suggestion) => { onChange({ q: '', ...s.apply }); setActive(-1); inputRef.current?.focus() }
  const onKey = (e: React.KeyboardEvent) => {
    if (!show) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(items.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(-1, a - 1)) }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(items[active]) }
    else if (e.key === 'Escape') setOpen(false)
  }
  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
      <input ref={inputRef} type="search" value={filters.q} aria-label="Search deals" aria-autocomplete="list" aria-expanded={show}
        onChange={e => { onChange({ q: e.target.value }); setOpen(true); setActive(-1) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={onKey}
        placeholder="Search deals, customers, cities, cables, routes…   type, then pick what it is"
        style={{ ...inputStyle(t), width: '100%' }} />
      {show && (
        <div role="listbox" aria-label="What did you mean?" style={{ position: 'absolute', top: 'calc(100% + 3px)', left: 0, right: 0, zIndex: 40, maxHeight: 340, overflowY: 'auto', background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 8, boxShadow: '0 10px 28px rgba(0,0,0,0.4)', padding: '4px 0' }}>
          <div style={{ padding: '6px 12px', fontSize: 11.5, color: t.textMuted, borderBottom: `1px solid ${t.border}` }}>
            Searching everything for <b style={{ color: t.text }}>“{filters.q.trim()}”</b> — or pick what it is:
          </div>
          {items.map((s, i) => {
            const head = i === 0 || items[i - 1].group !== s.group
            return (
              <div key={s.key}>
                {head && <div style={{ padding: '6px 12px 2px', fontSize: 10, fontWeight: 800, letterSpacing: '0.07em', textTransform: 'uppercase', color: t.textFaint }}>{s.group}</div>}
                <div role="option" aria-selected={i === active} tabIndex={-1} onMouseDown={e => { e.preventDefault(); pick(s) }} onMouseEnter={() => setActive(i)}
                  style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '5px 12px', cursor: 'pointer', background: i === active ? t.blue + '22' : 'transparent', fontSize: 12.5, color: t.text }}>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.label}</span>
                  {s.sub && <span style={{ fontSize: 11, color: t.textFaint, whiteSpace: 'nowrap' }}>{s.sub}</span>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
