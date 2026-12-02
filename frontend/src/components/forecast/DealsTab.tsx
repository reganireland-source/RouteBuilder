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
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { DealFilters, DealRow, DealSearch, EnrichmentLevel, FacetDim, FacetValue, ForecastOpportunity, ForecastViewer, Route } from '../../types'
import { useTheme } from '../../theme'
import { DealList, useBoxWidth } from './DealList'
import { ProbabilitySlider } from './ProbabilitySlider'
import type { AddToSolutionNote } from '../../utils/demandHandoff'
import type { Patch } from './DealList'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { FilterBar } from './FilterBar'
import { BLANK_LEAD, OptionalLead, leadInput, startsOnWatchlist, type LeadDraft } from './LeadFields'
import { useLeadCatalogue } from './leadCatalogue'
import { OpportunityEditor } from './OpportunityEditor'
import { OwnershipNote } from './OwnershipNote'
import {
  EMPTY_FILTERS, ENRICHMENT, dealQuery, enrichmentColor, errText, filtersActive, fmtDemand, parsePercent, pct, quarterOf, quarterOptions,
} from './forecastUi'

type T = ReturnType<typeof useTheme>
type Ctx = Parameters<typeof OpportunityEditor>[0]['ctx']
type Facets = Record<FacetDim, FacetValue[]>

const LEVEL_ORDER: EnrichmentLevel[] = ['unenriched', 'auto_low', 'auto_high', 'verified']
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

function samePatch(f: DealFilters, patch: Partial<DealFilters>): boolean {
  const keys = Object.keys(patch) as (keyof DealFilters)[]
  if (!keys.length) return !filtersActive(f)
  return keys.every(k => JSON.stringify(f[k]) === JSON.stringify(patch[k]))
}

export function DealsTab({ viewer, ctx, initialFilters, focus, onDealChange, onShowOnMap, onViewRoute, onFiltersChange, onFullSelect }: {
  viewer: ForecastViewer
  ctx: Ctx
  initialFilters: DealFilters | null
  focus: string | null
  /** Told which deal is open (null when none), so the map can draw it. */
  onDealChange?: (o: ForecastOpportunity | null) => void
  /** RouteDemand: draw the open deal on the map page. */
  onShowOnMap?: () => void
  /** RouteDemand: look at a circuit in RouteBuilder. */
  onViewRoute?: (route: Route, label: string) => void
  /** Told whenever the list's filters change (so the shell can bring you back to this view). */
  onFiltersChange?: (f: DealFilters) => void
  /** RouteDemand: pick a solution's circuit options in RouteBuilder. */
  onFullSelect?: (note: Omit<AddToSolutionNote, 'back'>) => void
}) {
  const t = useTheme()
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
  const [reload, setReload] = useState(0)
  const [busyId, setBusyId] = useState<string | null>(null)
  const lastFacetKey = useRef('')
  const listScroll = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)

  const change = useCallback((patch: Partial<DealFilters>) => { setFilters(prev => ({ ...prev, ...patch })); setOffset(0) }, [])

  // One page from the server: debounced; facets only when the FILTERS changed.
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

  // The open deal, in full.
  useEffect(() => {
    if (!selected) return
    let alive = true
    api.getForecastOpportunity(selected).then(d => { if (alive) setDetail(d) }).catch(e => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [selected])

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
  async function verifyDeal(id: string) {
    setBusyId(id); setError(null)
    try {
      const r = await api.bulkVerify([id])
      if (r.skipped.length) setError(r.skipped[0].reason)
    } catch (e) { setError(errText(e)) }
    finally { setBusyId(null); lastFacetKey.current = ''; setReload(n => n + 1) }
  }
  const architects = (facets?.architect ?? []).map(f => f.value)

  function open(id: string) {
    listScroll.current = scroller.current?.scrollTop ?? 0
    setDetail(null); setCreating(false); setSelected(id)
  }
  function back() {
    setSelected(null); setDetail(null); setCreating(false); lastFacetKey.current = ''; setReload(n => n + 1)
    requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = listScroll.current })
  }
  function sortBy(key: string) {
    if (key === sort) setDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSort(key); setDir(key === 'name' || key === 'customer' || key === 'owner' || key === 'architect' || key === 'stage' || key === 'segment' ? 'asc' : 'desc') }
    setOffset(0)
  }
  async function autoEnrichAll() {
    setMessage('Reading CRM text… (this can take a while for a large book)')
    try {
      const r = await api.autoEnrichAll()
      setMessage(`Auto-enriched: ${r.auto_high ?? 0} high, ${r.auto_low ?? 0} low, ${r.unenriched ?? 0} nothing found · ${r.kept_verified ?? 0} verified left alone`)
      lastFacetKey.current = ''
      setReload(n => n + 1)
    } catch (e) { setError(errText(e)); setMessage(null) }
  }

  const items = result?.items ?? []
  const index = selected ? items.findIndex(d => d.id === selected) : -1
  const inDetail = !!selected || creating
  // With room to spare (RouteDemand has the whole screen) the open deal sits BESIDE the list
  // (master–detail) instead of replacing it, so you keep your place, your filters and your scroll.
  const [boxRef, boxW] = useBoxWidth()
  const split = boxW >= 1000
  const closeDetail = () => { setSelected(null); setDetail(null); setCreating(false) }
  // A save that finishes after you have moved on to another deal must not put the old deal back on screen.
  const selectedRef = useRef(selected)
  useEffect(() => { selectedRef.current = selected }, [selected])
  const chooseDeal = (id: string | null) => { selectedRef.current = id; setSelected(id) }
  const acceptDetail = useCallback((o: ForecastOpportunity | null) => { if (!o || o.id === selectedRef.current) setDetail(o) }, [])

  const listView = (
    <ListPane t={t} seesAll={seesAll} filters={filters} change={change} facets={facets} blank={blank} message={message} error={inDetail ? null : error}
      result={result} busy={busy} pageSize={pageSize} onPageSize={n => { setPageSize(n); setOffset(0) }} sort={sort} dir={dir} setSort={setSort} setDir={setDir} setOffset={setOffset}
      sortBy={sortBy} items={items} autoEnrichAll={() => void autoEnrichAll()} onNew={() => { setCreating(true); setSelected(null); setDetail(null) }}
      actions={{ onOpen: open, onEdit: (id, p, o) => void editDeal(id, p, o), onVerify: id => void verifyDeal(id), architects, busyId, selectedId: selected }} />
  )
  const detailView = (
    <DetailPane t={t} viewer={viewer} ctx={ctx} split={split} index={index} items={items} total={result?.total} selected={selected} detail={detail} creating={creating} error={error}
      open={open} back={back} closeDetail={closeDetail} setDetail={acceptDetail} setSelected={chooseDeal} setCreating={setCreating} bump={() => setReload(n => n + 1)}
      onShowOnMap={onShowOnMap} onViewRoute={onViewRoute} onFullSelect={onFullSelect} />
  )

  if (split) {
    const pane: React.CSSProperties = { overflowY: 'auto', minHeight: 0, padding: 16 }
    return (
      <div ref={boxRef} style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        <div ref={scroller} style={{ ...pane, width: inDetail ? 'clamp(440px, 40%, 580px)' : '100%', flexShrink: 0, borderRight: inDetail ? `1px solid ${t.border}` : 'none' }}>{listView}</div>
        {inDetail && <div style={{ ...pane, flex: 1, minWidth: 0, background: t.bgBase }}>{detailView}</div>}
      </div>
    )
  }
  return (
    <div ref={boxRef} style={{ display: 'flex', flex: 1, minHeight: 0 }}>
      <div ref={scroller} style={{ ...scrollerStyle(false), flex: 1, minHeight: 0 }}>{inDetail ? detailView : listView}</div>
    </div>
  )
}

function ListPane(p: {
  t: T; seesAll: boolean; filters: DealFilters; change: (patch: Partial<DealFilters>) => void; facets: Facets | null; blank: Record<FacetDim, number> | null
  message: string | null; error: string | null; result: DealSearch | null; busy: boolean; pageSize: number; onPageSize: (n: number) => void
  sort: string; dir: 'asc' | 'desc'; setSort: (s: string) => void; setDir: React.Dispatch<React.SetStateAction<'asc' | 'desc'>>; setOffset: (n: number) => void
  sortBy: (k: string) => void; items: DealRow[]; autoEnrichAll: () => void; onNew: () => void; actions: Parameters<typeof DealList>[0]['actions']
}) {
  const { t, seesAll, filters, change } = p
  return (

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

function DetailPane(p: {
  t: T; viewer: ForecastViewer; ctx: Ctx; split: boolean; index: number; items: DealRow[]; total: number | undefined
  selected: string | null; detail: ForecastOpportunity | null; creating: boolean; error: string | null
  open: (id: string) => void; back: () => void; closeDetail: () => void
  setDetail: (o: ForecastOpportunity | null) => void; setSelected: (id: string | null) => void; setCreating: (b: boolean) => void; bump: () => void
  onShowOnMap?: () => void; onViewRoute?: (route: Route, label: string) => void; onFullSelect?: (note: Omit<AddToSolutionNote, 'back'>) => void
}) {
  const { t, items, index } = p
  const count = p.total == null ? '' : ' (' + p.total.toLocaleString() + ')'
  const backLabel = p.split ? '✕ Close' : '← Back to results' + count
  return (

    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" onClick={p.split ? p.closeDetail : p.back} style={iconBtn(t)}>{backLabel}</button>
        {index >= 0 && (
          <>
            <button type="button" disabled={index <= 0} onClick={() => p.open(items[index - 1].id)} style={{ ...iconBtn(t), opacity: index <= 0 ? 0.4 : 1 }}>‹ Previous</button>
            <button type="button" disabled={index >= items.length - 1} onClick={() => p.open(items[index + 1].id)} style={{ ...iconBtn(t), opacity: index >= items.length - 1 ? 0.4 : 1 }}>Next ›</button>
            <span style={{ fontSize: 11.5, color: t.textFaint }}>{index + 1} of {items.length} on this page</span>
          </>
        )}
      </div>
      {p.creating && (
        <NewDeal t={t} viewer={p.viewer} onCancel={p.split ? p.closeDetail : p.back} onCreated={o => { p.setCreating(false); p.setSelected(o.id); p.setDetail(o); p.bump() }} />
      )}
      {p.selected && !p.detail && !p.error && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading deal…</div>}
      {p.error && <div style={{ fontSize: 12, color: t.red }}>⚠ {p.error}</div>}
      {p.selected && p.detail && (
        <OpportunityEditor key={p.detail.id} opp={p.detail} viewer={p.viewer} ctx={p.ctx} onChanged={o => { p.setDetail(o); p.bump() }}
          onDeleted={p.split ? () => { p.closeDetail(); p.bump() } : p.back} onMerged={crmId => { p.setDetail(null); p.setSelected(crmId) }} onShowOnMap={p.onShowOnMap} onViewRoute={p.onViewRoute} onFullSelect={p.onFullSelect} />
      )}
    </div>
  )
}

function presetStyle(t: T, on: boolean): React.CSSProperties {
  return {
    padding: '5px 12px', borderRadius: 16, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted,
  }
}

// ── Summary, table, paging ───────────────────────────────────────────────────

const SORTS: [string, string][] = [['updated', 'Recently changed'], ['name', 'Deal name'], ['customer', 'Customer'], ['close', 'Close quarter'], ['probability', 'Probability'], ['demand', 'Demand'], ['level', 'Enrichment']]
const SORT_FIRST_ASC = new Set(['name', 'customer', 'owner', 'architect', 'stage', 'segment'])

function Summary({ t, r, busy, pageSize, onPageSize, sort, dir, onSort, onDir, onAutoEnrich }: {
  t: T; r: DealSearch | null; busy: boolean; pageSize: number; onPageSize: (n: number) => void
  sort: string; dir: 'asc' | 'desc'; onSort: (k: string) => void; onDir: () => void; onAutoEnrich?: () => void
}) {
  if (!r) return <div style={{ fontSize: 12, color: t.textFaint }}>Loading…</div>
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

function LevelBar({ t, counts, total }: { t: T; counts: Record<EnrichmentLevel, number>; total: number }) {
  if (!total) return null
  return (
    <div role="img" aria-label={LEVEL_ORDER.map(l => `${ENRICHMENT[l].label} ${counts[l]}`).join(', ')}
      style={{ display: 'flex', gap: 2, height: 8, borderRadius: 4, overflow: 'hidden', background: t.bgDeep }}>
      {LEVEL_ORDER.filter(l => counts[l] > 0).map(l => <div key={l} title={`${ENRICHMENT[l].label}: ${counts[l]}`} style={{ flex: counts[l], background: enrichmentColor(t, l) }} />)}
    </div>
  )
}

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
  const [include, setInclude] = useState<boolean | null>(null)   // null = the class default
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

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

  const label = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' } as const
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 720 }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: t.text }}>New pre-opportunity</div>
      <div style={{ fontSize: 12, color: t.textMuted }}>Demand you know about before it is in the CRM: an expected RFP, customer intel, a deal with another supplier. It gets a RouteBuilder ID now and is merged when it reaches the CRM.</div>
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

