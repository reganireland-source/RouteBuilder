/**
 * FilterBar — the one set of controls for narrowing deals, used by the Deals
 * list and by the Analytics slice so both always mean the same thing.
 *
 *   • a search box with a small query language (words, "phrases", field:value,
 *     -exclude, prob>=50) and a built-in help panel with click-to-insert examples
 *   • filter pickers per dimension — Segment, Vertical, Seller, Architect,
 *     Stage, Enrichment, Close quarter … each showing live counts
 *   • active filters as removable chips, and Clear all
 *
 * Counts come from the server (facets), computed with every other filter
 * applied. People and stage filters are for Forecasting Management only
 * (`people`), matching what the server allows.
 */
// Used by: the Deals list, SliceBar (Dashboard, Analytics, Pipeline, Leads) and MapSliceSearch.
// The filters are held by the caller. This file only draws them and reports changes. The facet
// counts come from a server search, so they match the list being shown (BR-29, BR-54).
import { useContext, useState } from 'react'
import type { DealFilters, FacetDim, FacetValue } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle } from '../fullViewChrome'
import { FacetPicker } from './FacetPicker'
import { SmartSearch } from './SmartSearch'
import { EMPTY_FILTERS, ENRICHMENT, activeFilterCount, cableLabels, enrichRunLabel, filtersActive, pipeLabel, popLabel, rememberPops, titleCase } from './forecastUi'
import { leadLabel, useLeadCatalogue } from './leadCatalogue'
import { SearchRefsContext } from './searchRefs'

type T = ReturnType<typeof useTheme>
type Facets = Record<FacetDim, FacetValue[]> | null

// Display names for stored values. The server stores short codes (crm, fibre, lost ...) and
// the pickers and chips show these friendlier words. Anything not listed shows as stored.
const SOURCE_LABEL: Record<string, string> = { crm: 'CRM', pre_opportunity: 'Pre-opportunity' }
const SERVICE_LABEL: Record<string, string> = { fibre: 'Dark', spectrum: 'Spectrum', lit: 'Lit' }
const STATUS_LABEL: Record<string, string> = { open: 'Open', won: 'Won', lost: 'Lost', absent: 'Absent from CRM', merged: 'Merged', retired: 'Retired' }
const LEVEL_FORMAT = (v: string) => (v in ENRICHMENT ? `${ENRICHMENT[v as keyof typeof ENRICHMENT].icon} ${ENRICHMENT[v as keyof typeof ENRICHMENT].label}` : v)

// One filter picker. dim is the facet name the server sends back, key is the field on DealFilters
// it edits. people = only for viewers who may filter by people (Forecasting Management).
// more = hidden behind "More filters". tag says who owns the field: CRM (replaced by every
// weekly import) or RB (RouteBuilder's own, kept).
interface PickerDef {
  dim: FacetDim
  key: keyof DealFilters
  label: string
  format?: (v: string) => string
  people?: boolean
  more?: boolean
  tag?: 'CRM' | 'RB'
}

// The list of pickers, in the order they appear. To add a filter you add a line here, plus the
// matching dimension on the server and a field on DealFilters. The chips below are built from
// this same list, so a picker and its chip can't drift apart.
const PICKERS: PickerDef[] = [
  { dim: 'customer', key: 'customer', label: 'Customer', people: true, tag: 'CRM' },
  { dim: 'city_pair', key: 'cityPair', label: 'City pair', tag: 'RB' },
  { dim: 'country_pair', key: 'countryPair', label: 'Country pair', tag: 'RB' },
  { dim: 'subregion_pair', key: 'subregionPair', label: 'Sub-region pair', tag: 'RB' },
  { dim: 'pop', key: 'pop', label: 'Handoff PoP', format: popLabel, tag: 'RB' },
  { dim: 'pop_route', key: 'popRoute', label: 'Handoff or transit PoP', format: popLabel, tag: 'RB' },
  { dim: 'segment', key: 'segment', label: 'Segment', tag: 'CRM' },
  { dim: 'vertical', key: 'vertical', label: 'Vertical', tag: 'CRM' },
  { dim: 'owner', key: 'owner', label: 'Seller', format: titleCase, people: true, tag: 'CRM' },
  { dim: 'architect', key: 'architect', label: 'Architect', format: titleCase, people: true },
  { dim: 'stage', key: 'stage', label: 'Stage', people: true, tag: 'CRM' },
  { dim: 'pipe', key: 'pipe', label: 'Pipe stage', format: pipeLabel, tag: 'RB' },
  { dim: 'level', key: 'level', label: 'Enrichment', format: LEVEL_FORMAT, tag: 'RB' },
  { dim: 'enrich', key: 'enrich', label: 'Auto-enrichment', format: enrichRunLabel, tag: 'RB' },
  { dim: 'quarter', key: 'quarter', label: 'Close quarter', tag: 'CRM' },
  { dim: 'commit', key: 'commit', label: 'Commit', people: true, more: true, tag: 'CRM' },
  { dim: 'status', key: 'status', label: 'Status', format: v => STATUS_LABEL[v] ?? v, more: true, tag: 'CRM' },
  { dim: 'source', key: 'source', label: 'Source', format: v => SOURCE_LABEL[v] ?? v, more: true },
  { dim: 'service', key: 'service', label: 'Service', format: v => SERVICE_LABEL[v] ?? v, more: true, tag: 'RB' },
  { dim: 'lead_family', key: 'leadFamily', label: 'Driver', format: leadLabel, more: true, tag: 'RB' },
  { dim: 'lead_type', key: 'leadType', label: 'Lead type', format: leadLabel, more: true, tag: 'RB' },
  { dim: 'evidence', key: 'evidence', label: 'Evidence', format: leadLabel, more: true, tag: 'RB' },
]

// The click-to-insert examples in the search help. Each one is a real query the server's search
// understands (BR-46), so if the search syntax changes, change these too.
const EXAMPLES: [string, string][] = [
  ['tokyo bank', 'every word must match — then pick what it is (customer, cable, place…)'],
  ['"global rfp"', 'an exact phrase'],
  ['owner:priya', 'one field — also customer, sa, stage, segment, vertical, id, solution, notes'],
  ['country:australia', 'where a deal goes or passes — also city:, node:, place:'],
  ['cable:eac', 'a cable system or segment on its routes — also system:'],
  ['route:primary', 'circuit and option labels — also circuit:'],
  ['400g', 'service: lit, fibre, spectrum, bandwidth, protected'],
  ['-lost', 'leave out deals matching this'],
  ['vertical:bfsi -stage:closed', 'combine them freely'],
  ['prob>=50', 'probability (also <, <=, >, =)'],
  ['gbps>=400', 'weighted lit demand; fp>=1 for fibre pairs'],
  ['lead:rfp', 'manual signals by type (also family:, evidence:, competitor:)'],
  ['evidence:rumour', 'how sure we are the signal is real'],
]

// This is a controlled component. The filters live in the parent (the Deals page, or the
// shared slice for Analytics and the Map) and we only report changes with onChange(patch).
// That is how the Deals list and the Analytics slice always mean the same thing.
// Three shapes: full (search plus pickers), compact (search and one Filters button, for lists
// that need the room) and searchOnly (just the search and chips, used on the map).
export function FilterBar({ filters, onChange, facets, blank, people, compact = false, searchOnly = false }: {
  filters: DealFilters
  onChange: (patch: Partial<DealFilters>) => void
  facets: Facets
  blank?: Record<FacetDim, number> | null
  /** May the viewer filter by seller, architect, stage, commit status and free text? */
  people: boolean
  /** Search plus one "Filters" button; the pickers open on request (for lists that need the room). */
  compact?: boolean
  /** Just the smart search and the chips of what it picked — no pickers (the map's slicer). */
  searchOnly?: boolean
}) {
  const t = useTheme()
  useLeadCatalogue()                       // labels for the driver / type / evidence filters
  const popRefs = useContext(SearchRefsContext).pops
  rememberPops(facets?.pop, popRefs)   // names for the PoP pickers and their chips
  rememberPops(facets?.pop_route, popRefs)
  const [help, setHelp] = useState(false)
  const [more, setMore] = useState(false)
  const [open, setOpen] = useState(false)
  // Pickers show unless it is search-only, and in compact mode only after the Filters button is pressed.
  const showPickers = !searchOnly && (!compact || open)
  // Hide people-only pickers from viewers who may not use them. The server refuses them as well,
  // this just stops us offering something that would fail. 'More filters' ones wait until asked.
  const shownPickers = PICKERS.filter(p => (people || !p.people) && (!p.more || more))
  // How many filters are on right now, for the count on the buttons.
  const n = activeFilterCount(filters)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* The search is for everyone; a viewer who sees only their own deals is simply not offered other people's values. */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', position: 'relative' }}>
        <SmartSearch filters={filters} onChange={onChange} facets={facets} people={people} />
        <button type="button" onClick={() => setHelp(!help)} aria-expanded={help} title="Search help" style={{ ...iconBtn(t), padding: '4px 10px' }}>?</button>
        {compact && !searchOnly && (
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} style={{ ...iconBtn(t, n ? t.blue : undefined), padding: '4px 10px', whiteSpace: 'nowrap' }}>
            Filters{n ? ` (${n})` : ''} {open ? '▴' : '▾'}
          </button>
        )}
        {help && (
          <div role="dialog" aria-label="Search help" style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 20, width: 'min(460px, 92vw)', background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.35)', padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 12, color: t.textMuted }}>Every word must match. Click an example to try it.</div>
            {EXAMPLES.map(([ex, what]) => (
              <button key={ex} type="button" onClick={() => { onChange({ q: (filters.q ? filters.q + ' ' : '') + ex }); setHelp(false) }}
                style={{ display: 'flex', gap: 10, alignItems: 'baseline', textAlign: 'left', background: 'none', border: 'none', padding: '2px 0', cursor: 'pointer', fontFamily: 'inherit' }}>
                <code style={{ fontSize: 12, color: t.blue, minWidth: 150 }}>{ex}</code><span style={{ fontSize: 11.5, color: t.textMuted }}>{what}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {showPickers && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {shownPickers.map(p => (
          <FacetPicker key={p.dim} label={p.label} options={facets?.[p.dim] ?? []} selected={filters[p.key] as string[]}
            onChange={v => onChange({ [p.key]: v } as Partial<DealFilters>)} format={p.format} blankCount={blank?.[p.dim]} tag={p.tag} />
        ))}
        <button type="button" onClick={() => setMore(!more)} aria-expanded={more} style={{ ...iconBtn(t), padding: '4px 10px', fontSize: 12 }}>{more ? 'Fewer filters' : 'More filters'}</button>
        {filtersActive(filters) && (
          <button type="button" onClick={() => onChange({ ...EMPTY_FILTERS })}
            style={{ background: 'none', border: 'none', color: t.blue, fontSize: 12, cursor: 'pointer' }}>Clear all{n ? ` (${n})` : ''}</button>
        )}
      </div>}
      {showPickers && more && <MoreFilters t={t} filters={filters} onChange={onChange} />}
      <Chips t={t} filters={filters} onChange={onChange} people={people} />
    </div>
  )
}

// The extra filters that are not lists of values: a probability range and a few yes / no / any
// switches. They are kept apart from the pickers because they have no counts to show.
function MoreFilters({ t, filters, onChange }: { t: T; filters: DealFilters; onChange: (p: Partial<DealFilters>) => void }) {
  // A three-way switch: Any (empty string), yes or no. The empty string means 'not filtering'.
  const tri = (label: string, key: 'nda' | 'linked' | 'inForecast' | 'protectedOnly' | 'watchlist' | 'stale', yes: string, no: string) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}
      <select value={filters[key]} onChange={e => onChange({ [key]: e.target.value } as Partial<DealFilters>)} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400 }}>
        <option value="">Any</option><option value="yes">{yes}</option><option value="no">{no}</option>
      </select>
    </label>
  )
  // A fixed set of probability steps to choose from, so nobody types a percentage (BR-52).
  const num = (label: string, key: 'probMin' | 'probMax') => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}
      <select value={filters[key]} onChange={e => onChange({ [key]: e.target.value } as Partial<DealFilters>)} style={{ ...inputStyle(t), width: 84, textTransform: 'none', fontWeight: 400 }}>
        <option value="">Any</option>
        {[0, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 100].map(n => <option key={n} value={String(n)}>{n}%</option>)}
      </select>
    </label>
  )
  return (
    <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', padding: '8px 10px', borderRadius: 8, background: t.bgDeep }}>
      {num('Probability from', 'probMin')}{num('to', 'probMax')}
      {tri('NDA', 'nda', 'Under NDA', 'Not NDA')}
      {tri('Linked deals', 'linked', 'Linked', 'Not linked')}
      {tri('In forecast', 'inForecast', 'In the forecast', 'Not in the forecast')}
      {tri('Protection', 'protectedOnly', 'Has protected solutions', 'Unprotected only')}
      {tri('Watchlist', 'watchlist', 'On the watchlist', 'Not on the watchlist')}
      {tri('Staleness', 'stale', 'Stale signals', 'Not stale')}
    </div>
  )
}

/** Chips for places picked in the smart search, and for the cable a map pick carried across (a segment or a whole cable system). */
function cableChips(filters: DealFilters, onChange: (p: Partial<DealFilters>) => void): { key: string; text: string; remove: () => void }[] {
  const name = (v: string) => cableLabels.get(v) ?? v
  return [
    ...filters.place.map(v => ({ key: `place:${v}`, text: `Place: ${v}`, remove: () => onChange({ place: filters.place.filter(x => x !== v) }) })),
    ...filters.onSegment.map(v => ({ key: `seg:${v}`, text: `On cable segment: ${name(v)}`, remove: () => onChange({ onSegment: filters.onSegment.filter(x => x !== v) }) })),
    ...filters.onSystem.map(v => ({ key: `sys:${v}`, text: `On cable: ${name(v)}`, remove: () => onChange({ onSystem: filters.onSystem.filter(x => x !== v) }) })),
  ]
}

// One removable chip per active filter, so you can always see why a list is short and take a
// filter off with one click. The value pickers' chips are built from PICKERS, the rest by hand.
// The last chip, 'My deals', is the scope setting (only my own deals).
function Chips({ t, filters, onChange, people }: { t: T; filters: DealFilters; onChange: (p: Partial<DealFilters>) => void; people: boolean }) {
  const chips: { key: string; text: string; remove: () => void }[] = []
  for (const p of PICKERS) {
    if (!people && p.people) continue
    for (const v of filters[p.key] as string[]) {
      chips.push({ key: `${p.dim}:${v}`, text: `${p.label}: ${(p.format ?? ((x: string) => x))(v)}`, remove: () => onChange({ [p.key]: (filters[p.key] as string[]).filter(x => x !== v) } as Partial<DealFilters>) })
    }
  }
  chips.push(...cableChips(filters, onChange))
  if (filters.probMin || filters.probMax) chips.push({ key: 'prob', text: `Probability ${filters.probMin || 0}–${filters.probMax || 100}%`, remove: () => onChange({ probMin: '', probMax: '' }) })
  for (const [k, label] of [['nda', 'NDA'], ['linked', 'Linked'], ['inForecast', 'In forecast'], ['protectedOnly', 'Protected'], ['watchlist', 'Watchlist'], ['stale', 'Stale']] as const) {
    if (filters[k]) chips.push({ key: k, text: `${label}: ${filters[k] === 'yes' ? 'yes' : 'no'}`, remove: () => onChange({ [k]: '' } as Partial<DealFilters>) })
  }
  if (filters.scope === 'mine') chips.push({ key: 'mine', text: 'My deals', remove: () => onChange({ scope: 'all' }) })
  if (!chips.length) return null
  return (
    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
      {chips.map(c => (
        <span key={c.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, padding: '2px 4px 2px 9px', borderRadius: 12, background: t.blue + '1f', border: `1px solid ${t.blue}55`, color: t.text }}>
          {c.text}
          <button type="button" aria-label={`Remove ${c.text}`} onClick={c.remove} style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '0 4px' }}>×</button>
        </span>
      ))}
    </div>
  )
}
