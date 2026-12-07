/**
 * QueueTab — the architect enrichment work queue (spec §25).
 *
 * The aim is that every opportunity is VERIFIED by a solution architect. This
 * screen is each architect's list of what is left, best first, and the way to
 * clear it quickly:
 *
 *   My queue        the deals where you are the solution architect and nothing
 *                   is confirmed yet, in priority order (big, soon and likely
 *                   first), each with the reason it is not counted yet
 *   Work a deal     open it beside the list — the Enrichment Wizard opens by
 *                   itself where the deal still needs reading — then
 *                   "Verify & next" or "Skip"
 *   Ready to verify automatic readings that matched exactly: confirm them one
 *                   by one, or all together after a deliberate confirmation
 *   Workload        Forecasting sees every architect's progress and the
 *                   unassigned deals, and can open anyone's queue
 *
 * Verifying says "this reading is right". It becomes RouteBuilder's own data:
 * a later weekly CRM import never overwrites it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { ArchitectLoad, ForecastOpportunity, ForecastViewer, QueueItem, QueueResult, QueueState, WorkloadResult } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { ConfirmDialog } from '../ConfirmDialog'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { OpportunityEditor } from './OpportunityEditor'
import { asvTitle, enrichmentColor, errText, fmtAsv, fmtDemand, pct, plural, titleCase } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Ctx = Parameters<typeof OpportunityEditor>[0]['ctx']
type Mode = 'queue' | 'workload'

const STATE_FILTERS: { id: 'all' | QueueState; label: string }[] = [
  { id: 'all', label: 'Everything left' }, { id: 'ready', label: 'Ready to verify' },
  { id: 'needs_completing', label: 'Needs completing' }, { id: 'not_started', label: 'Not started' },
]
const STATE_LEVEL: Record<QueueState, 'unenriched' | 'auto_low' | 'auto_high'> = { not_started: 'unenriched', needs_completing: 'auto_low', ready: 'auto_high' }
const SORTS = [{ id: 'asv', label: 'ASV (largest first)' }, { id: 'priority', label: 'Priority' }, { id: 'close', label: 'Closing soonest' }, { id: 'demand', label: 'Largest demand' }, { id: 'state', label: 'Ready first' }]

export function QueueTab({ viewer, ctx, onOpenDeal, onCount }: {
  viewer: ForecastViewer
  ctx: Ctx
  onOpenDeal: (id: string) => void
  onCount: (n: number) => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const [mode, setMode] = useState<Mode>('queue')
  const [architect, setArchitect] = useState('me')
  const [state, setState] = useState<'all' | QueueState>('all')
  // null = not chosen yet: largest ASV first, falling back to Priority when the CRM gave no ASV.
  const [sort, setSort] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)
  const [result, setResult] = useState<QueueResult | null>(null)
  const [workload, setWorkload] = useState<WorkloadResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<ForecastOpportunity | null>(null)
  const [confirmBulk, setConfirmBulk] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // The queue page.
  useEffect(() => {
    if (mode !== 'queue') return
    let alive = true
    const q = new URLSearchParams({ architect, state, sort: sort ?? 'asv', offset: String(offset), limit: '50' })
    api.getQueue(q.toString())
      .then(r => {
        if (!alive) return
        setResult(r); setError(null)
        // Nothing carries an ASV: the default order falls back to Priority.
        if (sort === null && !r.items.some(i => i.asv != null)) setSort('priority')
        if (architect === 'me') onCount(r.counts.not_started + r.counts.needs_completing + r.counts.ready)
      })
      .catch(e => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [mode, architect, state, sort, offset, reload, onCount])

  // Everyone's workload (Forecasting): the overview and the architect list.
  useEffect(() => {
    if (!seesAll) return
    let alive = true
    api.getQueueWorkload().then(w => { if (alive) setWorkload(w) }).catch(() => undefined)
    return () => { alive = false }
  }, [seesAll, reload])

  // The open deal, in full.
  useEffect(() => {
    if (!selected) return
    let alive = true
    api.getForecastOpportunity(selected).then(d => { if (alive) setDetail(d) }).catch(e => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [selected])

  const items = useMemo(() => result?.items ?? [], [result])
  const index = selected ? items.findIndex(i => i.id === selected) : -1
  const current = index >= 0 ? items[index] : null
  const nextId = useCallback(() => items[index + 1]?.id ?? items[index - 1]?.id ?? null, [items, index])

  const choose = (id: string | null) => { setDetail(null); setSelected(id); if (!id) setReload(n => n + 1) }
  const refresh = () => setReload(n => n + 1)
  const openArchitect = (name: string | null) => { setArchitect(name ?? 'unassigned'); setState('all'); setOffset(0); setSelected(null); setDetail(null); setMode('queue') }

  async function verifyAndNext() {
    if (!current) return
    setError(null)
    try {
      await api.verifyForecastSolutions(current.id)
      setNotice(`Verified “${current.name}”.`)
      const next = nextId()
      refresh()
      choose(next)
    } catch (e) { setError(errText(e)) }
  }
  async function verifyReady() {
    setConfirmBulk(false)
    setError(null)
    try {
      const r = await api.bulkVerify(result?.ready_ids ?? [])
      setNotice(bulkNotice(r.verified.length, r.skipped.length))
      setSelected(null); setDetail(null); refresh()
    } catch (e) { setError(errText(e)) }
  }

  const showList = !phone || !selected
  const showDetail = !!selected && (!phone || !!selected)
  const who = whoLabel(architect)

  return (
    <div style={{ ...scrollerStyle(phone), flex: 1, minHeight: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(!phone || !selected) && (
          <Header t={t} seesAll={seesAll} mode={mode} onMode={m => { setMode(m); setSelected(null); setDetail(null) }} architect={architect}
            onArchitect={a => { openArchitect(a === 'me' ? 'me' : a) }} workload={workload} />
        )}
        {notice && <div role="status" style={{ fontSize: 12, color: t.green }}>✓ {notice}</div>}
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {mode === 'workload' && <Workload t={t} w={workload} onOpen={openArchitect} />}
        {mode === 'queue' && result && (!phone || !selected) && (
          <Progress t={t} who={who} r={result} state={state} onState={s => { setState(s); setOffset(0); choose(null) }} onVerifyReady={() => setConfirmBulk(true)} />
        )}
        {mode === 'queue' && (
          <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexDirection: phone ? 'column' : 'row' }}>
            {showList && (
              <div ref={listRef} style={{ width: phone ? '100%' : 410, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <label style={{ fontSize: 11.5, color: t.textMuted, display: 'flex', gap: 6, alignItems: 'center' }}>
                    Order
                    <select value={sort ?? 'asv'} onChange={e => { setSort(e.target.value); setOffset(0); choose(null) }} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
                      {SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </select>
                  </label>
                  <span style={{ marginLeft: 'auto', fontSize: 11.5, color: t.textFaint }}>{result ? `${result.total} in this list` : ''}</span>
                </div>
                {result && items.length === 0 && <Empty t={t} r={result} seesAll={seesAll} mode={mode} onWorkload={() => setMode('workload')} />}
                {items.map(i => (
                  <QueueCard key={i.id} t={t} item={i} active={i.id === selected} unassigned={architect === 'unassigned'} architects={workload?.architects ?? []}
                    onOpen={() => choose(i.id)} onChanged={refresh} />
                ))}
                {result && result.total > result.limit && (
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                    <button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - result.limit))} style={{ ...iconBtn(t), opacity: offset === 0 ? 0.4 : 1 }}>‹ Prev</button>
                    <span style={{ fontSize: 12, color: t.textMuted, alignSelf: 'center' }}>{offset + 1}–{Math.min(result.total, offset + result.limit)} of {result.total}</span>
                    <button type="button" disabled={offset + result.limit >= result.total} onClick={() => setOffset(offset + result.limit)} style={{ ...iconBtn(t), opacity: offset + result.limit >= result.total ? 0.4 : 1 }}>Next ›</button>
                  </div>
                )}
              </div>
            )}
            {showDetail && (
              <DetailPane t={t} phone={phone} viewer={viewer} ctx={ctx} current={current} detail={detail} selected={selected} error={error} hasNext={!!nextId()}
                onBack={() => choose(null)} onVerify={() => void verifyAndNext()} onSkip={() => choose(nextId())} onOpenDeal={() => onOpenDeal(selected ?? '')}
                onChanged={d => { setDetail(d); refresh() }} onMerged={id => choose(id)} />
            )}
            {!selected && !phone && result && items.length > 0 && (
              <div style={{ flex: 1, minWidth: 0, fontSize: 13, color: t.textFaint, padding: '24px 8px' }}>
                Pick a deal to work on. {result.counts.ready > 0 ? 'Start with the ones marked Ready to verify — they are quick.' : ''}
              </div>
            )}
          </div>
        )}
      </div>
      {confirmBulk && result && (
        <ConfirmDialog title={`Verify ${plural(result.ready_ids.length, 'deal')}?`} confirmLabel="Yes, they are right"
          body={`You are confirming that the automatic readings on these ${result.ready_ids.length} deals are correct. They then count as verified and a later CRM import will never overwrite them. Deals that cannot be confirmed as they stand are left alone.`}
          onCancel={() => setConfirmBulk(false)} onConfirm={() => void verifyReady()} />
      )}
    </div>
  )
}

// ── Header and progress ──────────────────────────────────────────────────────

function whoLabel(architect: string): string {
  if (architect === 'me') return 'Your'
  return architect === 'unassigned' ? 'Unassigned' : titleCase(architect) + "'s"
}

function bulkNotice(done: number, skipped: number): string {
  const base = 'Verified ' + plural(done, 'deal') + '.'
  return skipped ? base + ' ' + skipped + ' could not be confirmed as they stand and were left alone.' : base
}

function Header({ t, seesAll, mode, onMode, architect, onArchitect, workload }: {
  t: T; seesAll: boolean; mode: Mode; onMode: (m: Mode) => void; architect: string; onArchitect: (a: string) => void; workload: WorkloadResult | null
}) {
  const names = (workload?.architects ?? []).filter(a => a.architect).map(a => a.architect as string)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 12.5, color: t.text }}>
        The aim is every opportunity <b>verified</b> by a solution architect. Verifying confirms an automatic reading is right — it becomes RouteBuilder's own data, and a weekly CRM import never overwrites it.
      </div>
      {seesAll && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {(['queue', 'workload'] as const).map(m => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => onMode(m)}
              style={{ padding: '5px 14px', borderRadius: 16, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${mode === m ? t.blue : t.border}`, background: mode === m ? t.blue + '22' : 'transparent', color: mode === m ? t.blue : t.textMuted }}>
              {m === 'queue' ? 'Queue' : 'Everyone’s workload'}
            </button>
          ))}
          {mode === 'queue' && (
            <select aria-label="Whose queue" value={architect} onChange={e => onArchitect(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
              <option value="me">My queue</option>
              <option value="unassigned">Unassigned deals</option>
              {names.map(n => <option key={n} value={n}>{titleCase(n)}</option>)}
            </select>
          )}
        </div>
      )}
    </div>
  )
}

function Progress({ t, who, r, state, onState, onVerifyReady }: {
  t: T; who: string; r: QueueResult; state: 'all' | QueueState; onState: (s: 'all' | QueueState) => void; onVerifyReady: () => void
}) {
  const p = r.progress
  const share = p.share ?? 0
  const left = r.counts.ready + r.counts.needs_completing + r.counts.not_started
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 15, fontWeight: 800, color: t.text }}>{who} queue</span>
        <span style={{ fontSize: 12.5, color: t.textMuted }}>
          <b style={{ color: t.text }}>{p.verified}</b> of {p.open_deals} open deals verified{p.share !== null ? ` (${pct(share)})` : ''}
          {p.verified_last_7_days > 0 ? ` · ${p.verified_last_7_days} in the last 7 days` : ''}
        </span>
        {left > 0 && <span style={{ fontSize: 12, color: t.textFaint }}>{fmtDemand(r.pending.gbps, r.pending.fp)} of demand waiting on verification</span>}
      </div>
      <div role="img" aria-label={`${pct(share)} verified`} style={{ height: 8, borderRadius: 4, background: t.bgDeep, overflow: 'hidden' }}>
        <div style={{ width: `${Math.round(share * 100)}%`, height: '100%', background: enrichmentColor(t, 'verified') }} />
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {STATE_FILTERS.map(f => {
          const n = f.id === 'all' ? left : r.counts[f.id]
          const on = state === f.id
          const color = f.id === 'all' ? t.blue : enrichmentColor(t, STATE_LEVEL[f.id])
          return (
            <button key={f.id} type="button" aria-pressed={on} onClick={() => onState(f.id)}
              style={{ padding: '5px 12px', borderRadius: 16, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${on ? color : t.border}`, background: on ? color + '22' : 'transparent', color: on ? color : t.textMuted }}>
              {f.label} <b>{n}</b>
            </button>
          )
        })}
        {r.ready_ids.length > 0 && (
          <button type="button" onClick={onVerifyReady} style={{ ...iconBtn(t, t.green), marginLeft: 'auto' }}>✓ Verify all {r.ready_ids.length} ready…</button>
        )}
      </div>
    </div>
  )
}

function emptyText(r: QueueResult, done: boolean): string {
  if (done) return '🎉 Nothing left — every open deal here is verified.'
  if (r.unassigned) return 'No unassigned deals.'
  return 'Nothing in this list. Deals appear here when you are their solution architect and they are not yet verified.'
}

function Empty({ t, r, seesAll, mode, onWorkload }: { t: T; r: QueueResult; seesAll: boolean; mode: Mode; onWorkload: () => void }) {
  const done = r.progress.open_deals > 0 && r.counts.ready + r.counts.needs_completing + r.counts.not_started === 0
  return (
    <div style={{ padding: 18, borderRadius: 8, border: `1px dashed ${t.border}`, fontSize: 13, color: done ? t.green : t.textFaint }}>
      {emptyText(r, done)}
      {!done && seesAll && mode === 'queue' && (
        <div style={{ marginTop: 10 }}>
          <button type="button" onClick={onWorkload} style={{ ...iconBtn(t, t.blue) }}>See everyone’s workload</button>
        </div>
      )}
    </div>
  )
}

// ── One queue card ───────────────────────────────────────────────────────────

function QueueCard({ t, item, active, unassigned, architects, onOpen, onChanged }: {
  t: T; item: QueueItem; active: boolean; unassigned: boolean; architects: ArchitectLoad[]; onOpen: () => void; onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [assignTo, setAssignTo] = useState('')
  const color = enrichmentColor(t, STATE_LEVEL[item.state])
  const names = useMemo(() => architects.filter(a => a.architect).map(a => a.architect as string), [architects])

  async function verify() {
    setBusy(true); setError(null)
    try { await api.verifyForecastSolutions(item.id); onChanged() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  async function assign() {
    setBusy(true); setError(null)
    try { await api.updateForecastOpportunity(item.id, { solution_architect: assignTo.trim() }); onChanged() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }

  return (
    <div style={{ border: `1px solid ${active ? t.blue : color + '88'}`, borderRadius: 8, background: active ? t.bgCardSelected : t.bgCard, padding: '9px 11px', display: 'flex', flexDirection: 'column', gap: 4 }}>
      <button type="button" onClick={onOpen} style={{ background: 'none', border: 'none', padding: 0, margin: 0, font: 'inherit', textAlign: 'left', color: 'inherit', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
          <span style={{ flex: 1, fontSize: 13, fontWeight: 700, color: t.text }}>{item.nda ? '🔒 ' : ''}{item.name}</span>
          {item.asv != null && <span title={asvTitle(item)} style={{ fontSize: 13, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>ASV {fmtAsv(item.asv)}</span>}
          <span title="Priority: demand × urgency × probability" style={{ fontSize: 11, color: t.textFaint, fontVariantNumeric: 'tabular-nums' }}>#{Math.round(item.priority)}</span>
        </span>
        <span style={{ fontSize: 11.5, color: t.textMuted }}>{[item.customer, item.segment, item.vertical].filter(Boolean).join(' · ')}</span>
        <span style={{ fontSize: 11.5, color: t.textFaint }}>
          {[item.stage, item.close_quarter ? 'closes ' + item.close_quarter : null, pct(item.probability), item.owner ? 'seller ' + titleCase(item.owner) : null].filter(Boolean).join(' · ')}
        </span>
      </button>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.03em', color, border: `1px solid ${color}77`, borderRadius: 3, padding: '0 5px' }}>{item.state_label}</span>
        {item.weighted_gbps + item.weighted_fp > 0 && <span style={{ fontSize: 11.5, fontWeight: 700, color: t.text }}>{fmtDemand(item.weighted_gbps, item.weighted_fp)}</span>}
        <span style={{ flex: 1 }} />
        {item.state === 'ready' && item.ready && (
          <button type="button" disabled={busy} onClick={() => void verify()} style={{ ...iconBtn(t, t.green), padding: '4px 10px', fontSize: 11.5 }}>✓ Verify</button>
        )}
      </div>
      {item.reasons.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11.5, color: t.textMuted }}>
          {item.reasons.map(r => <li key={r}>{r}</li>)}
        </ul>
      )}
      {unassigned && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input list="rb-architects" value={assignTo} onChange={e => setAssignTo(e.target.value)} placeholder="Assign an architect…" aria-label="Assign an architect" style={{ ...inputStyle(t), flex: 1 }} />
          <datalist id="rb-architects">{names.map(n => <option key={n} value={titleCase(n)} />)}</datalist>
          <button type="button" disabled={!assignTo.trim() || busy} onClick={() => void assign()} style={{ ...iconBtn(t, assignTo.trim() ? t.blue : undefined), opacity: assignTo.trim() ? 1 : 0.5 }}>Assign</button>
        </div>
      )}
      {error && <div style={{ fontSize: 11.5, color: t.red }}>⚠ {error}</div>}
    </div>
  )
}

// ── Everyone's workload (Forecasting) ────────────────────────────────────────

function Workload({ t, w, onOpen }: { t: T; w: WorkloadResult | null; onOpen: (name: string | null) => void }) {
  if (!w) return <div style={{ fontSize: 12, color: t.textFaint }}>Loading…</div>
  const cell: React.CSSProperties = { padding: '6px 8px', borderBottom: `1px solid ${t.border}`, fontSize: 12, color: t.text }
  const num: React.CSSProperties = { ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
  const heads = ['Architect', 'Verified', 'Ready', 'Needs completing', 'Not started', 'Waiting demand', 'Urgent', 'Earliest close', 'Last 7 days']
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'auto' }}>
      <div style={{ padding: '8px 12px', fontSize: 12, color: t.textMuted }}>
        {w.totals.verified} of {w.totals.open_deals} open deals verified ({pct(w.totals.open_deals ? w.totals.verified / w.totals.open_deals : 0)}) · {w.totals.waiting} waiting on an architect. Click a row to open that queue.
      </div>
      <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 880 }}>
        <thead><tr>{heads.map((h, i) => <th key={h} style={{ ...cell, textAlign: i === 0 ? 'left' : 'right', color: t.textFaint, fontWeight: 700, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</th>)}</tr></thead>
        <tbody>
          {w.architects.map(a => (
            <tr key={a.architect ?? 'unassigned'} tabIndex={0} onClick={() => onOpen(a.architect)} onKeyDown={e => { if (e.key === 'Enter') onOpen(a.architect) }} style={{ cursor: 'pointer' }}>
              <td style={cell}><b>{a.architect ? titleCase(a.architect) : 'Unassigned'}</b>{!a.architect && <span style={{ color: t.orange }}> · no architect yet</span>}</td>
              <td style={num}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                  <span style={{ width: 54, height: 6, borderRadius: 3, background: t.bgDeep, overflow: 'hidden', display: 'inline-block' }}>
                    <span style={{ display: 'block', width: `${Math.round((a.share ?? 0) * 100)}%`, height: '100%', background: enrichmentColor(t, 'verified') }} />
                  </span>
                  {a.verified}/{a.open_deals} <span style={{ color: t.textFaint }}>({pct(a.share)})</span>
                </div>
              </td>
              <td style={{ ...num, color: a.ready ? enrichmentColor(t, 'auto_high') : t.textFaint }}>{a.ready}</td>
              <td style={{ ...num, color: a.needs_completing ? enrichmentColor(t, 'auto_low') : t.textFaint }}>{a.needs_completing}</td>
              <td style={{ ...num, color: a.not_started ? enrichmentColor(t, 'unenriched') : t.textFaint }}>{a.not_started}</td>
              <td style={num}>{fmtDemand(a.pending_gbps, a.pending_fp)}</td>
              <td style={{ ...num, color: a.urgent ? t.red : t.textFaint, fontWeight: a.urgent ? 700 : 400 }}>{a.urgent}</td>
              <td style={num}>{a.earliest_close ?? '—'}</td>
              <td style={num}>{a.verified_last_7_days}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── The deal being worked ────────────────────────────────────────────────────

function DetailPane({ t, phone, viewer, ctx, current, detail, selected, error, hasNext, onBack, onVerify, onSkip, onOpenDeal, onChanged, onMerged }: {
  t: T; phone: boolean; viewer: ForecastViewer; ctx: Ctx; current: QueueItem | null; detail: ForecastOpportunity | null; selected: string | null; error: string | null
  hasNext: boolean; onBack: () => void; onVerify: () => void; onSkip: () => void; onOpenDeal: () => void
  onChanged: (d: ForecastOpportunity) => void; onMerged: (id: string) => void
}) {
  const ready = !!current?.ready
  return (
    <div style={{ flex: 1, minWidth: 0, width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {phone && <button type="button" onClick={onBack} style={iconBtn(t)}>← Queue</button>}
        <button type="button" disabled={!ready} onClick={onVerify}
          title={ready ? 'Confirm every reading on this deal and move to the next' : 'Complete the readings first (add bandwidth and both end points)'}
          style={{ ...iconBtn(t, ready ? t.green : undefined), opacity: ready ? 1 : 0.5 }}>✓ Verify & next</button>
        <button type="button" onClick={onSkip} disabled={!hasNext} style={{ ...iconBtn(t), opacity: hasNext ? 1 : 0.4 }}>Skip →</button>
        <button type="button" onClick={onOpenDeal} disabled={!selected} style={iconBtn(t)}>Open in Deals</button>
        {current && <span style={{ fontSize: 11.5, color: t.textFaint }}>{current.state_label}{current.reasons.length ? ' · ' + current.reasons[0] : ''}</span>}
      </div>
      {!detail && !error && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading deal…</div>}
      {detail && (
        <OpportunityEditor key={detail.id} opp={detail} viewer={viewer} ctx={ctx} onChanged={onChanged}
          onDeleted={onBack} onMerged={onMerged} autoWizard={current ? current.state !== 'ready' : false} />
      )}
    </div>
  )
}
