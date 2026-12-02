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
 * 3. New and re-worded deals are auto-enriched from their text; anything an
 *    architect has verified is never changed (spec §4a, BR-02).
 */
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { ForecastViewer, ImportBatch, ImportPreview } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, scrollerStyle } from '../fullViewChrome'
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

export function ImportTab({ viewer }: { viewer: ForecastViewer }) {
  const t = useTheme()
  const phone = useNarrow()
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [merges, setMerges] = useState<Record<string, string>>({})
  const [result, setResult] = useState<ImportBatch | null>(null)
  const [history, setHistory] = useState<ImportBatch[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { api.getImportHistory().then(setHistory).catch(() => setHistory([])) }, [result])

  async function choose(f: File | null) {
    setFile(f); setPreview(null); setResult(null); setError(null)
    if (!f) return
    setBusy(true)
    try {
      const p = await api.validateCrmImport(f)
      setPreview(p)
      setMerges(Object.fromEntries(p.new.filter(n => n.match).map(n => [n.crm_id, n.match!.explicit ? n.match!.id : ''])))
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  async function apply() {
    if (!file) return
    setBusy(true); setError(null)
    try {
      setResult(await api.applyCrmImport(file, merges))
      setPreview(null); setFile(null)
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
          (its enrichment is kept) and returns if it reappears.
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
        {preview && <Preview t={t} p={preview} merges={merges} onMerges={setMerges} nda={viewer.roles.includes('infradev_nda')} />}
        {preview && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={() => void apply()} disabled={busy} style={iconBtn(t, t.green)}>Apply this snapshot</button>
            <button type="button" onClick={() => void choose(null)} style={iconBtn(t)}>Cancel</button>
          </div>
        )}
        {result && <Result t={t} b={result} />}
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
      <span style={{ fontSize: 10.5, color: t.textFaint }}>{label}</span>
    </div>
  )
}

function Preview({ t, p, merges, onMerges, nda }: {
  t: T; p: ImportPreview; merges: Record<string, string>; onMerges: (m: Record<string, string>) => void; nda: boolean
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

function Result({ t, b }: { t: T; b: ImportBatch }) {
  const a = b.auto_enriched ?? {}
  return (
    <div style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.green}66`, background: t.green + '10', fontSize: 12, color: t.text, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <b>Snapshot applied.</b>
      <span>{b.added.length} new · {b.changed.length} changed · {b.absent.length} absent · {b.reappeared.length} reappeared{b.merged.length ? ` · merged ${b.merged.join(', ')}` : ''}</span>
      <span>
        Auto-enrichment: {a.auto_high ?? 0} high confidence (counted, to verify) · {a.auto_low ?? 0} low confidence (not counted) ·
        {' '}{a.unenriched ?? 0} nothing recognised · {a.kept_verified ?? 0} verified deals left alone
      </span>
      {b.errors.length > 0 && <span style={{ color: t.orange }}>{b.errors.length} rows had problems — see the preview notes.</span>}
    </div>
  )
}
