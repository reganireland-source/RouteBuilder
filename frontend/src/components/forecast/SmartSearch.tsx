/**
 * SmartSearch — the one search box, with a picker that resolves what you type.
 *
 * Typing still searches every field live (names, customers, solutions, cities, countries, cables, routes…).
 * As you type, a picker offers what the text could BE — each row carries the same type badge RouteBuilder's
 * asset search uses (SYSTEM, SEGMENT, POP, CITY, COUNTRY), CITY PAIR, COUNTRY PAIR and SUB-REGION PAIR, plus CUSTOMER, SELLER and the other deal values —
 * and picking one turns it into a proper filter
 * chip — so "C2C" can become the cable system C2C rather than every deal that mentions it, "acme" the customer
 * Acme, "los angeles" the place. Pick as many as you like; each becomes a removable chip and they combine.
 *
 *   Customer · Seller · Architect · Segment · Vertical · Stage    from the deals' own values (with counts)
 *   Cable system · Cable segment                                  from the network
 *   Place                                                         a city or country in the network
 *   PoP · CLS                                                     a PoP or landing station, by name or node id (deals whose circuits terminate there)
 *   Search everything                                             keep it as free text (the default)
 *
 * Keyboard: ↑ ↓ to move, Enter to pick, Esc to close. The query language (owner:priya, prob>=50 …) still works.
 */
// Where it sits: FilterBar renders it. It
// reads the cable, city and PoP lists from SearchRefsContext (the shell fills that once), and the
// deal values with their counts (`facets`) come from the server's last search.
// The suggestions are worked out here in the browser from those lists, so there is no request per
// keystroke. A pick just updates the filters (`onChange`), and the page then asks the server for
// the matching deals.
// Idea: free text still searches everything. The picker is only there so a word can become a
// precise filter.
import { useContext, useMemo, useRef, useState } from 'react'
import type { DealFilters, FacetDim, FacetValue } from '../../types'
import { useTheme } from '../../theme'
import type { Theme } from '../../theme'
import { KIND_ACCENT } from '../AssetSearch'
import { inputStyle } from '../fullViewChrome'
import { cableLabels, plural, popLabels, titleCase } from './forecastUi'
import { SearchRefsContext } from './searchRefs'
import type { SearchRefs } from './searchRefs'
import { codeLabel } from '../../utils/nodeLabel'

type Facets = Record<FacetDim, FacetValue[]> | null

/** What a suggestion is. The first five are RouteBuilder's own asset kinds (same words, same colours). */
type Badge = 'SYSTEM' | 'SEGMENT' | 'POP' | 'CLS' | 'CITY' | 'COUNTRY' | 'CITY PAIR' | 'COUNTRY PAIR' | 'SUB-REGION PAIR' | 'CUSTOMER' | 'SELLER' | 'ARCHITECT' | 'MARKET' | 'VERTICAL' | 'STAGE'

interface Suggestion { key: string; badge: Badge; label: string; sub?: string; apply: Partial<DealFilters> }

// Colours for the chips. The network kinds reuse the colours of RouteBuilder's own asset search, so
// a SYSTEM or a POP looks the same in both apps. The deal values (seller, vertical, stage and so
// on) are grey, except customer.
const BADGE_ACCENT: Record<Badge, (t: Theme) => string> = {
  SYSTEM: KIND_ACCENT.system, SEGMENT: KIND_ACCENT.segment, POP: KIND_ACCENT.node, CLS: KIND_ACCENT.node, CITY: KIND_ACCENT.city, COUNTRY: KIND_ACCENT.country, 'CITY PAIR': KIND_ACCENT.city, 'COUNTRY PAIR': KIND_ACCENT.country, 'SUB-REGION PAIR': KIND_ACCENT.country,
  CUSTOMER: t => t.yellow, SELLER: t => t.textMuted, ARCHITECT: t => t.textMuted, MARKET: t => t.textMuted, VERTICAL: t => t.textMuted, STAGE: t => t.textMuted,
}

/** The type chip: tinted fill and ring, as in RouteBuilder's asset search. */
function TypeBadge({ badge }: { badge: Badge }) {
  const t = useTheme()
  const c = BADGE_ACCENT[badge](t)
  return (
    <span style={{ flexShrink: 0, marginLeft: 'auto', fontSize: 11, fontWeight: 800, letterSpacing: '0.06em', padding: '1px 6px', borderRadius: 3, background: c + '22', border: `1px solid ${c}55`, color: c }}>{badge}</span>
  )
}

// At most this many suggestions of each kind, so one kind can't fill the whole list.
const PER_GROUP = 4   // per kind

// Everything before `token`, or the whole string if it isn't there.
function cutAt(s: string, token: string): string {
  const i = s.indexOf(token)
  return i >= 0 ? s.slice(0, i) : s
}

/** A country's usual name, trimmed so it matches the way the network data spells it. */
function countryName(code: string): string | null {
  try {
    // The browser knows country names in English, e.g. "Hong Kong SAR China". The network data just
    // says "Hong Kong", so we trim the bracket and the SAR.
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code)
    return name ? cutAt(cutAt(name, ' ('), ' SAR').trim() : null
  } catch { return null }
}

/** Short ways of writing a country that the data spells out ("us" and "usa" are the United States). */
// Short ways of writing a country that the data spells out in full.
const COUNTRY_WORDS: Record<string, string> = { us: 'united states', usa: 'united states', america: 'united states', uk: 'united kingdom', britain: 'united kingdom', uae: 'united arab emirates', hk: 'hong kong', korea: 'south korea' }
// Words that only link two places ("Singapore to Tokyo"), so they are not searched for.
const JOINERS = new Set(['to', 'and', 'via', 'v', 'vs', 'between', 'from'])

/** The words of what was typed, with the joiners dropped: "Singapore to Tokyo", "Singapore-Tokyo", "sg ↔ tokyo" → singapore, tokyo. */
function termsOf(text: string): string[][] {
  // Split on spaces, commas, slashes, arrows and dashes, so "Singapore-Tokyo" and "sg ↔ tokyo" both
  // come out as two words.
  const words = text.toLowerCase().split(/[\s,/→↔\-–—|+&]+/).filter(w => w && !JOINERS.has(w))
  return words.map(w => {
    // Two-letter country codes ("sg", "au") only mean a country next to another word: alone they are just letters being typed.
    const code = words.length > 1 && w.length === 2 ? countryName(w.toUpperCase())?.toLowerCase() : undefined
    const alt = COUNTRY_WORDS[w] ?? code
    return alt && alt !== w ? [w, alt] : [w]
  })
}

/**
 * Does `hay` answer what was typed? One word matches anywhere in it ("ngap" finds Singapore); several words must each START a word
 * of it, in any order, so "Singapore Tokyo", "tokyo to singapore" and "sg-tokyo" all find the pair "Singapore ↔ Tokyo".
 */
function has(hay: string, needle: string): boolean {
  const h = hay.toLowerCase()
  const terms = termsOf(needle)
  // One word: it can match anywhere ("ngap" finds Singapore). `needle` is already lower case here.
  if (terms.length <= 1) return h.includes(needle) || (terms[0] ?? []).some(w => h.includes(w))
  const words = h.split(/[^\p{L}\p{N}]+/u)
  return terms.every(alts => alts.some(a => (a.includes(' ') ? h.includes(a) : words.some(w => w.startsWith(a)))))
}

/** Values of one facet that contain the text, minus the ones already picked. */
// Suggestions from one list of the deals' own values (customers, sellers and so on). The server
// gives each value with how many deals have it. Values already picked are left out. Picking one
// adds it to that filter's list.
function fromFacet(badge: Badge, key: keyof DealFilters, facet: FacetValue[] | undefined, text: string, picked: string[], label = (v: string) => v): Suggestion[] {
  return (facet ?? []).filter(f => has(f.value, text) && !picked.includes(f.value)).slice(0, PER_GROUP)
    .map(f => ({ key: `${String(key)}:${f.value}`, badge, label: label(f.value), sub: `${f.count} deal${f.count === 1 ? '' : 's'}`, apply: { [key]: [...picked, f.value] } as Partial<DealFilters> }))
}

// Cable systems and segments, by name or id. We also remember each name in `cableLabels` so the
// filter chip can show the name and not just an id.
function fromCables(refs: SearchRefs, text: string, f: DealFilters): Suggestion[] {
  const systems = refs.systems.filter(s => (has(s.name, text) || has(s.id, text)) && !f.onSystem.includes(s.id)).slice(0, PER_GROUP)
    .map(s => ({ key: `sys:${s.id}`, badge: 'SYSTEM' as const, label: s.name, sub: s.id, apply: { onSystem: [...f.onSystem, s.id] } }))
  const segments = refs.segments.filter(s => (has(s.name, text) || has(s.id, text)) && !f.onSegment.includes(s.id)).slice(0, PER_GROUP)
    .map(s => ({ key: `seg:${s.id}`, badge: 'SEGMENT' as const, label: s.name, sub: refs.systems.find(x => x.id === s.system_id)?.name ?? s.system_id, apply: { onSegment: [...f.onSegment, s.id] } }))
  for (const s of [...systems, ...segments]) cableLabels.set(s.key.slice(4), s.label)
  return [...systems, ...segments]
}

// Cities (each name once, even if several nodes are in it) and countries. A country is matched on
// its English name, which we work out from its code.
function fromPlaces(refs: SearchRefs, text: string, picked: string[]): Suggestion[] {
  const cities = [...new Map(refs.cities.map(c => [c.city.toLowerCase(), c])).values()]
    .filter(c => has(c.city, text) && !picked.includes(c.city)).slice(0, PER_GROUP)
    .map(c => ({ key: `city:${c.city}`, badge: 'CITY' as const, label: c.city, sub: countryName(c.country) ?? c.country, apply: { place: [...picked, c.city] } }))
  const countries = [...new Set(refs.cities.map(c => c.country))].map(code => ({ code, name: countryName(code) })).filter(c => c.name && has(c.name, text) && !picked.includes(c.name))
    .slice(0, 2).map(c => ({ key: `country:${c.code}`, badge: 'COUNTRY' as const, label: c.name!, sub: undefined, apply: { place: [...picked, c.name!] } }))
  return [...cities, ...countries]
}

/** PoPs and landing stations, found by name (first) or node id; picking one filters to the deals whose circuits terminate there. */
function fromPops(refs: SearchRefs, text: string, picked: string[], facet: FacetValue[] | undefined): Suggestion[] {
  // Name matches come first, then id matches, so typing a name is not drowned out by an id that
  // happens to contain it.
  const free = (refs.pops ?? []).filter(p => !picked.includes(p.id))
  const byName = free.filter(p => has(p.name, text))
  const byId = free.filter(p => !byName.includes(p) && has(p.id, text))
  const counts = new Map((facet ?? []).map(f => [f.value, f.count]))
  return [...byName, ...byId].slice(0, PER_GROUP).map(p => {
    // Remember the readable name so the PoP chip can show the id and the name, not only the code.
    popLabels.set(p.id, codeLabel(p.id, p.name))
    const where = [...new Set([p.city, countryName(p.country) ?? p.country].filter(Boolean))].join(', ')
    const deals = counts.get(p.id) ?? 0
    const dealText = deals > 0 ? plural(deals, 'deal') : ''
    return { key: `pop:${p.id}`, badge: p.kind, label: codeLabel(p.id, p.name), sub: [where, dealText].filter(Boolean).join(' · '), apply: { pop: [...picked, p.id] } }
  })
}

/** `owner:priya`, `-stage:lost` — a field term of the query language, typed on purpose. */
// True for things like owner:priya or -stage:lost, a term of the query language. When someone types
// one on purpose we stay out of the way and offer no suggestions.
function isQueryTerm(q: string): boolean {
  const colon = q.indexOf(':')
  return colon > 0 && /^-?[a-z]+$/.test(q.slice(0, colon))
}

/** `people` is false for a viewer who sees only their own deals: customer, seller, architect and stage are other people's values and have no picker for them, so they are not offered. */
// Pure function: the same inputs give the same list. The order matters: when two places are typed we put the
// pairs first (that is what was meant). Otherwise customers, cables, places and PoPs come first and
// the pairs follow.
export function suggestionsFor(text: string, f: DealFilters, facets: Facets, refs: SearchRefs, people = true): Suggestion[] {
  const q = text.trim().toLowerCase()
  if (q.length < 1 || isQueryTerm(q)) return []                // empty, or a query-language term (owner:priya) typed on purpose
  const pairs = [
    ...fromFacet('CITY PAIR', 'cityPair', facets?.city_pair, q, f.cityPair),
    ...fromFacet('COUNTRY PAIR', 'countryPair', facets?.country_pair, q, f.countryPair),
    ...fromFacet('SUB-REGION PAIR', 'subregionPair', facets?.subregion_pair, q, f.subregionPair),
  ]
  const several = termsOf(q).length > 1                        // two places typed: a pair is what is meant, so it goes first
  return [
    ...(several ? pairs : []),
    ...(people ? fromFacet('CUSTOMER', 'customer', facets?.customer, q, f.customer) : []),
    ...fromCables(refs, q, f),
    ...fromPlaces(refs, q, f.place),
    ...fromPops(refs, q, f.pop, facets?.pop),
    ...(several ? [] : pairs),
    ...(people ? fromFacet('SELLER', 'owner', facets?.owner, q, f.owner, titleCase) : []),
    ...(people ? fromFacet('ARCHITECT', 'architect', facets?.architect, q, f.architect, titleCase) : []),
    ...fromFacet('MARKET', 'segment', facets?.segment, q, f.segment),
    ...fromFacet('VERTICAL', 'vertical', facets?.vertical, q, f.vertical),
    ...(people ? fromFacet('STAGE', 'stage', facets?.stage, q, f.stage) : []),
  ]
}

export function SmartSearch({ filters, onChange, facets, people = true }: {
  filters: DealFilters
  onChange: (patch: Partial<DealFilters>) => void
  facets: Facets
  /** False: the viewer sees only their own deals, so other people's values are not offered as picks. */
  people?: boolean
}) {
  const t = useTheme()
  const refs = useContext(SearchRefsContext)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  // Worked out again only when the filters, the facets or the lists change.
  const items = useMemo(() => suggestionsFor(filters.q, filters, facets, refs, people), [filters, facets, refs, people])
  // The list is only shown while the box is open, there is text, and there is something to offer.
  // It closes on blur after a short delay (set on the input), so a click on a suggestion still
  // lands.
  const show = open && filters.q.trim() !== '' && items.length > 0

  // The typed text becomes the picked filter, so the box is ready for the next thing.
  const pick = (s: Suggestion) => { onChange({ q: '', ...s.apply }); setActive(-1); inputRef.current?.focus() }
  // Keyboard: arrows move, Enter picks the highlighted row, Escape closes. With nothing
  // highlighted, Enter does nothing special.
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
        placeholder={people ? 'Search deals, customers, cities, cables, routes…   type, then pick what it is' : 'Search deals, cities, cables, routes…   type, then pick what it is'}
        style={{ ...inputStyle(t), width: '100%' }} />
      {show && (
        <div role="listbox" aria-label="What did you mean?" style={{ position: 'absolute', top: 'calc(100% + 3px)', left: 0, right: 0, zIndex: 40, maxHeight: 340, overflowY: 'auto', background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 8, boxShadow: '0 10px 28px rgba(0,0,0,0.4)', padding: '4px 0' }}>
          <div style={{ padding: '6px 12px', fontSize: 11.5, color: t.textMuted, borderBottom: `1px solid ${t.border}` }}>
            Searching everything for <b style={{ color: t.text }}>“{filters.q.trim()}”</b> — or pick one:
          </div>
          {items.map((s, i) => (
            <div key={s.key} role="option" aria-selected={i === active} tabIndex={-1} onMouseDown={e => { e.preventDefault(); pick(s) }} onMouseEnter={() => setActive(i)}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 12px', cursor: 'pointer', background: i === active ? t.blue + '22' : 'transparent', borderBottom: i < items.length - 1 ? `1px solid ${t.border}` : 'none' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.label}</div>
                {s.sub && <div style={{ fontSize: 11, color: t.textFaint, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.sub}</div>}
              </div>
              <TypeBadge badge={s.badge} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
