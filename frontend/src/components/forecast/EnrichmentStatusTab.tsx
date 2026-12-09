/**
 * EnrichmentStatusTab — Auto-enrichment (docs/routeforecaster/feasibility-import.md §9). Forecasting Management and InfraDev NDA only.
 *
 * The CRM import brings the opportunities in as they are. This page is where they are worked through: a resumable background
 * run reads each opportunity (most valuable first), creates its solutions and assigns confidence levels. It saves as it goes,
 * can take a long while, and can be paused, resumed and stopped. What it produces lands in the Enrichment queue for review.
 *
 * Top to bottom: what it is, the counts and the pipe-stage bars, then the run (progress, outcomes, elapsed, rough ETA, Pause /
 * Resume / Stop) while one is running or paused — or the Start form when nothing is — then the problems of the run, then the
 * last runs. The page asks for the status every ~2 s while a run is running (useEnrichmentStatus) and not otherwise.
 */
import { useState } from 'react'
import { api } from '../../api/client'
import { NumberInput } from '../NumberInput'
import type { EnrichRun, EnrichRunState, EnrichScope, EnrichmentStatus, ForecastViewer, PipeStage, StartEnrichmentInput } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { Kpi } from './Kpi'
import { CODE_FONT } from './SegmentChain'
import { ENRICHMENT, PIPE, PIPE_ORDER, enrichmentColor, errText, pipeColor } from './forecastUi'
import { useEnrichmentStatus } from './useEnrichmentStatus'

type T = ReturnType<typeof useTheme>

const ERROR_CAP = 25
const MIN_DONE_FOR_ETA = 3

const STATE_LABEL: Record<EnrichRunState, string> = {
  running: 'Running', paused: 'Paused', done: 'Finished', cancelled: 'Stopped', failed: 'Failed', interrupted: 'Interrupted',
}
const SCOPE_LABEL: Record<EnrichScope, string> = {
  pending: 'Pending', failed: 'Failed', all_unverified: 'All unverified', ids: 'Chosen deals',
}
const SCOPE_CHOICES: EnrichScope[] = ['pending', 'failed', 'all_unverified']
const SCOPE_HINT: Record<EnrichScope, string> = {
  pending: 'the opportunities the import queued, and any queued again by a code you resolved',
  failed: 'only the ones an earlier run could not read',
  all_unverified: 'every opportunity an architect has not verified — it reads them again, replacing earlier automatic readings',
  ids: 'the chosen opportunities',
}

const n = (v: number): string => v.toLocaleString()
const opps = (v: number): string => `${n(v)} ${v === 1 ? 'opportunity' : 'opportunities'}`

function stateColor(t: T, s: EnrichRunState): string {
  const map: Record<EnrichRunState, string> = { running: t.blue, paused: t.orange, done: t.green, cancelled: t.textMuted, failed: t.red, interrupted: t.orange }
  return map[s]
}

/** 4500000 → "1 h 15 min", 125000 → "2 min 5 s", 40000 → "40 s". */
export function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ${s % 60} s`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

const stamp = (iso: string): string => iso.replace('T', ' ').slice(0, 16)

/** Milliseconds a run has been going: to its end, else to when the status was read. */
function elapsedMs(run: EnrichRun, readAt: number): number {
  const end = run.finished_at ? Date.parse(run.finished_at) : readAt
  return Math.max(0, end - Date.parse(run.started_at))
}

/** A rough time left, from the pace so far; null until a few are done. */
export function etaMs(run: EnrichRun, readAt: number): number | null {
  if (run.state !== 'running' || run.done < MIN_DONE_FOR_ETA || run.total <= run.done) return null
  return (elapsedMs(run, readAt) / run.done) * (run.total - run.done)
}

function Heading({ t, children }: { t: T; children: React.ReactNode }) {
  return <h2 style={{ margin: 0, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{children}</h2>
}

function Panel({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <section aria-label={label} style={{ padding: 12, borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}`, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {children}
    </section>
  )
}

// ── The page ─────────────────────────────────────────────────────────────────

export function EnrichmentStatusTab({ viewer, onOpenDeal, onPending }: {
  viewer: ForecastViewer
  onOpenDeal: (id: string) => void
  /** The pending count changed (the badge on the navigation). */
  onPending: (n: number | null) => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const allowed = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const { data, error, at, loading, refresh } = useEnrichmentStatus(allowed, onPending)

  if (!allowed) {
    return <div style={scrollerStyle(phone)}><div style={{ fontSize: 12.5, color: t.textMuted }}>Auto-enrichment is for Forecasting Management and InfraDev NDA.</div></div>
  }
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 1000 }}>
        <div style={{ fontSize: 12.5, color: t.text }}>
          Importing brings the CRM data in as it is. Auto-enrichment then works through it — reading each opportunity, assigning solutions and confidence
          levels — most valuable first (ASV × urgency × probability). It can take a long while: it saves as it goes and you can pause or stop it.
        </div>
        {error && (
          <div role="alert" style={{ fontSize: 12, color: t.red, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>⚠ {error}</span>
            <button type="button" onClick={refresh} style={iconBtn(t)}>Try again</button>
          </div>
        )}
        {loading && <div style={{ fontSize: 12, color: t.textFaint }}>Loading…</div>}
        {data && <StatusBody t={t} data={data} at={at} onChanged={refresh} onOpenDeal={onOpenDeal} />}
      </div>
    </div>
  )
}

function StatusBody({ t, data, at, onChanged, onOpenDeal }: { t: T; data: EnrichmentStatus; at: number; onChanged: () => void; onOpenDeal: (id: string) => void }) {
  const run = data.run
  const active = !!run && (run.state === 'running' || run.state === 'paused' || run.state === 'interrupted')
  return (
    <>
      <Tiles t={t} c={data.counts} />
      <StageBars t={t} byStage={data.by_stage} />
      {active && run && <RunPanel t={t} run={run} at={at} onChanged={onChanged} />}
      {!active && <StartForm t={t} c={data.counts} onStarted={onChanged} />}
      {run && run.errors.length > 0 && <Problems t={t} run={run} onOpenDeal={onOpenDeal} />}
      <History t={t} runs={data.history} />
    </>
  )
}

// ── Counts ───────────────────────────────────────────────────────────────────

function Tiles({ t, c }: { t: T; c: EnrichmentStatus['counts'] }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
      <Kpi t={t} label="Pending" value={n(c.pending)} tone={t.orange} sub="waiting for auto-enrichment" />
      <Kpi t={t} label="Done" value={n(c.done)} tone={t.blue} sub="read by auto-enrichment" />
      <Kpi t={t} label="Skipped" value={n(c.skipped)} tone={t.textFaint} sub="need no reading (closed, not counted)" />
      <Kpi t={t} label="Failed" value={n(c.failed)} tone={c.failed > 0 ? t.red : t.textFaint} sub="could not be read — run them again" />
      <Kpi t={t} label="Verified" value={n(c.verified)} tone={t.green} sub="checked by an architect — never changed" />
    </div>
  )
}

function StageBars({ t, byStage }: { t: T; byStage: EnrichmentStatus['by_stage'] }) {
  const rows = PIPE_ORDER.map(s => ({ s, p: byStage?.[s]?.pending ?? 0, d: byStage?.[s]?.done ?? 0 }))
  const top = Math.max(1, ...rows.map(r => r.p + r.d))
  return (
    <Panel t={t} label="Enrichment by pipe stage">
      <Heading t={t}>By pipe stage</Heading>
      {rows.map(r => <StageBar key={r.s} t={t} stage={r.s} pending={r.p} done={r.d} top={top} />)}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11.5, color: t.textMuted }}>
        <span><Swatch color={t.orange} /> Pending</span>
        <span><Swatch color={t.blue} /> Done</span>
      </div>
    </Panel>
  )
}

function Swatch({ color }: { color: string }) {
  return <span aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: color, marginRight: 5 }} />
}

function StageBar({ t, stage, pending, done, top }: { t: T; stage: PipeStage; pending: number; done: number; top: number }) {
  const total = pending + done
  const width = (total / top) * 100
  const share = total > 0 ? (done / total) * 100 : 0
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 12 }}>
        <b style={{ color: pipeColor(t, stage) }}>{PIPE[stage].label}</b>
        <span style={{ color: t.textMuted, fontVariantNumeric: 'tabular-nums' }}>{n(pending)} pending · {n(done)} done</span>
      </div>
      <div role="img" aria-label={`${PIPE[stage].label}: ${n(pending)} pending, ${n(done)} done`} style={{ height: 10, borderRadius: 5, background: t.bgDeep, overflow: 'hidden' }}>
        <div style={{ width: `${width}%`, height: '100%', display: 'flex', background: t.orange }}>
          <div style={{ width: `${share}%`, height: '100%', background: t.blue }} />
        </div>
      </div>
    </div>
  )
}

// ── The run ──────────────────────────────────────────────────────────────────

function StatePill({ t, state }: { t: T; state: EnrichRunState }) {
  const c = stateColor(t, state)
  return <span style={{ fontSize: 11, fontWeight: 800, padding: '1px 8px', borderRadius: 4, color: c, border: `1px solid ${c}`, background: c + '1f', whiteSpace: 'nowrap' }}>{STATE_LABEL[state]}</span>
}

function RunPanel({ t, run, at, onChanged }: { t: T; run: EnrichRun; at: number; onChanged: () => void }) {
  const share = run.total > 0 ? Math.min(100, Math.round((run.done / run.total) * 100)) : 0
  const eta = etaMs(run, at)
  return (
    <Panel t={t} label="Current run">
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <Heading t={t}>Current run</Heading>
        <StatePill t={t} state={run.state} />
        <span style={{ fontSize: 11.5, color: t.textFaint }}>started {stamp(run.started_at)} by {run.started_by} · {SCOPE_LABEL[run.scope]}</span>
      </div>
      <div role="progressbar" aria-label="Auto-enrichment progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share}
        style={{ height: 12, borderRadius: 6, background: t.bgDeep, overflow: 'hidden' }}>
        <div style={{ width: '100%', height: '100%', background: stateColor(t, run.state), transform: `scaleX(${share / 100})`, transformOrigin: 'left', transition: 'transform 0.4s' }} />
      </div>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'baseline', fontSize: 12, color: t.text }}>
        <b style={{ fontVariantNumeric: 'tabular-nums' }}>{n(run.done)} of {n(run.total)} · {share}%</b>
        <span style={{ color: t.textMuted }}>Elapsed {fmtDuration(elapsedMs(run, at))}</span>
        <EtaText t={t} run={run} eta={eta} />
      </div>
      {run.current && run.state === 'running' && (
        <div style={{ fontSize: 12, color: t.textMuted, overflowWrap: 'anywhere' }}>Reading <b style={{ color: t.text }}>{run.current}</b></div>
      )}
      <Outcomes t={t} run={run} />
      <RunButtons t={t} run={run} onChanged={onChanged} />
    </Panel>
  )
}

function EtaText({ t, run, eta }: { t: T; run: EnrichRun; eta: number | null }) {
  const style = { color: t.textMuted, fontVariantNumeric: 'tabular-nums' } as const
  if (run.state === 'paused') return <span style={style}>Paused — resume to carry on</span>
  if (run.state === 'interrupted') return <span style={{ color: t.orange }}>Interrupted by a restart — resume to carry on</span>
  if (eta === null) return <span style={style}>Estimating the time left…</span>
  return <span style={style}>About {fmtDuration(eta)} left (rough)</span>
}

interface Chip { key: keyof EnrichRun['outcomes']; label: string; color: string; icon: string }

function chipsFor(t: T): Chip[] {
  return [
    { key: 'auto_high', label: 'auto high', color: enrichmentColor(t, 'auto_high'), icon: ENRICHMENT.auto_high.icon },
    { key: 'auto_low', label: 'auto low', color: enrichmentColor(t, 'auto_low'), icon: ENRICHMENT.auto_low.icon },
    { key: 'unenriched', label: 'unenriched', color: enrichmentColor(t, 'unenriched'), icon: ENRICHMENT.unenriched.icon },
    { key: 'kept_verified', label: 'kept verified', color: enrichmentColor(t, 'verified'), icon: ENRICHMENT.verified.icon },
    { key: 'skipped', label: 'skipped', color: t.textMuted, icon: '–' },
    { key: 'failed', label: 'failed', color: t.red, icon: '⚠' },
  ]
}

function Outcomes({ t, run }: { t: T; run: EnrichRun }) {
  return (
    <ul aria-label="Outcomes so far" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', listStyle: 'none', margin: 0, padding: 0 }}>
      {chipsFor(t).map(c => {
        const v = run.outcomes?.[c.key] ?? 0
        return (
          <li key={c.key} style={{ fontSize: 11.5, padding: '2px 8px', borderRadius: 4, border: `1px solid ${v > 0 ? c.color + '88' : t.border}`, color: v > 0 ? c.color : t.textFaint, fontVariantNumeric: 'tabular-nums' }}>
            <span aria-hidden>{c.icon} </span><b>{n(v)}</b> {c.label}
          </li>
        )
      })}
    </ul>
  )
}

function RunButtons({ t, run, onChanged }: { t: T; run: EnrichRun; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function act(call: (id: string) => Promise<EnrichRun>) {
    setBusy(true); setError(null)
    try { await call(run.id) } catch (e) { setError(errText(e)) }
    setBusy(false)
    onChanged()
  }
  function stop() {
    if (window.confirm('Stop this run? What it has read is kept; the rest stays pending and can be started again.')) void act(api.cancelEnrichment)
  }
  const canPause = run.state === 'running'
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      {canPause && <button type="button" disabled={busy} onClick={() => void act(api.pauseEnrichment)} style={iconBtn(t, t.orange)}>Pause</button>}
      {!canPause && <button type="button" disabled={busy} onClick={() => void act(api.resumeEnrichment)} style={iconBtn(t, t.green)}>Resume</button>}
      <button type="button" disabled={busy} onClick={stop} style={iconBtn(t, t.red)}>Stop</button>
      {error && <span role="alert" style={{ fontSize: 12, color: t.red }}>⚠ {error}</span>}
    </div>
  )
}

// ── Start ────────────────────────────────────────────────────────────────────

/** A blank is fine (no limit); otherwise a positive number (a whole one when `whole`). */
function parsePositive(v: string, whole: boolean): { ok: boolean; value?: number } {
  const s = v.trim()
  if (s === '') return { ok: true }
  const x = Number(s)
  const valid = Number.isFinite(x) && x > 0 && (!whole || Number.isInteger(x))
  return valid ? { ok: true, value: x } : { ok: false }
}

/** How many opportunities the scope would read, before the top-N and minimum-ASV narrowing. */
function inScope(scope: EnrichScope, c: EnrichmentStatus['counts']): number {
  if (scope === 'failed') return c.failed
  if (scope === 'all_unverified') return Math.max(0, c.total_open - c.verified)
  return c.pending
}

function StartForm({ t, c, onStarted }: { t: T; c: EnrichmentStatus['counts']; onStarted: () => void }) {
  const [scope, setScope] = useState<EnrichScope>('pending')
  const [top, setTop] = useState('')
  const [minAsv, setMinAsv] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const limit = parsePositive(top, true)
  const floor = parsePositive(minAsv, false)
  const valid = limit.ok && floor.ok
  const base = inScope(scope, c)
  const reads = limit.value === undefined ? base : Math.min(base, limit.value)
  const approx = floor.value !== undefined
  const ready = valid && reads > 0 && !busy

  async function start() {
    const body: StartEnrichmentInput = { scope }
    if (limit.value !== undefined) body.limit = limit.value
    if (floor.value !== undefined) body.min_asv = floor.value
    setBusy(true); setError(null)
    try { await api.startEnrichment(body) } catch (e) { setError(errText(e)) }
    setBusy(false)
    onStarted()
  }

  const field = { ...inputStyle(t), flex: '0 0 auto', width: '100%', boxSizing: 'border-box', fontSize: 13 } as const
  const label = { display: 'flex', flexDirection: 'column', gap: 3, flex: '1 1 150px', minWidth: 0, fontSize: 11.5, fontWeight: 700, color: t.textMuted } as const
  return (
    <Panel t={t} label="Start auto-enrichment">
      <Heading t={t}>Start auto-enrichment</Heading>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ ...label, flex: '1 1 200px' }}>
          Read
          <select value={scope} onChange={e => setScope(e.target.value as EnrichScope)} style={field}>
            {SCOPE_CHOICES.map(s => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
          </select>
        </label>
        <label style={label}>
          Only the top N by ASV (optional)
          <NumberInput value={limit.value} min={1} integer allowEmpty hint placeholder="all" onChange={n => setTop(n === null ? '' : String(n))} style={field} />
        </label>
        <label style={label}>
          Minimum ASV (optional)
          <NumberInput value={floor.value} min={0} decimals={2} allowEmpty hint placeholder="any" onChange={n => setMinAsv(n === null ? '' : String(n))} style={field} />
        </label>
      </div>
      {!valid && <div role="alert" style={{ fontSize: 11.5, color: t.red }}>Use a positive number, or leave the box empty.</div>}
      <div style={{ fontSize: 12, color: t.textMuted }}>
        {valid && <><b style={{ color: t.text }}>{approx ? 'Up to ' : ''}{opps(reads)}</b> would be read — {SCOPE_HINT[scope]}. Most valuable first.</>}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" disabled={!ready} onClick={() => void start()}
          style={{ ...iconBtn(t, ready ? t.green : undefined), padding: '10px 22px', fontSize: 14, opacity: ready ? 1 : 0.5, cursor: ready ? 'pointer' : 'default' }}>
          {busy ? 'Starting…' : 'Start'}
        </button>
        {valid && reads === 0 && <span style={{ fontSize: 12, color: t.textFaint }}>Nothing is waiting for this choice.</span>}
        {error && <span role="alert" style={{ fontSize: 12, color: t.red }}>⚠ {error}</span>}
      </div>
    </Panel>
  )
}

// ── Problems and history ─────────────────────────────────────────────────────

function Problems({ t, run, onOpenDeal }: { t: T; run: EnrichRun; onOpenDeal: (id: string) => void }) {
  const shown = run.errors.slice(0, ERROR_CAP)
  const hidden = Math.max(run.errors.length, run.outcomes?.failed ?? 0) - shown.length
  return (
    <Panel t={t} label="Problems in this run">
      <Heading t={t}>Problems in the {STATE_LABEL[run.state].toLowerCase()} run</Heading>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {shown.map((e, i) => (
          <li key={`${e.opportunity_id}:${i}`} style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 12 }}>
            <button type="button" onClick={() => onOpenDeal(e.opportunity_id)} title="Open this deal"
              style={{ ...iconBtn(t, t.blue), padding: '2px 8px', fontWeight: 700, maxWidth: '100%', whiteSpace: 'normal', textAlign: 'left', overflowWrap: 'anywhere' }}>
              {e.name || e.opportunity_id}
            </button>
            {e.name && <span style={{ fontFamily: CODE_FONT, fontSize: 11, color: t.textFaint, overflowWrap: 'anywhere' }}>{e.opportunity_id}</span>}
            <span style={{ color: t.orange, overflowWrap: 'anywhere', minWidth: 0 }}>{e.message}</span>
          </li>
        ))}
      </ul>
      {hidden > 0 && <div style={{ fontSize: 11.5, color: t.textFaint }}>…and {n(hidden)} more not listed. Start a run on “Failed” to try them again.</div>}
    </Panel>
  )
}

/** "120 high · 30 low · 5 unenriched", only what is not zero. */
function outcomeLine(o: EnrichRun['outcomes'] | undefined): string {
  if (!o) return ''
  const parts: [number, string][] = [[o.auto_high, 'high'], [o.auto_low, 'low'], [o.unenriched, 'unenriched'], [o.kept_verified, 'kept verified'], [o.skipped, 'skipped'], [o.failed, 'failed']]
  return parts.filter(p => p[0] > 0).map(p => `${n(p[0])} ${p[1]}`).join(' · ')
}

function History({ t, runs }: { t: T; runs: EnrichRun[] }) {
  return (
    <Panel t={t} label="Earlier runs">
      <Heading t={t}>Last runs</Heading>
      {runs.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No run yet.</div>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
        {runs.map(r => (
          <li key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap', padding: '6px 0', borderTop: `1px solid ${t.border}`, fontSize: 12, color: t.text }}>
            <StatePill t={t} state={r.state} />
            <span style={{ color: t.textMuted, whiteSpace: 'nowrap' }}>{stamp(r.started_at)}</span>
            <span style={{ color: t.textMuted }}>{r.started_by} · {SCOPE_LABEL[r.scope]}</span>
            <b style={{ fontVariantNumeric: 'tabular-nums' }}>{n(r.done)} of {n(r.total)}</b>
            <span style={{ color: t.textMuted, minWidth: 0 }}>{outcomeLine(r.outcomes)}</span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}
