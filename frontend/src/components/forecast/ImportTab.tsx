/**
 * ImportTab — weekly CRM snapshot import (spec §5.3, §11). Forecasting
 * Management and InfraDev NDA only.
 *
 * 1. Choose the export (CSV or XLSX). The server previews it without saving:
 *    which column feeds which field, new / changed / absent / reappeared
 *    opportunities, and pre-opportunities that look like the same deal.
 * 2. Untick any suggested pre-opportunity match that is wrong, then apply.
 *    Explicit matches (the file carries the RouteBuilder ID, or the
 *    pre-opportunity records this CRM ID) are ticked; name-based ones are
 *    suggestions, unticked.
 * 3. The import is flat (feasibility-import.md §9): the CRM data is written as it is, no solutions are created, and the new and
 *    re-worded opportunities are queued for Auto-enrichment — a separate, long-running page. Anything an architect has verified
 *    is never changed (spec §4a, BR-02). After an apply the page shows the counts and "Start auto-enrichment".
 *
 * A file whose header has "Feasibility Number" is the EPL Opportunities flat file (one row per Engineering feasibility,
 * docs/routeforecaster/feasibility-import.md): its preview adds the three-stage pipe, the cable paths, the node codes and the
 * bandwidth (FeasibilityPreview). The apply is fast; if a server still answers with a background job ({job_id}) its progress is
 * polled here and its result shown the same way.
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { ForecastViewer, ImportBatch, ImportJob, ImportPreview } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, scrollerStyle } from '../fullViewChrome'
import { FeasibilityPreview, JobProgress } from './FeasibilityPreview'
import { OwnershipNote } from './OwnershipNote'
import { errText, pct } from './forecastUi'

type T = ReturnType<typeof useTheme>

/** A first import can have thousands of rows: show the first ROW_CAP, say how many more. */
const ROW_CAP = 150

const FIELD_LABEL: Record<string, string> = {
  opportunity_id: 'Opportunity ID', opportunity_name: 'Opportunity name', customer: 'Customer', owner: 'Owner',
  solution_architect: 'Solution architect', stage: 'Stage', commit_status: 'Commit status / forecast category',
  description: 'Description', probability: 'Probability', close_date: 'Close date', nda: 'NDA flag',
  pre_opportunity_id: 'RouteBuilder ID', segment: 'Customer segment', vertical: 'Vertical / industry', product: 'Product', bandwidth: 'Bandwidth', quantity: 'Quantity',
  a_end: 'A-end', z_end: 'Z-end', path: 'Path / route', term: 'Term', rfs: 'RFS date', target_price: 'Target price',
}

const JOB_POLL_MS = 1500

/** A preview with every list a page reads present, whichever profile the file was. */
function withDefaults(p: ImportPreview): ImportPreview {
  const lists = { mapping: {}, unmapped: [], errors: [], new: [], changed: [], absent: [], reappeared: [] }
  const counts = { new: 0, changed: 0, unchanged: 0, absent: 0, reappeared: 0, matches: 0 }
  return Object.assign(lists, p, { counts: Object.assign(counts, p.counts) })
}

/** What an applied import reports. A background job's result is partial, so every list is optional. */
type Applied = Partial<ImportBatch> & { unchanged?: number }

export function ImportTab({ viewer, onCodesOpen, onPending, onReviewCodes, onEnrichment }: {
  viewer: ForecastViewer
  /** The count of open node codes changed (the badge on the navigation). */
  onCodesOpen?: (n: number | null) => void
  /** The count of opportunities waiting for auto-enrichment changed (the badge on the navigation). */
  onPending?: (n: number | null) => void
  /** Go to the Unmapped Node Codes page. */
  onReviewCodes: () => void
  /** Go to the Auto-enrichment page. */
  onEnrichment: () => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [merges, setMerges] = useState<Record<string, string>>({})
  const [result, setResult] = useState<Applied | null>(null)
  const [history, setHistory] = useState<ImportBatch[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [job, setJob] = useState<ImportJob | null>(null)
  const [reload, setReload] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => { api.getImportHistory().then(setHistory).catch(() => setHistory([])) }, [result, reload])

  /** The navigation badges that an apply changes: unmapped codes (stored by the import) and opportunities waiting for enrichment. */
  function refreshBadges() {
    api.getUnmappedCodes('open', '', 1).then(c => onCodesOpen?.(c.counts.open)).catch(() => undefined)
    api.getEnrichmentStatus().then(s => onPending?.(s.counts.pending)).catch(() => undefined)
  }

  /** Ask for the background job's state; while it runs, ask again shortly. Stops on done or failed. */
  function poll(id: string, unchanged?: number) {
    api.getImportJob(id).then(j => {
      if (j.state === 'running') { setJob(j); timer.current = setTimeout(() => poll(id, unchanged), JOB_POLL_MS); return }
      setReload(r => r + 1)
      if (j.state === 'done') { setJob(null); setResult({ ...j.result, unchanged }); refreshBadges(); return }
      setJob(j)
    }).catch(e => { setJob(null); setError(errText(e)) })
  }

  async function choose(f: File | null) {
    clearTimeout(timer.current)
    setFile(f); setPreview(null); setResult(null); setJob(null); setError(null)
    if (!f) return
    setBusy(true)
    try {
      const p = withDefaults(await api.validateCrmImport(f))
      setPreview(p)
      setMerges(Object.fromEntries(p.new.filter(n => n.match).map(n => [n.crm_id, n.match!.explicit ? n.match!.id : ''])))
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  async function apply() {
    if (!file) return
    setBusy(true); setError(null)
    try {
      const unchanged = preview?.counts.unchanged
      const r = await api.applyCrmImport(file, merges)
      setPreview(null); setFile(null)
      if ('job_id' in r) {
        setJob({ state: 'running', stage: 'Starting', done: 0, total: 0 })
        poll(r.job_id, unchanged)
      } else { setResult({ ...r, unchanged }); refreshBadges() }
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 1000 }}>
        <div style={{ fontSize: 12.5, color: t.text }}>
          Upload this week's CRM export — the whole open pipeline, one row per opportunity or per line item. <b>The CRM is the source of truth
          for everything it supplies: those fields are read-only in RouteBuilder and are replaced by every import.</b> What people add in
          RouteBuilder is stored separately and kept permanently. An opportunity missing from the file leaves the forecast as "absent"
          (its enrichment is kept) and returns if it reappears. Applying imports the data as it is and is quick; the opportunities that need reading
          are then queued for <b>Auto-enrichment</b>, which works through them separately.
        </div>
        <OwnershipNote />
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 12, color: t.text }}>
          <span style={{ ...iconBtn(t, t.blue), display: 'inline-block' }}>Choose CSV or XLSX…</span>
          <input type="file" accept=".csv,.xlsx,.xlsm,text/csv" style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}
            onChange={e => void choose(e.target.files?.[0] ?? null)} />
          <span style={{ color: t.textFaint }}>{file ? file.name : 'No file chosen'}</span>
        </label>
        {busy && <div style={{ fontSize: 12, color: t.textFaint }}>Working…</div>}
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {preview && <Preview t={t} p={preview} merges={merges} onMerges={setMerges} nda={viewer.roles.includes('infradev_nda')} onReviewCodes={onReviewCodes} />}
        {preview && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => void apply()} disabled={busy} style={iconBtn(t, t.green)}>Apply this snapshot</button>
            <button type="button" onClick={() => void choose(null)} style={iconBtn(t)}>Cancel</button>
          </div>
        )}
        {job && <JobProgress job={job} />}
        {result && <Result t={t} b={result} onReviewCodes={onReviewCodes} onEnrichment={onEnrichment} onPending={onPending} />}
        {history.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <SectionTitle t={t}>Import history</SectionTitle>
            {history.map(h => (
              <div key={h.id} style={{ fontSize: 11.5, color: t.textMuted }}>
                {h.uploaded_at.replace('T', ' ').slice(0, 16)} · {h.uploaded_by} · {h.filename} · {h.opportunities} opportunities ·
                +{h.added.length} new · {h.changed.length} changed · {h.absent.length} absent · {h.reappeared.length} back
                {h.merged.length ? ` · ${h.merged.length} merged` : ''}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function SectionTitle({ t, children }: { t: T; children: React.ReactNode }) {
  return <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{children}</div>
}

function Stat({ t, label, value, tone }: { t: T; label: string; value: number; tone?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 80 }}>
      <span style={{ fontSize: 20, fontWeight: 800, color: tone ?? t.text, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
      <span style={{ fontSize: 11, color: t.textFaint }}>{label}</span>
    </div>
  )
}

function Preview({ t, p, merges, onMerges, nda, onReviewCodes }: {
  t: T; p: ImportPreview; merges: Record<string, string>; onMerges: (m: Record<string, string>) => void; nda: boolean; onReviewCodes: () => void
}) {
  const cell = { padding: '4px 8px', borderBottom: `1px solid ${t.border}`, textAlign: 'left' as const, fontSize: 11.5, verticalAlign: 'top' as const }
  const head = { ...cell, color: t.textFaint, fontWeight: 700 }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', padding: 12, borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}` }}>
        <Stat t={t} label={`opportunities (${p.rows} rows)`} value={p.opportunities} />
        <Stat t={t} label="new" value={p.counts.new} tone={t.green} />
        <Stat t={t} label="changed" value={p.counts.changed} tone={t.blue} />
        <Stat t={t} label="unchanged" value={p.counts.unchanged} />
        <Stat t={t} label="absent (leave forecast)" value={p.counts.absent} tone={t.orange} />
        <Stat t={t} label="reappeared" value={p.counts.reappeared} />
      </div>
      {p.profile === 'feasibility' && <FeasibilityPreview p={p} onReviewCodes={onReviewCodes} />}
      <div>
        <SectionTitle t={t}>Columns read</SectionTitle>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {Object.entries(p.mapping).map(([f, h]) => (
            <span key={f} style={{ fontSize: 11, padding: '2px 7px', borderRadius: 4, border: `1px solid ${t.border}`, color: t.text }}>
              {FIELD_LABEL[f] ?? f} ← <b>{h}</b>
            </span>
          ))}
        </div>
        {p.unmapped.length > 0 && (
          <div style={{ fontSize: 11, color: t.textFaint, marginTop: 6 }}>
            Kept for reference, not used: {p.unmapped.join(', ')}. Point a field at one of these under Settings → CRM columns.
          </div>
        )}
      </div>
      {p.errors.length > 0 && (
        <div style={{ fontSize: 11.5, color: t.orange, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {p.errors.slice(0, 20).map((e, i) => <span key={i}>⚠ {e}</span>)}
          {p.errors.length > 20 && <span>…and {p.errors.length - 20} more</span>}
        </div>
      )}
      {p.new.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <SectionTitle t={t}>New opportunities</SectionTitle>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 720, marginTop: 4, color: t.text }}>
            <thead><tr>{['CRM ID', 'Opportunity', 'Customer', 'Stage · commit', 'Prob.', 'Close', 'Lines', 'Same deal as a pre-opportunity?'].map(h => <th key={h} style={head}>{h}</th>)}</tr></thead>
            <tbody>
              {p.new.slice(0, ROW_CAP).map(n => (
                <tr key={n.crm_id}>
                  <td style={cell}><code>{n.crm_id}</code></td>
                  <td style={cell}>{n.nda ? '🔒 ' : ''}{n.name}</td>
                  <td style={cell}>{n.customer}</td>
                  <td style={cell}>{[n.crm_stage, n.crm_commit_status].filter(Boolean).join(' · ')} {n.status !== 'open' && <b>({n.status})</b>}</td>
                  <td style={cell}>{pct(n.crm_probability)}</td>
                  <td style={cell}>{n.close_quarter ?? '—'}</td>
                  <td style={cell}>{n.lines}</td>
                  <td style={cell}>
                    {n.match ? (
                      <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                        <input type="checkbox" checked={!!merges[n.crm_id]} disabled={n.match.nda && !nda}
                          onChange={e => onMerges({ ...merges, [n.crm_id]: e.target.checked ? n.match!.id : '' })} />
                        <span>Merge {n.match.pre_opportunity_id ?? n.match.name} — {n.match.why}</span>
                      </label>
                    ) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {p.new.length > ROW_CAP && <div style={{ fontSize: 11.5, color: t.textFaint, padding: '4px 2px' }}>Showing the first {ROW_CAP} of {p.new.length.toLocaleString()} new opportunities. All of them are imported when you apply.</div>}
        </div>
      )}
      {p.changed.length > 0 && (
        <div>
          <SectionTitle t={t}>Changed — CRM fields only; RouteBuilder enrichment is untouched</SectionTitle>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 4 }}>
            {p.changed.slice(0, ROW_CAP).map(c => (
              <div key={c.crm_id} style={{ fontSize: 11.5, color: t.text }}>
                <code>{c.crm_id}</code> {c.name}: {c.details_hidden ? <i style={{ color: t.textFaint }}>details restricted (NDA)</i>
                  : c.diffs.map(d => `${d.field} ${fmt(d.before)} → ${fmt(d.after)}`).join('; ')}
              </div>
            ))}
          </div>
          {p.changed.length > ROW_CAP && <div style={{ fontSize: 11.5, color: t.textFaint, padding: '4px 2px' }}>Showing the first {ROW_CAP} of {p.changed.length.toLocaleString()} changed opportunities.</div>}
        </div>
      )}
      {p.absent.length > 0 && (
        <div>
          <SectionTitle t={t}>Missing from this snapshot — will be marked absent</SectionTitle>
          <div style={{ fontSize: 11.5, color: t.text, marginTop: 4 }}>{p.absent.slice(0, ROW_CAP).map(a => `${a.crm_id} ${a.name}`).join(' · ')}{p.absent.length > ROW_CAP ? ` … and ${p.absent.length - ROW_CAP} more` : ''}</div>
        </div>
      )}
    </div>
  )
}

function fmt(v: unknown): string {
  if (v == null || v === '') return '—'
  if (typeof v === 'number' && v <= 1 && v >= 0 && !Number.isInteger(v)) return pct(v)
  return String(v)
}

const len = (a?: string[]): number => a?.length ?? 0
const opportunities = (v: number): string => `${v.toLocaleString()} ${v === 1 ? 'opportunity is' : 'opportunities are'}`

/** "closed lost 12 · renewal 4", biggest first. */
function skippedLine(skipped: Record<string, number>): string {
  return Object.entries(skipped).filter(e => e[1] > 0).sort((a, b) => b[1] - a[1]).map(e => `${e[0]} ${e[1].toLocaleString()}`).join(' · ')
}

/** The flat import's result: the counts, how many are waiting for auto-enrichment, and the way on. */
function Result({ t, b, onReviewCodes, onEnrichment, onPending }: {
  t: T; b: Applied; onReviewCodes: () => void; onEnrichment: () => void; onPending?: (n: number | null) => void
}) {
  const queued = b.queued_for_enrichment ?? 0
  const skipped = skippedLine(b.skipped ?? {})
  const parts = [`${len(b.added)} new`, `${len(b.changed)} changed`]
  if (b.unchanged != null) parts.push(`${b.unchanged.toLocaleString()} unchanged`)
  parts.push(`${len(b.absent)} absent`)
  if (len(b.reappeared) > 0) parts.push(`${len(b.reappeared)} reappeared`)
  if (len(b.merged) > 0) parts.push(`merged ${(b.merged ?? []).join(', ')}`)
  return (
    <div style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.green}66`, background: t.green + '10', fontSize: 12, color: t.text, display: 'flex', flexDirection: 'column', gap: 5 }}>
      <b>Snapshot imported as it is.</b>
      <span>Added / changed / unchanged / absent: {parts.join(' · ')}</span>
      <span>
        <b>{opportunities(queued)} waiting for auto-enrichment.</b>{' '}
        No solutions are created by the import; auto-enrichment reads them next, most valuable first.
      </span>
      {skipped && <span style={{ color: t.textMuted }}>Skipped, they need no reading: {skipped}</span>}
      {len(b.errors) > 0 && <span style={{ color: t.orange }}>{len(b.errors)} rows had problems — see the preview notes.</span>}
      <ResultActions t={t} queued={queued} onReviewCodes={onReviewCodes} onEnrichment={onEnrichment} onPending={onPending} />
    </div>
  )
}

function ResultActions({ t, queued, onReviewCodes, onEnrichment, onPending }: {
  t: T; queued: number; onReviewCodes: () => void; onEnrichment: () => void; onPending?: (n: number | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function start() {
    setBusy(true); setError(null)
    try {
      await api.startEnrichment({ scope: 'pending' })
      onPending?.(null)
      onEnrichment()
    } catch (e) { setError(errText(e)); setBusy(false) }
  }
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 2 }}>
      {queued > 0 && <button type="button" disabled={busy} onClick={() => void start()} style={iconBtn(t, t.green)}>{busy ? 'Starting…' : 'Start auto-enrichment'}</button>}
      <button type="button" onClick={onEnrichment} style={iconBtn(t, t.blue)}>Open Auto-enrichment</button>
      <button type="button" onClick={onReviewCodes} style={iconBtn(t)}>Review unmapped codes</button>
      {error && <span role="alert" style={{ color: t.red }}>⚠ {error}</span>}
    </div>
  )
}
