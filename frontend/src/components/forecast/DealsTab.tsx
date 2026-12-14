/**
 * DealsTab — find, filter and work through every opportunity, built for
 * thousands (spec §24).
 *
 * The browser never holds the whole book: each view is ONE page (50 deals by
 * default) fetched from the server with the search text, filters, sort and
 * page. The server also returns facet counts for the filter pickers and
 * totals over the whole matching set (so "2,413 deals · 31% verified" is true
 * of everything that matches, not just this page).
 *
 *   list    search box + filters + quick views, a sortable table, paging
 *   detail  one deal (the full editor), with Previous / Next through the
 *           current page and Back to the results exactly as you left them
 *
 * Sellers see their own deals, Forecasting everything (NDA deals as
 * quantities only), InfraDev NDA everything in full — enforced by the server.
 *
 * Where it sits: this is one tab of the RouteForecaster shell (DemandShell). It calls the deal search
 * endpoint through api.searchDeals, and opens a deal in OpportunityEditor. DealList draws the table rows,
 * FilterBar draws the filter pickers.
 * The idea to hold: all the real work (search, filter, sort, totals, who may see what) is done by the
 * server. This file only keeps the current filters, sort and page number, asks for a page, and shows it.
 * The shape is two panes. ListPane is the list, DetailPane is one open deal, and only one is on screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { DealFilters, DealRow, DealSearch, EnrichmentLevel, FacetDim, FacetValue, ForecastOpportunity, ForecastViewer, Route } from '../../types'
import { useTheme } from '../../theme'
import { DealList } from './DealList'
import { ProbabilitySlider } from './ProbabilitySlider'
import type { AddToSolutionNote } from '../../utils/demandHandoff'
import type { Patch } from './DealList'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { FilterBar } from './FilterBar'
import { BLANK_LEAD, OptionalLead, leadInput, startsOnWatchlist, type LeadDraft } from './LeadFields'
import { useLeadCatalogue } from './leadCatalogue'
import { OpportunityEditor } from './OpportunityEditor'
import { OwnershipNote } from './OwnershipNote'
import { PipeChoice } from './PipeBadge'
import { Hint } from './Hint'
import {
  EMPTY_FILTERS, ENRICHMENT, dealQuery, enrichmentColor, errText, filtersActive, fmtDemand, parsePercent, pct, quarterOf, quarterOptions,
} from './forecastUi'

// The theme object type, so the small helper components below can take `t` as a prop.
type T = ReturnType<typeof useTheme>
// The `ctx` prop of the editor, borrowed from its own type so the two never drift apart.
type Ctx = Parameters<typeof OpportunityEditor>[0]['ctx']
type Facets = Record<FacetDim, FacetValue[]>

// Worst to best, left to right in the little level bar. Only the last two count towards demand (BR-18).
const LEVEL_ORDER: EnrichmentLevel[] = ['unenriched', 'auto_low', 'auto_high', 'verified']
// The quick-view buttons above the filters. Each one is just a bundle of filter values. `people` means
// the button only makes sense for someone who can see everybody's deals, so sellers don't get it.
// "Needs an architect" is anything not yet verified. "Not counted yet" is the part that still adds no
// demand (unenriched and auto_low). "Ready to verify" is auto_high: counted already, waiting for a person.
interface Preset { id: string; label: string; patch: Partial<DealFilters>; people?: boolean }
const PRESETS: Preset[] = [
  { id: 'all', label: 'All deals', patch: {} },
  { id: 'todo', label: 'Needs an architect', patch: { level: ['unenriched', 'auto_low', 'auto_high'], status: ['open'] } },
  { id: 'uncounted', label: 'Not counted yet', patch: { level: ['unenriched', 'auto_low'], status: ['open'] } },
  { id: 'verify', label: 'Ready to verify', patch: { level: ['auto_high'], status: ['open'] } },
  { id: 'closing', label: 'Closing this quarter', patch: { quarter: [quarterOf(new Date())], status: ['open'] } },
  { id: 'watchlist', label: '👁 Watchlist', patch: { watchlist: 'yes', status: ['open'] } },
  { id: 'stale', label: '⏳ Stale signals', patch: { stale: 'yes' } },
  { id: 'mine', label: 'My deals', patch: { scope: 'mine' }, people: true },
]

// Does the current filter state match this preset exactly? Used to light the button up. The "All deals"
// preset has an empty patch, so it is lit when no filter is active at all.
function samePatch(f: DealFilters, patch: Partial<DealFilters>): boolean {
  const keys = Object.keys(patch) as (keyof DealFilters)[]
  if (!keys.length) return !filtersActive(f)
  return keys.every(k => JSON.stringify(f[k]) === JSON.stringify(patch[k]))
}

// The tab itself. It owns the filters, sort order, page and which deal is open. The result of the last
// search is kept in `result`, and the filter dropdown counts in `facets`.
// `focus` is a deal id from outside (for example a click on the map) that should open straight away.
// `initialFilters` lets the shell bring you back to this list with the filters you had.
export function DealsTab({ viewer, ctx, initialFilters, focus, onDealChange, onShowOnMap, onViewRoute, onFiltersChange, onFullSelect }: {
  viewer: ForecastViewer
  ctx: Ctx
  initialFilters: DealFilters | null
  focus: string | null
  /** Told which deal is open (null when none), so the map can draw it. */
  onDealChange?: (o: ForecastOpportunity | null) => void
  /** RouteForecaster: draw the open deal on the map page. */
  onShowOnMap?: () => void
  /** RouteForecaster: look at a circuit in RouteBuilder. */
  onViewRoute?: (route: Route, label: string) => void
  /** Told whenever the list's filters change (so the shell can bring you back to this view). */
  onFiltersChange?: (f: DealFilters) => void
  /** RouteForecaster: pick a solution's circuit options in RouteBuilder. */
  onFullSelect?: (note: Omit<AddToSolutionNote, 'back'>) => void
}) {
  const t = useTheme()
  // Forecasting and InfraDev NDA can see every deal. A seller only sees their own, so their list starts
  // on "mine". This is a convenience for the default. The server enforces who sees what.
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const [filters, setFilters] = useState<DealFilters>(initialFilters ?? { ...EMPTY_FILTERS, scope: seesAll ? 'all' : 'mine' })
  const [sort, setSort] = useState('updated')
  const [dir, setDir] = useState<'asc' | 'desc'>('desc')
  const [offset, setOffset] = useState(0)
  const [pageSize, setPageSize] = useState(50)
  const [result, setResult] = useState<DealSearch | null>(null)
  const [facets, setFacets] = useState<Facets | null>(null)
  const [blank, setBlank] = useState<Record<FacetDim, number> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(focus)
  const [detail, setDetail] = useState<ForecastOpportunity | null>(null)
  const [creating, setCreating] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  // A counter we bump to make the search effect run again with the same filters (after an edit, say).
  const [reload, setReload] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  // The filters we last fetched facet counts for. Facets only change when the filters change, so on a
  // page turn or re-sort we skip them. Set it to '' to force a fresh facet fetch.
  const lastFacetKey = useRef('')
  // Where the list was scrolled to when you opened a deal, so Back puts you in the same place.
  const listScroll = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)

  // Any filter change goes back to the first page. Otherwise you could be on page 9 of a list that
  // now only has two pages.
  const change = useCallback((patch: Partial<DealFilters>) => { setFilters(prev => ({ ...prev, ...patch })); setOffset(0) }, [])

  // One page from the server: debounced; facets only when the FILTERS changed.
  // The 250ms wait lets someone type in the search box without firing a request on every key.
  // `alive` stops an old, slow answer from overwriting a newer one if you changed the filters meanwhile.
  const facetKey = JSON.stringify(filters)
  useEffect(() => { onFiltersChange?.(filters) }, [filters, onFiltersChange])
  useEffect(() => {
    let alive = true
    const wantFacets = facetKey !== lastFacetKey.current
    const timer = setTimeout(() => {
      setBusy(true)
      api.searchDeals(dealQuery(filters, { sort, dir, offset, limit: pageSize, facets: wantFacets }))
        .then(r => {
          if (!alive) return
          setResult(r); setError(null)
          if (r.facets) { setFacets(r.facets); setBlank(r.facet_blank ?? null); lastFacetKey.current = facetKey }
        })
        .catch(e => { if (alive) setError(errText(e)) })
        .finally(() => { if (alive) setBusy(false) })
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facetKey, sort, dir, offset, pageSize, reload])

  // The open deal, in full. The list rows are slim (no circuits), so the editor needs its own fetch.
  useEffect(() => {
    if (!selected) return
    let alive = true
    api.getForecastOpportunity(selected).then(d => { if (alive) setDetail(d) }).catch(e => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [selected])

  // Tell the shell which deal is open so the map can draw it.
  useEffect(() => { onDealChange?.(selected ? detail : null) }, [selected, detail, onDealChange])

  // ── Edit in place: change a key field on the list row, without opening the deal ──
  // The row updates at once; the page is then re-read so demand, level and the filter
  // counts are the server's own figures. A refusal (e.g. a missing reason) is shown and undone.
  async function editDeal(id: string, patch: Patch, optimistic: Partial<DealRow>) {
    setResult(r => (r ? { ...r, items: r.items.map(x => (x.id === id ? { ...x, ...optimistic } : x)) } : r))
    setBusyId(id); setError(null)
    try { await api.updateForecastOpportunity(id, patch) } catch (e) { setError(errText(e)) }
    finally { setBusyId(null); lastFacetKey.current = ''; setReload(n => n + 1) }
  }
  // The one-click Verify on a list row. The server decides if the deal can be verified (BR-20) and
  // sends back a reason when it can't, which we show in the error line.
  async function verifyDeal(id: string) {
    setBusyId(id); setError(null)
    try {
      const r = await api.bulkVerify([id])
      if (r.skipped.length) setError(r.skipped[0].reason)
    } catch (e) { setError(errText(e)) }
    finally { setBusyId(null); lastFacetKey.current = ''; setReload(n => n + 1) }
  }
  // The architect names for the dropdown on each row. They come from the facet counts, so we only list
  // people who actually appear on some deal.
  const architects = (facets?.architect ?? []).map(f => f.value)

  // Open a deal. We remember the list's scroll position first, because the list goes away while a deal is open.
  function open(id: string) {
    listScroll.current = scroller.current?.scrollTop ?? 0
    setDetail(null); setCreating(false); setSelected(id)
  }
  // Back to the list. We re-read the page (and the facets) because the deal may have changed while open,
  // and then put the scroll position back. requestAnimationFrame waits for the list to be drawn again.
  function back() {
    setSelected(null); setDetail(null); setCreating(false); lastFacetKey.current = ''; setReload(n => n + 1)
    requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = listScroll.current })
  }
  // Click on a column header. Same column twice flips the direction. A new column starts with text
  // columns A to Z and number/date columns biggest or newest first, which is what you usually want.
  function sortBy(key: string) {
    if (key === sort) setDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSort(key); setDir(key === 'name' || key === 'customer' || key === 'owner' || key === 'architect' || key === 'stage' || key === 'segment' ? 'asc' : 'desc') }
    setOffset(0)
  }
  // Ask the server to re-read the CRM text of every unverified deal (the rule-based reader, no AI).
  // Verified deals are never touched (BR-19). It can take a while on a big book, hence the message.
  async function autoEnrichAll() {
    setMessage('Reading CRM text… (this can take a while for a large book)')
    try {
      const r = await api.autoEnrichAll()
      setMessage(`Auto-enriched: ${r.auto_high ?? 0} high, ${r.auto_low ?? 0} low, ${r.unenriched ?? 0} nothing found · ${r.kept_verified ?? 0} verified left alone`)
      lastFacetKey.current = ''
      setReload(n => n + 1)
    } catch (e) { setError(errText(e)); setMessage(null) }
  }

  // `index` is where the open deal sits in the current page, for the Previous / Next buttons.
  // It is -1 when the deal isn't on this page (for example you jumped here from the map).
  const items = result?.items ?? []
  const index = selected ? items.findIndex(d => d.id === selected) : -1
  const inDetail = !!selected || creating
  // A save that finishes after you have moved on to another deal must not put the old deal back on screen.
  const selectedRef = useRef(selected)
  useEffect(() => { selectedRef.current = selected }, [selected])
  const chooseDeal = (id: string | null) => { selectedRef.current = id; setSelected(id) }
  const acceptDetail = useCallback((o: ForecastOpportunity | null) => { if (!o || o.id === selectedRef.current) setDetail(o) }, [])

  // Both panes are built every time, and `inDetail` below picks which one is shown.
  const listView = (
    <ListPane t={t} seesAll={seesAll} filters={filters} change={change} facets={facets} blank={blank} message={message} error={inDetail ? null : error}
      result={result} busy={busy} pageSize={pageSize} onPageSize={n => { setPageSize(n); setOffset(0) }} sort={sort} dir={dir} setSort={setSort} setDir={setDir} setOffset={setOffset}
      sortBy={sortBy} items={items} autoEnrichAll={() => void autoEnrichAll()} onNew={() => { setCreating(true); setSelected(null); setDetail(null) }}
      actions={{ onOpen: open, onEdit: (id, p, o) => void editDeal(id, p, o), onVerify: id => void verifyDeal(id), architects, busyId, selectedId: selected }} />
  )
  const detailView = (
    <DetailPane t={t} viewer={viewer} ctx={ctx} index={index} items={items} total={result?.total} selected={selected} detail={detail} creating={creating} error={error}
      open={open} back={back} setDetail={acceptDetail} setSelected={chooseDeal} setCreating={setCreating} bump={() => setReload(n => n + 1)}
      onShowOnMap={onShowOnMap} onViewRoute={onViewRoute} onFullSelect={onFullSelect} />
  )

  // One or the other, never both squeezed: the list (full width, edit in place on its rows) OR a deal open
  // for a full edit (the whole screen, with a way back). Opening a deal does not shrink the list beside it.
  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div ref={scroller} style={{ ...scrollerStyle(false), flex: 1, minHeight: 0 }}>{inDetail ? detailView : listView}</div>
    </div>
  )
}

// The list screen: quick views, pipe filter, filters, a summary line, the table and the pager.
// It is plain display. All its state lives in DealsTab and comes in through `p`.
function ListPane(p: {
  t: T; seesAll: boolean; filters: DealFilters; change: (patch: Partial<DealFilters>) => void; facets: Facets | null; blank: Record<FacetDim, number> | null
  message: string | null; error: string | null; result: DealSearch | null; busy: boolean; pageSize: number; onPageSize: (n: number) => void
  sort: string; dir: 'asc' | 'desc'; setSort: (s: string) => void; setDir: React.Dispatch<React.SetStateAction<'asc' | 'desc'>>; setOffset: (n: number) => void
  sortBy: (k: string) => void; items: DealRow[]; autoEnrichAll: () => void; onNew: () => void; actions: Parameters<typeof DealList>[0]['actions']
}) {
  const { t, seesAll, filters, change } = p
  return (
    // Clicking a quick view replaces ALL filters (it starts from EMPTY_FILTERS), it does not add to them.
    // We keep the scope though (all vs mine) so a seller never ends up looking at everyone's deals.
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {PRESETS.filter(p => !p.people || seesAll).map(p => (
          <button key={p.id} type="button" aria-pressed={samePatch(filters, p.patch)}
            onClick={() => change(p.id === 'all' ? { ...EMPTY_FILTERS, scope: seesAll ? 'all' : 'mine' } : { ...EMPTY_FILTERS, scope: seesAll ? 'all' : 'mine', ...p.patch })}
            style={presetStyle(t, samePatch(filters, p.patch))}>{p.label}</button>
        ))}
        <span style={{ flex: 1 }} />
        <button type="button" onClick={p.onNew} style={iconBtn(t, t.green)}>+ New pre-opportunity</button>
      </div>
      <PipeChoice selected={filters.pipe} counts={p.facets ? Object.fromEntries((p.facets.pipe ?? []).map(f => [f.value, f.count])) : null} onChange={pipe => change({ pipe })} />
      <FilterBar filters={filters} onChange={change} facets={p.facets} blank={p.blank} people={seesAll} compact />
      <OwnershipNote compact />
      {p.message && <div style={{ fontSize: 12, color: t.textMuted }}>{p.message}</div>}
      {p.error && <div style={{ fontSize: 12, color: t.red }}>⚠ {p.error}</div>}
      <Summary t={t} r={p.result} busy={p.busy} pageSize={p.pageSize} onPageSize={p.onPageSize}
        sort={p.sort} dir={p.dir} onSort={k => { p.setSort(k); p.setDir(SORT_FIRST_ASC.has(k) ? 'asc' : 'desc'); p.setOffset(0) }} onDir={() => p.setDir(d => (d === 'asc' ? 'desc' : 'asc'))}
        onAutoEnrich={seesAll ? p.autoEnrichAll : undefined} />
      <DealList items={p.items} sort={p.sort} dir={p.dir} onSort={p.sortBy} busy={p.busy} filtered={filtersActive(filters)} loaded={!!p.result} actions={p.actions} />
      <Pager t={t} r={p.result} onOffset={p.setOffset} />
    </div>
  )
}

// The screen for one open deal (or a new pre-opportunity form): a sticky bar with Back and
// Previous / Next, then the editor. Previous / Next walk through the deals on the CURRENT page only.
function DetailPane(p: {
  t: T; viewer: ForecastViewer; ctx: Ctx; index: number; items: DealRow[]; total: number | undefined
  selected: string | null; detail: ForecastOpportunity | null; creating: boolean; error: string | null
  open: (id: string) => void; back: () => void
  setDetail: (o: ForecastOpportunity | null) => void; setSelected: (id: string | null) => void; setCreating: (b: boolean) => void; bump: () => void
  onShowOnMap?: () => void; onViewRoute?: (route: Route, label: string) => void; onFullSelect?: (note: Omit<AddToSolutionNote, 'back'>) => void
}) {
  const { t, items, index } = p
  const count = p.total == null ? '' : ' (' + p.total.toLocaleString() + ')'
  const backLabel = '← Back to deals' + count
  return (
    // The `key` on OpportunityEditor makes React throw the editor's state away when you move to another
    // deal, so half-typed edits from one deal can't leak into the next one.
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', position: 'sticky', top: 0, zIndex: 5, background: t.bgBase, padding: '2px 0 8px', borderBottom: `1px solid ${t.border}` }}>
        <button type="button" onClick={p.back} style={iconBtn(t, t.blue)}>{backLabel}</button>
        {index >= 0 && (
          <>
            <button type="button" disabled={index <= 0} onClick={() => p.open(items[index - 1].id)} style={{ ...iconBtn(t), opacity: index <= 0 ? 0.4 : 1 }}>‹ Previous</button>
            <button type="button" disabled={index >= items.length - 1} onClick={() => p.open(items[index + 1].id)} style={{ ...iconBtn(t), opacity: index >= items.length - 1 ? 0.4 : 1 }}>Next ›</button>
            <span style={{ fontSize: 11.5, color: t.textFaint }}>{index + 1} of {items.length} on this page</span>
          </>
        )}
      </div>
      {p.creating && (
        <NewDeal t={t} viewer={p.viewer} onCancel={p.back} onCreated={o => { p.setCreating(false); p.setSelected(o.id); p.setDetail(o); p.bump() }} />
      )}
      {p.selected && !p.detail && !p.error && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading deal…</div>}
      {p.error && <div style={{ fontSize: 12, color: t.red }}>⚠ {p.error}</div>}
      {p.selected && p.detail && (
        <OpportunityEditor key={p.detail.id} opp={p.detail} viewer={p.viewer} ctx={p.ctx} onChanged={o => { p.setDetail(o); p.bump() }}
          onDeleted={p.back} onMerged={crmId => { p.setDetail(null); p.setSelected(crmId) }} onShowOnMap={p.onShowOnMap} onViewRoute={p.onViewRoute} onFullSelect={p.onFullSelect} />
      )}
    </div>
  )
}

// Pill style for the quick-view buttons, blue when that view is the active one.
function presetStyle(t: T, on: boolean): React.CSSProperties {
  return {
    padding: '5px 12px', borderRadius: 16, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted,
  }
}

// ── Summary, table, paging ───────────────────────────────────────────────────

// The sort choices in the dropdown (server sort keys and their labels). Clicking a column header can
// sort by something not in this list, which is why the dropdown then shows "Sorted by column".
const SORTS: [string, string][] = [['updated', 'Recently changed'], ['asv', 'CRM ASV (largest first)'], ['name', 'Deal name'], ['customer', 'Customer'], ['close', 'Close quarter'], ['probability', 'Probability'], ['demand', 'Demand'], ['level', 'Enrichment']]
// Sort keys that are words, so the first click should go A to Z. Everything else starts biggest first.
const SORT_FIRST_ASC = new Set(['name', 'customer', 'owner', 'architect', 'stage', 'segment'])

// The line above the table: "1-50 of 2,413 deals", the counted demand, the level bar and the sort controls.
// Every figure is for the WHOLE matching set (r.totals), not just the rows on this page.
function Summary({ t, r, busy, pageSize, onPageSize, sort, dir, onSort, onDir, onAutoEnrich }: {
  t: T; r: DealSearch | null; busy: boolean; pageSize: number; onPageSize: (n: number) => void
  sort: string; dir: 'asc' | 'desc'; onSort: (k: string) => void; onDir: () => void; onAutoEnrich?: () => void
}) {
  if (!r) return <div style={{ fontSize: 12, color: t.textFaint }}>Loading…</div>
  // The "from-to" range. An empty result shows 0 to 0 instead of "1 to 0".
  const from = r.total === 0 ? 0 : r.offset + 1
  const to = Math.min(r.total, r.offset + r.items.length)
  const lv = r.totals.by_level
  const verified = r.total ? lv.verified / r.total : 0
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', fontSize: 12, color: t.textMuted, opacity: busy ? 0.6 : 1 }}>
      <span style={{ color: t.text }}><b>{from.toLocaleString()}–{to.toLocaleString()}</b> of <b>{r.total.toLocaleString()}</b> {r.total === 1 ? 'deal' : 'deals'}</span>
      <span>counted demand <b style={{ color: t.text }}>{fmtDemand(r.totals.counted_gbps, r.totals.counted_fp)}</b></span>
      <span style={{ flex: '1 1 200px', maxWidth: 360 }}><LevelBar t={t} counts={lv} total={r.total} /></span>
      <span><b style={{ color: t.text }}>{pct(verified)}</b> verified</span>
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
        <select aria-label="Sort by" value={SORTS.some(([k]) => k === sort) ? sort : ''} onChange={e => onSort(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          {!SORTS.some(([k]) => k === sort) && <option value="">Sorted by column</option>}
          {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button type="button" onClick={onDir} aria-label={dir === 'asc' ? 'Ascending' : 'Descending'} title="Reverse the order" style={{ ...iconBtn(t), padding: '3px 8px' }}>{dir === 'asc' ? '▲' : '▼'}</button>
      </span>
      {onAutoEnrich && <button type="button" onClick={onAutoEnrich} title="Read every unverified deal's CRM text again (verified deals are never changed)" style={{ ...iconBtn(t, t.blue), padding: '3px 9px' }}>Auto-enrich all</button>}
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        per page
        <select value={pageSize} onChange={e => onPageSize(Number(e.target.value))} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          {[25, 50, 100, 200].map(n => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
    </div>
  )
}

// A thin stacked bar showing how the matching deals split across enrichment levels. Each slice is as
// wide as its count, and empty levels are left out. It is a picture only, so it has a text label for
// screen readers.
function LevelBar({ t, counts, total }: { t: T; counts: Record<EnrichmentLevel, number>; total: number }) {
  if (!total) return null
  return (
    <div role="img" aria-label={LEVEL_ORDER.map(l => `${ENRICHMENT[l].label} ${counts[l]}`).join(', ')}
      style={{ display: 'flex', gap: 2, height: 8, borderRadius: 4, overflow: 'hidden', background: t.bgDeep }}>
      {LEVEL_ORDER.filter(l => counts[l] > 0).map(l => <div key={l} title={`${ENRICHMENT[l].label}: ${counts[l]}`} style={{ flex: counts[l], background: enrichmentColor(t, l) }} />)}
    </div>
  )
}

// First / Prev / Next / Last buttons. Hidden when everything fits on one page. The server works in
// offsets, so we turn a page number back into an offset (page x limit) and clamp it into range.
function Pager({ t, r, onOffset }: { t: T; r: DealSearch | null; onOffset: (n: number) => void }) {
  if (!r || r.total <= r.limit) return null
  const pages = Math.ceil(r.total / r.limit)
  const page = Math.floor(r.offset / r.limit) + 1
  const go = (p: number) => onOffset(Math.max(0, Math.min(pages - 1, p - 1)) * r.limit)
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center', flexWrap: 'wrap' }}>
      <button type="button" disabled={page <= 1} onClick={() => go(1)} style={{ ...iconBtn(t), opacity: page <= 1 ? 0.4 : 1 }}>« First</button>
      <button type="button" disabled={page <= 1} onClick={() => go(page - 1)} style={{ ...iconBtn(t), opacity: page <= 1 ? 0.4 : 1 }}>‹ Prev</button>
      <span style={{ fontSize: 12, color: t.textMuted }}>Page <b style={{ color: t.text }}>{page}</b> of {pages.toLocaleString()}</span>
      <button type="button" disabled={page >= pages} onClick={() => go(page + 1)} style={{ ...iconBtn(t), opacity: page >= pages ? 0.4 : 1 }}>Next ›</button>
      <button type="button" disabled={page >= pages} onClick={() => go(pages)} style={{ ...iconBtn(t), opacity: page >= pages ? 0.4 : 1 }}>Last »</button>
    </div>
  )
}

// ── New pre-opportunity ──────────────────────────────────────────────────────

// A fold-away section for the rarely used fields, so the new-deal form starts short.
function MoreFields({ t, children }: { t: T; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: t.blue }}>
        {open ? '▾' : '▸'} More fields{!open ? <span style={{ color: t.textFaint }}> — segment, vertical</span> : null}
      </button>
      {open && <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>{children}</div>}
    </div>
  )
}

// The form for a new pre-opportunity: a lead we found ourselves, not yet in the CRM (the orange pipe
// stage). Only the name is required. It gets a RouteBuilder id now and is merged with the CRM deal
// later if one turns up (BR-17). The probability is never filled in for you (BR-38).
function NewDeal({ t, viewer, onCreated, onCancel }: {
  t: T; viewer: ForecastViewer; onCreated: (o: ForecastOpportunity) => void; onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [customer, setCustomer] = useState('')
  const [segment, setSegment] = useState('')
  const [vertical, setVertical] = useState('')
  const [quarter, setQuarter] = useState('')
  const [prob, setProb] = useState('')
  const [nda, setNda] = useState(false)
  const { cat } = useLeadCatalogue()
  const [lead, setLead] = useState<LeadDraft>(BLANK_LEAD)
  // null means "use the default for this lead type". Weak signals and rumours start on the watchlist,
  // out of the firm totals (BR-36). The checkbox further down lets the creator override that.
  const [include, setInclude] = useState<boolean | null>(null)   // null = the class default
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Blank text boxes are sent as null, not as empty strings, so the server sees "not set".
  // The NDA box only exists for InfraDev NDA people, so for everyone else `nda` stays false.
  async function create() {
    setSaving(true); setError(null)
    try {
      onCreated(await api.createForecastOpportunity({
        name: name.trim(), customer: customer.trim() || null, close_quarter: quarter || null,
        crm_probability: parsePercent(prob), nda,
        segment: segment.trim() || null, vertical: vertical.trim() || null,
        ...leadInput(lead), in_forecast: include ?? undefined,
      }))
    } catch (e) { setError(errText(e)) }
    finally { setSaving(false) }
  }

  const label = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' } as const
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 720 }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: t.text, display: 'flex', alignItems: 'center', gap: 6 }}>
        New pre-opportunity
        <Hint text="Demand you know about before it is in the CRM: an expected RFP, customer intel, a deal with another supplier. It gets a RouteBuilder ID now and is merged when it reaches the CRM." />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8, alignItems: 'start' }}>
        <label style={label}>Name *<input value={name} onChange={e => setName(e.target.value)} placeholder="Bank X APAC refresh" style={inputStyle(t)} /></label>
        <label style={label}>Customer<input value={customer} onChange={e => setCustomer(e.target.value)} style={inputStyle(t)} /></label>
        <label style={label}>Expected close
          <select value={quarter} onChange={e => setQuarter(e.target.value)} style={inputStyle(t)}>
            <option value="">Not set</option>{quarterOptions().map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </label>
        <label style={{ ...label, gridColumn: 'span 2' }}>Probability<ProbabilitySlider value={parsePercent(prob)} allowUnset onChange={v => setProb(v == null ? '' : String(Math.round(v * 100)))} /></label>
      </div>
      <MoreFields t={t}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
          <label style={label}>Segment<input value={segment} onChange={e => setSegment(e.target.value)} placeholder="e.g. Enterprise" style={inputStyle(t)} /></label>
          <label style={label}>Vertical<input value={vertical} onChange={e => setVertical(e.target.value)} placeholder="e.g. BFSI" style={inputStyle(t)} /></label>
        </div>
        {viewer.roles.includes('infradev_nda') && (
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
            <input type="checkbox" checked={nda} onChange={e => setNda(e.target.checked)} /> 🔒 Deal under NDA
          </label>
        )}
      </MoreFields>
      <OptionalLead t={t} cat={cat} d={lead} ro={false} set={k => v => { setLead(prev => ({ ...prev, [k]: v })); setInclude(null) }} />
      {startsOnWatchlist(cat, lead) && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" checked={include ?? false} onChange={e => setInclude(e.target.checked)} /> Include in the forecast anyway
        </label>
      )}
      {viewer.needs_name && <div style={{ fontSize: 12, color: t.orange }}>Enter your name at the top first — it owns this deal.</div>}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => void create()} disabled={!name.trim() || saving} style={{ ...iconBtn(t, t.green), opacity: name.trim() ? 1 : 0.5 }}>
          {saving ? 'Creating…' : 'Create'}
        </button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
      </div>
    </div>
  )
}

