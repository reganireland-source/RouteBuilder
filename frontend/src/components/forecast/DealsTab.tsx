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
import type { DealFilters, DealRow, DealSearch, EnrichmentLevel, FacetDim, FacetValue, ForecastOpportunity, ForecastViewer } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { FilterBar } from './FilterBar'
import { BLANK_LEAD, LeadBadges, OptionalLead, leadInput, startsOnWatchlist, type LeadDraft } from './LeadFields'
import { useLeadCatalogue } from './leadCatalogue'
import { OpportunityEditor } from './OpportunityEditor'
import { OwnershipNote } from './OwnershipNote'
import {
  EMPTY_FILTERS, ENRICHMENT, dealQuery, enrichmentColor, errText, filtersActive, fmtDemand, pct, quarterOf, quarterOptions, titleCase,
} from './forecastUi'

type T = ReturnType<typeof useTheme>
type Ctx = Parameters<typeof OpportunityEditor>[0]['ctx']
type Facets = Record<FacetDim, FacetValue[]>

const LEVEL_ORDER: EnrichmentLevel[] = ['unenriched', 'auto_low', 'auto_high', 'verified']
const COLUMNS = 'minmax(230px,2.3fr) minmax(150px,1.4fr) minmax(130px,1.1fr) 112px 112px 118px 70px 52px 104px 148px'

const HEADERS: { label: string; sort: string; align?: 'right'; from: 'CRM' | 'RB' }[] = [
  { label: 'Deal', sort: 'name', from: 'CRM' }, { label: 'Customer', sort: 'customer', from: 'CRM' }, { label: 'Segment · Vertical', sort: 'segment', from: 'CRM' },
  { label: 'Seller', sort: 'owner', from: 'CRM' }, { label: 'Architect', sort: 'architect', from: 'CRM' }, { label: 'Stage', sort: 'stage', from: 'CRM' },
  { label: 'Close', sort: 'close', from: 'CRM' }, { label: 'Prob.', sort: 'probability', align: 'right', from: 'CRM' }, { label: 'Demand', sort: 'demand', align: 'right', from: 'RB' },
  { label: 'Enrichment', sort: 'level', from: 'RB' },
]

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

export function DealsTab({ viewer, ctx, initialFilters, focus, onDealChange }: {
  viewer: ForecastViewer
  ctx: Ctx
  initialFilters: DealFilters | null
  focus: string | null
  /** Told which deal is open (null when none), so the map can draw it. */
  onDealChange?: (o: ForecastOpportunity | null) => void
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
  const lastFacetKey = useRef('')
  const listScroll = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)

  const change = useCallback((patch: Partial<DealFilters>) => { setFilters(prev => ({ ...prev, ...patch })); setOffset(0) }, [])

  // One page from the server: debounced; facets only when the FILTERS changed.
  const facetKey = JSON.stringify(filters)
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
  useEffect(() => () => onDealChange?.(null), [onDealChange])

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

  return (
    <div ref={scroller} style={{ ...scrollerStyle(false), flex: 1, minHeight: 0 }}>
      {!inDetail && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            {PRESETS.filter(p => !p.people || seesAll).map(p => (
              <button key={p.id} type="button" aria-pressed={samePatch(filters, p.patch)}
                onClick={() => change(p.id === 'all' ? { ...EMPTY_FILTERS, scope: seesAll ? 'all' : 'mine' } : { ...EMPTY_FILTERS, scope: seesAll ? 'all' : 'mine', ...p.patch })}
                style={presetStyle(t, samePatch(filters, p.patch))}>{p.label}</button>
            ))}
            <span style={{ flex: 1 }} />
            <button type="button" onClick={() => { setCreating(true); setSelected(null); setDetail(null) }} style={iconBtn(t, t.green)}>+ New pre-opportunity</button>
            {seesAll && <button type="button" onClick={() => void autoEnrichAll()} title="Read every unverified deal's CRM text again (verified deals are never changed)" style={iconBtn(t, t.blue)}>Auto-enrich all</button>}
          </div>
          <FilterBar filters={filters} onChange={change} facets={facets} blank={blank} people={seesAll} />
          <OwnershipNote compact />
          {message && <div style={{ fontSize: 12, color: t.textMuted }}>{message}</div>}
          {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
          <Summary t={t} r={result} busy={busy} pageSize={pageSize} onPageSize={n => { setPageSize(n); setOffset(0) }} />
          <DealTable t={t} items={items} sort={sort} dir={dir} onSort={sortBy} onOpen={open} busy={busy} filtered={filtersActive(filters)} loaded={!!result} />
          <Pager t={t} r={result} onOffset={setOffset} />
        </div>
      )}
      {inDetail && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" onClick={back} style={iconBtn(t)}>← Back to results{result ? ` (${result.total.toLocaleString()})` : ''}</button>
            {index >= 0 && (
              <>
                <button type="button" disabled={index <= 0} onClick={() => open(items[index - 1].id)} style={{ ...iconBtn(t), opacity: index <= 0 ? 0.4 : 1 }}>‹ Previous</button>
                <button type="button" disabled={index >= items.length - 1} onClick={() => open(items[index + 1].id)} style={{ ...iconBtn(t), opacity: index >= items.length - 1 ? 0.4 : 1 }}>Next ›</button>
                <span style={{ fontSize: 11.5, color: t.textFaint }}>{index + 1} of {items.length} on this page</span>
              </>
            )}
          </div>
          {creating && (
            <NewDeal t={t} viewer={viewer} onCancel={back} onCreated={o => { setCreating(false); setSelected(o.id); setDetail(o) }} />
          )}
          {selected && !detail && !error && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading deal…</div>}
          {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
          {selected && detail && (
            <OpportunityEditor key={detail.id} opp={detail} viewer={viewer} ctx={ctx} onChanged={setDetail}
              onDeleted={back} onMerged={crmId => { setDetail(null); setSelected(crmId) }} />
          )}
        </div>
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

function Summary({ t, r, busy, pageSize, onPageSize }: { t: T; r: DealSearch | null; busy: boolean; pageSize: number; onPageSize: (n: number) => void }) {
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
      <label style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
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

function DealTable({ t, items, sort, dir, onSort, onOpen, busy, filtered, loaded }: {
  t: T; items: DealRow[]; sort: string; dir: 'asc' | 'desc'; onSort: (k: string) => void; onOpen: (id: string) => void; busy: boolean; filtered: boolean; loaded: boolean
}) {
  const phone = useNarrow()
  if (loaded && items.length === 0) {
    return (
      <div style={{ padding: 24, fontSize: 13, color: t.textFaint, border: `1px dashed ${t.border}`, borderRadius: 8 }}>
        {filtered ? 'No deals match these filters. Remove a filter, or clear them all.' : 'No deals yet. Import a CRM snapshot, add a pre-opportunity, or load simulated demand in Settings.'}
      </div>
    )
  }
  if (phone) {
    return (
      <div role="list" aria-label="Deals" style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: busy ? 0.7 : 1 }}>
        {items.map(d => <DealCard key={d.id} t={t} d={d} onOpen={onOpen} />)}
      </div>
    )
  }
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, overflow: 'auto', background: t.bgCard, opacity: busy ? 0.7 : 1 }}>
      <div role="table" aria-label="Deals" style={{ minWidth: 1180 }}>
        <div role="row" style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 8, padding: '7px 12px', borderBottom: `1px solid ${t.border}`, background: t.bgDeep, position: 'sticky', top: 0, zIndex: 1 }}>
          {HEADERS.map(h => <HeaderCell key={h.sort} t={t} h={h} active={sort === h.sort} dir={dir} onSort={onSort} />)}
        </div>
        {items.map(d => <DealRowView key={d.id} t={t} d={d} onOpen={onOpen} />)}
      </div>
    </div>
  )
}

/** A deal as a card, for phones (the table needs the width). */
function DealCard({ t, d, onOpen }: { t: T; d: DealRow; onOpen: (id: string) => void }) {
  const lvl = ENRICHMENT[d.enrichment_status]
  const level = enrichmentColor(t, d.enrichment_status)
  const line = [d.customer, d.segment, d.vertical].filter(Boolean).join(' · ')
  const who = [d.owner ? titleCase(d.owner) : null, d.architect ? 'SA ' + titleCase(d.architect) : null].filter(Boolean).join(' · ')
  return (
    <button type="button" role="listitem" onClick={() => onOpen(d.id)}
      style={{ textAlign: 'left', padding: '10px 12px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <span style={{ flex: 1, fontSize: 13, fontWeight: 700, color: t.text }}>{d.nda ? '🔒 ' : ''}{d.name}</span>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: lvl.counts ? t.text : t.textFaint, textDecoration: lvl.counts ? 'none' : 'line-through' }}>{fmtDemand(d.weighted_gbps, d.weighted_fp)}</span>
      </div>
      {line && <div style={{ fontSize: 11.5, color: t.textMuted }}>{line}</div>}
      {who && <div style={{ fontSize: 11.5, color: t.textFaint }}>{who}</div>}
      <div style={{ fontSize: 11.5, color: t.textFaint }}>{[d.stage, d.close_quarter, pct(d.probability)].filter(Boolean).join(' · ')}</div>
      <span title={lvl.hint} style={{ alignSelf: 'flex-start', fontSize: 10, fontWeight: 800, color: level, border: `1px solid ${level}77`, borderRadius: 3, padding: '0 5px' }}>{lvl.icon} {lvl.label}</span>
    </button>
  )
}

function sortMark(active: boolean, dir: 'asc' | 'desc'): string {
  if (!active) return ''
  return dir === 'asc' ? ' ▲' : ' ▼'
}

function HeaderCell({ t, h, active, dir, onSort }: { t: T; h: { label: string; sort: string; align?: 'right'; from: 'CRM' | 'RB' }; active: boolean; dir: 'asc' | 'desc'; onSort: (k: string) => void }) {
  let aria: 'ascending' | 'descending' | 'none' = 'none'
  if (active) aria = dir === 'asc' ? 'ascending' : 'descending'
  return (
    <div role="columnheader" aria-sort={aria} style={{ textAlign: h.align ?? 'left' }}>
      <button type="button" onClick={() => onSort(h.sort)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: active ? t.blue : t.textFaint }}>
        {h.label}{sortMark(active, dir)}
        <span aria-label={h.from === 'CRM' ? 'from the CRM' : 'RouteBuilder'} style={{ marginLeft: 4, fontSize: 8, fontWeight: 800, color: h.from === 'RB' ? t.green : t.textFaint, opacity: 0.85 }}>{h.from}</span>
      </button>
    </div>
  )
}

function Dash({ t }: { t: T }) { return <span style={{ color: t.textFaint }}>—</span> }

function DealRowView({ t, d, onOpen }: { t: T; d: DealRow; onOpen: (id: string) => void }) {
  const lvl = ENRICHMENT[d.enrichment_status]
  const cell: React.CSSProperties = { fontSize: 12, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
  const sub: React.CSSProperties = { fontSize: 10.5, color: t.textFaint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
  const level = enrichmentColor(t, d.enrichment_status)
  return (
    <div role="row" tabIndex={0} onClick={() => onOpen(d.id)} onKeyDown={e => { if (e.key === 'Enter') onOpen(d.id) }}
      style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 8, padding: '8px 12px', borderBottom: `1px solid ${t.border}`, alignItems: 'center', cursor: 'pointer' }}>
      <div role="cell" style={cell}>
        <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.nda ? '🔒 ' : ''}{d.name}</div>
        <div style={sub}>{[d.code, d.headline].filter(Boolean).join(' · ')}</div>
        {(d.lead_type || d.watchlist || d.stale) && <LeadBadges t={t} type={d.lead_type} evidence={d.evidence} watchlist={d.watchlist} stale={d.stale} compact />}
      </div>
      <div role="cell" style={cell}>{d.customer ?? <Dash t={t} />}</div>
      <div role="cell" style={cell}>
        {d.redacted ? <Dash t={t} /> : (<><div>{d.segment ?? <Dash t={t} />}</div><div style={sub}>{d.vertical ?? ''}</div></>)}
      </div>
      <div role="cell" style={cell}>{d.owner ? titleCase(d.owner) : <Dash t={t} />}</div>
      <div role="cell" style={cell}>{d.architect ? titleCase(d.architect) : <Dash t={t} />}</div>
      <div role="cell" style={cell}>{d.stage ?? <Dash t={t} />}{d.commit_status ? <div style={sub}>{d.commit_status}</div> : null}</div>
      <div role="cell" style={cell}>{d.close_quarter ?? <Dash t={t} />}</div>
      <div role="cell" style={{ ...cell, textAlign: 'right' }}>{pct(d.probability)}</div>
      <div role="cell" style={{ ...cell, textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums', textDecoration: lvl.counts ? 'none' : 'line-through', color: lvl.counts ? t.text : t.textFaint }}
        title={lvl.counts ? 'Counted in the forecast' : 'Not counted until verified'}>
        {fmtDemand(d.weighted_gbps, d.weighted_fp)}
      </div>
      <div role="cell" style={cell}>
        <span title={lvl.hint} style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.03em', color: level, border: `1px solid ${level}77`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>{lvl.icon} {lvl.label}</span>
        {d.status !== 'open' && <div style={sub}>{d.status === 'absent' ? 'Absent from CRM' : d.status}</div>}
      </div>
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
        crm_probability: prob.trim() === '' ? null : Math.max(0, Math.min(100, Number(prob) || 0)) / 100, nda,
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
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        <label style={label}>Name *<input value={name} onChange={e => setName(e.target.value)} placeholder="Bank X APAC refresh" style={inputStyle(t)} /></label>
        <label style={label}>Customer<input value={customer} onChange={e => setCustomer(e.target.value)} style={inputStyle(t)} /></label>
        <label style={label}>Expected close
          <select value={quarter} onChange={e => setQuarter(e.target.value)} style={inputStyle(t)}>
            <option value="">Not set</option>{quarterOptions().map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </label>
        <label style={label}>Probability %<input value={prob} onChange={e => setProb(e.target.value)} inputMode="numeric" placeholder="e.g. 30" style={inputStyle(t)} /></label>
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

