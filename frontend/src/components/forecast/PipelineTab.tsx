/**
 * PipelineTab — the global view of the enrichment pipeline (spec §26).
 *
 * "How far through enrichment are we, and where is the gap?" for every open
 * deal in the forecast:
 *
 *   headline   open deals, how many are verified (complete) and how many are
 *              not, and the demand still waiting on verification
 *   funnel     the four levels side by side — not started, needs completing,
 *              ready to verify, verified — by deals and by demand
 *   breakdown  the same by segment, vertical, close quarter, stage, source,
 *              seller or architect; click a row to see exactly those deals
 *   trend      deals verified each week
 *   biggest    the largest incomplete deals, with why
 *
 * Slice it with the same filters as the Deals list. Counts cover every deal;
 * breakdowns by seller or architect are for Forecasting. Enrichment level is
 * RouteBuilder's own (kept permanently); segment, vertical, stage and seller
 * are read-only CRM values, replaced weekly.
 */
// Where this sits: one page of RouteForecaster, for people who manage the enrichment work (BR-33).
// One request to /forecast/pipeline returns everything on the page (totals, the groups of the
// breakdown, the weekly trend, the biggest incomplete deals). The sub-components below only draw
// parts of that one result.
// The idea to hold on to: "complete" means verified by a person (BR-20). The other three levels are
// all "not complete", and the page names them the way the architects do: ready to verify
// (auto_high), needs completing (auto_low), not started (unenriched). Clicking anything hands a
// filter to the Deals page through `onShowDeals`, it never edits anything here.
import { Kpi } from './Kpi'
import { useState } from 'react'
import { api } from '../../api/client'
import type { DealFilters, EnrichmentLevel, ForecastViewer, LevelCounts, PipelineGroup, PipelineGroupBy, PipelineResult } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { inputStyle, scrollerStyle } from '../fullViewChrome'
import { StackedBars } from './charts'
import { SliceBar } from './SliceBar'
import { EMPTY_FILTERS, ENRICHMENT, dealQuery, enrichmentColor, fmtDemand, pct, plural, titleCase } from './forecastUi'
import { useFetch } from './useFetch'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

// Levels from least to most done. The bars and the funnel read this order backwards (verified
// first) so a full bar looks like progress.
const ORDER: EnrichmentLevel[] = ['unenriched', 'auto_low', 'auto_high', 'verified']
// Every level except verified. This is the filter behind 'Show these deals'.
const INCOMPLETE: EnrichmentLevel[] = ['unenriched', 'auto_low', 'auto_high']
// The queue talks in states, the rest of the app in levels. This maps one to the other (BR-30).
const STATE_LEVEL: Record<'ready' | 'needs_completing' | 'not_started', EnrichmentLevel> = { ready: 'auto_high', needs_completing: 'auto_low', not_started: 'unenriched' }

// What the page is, shown behind the hint beside the first heading.
const INTRO = "Every open deal in the forecast, and how far each is through enrichment. Verified means a solution architect has confirmed it; everything else is not yet complete. Enrichment level is RouteBuilder's own and kept permanently; segment, vertical, stage and seller are read-only CRM values, replaced each week."

// The ways to cut the pipeline. `crm` marks groupings that come from the CRM (read-only values
// replaced every week), so we can say so under the picker. `people` ones (seller, architect) are
// only offered to forecasting and InfraDev NDA viewers.
const BREAKDOWNS: { id: PipelineGroupBy; label: string; people?: boolean; crm: boolean }[] = [
  { id: 'segment', label: 'Customer segment', crm: true }, { id: 'vertical', label: 'Vertical', crm: true },
  { id: 'close', label: 'Close quarter', crm: true }, { id: 'stage', label: 'CRM stage', crm: true },
  { id: 'source', label: 'Source (CRM / pre-opportunity)', crm: false },
  { id: 'owner', label: 'Seller', people: true, crm: true }, { id: 'architect', label: 'Solution architect', people: true, crm: false },
]

/** The Deals-tab filter for "the incomplete deals in this breakdown row". */
// Turns one breakdown row into the Deals page filter that lists exactly the incomplete open deals
// in it. If the row has no value there is nothing to add, so only the
// incomplete and open filters stay (the table does not make such rows clickable anyway).
function rowFilters(by: PipelineGroupBy, value: string | null, base: DealFilters): DealFilters {
  const f: DealFilters = { ...base, level: INCOMPLETE, status: ['open'] }
  if (value === null) return f
  switch (by) {
    case 'segment': return { ...f, segment: [value] }
    case 'vertical': return { ...f, vertical: [value] }
    case 'close': return { ...f, quarter: [value] }
    case 'stage': return { ...f, stage: [value] }
    case 'source': return { ...f, source: [value] }
    case 'owner': return { ...f, owner: [value] }
    default: return { ...f, architect: [value] }
  }
}

// The page. It owns the slice (the same filters as the Deals list) and which breakdown is chosen.
// `scope: 'all'` is forced so the page always covers every deal and not only 'my deals'. `seesAll`
// is the forecasting or InfraDev NDA check. The server hides NDA detail either way.
export function PipelineTab({ viewer, onShowDeals, onOpenDeal }: {
  viewer: ForecastViewer
  onShowDeals: (f: DealFilters) => void
  onOpenDeal: (id: string) => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const [slice, setSlice] = useState<DealFilters>(EMPTY_FILTERS)
  const [by, setBy] = useState<PipelineGroupBy>('segment')
  // A string version of the slice, because useFetch compares its dependencies by value and an
  // object would look new on every render.
  const sliceKey = JSON.stringify(slice)
  const { data, error, loading } = useFetch<PipelineResult>(() => api.getPipeline(dealQuery({ ...slice, scope: 'all' }, { group_by: by })), [sliceKey, by])

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <SliceBar t={t} slice={slice} onChange={p => setSlice(prev => ({ ...prev, ...p }))} people={seesAll} onShow={() => onShowDeals({ ...slice, status: ['open'] })} />
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {!data && !error && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
        {data && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, opacity: loading ? 0.6 : 1 }}>
            <Headline t={t} r={data} onShow={() => onShowDeals({ ...slice, level: INCOMPLETE, status: ['open'] })} />
            <Funnel t={t} r={data} info={INTRO} onLevel={lvl => onShowDeals({ ...slice, level: [lvl], status: ['open'] })} />
            <Breakdown t={t} r={data} by={by} onBy={setBy} seesAll={seesAll} slice={slice} onShow={onShowDeals} />
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              <Weekly t={t} r={data} />
              <Biggest t={t} r={data} onOpen={onOpenDeal} />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── Headline and funnel ──────────────────────────────────────────────────────

// A card is just the shared Kpi.
function Card(p: { t: T; label: string; value: string; sub?: React.ReactNode; tone?: string; info?: string }) { return <Kpi {...p} /> }

// The four big numbers across the top. 'Demand waiting on verification' is demand that does not
// count yet, shown next to what counts now.
function Headline({ t, r, onShow }: { t: T; r: PipelineResult; onShow: () => void }) {
  const tt = r.totals
  const lv = tt.by_level
  return (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <Card t={t} label="Open deals in the forecast" value={tt.deals.toLocaleString()} sub={`${plural(Object.values(r.groups).length, 'group')} in this breakdown`} />
      <Card t={t} label="Complete (verified)" value={tt.deals ? `${tt.by_level.verified.toLocaleString()} · ${pct(tt.verified_share)}` : '—'} tone={enrichmentColor(t, 'verified')}
        info="Verified: a solution architect has confirmed the deal." />
      <Card t={t} label="Not complete" value={tt.not_complete.toLocaleString()} tone={enrichmentColor(t, 'unenriched')}
        sub={<>{lv.auto_high} ready to verify · {lv.auto_low} needs completing · {lv.unenriched} not started
          <br /><button type="button" onClick={onShow} style={{ background: 'none', border: 'none', color: t.blue, padding: '4px 0', cursor: 'pointer', fontSize: 12 }}>Show these deals</button></>} />
      <Card t={t} label="Demand waiting on verification" value={fmtDemand(tt.waiting_gbps, tt.waiting_fp)} tone={enrichmentColor(t, 'auto_low')}
        sub={<>{fmtDemand(tt.counted_gbps, tt.counted_fp)} counted now · {tt.urgent_incomplete} incomplete close this quarter or next</>} />
    </div>
  )
}

// A thin stacked bar of the four levels. It is a picture, so it has an aria-label that reads the
// counts out for screen readers.
function LevelBar({ t, counts, total, height = 14 }: { t: T; counts: LevelCounts; total: number; height?: number }) {
  return (
    <div role="img" aria-label={ORDER.map(l => `${ENRICHMENT[l].label} ${counts[l]}`).join(', ')}
      style={{ display: 'flex', gap: 2, height, borderRadius: 4, overflow: 'hidden', background: t.bgDeep }}>
      {total > 0 && [...ORDER].reverse().filter(l => counts[l] > 0).map(l => (
        <div key={l} title={`${ENRICHMENT[l].label}: ${counts[l]}`} style={{ flex: counts[l], background: enrichmentColor(t, l) }} />
      ))}
    </div>
  )
}

/** Verified first, then ready, completing, not started: reads as "how full is the bar". */
function Funnel({ t, r, info, onLevel }: { t: T; r: PipelineResult; info: string; onLevel: (l: EnrichmentLevel) => void }) {
  const tt = r.totals
  return (
    <section style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 800, color: t.text, display: 'flex', alignItems: 'center', gap: 6 }}>Where the pipeline is<Hint text={info} /></div>
      <LevelBar t={t} counts={tt.by_level} total={tt.deals} height={22} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
        {[...ORDER].reverse().map(l => (
          <button key={l} type="button" onClick={() => onLevel(l)} title={ENRICHMENT[l].hint}
            style={{ textAlign: 'left', padding: '8px 10px', borderRadius: 8, border: `1px solid ${enrichmentColor(t, l)}88`, background: 'transparent', cursor: 'pointer', fontFamily: 'inherit' }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, color: t.textMuted }}>{ENRICHMENT[l].icon} {ENRICHMENT[l].label}</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{tt.by_level[l].toLocaleString()} <span style={{ fontSize: 12, fontWeight: 500, color: t.textFaint }}>{tt.deals ? pct(tt.by_level[l] / tt.deals) : ''}</span></div>
            <div style={{ fontSize: 11, color: t.textFaint }}>{ENRICHMENT[l].counts ? 'counted in the forecast' : 'not counted yet'}</div>
          </button>
        ))}
      </div>
    </section>
  )
}

// ── Breakdown ────────────────────────────────────────────────────────────────

type SortKey = 'not_complete' | 'deals' | 'verified_share' | 'waiting' | 'urgent' | 'label'

function sortArrow(active: boolean, desc: boolean): string {
  if (!active) return ''
  return desc ? ' ▼' : ' ▲'
}

function ariaSort(active: boolean, desc: boolean): 'ascending' | 'descending' | 'none' {
  if (!active) return 'none'
  return desc ? 'descending' : 'ascending'
}

// Sort the breakdown rows for the column chosen. 'Close quarter' is a special case: for the label
// column we keep the order the server sent instead of sorting the text. The 'waiting' sort adds lit
// Gbps and 1,000 per fibre pair to get one number, the same rule the queue uses for value (BR-31).
// It is only for ordering.
function sorted(groups: PipelineGroup[], key: SortKey, desc: boolean, by: PipelineGroupBy): PipelineGroup[] {
  if (by === 'close' && key === 'label') return desc ? [...groups].reverse() : groups
  const val = (g: PipelineGroup): number | string => {
    switch (key) {
      case 'deals': return g.deals
      case 'verified_share': return g.verified_share ?? 0
      case 'waiting': return g.waiting_gbps + g.waiting_fp * 1000
      case 'urgent': return g.urgent_incomplete
      case 'label': return g.label.toLowerCase()
      default: return g.not_complete
    }
  }
  const out = [...groups].sort((a, b) => {
    const x = val(a), y = val(b)
    return typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number)
  })
  return desc ? out.reverse() : out
}

// The table. The sort state is local to the table. Clicking a header that is already the sort
// column flips the direction. A new column starts descending, except the name column, which starts
// A to Z. A row with no value (for example deals with no segment) has nothing to filter on, so it
// is not clickable.
function Breakdown({ t, r, by, onBy, seesAll, slice, onShow }: {
  t: T; r: PipelineResult; by: PipelineGroupBy; onBy: (b: PipelineGroupBy) => void; seesAll: boolean; slice: DealFilters; onShow: (f: DealFilters) => void
}) {
  const [key, setKey] = useState<SortKey>('not_complete')
  const [desc, setDesc] = useState(true)
  const rows = sorted(r.groups, key, desc, by)
  const cell: React.CSSProperties = { padding: '6px 8px', borderBottom: `1px solid ${t.border}`, fontSize: 12, color: t.text }
  const head = (label: string, k: SortKey, right = true) => (
    <th style={{ ...cell, textAlign: right ? 'right' : 'left', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }} aria-sort={ariaSort(key === k, desc)}>
      <button type="button" onClick={() => { if (key === k) setDesc(!desc); else { setKey(k); setDesc(k !== 'label') } }}
        style={{ background: 'none', border: 'none', padding: '5px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', fontWeight: 700, color: key === k ? t.blue : t.textFaint }}>
        {label}{sortArrow(key === k, desc)}
      </button>
    </th>
  )
  const crm = BREAKDOWNS.find(b => b.id === by)?.crm
  return (
    <section style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
      <div style={{ padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', borderBottom: `1px solid ${t.border}` }}>
        <span style={{ fontSize: 13, fontWeight: 800, color: t.text }}>Break it down by</span>
        <select aria-label="Break down by" value={by} onChange={e => onBy(e.target.value as PipelineGroupBy)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          {BREAKDOWNS.filter(b => seesAll || !b.people).map(b => <option key={b.id} value={b.id}>{b.label}{b.crm ? ' (CRM)' : ''}</option>)}
        </select>
        {crm && <span style={{ fontSize: 11.5, color: t.textFaint }}>🔒 The grouping comes from the CRM; the enrichment shown is RouteBuilder’s.</span>}
        <Hint text="Click a row to see its incomplete deals." />
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 820 }}>
          <thead><tr>
            {head('Group', 'label', false)}{head('Deals', 'deals')}
            <th style={{ ...cell, width: 230, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: t.textFaint, textAlign: 'left' }}>Progress</th>
            {head('Verified', 'verified_share')}{head('Not complete', 'not_complete')}{head('Waiting demand', 'waiting')}{head('Closing soon', 'urgent')}
          </tr></thead>
          <tbody>
            {rows.map(g => {
              const clickable = g.value !== null
              return (
                <tr key={g.key} tabIndex={clickable ? 0 : -1} onClick={() => clickable && onShow(rowFilters(by, g.value, slice))}
                  onKeyDown={e => { if (e.key === 'Enter' && clickable) onShow(rowFilters(by, g.value, slice)) }} style={{ cursor: clickable ? 'pointer' : 'default' }}>
                  <td style={cell}><b>{by === 'owner' || by === 'architect' ? titleCase(g.label) : g.label}</b></td>
                  <td style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{g.deals.toLocaleString()}</td>
                  <td style={cell}><LevelBar t={t} counts={g.by_level} total={g.deals} height={10} /></td>
                  <td style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{pct(g.verified_share)}</td>
                  <td style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>{g.not_complete.toLocaleString()}</td>
                  <td style={{ ...cell, textAlign: 'right' }}>{fmtDemand(g.waiting_gbps, g.waiting_fp)}</td>
                  <td style={{ ...cell, textAlign: 'right', color: g.urgent_incomplete ? t.red : t.textFaint, fontWeight: g.urgent_incomplete ? 700 : 400 }}>{g.urgent_incomplete}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div style={{ padding: '6px 12px', display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11, color: t.textMuted }}>
        {[...ORDER].reverse().map(l => <span key={l}><span aria-hidden style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: enrichmentColor(t, l), marginRight: 5 }} />{ENRICHMENT[l].label}</span>)}
      </div>
    </section>
  )
}

// ── Trend and biggest incomplete ─────────────────────────────────────────────

// The server sends week start dates as plain YYYY-MM-DD. The T00:00:00 makes the browser read it as
// local midnight, otherwise a date-only string is read as UTC and can show as the day before.
function weekLabel(iso: string): string {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

// Deals verified per week. Each open deal is counted once, in the week of its latest
// verification date.
function Weekly({ t, r }: { t: T; r: PipelineResult }) {
  const weeks = r.weekly.map(w => w.week)
  const total = r.weekly.reduce((n, w) => n + w.verified, 0)
  return (
    <section style={{ flex: '1 1 440px', minWidth: 0, border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12 }}>
      <StackedBars title="Deals verified each week" unitLabel={`${total} in the last ${weeks.length} weeks`} info="Counted from each open deal's latest verification date." quarters={weeks} xLabel={weekLabel}
        series={[{ key: 'verified', label: 'Verified', color: enrichmentColor(t, 'verified'), values: r.weekly.map(w => w.verified) }]}
        format={v => String(Math.round(v))} height={200} />
    </section>
  )
}

// The largest incomplete deals with a reason each. They are in the same order architects work in
// (demand, urgency and probability, BR-31). A deal the viewer may not see (`redacted`) is shown but
// can't be opened.
function Biggest({ t, r, onOpen }: { t: T; r: PipelineResult; onOpen: (id: string) => void }) {
  return (
    <section style={{ flex: '1 1 440px', minWidth: 0, border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
      <div style={{ padding: '10px 12px', borderBottom: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: t.text, display: 'flex', alignItems: 'center', gap: 6 }}>Biggest incomplete deals<Hint text="Ordered by demand × urgency × probability — the same order architects work in." /></div>
      </div>
      {r.top_incomplete.length === 0 && <div style={{ padding: 14, fontSize: 12.5, color: t.green }}>🎉 Nothing incomplete here.</div>}
      {r.top_incomplete.map(d => {
        const level = STATE_LEVEL[d.state]
        const color = enrichmentColor(t, level)
        return (
          <button key={d.id} type="button" disabled={d.redacted} onClick={() => onOpen(d.id)}
            style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', border: 'none', borderBottom: `1px solid ${t.border}`, background: 'transparent', cursor: d.redacted ? 'default' : 'pointer', fontFamily: 'inherit' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
              <span style={{ flex: 1, fontSize: 12.5, fontWeight: 700, color: t.text }}>{d.nda ? '🔒 ' : ''}{d.name}</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: t.text }}>{fmtDemand(d.weighted_gbps, d.weighted_fp)}</span>
            </div>
            <div style={{ fontSize: 11, color: t.textFaint }}>{[d.customer, d.architect ? 'SA ' + titleCase(d.architect) : 'no architect', d.close_quarter ? 'closes ' + d.close_quarter : null].filter(Boolean).join(' · ')}</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 2 }}>
              <span style={{ fontSize: 11, fontWeight: 800, color, border: `1px solid ${color}77`, borderRadius: 3, padding: '0 5px' }}>{ENRICHMENT[level].label}</span>
              <span style={{ fontSize: 11, color: t.textMuted }}>{d.reasons.slice(0, 2).join(' · ')}</span>
            </div>
          </button>
        )
      })}
    </section>
  )
}
