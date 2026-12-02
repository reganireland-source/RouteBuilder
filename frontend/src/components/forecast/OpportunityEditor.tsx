/**
 * OpportunityEditor — one opportunity (a Project with forecasting added):
 * its header (customer, close quarter, probability and override, status,
 * NDA) and its solutions with their circuit options.
 *
 * Probability (spec BR-04): the CRM figure — or, for a pre-opportunity, the
 * creator's estimate — unless an architect overrides it, which needs a
 * reason. Both stay visible. Only InfraDev NDA can flag a deal NDA.
 *
 * A REDACTED opportunity (an NDA deal seen without InfraDev NDA) arrives from
 * the server already stripped of customer, names, notes and people; it is
 * shown read-only, as quantities only.
 */
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type {
  ForecastAuditEvent, ForecastOpportunity, ForecastOpportunityInput, ForecastOptionInput, ForecastSolutionInput, ForecastViewer,
} from '../../types'
import { useTheme } from '../../theme'
import { ConfirmDialog } from '../ConfirmDialog'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { EnrichmentWizard } from './EnrichmentWizard'
import { SolutionCard, SolutionForm, blankSolution } from './SolutionCard'
import { ENRICHMENT, errText, fmtDemand, pct, quarterOptions } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Ctx = Parameters<typeof SolutionCard>[0]['ctx']

interface Draft {
  name: string; customer: string; close_quarter: string; crm_probability: string
  override: string; reason: string; status: Exclude<ForecastOpportunity['status'], 'merged'>; in_forecast: boolean
  nda: boolean; solution_architect: string; account_manager: string; opportunity_id: string; notes: string
}

function draftOf(o: ForecastOpportunity): Draft {
  const p = (v: number | null | undefined) => (v == null ? '' : String(Math.round(v * 100)))
  return {
    name: o.name ?? '', customer: o.customer ?? '', close_quarter: o.close_quarter ?? '',
    crm_probability: p(o.crm_probability), override: p(o.probability_override), reason: o.probability_override_reason ?? '',
    status: o.status === 'merged' ? 'open' : o.status, in_forecast: o.in_forecast, nda: o.nda, solution_architect: o.solution_architect ?? '',
    account_manager: o.account_manager ?? '', opportunity_id: o.opportunity_id ?? '', notes: o.notes ?? '',
  }
}

function toInput(d: Draft): ForecastOpportunityInput {
  const prob = (v: string) => (v.trim() === '' ? null : Math.max(0, Math.min(100, Number(v) || 0)) / 100)
  return {
    name: d.name.trim(), customer: d.customer.trim() || null, close_quarter: d.close_quarter || null,
    crm_probability: prob(d.crm_probability), probability_override: prob(d.override),
    probability_override_reason: d.reason.trim() || null, status: d.status, in_forecast: d.in_forecast, nda: d.nda,
    solution_architect: d.solution_architect.trim() || null, account_manager: d.account_manager.trim() || null,
    opportunity_id: d.opportunity_id.trim() || null, notes: d.notes.trim() || null,
  }
}

export function OpportunityEditor({ opp, viewer, ctx, onChanged, onDeleted, crmDeals, onMerged }: {
  opp: ForecastOpportunity
  viewer: ForecastViewer
  ctx: Ctx
  onChanged: (o: ForecastOpportunity) => void
  onDeleted: () => void
  /** CRM opportunities this pre-opportunity could be merged into (BR-17). */
  crmDeals: ForecastOpportunity[]
  onMerged: (crm: ForecastOpportunity) => void
}) {
  const t = useTheme()
  const [adding, setAdding] = useState(false)
  const [wizard, setWizard] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const editable = opp.can_edit && !opp.redacted

  // Every solution/option call returns the whole updated opportunity.
  const run = (p: Promise<ForecastOpportunity>) => p.then(onChanged)
  const sol = {
    add: (b: ForecastSolutionInput) => run(api.addForecastSolution(opp.id, b)),
    save: (sid: string, b: ForecastSolutionInput) => run(api.updateForecastSolution(opp.id, sid, b)),
    del: (sid: string) => run(api.deleteForecastSolution(opp.id, sid)),
    addOpt: (sid: string, b: ForecastOptionInput) => run(api.addForecastOption(opp.id, sid, b)),
    saveOpt: (sid: string, cid: string, b: ForecastOptionInput) => run(api.updateForecastOption(opp.id, sid, cid, b)),
    delOpt: (sid: string, cid: string) => run(api.deleteForecastOption(opp.id, sid, cid)),
    verify: (sids: string[]) => run(api.verifyForecastSolutions(opp.id, sids)),
  }
  const unverified = opp.solutions.filter(s => s.enrichment !== 'verified')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SummaryBar t={t} opp={opp} />
      {opp.redacted
        ? <RedactedNote t={t} />
        : <HeaderForm key={opp.id + (opp.updated_at ?? '')} t={t} opp={opp} viewer={viewer} editable={editable} onSaved={onChanged} onDelete={() => setConfirmDelete(true)} />}
      {!opp.redacted && (opp.source === 'crm' || Object.keys(opp.crm_fields ?? {}).length > 0) && <CrmPanel t={t} opp={opp} />}
      {editable && opp.source === 'pre_opportunity' && crmDeals.length > 0 && (
        <MergeBox t={t} opp={opp} crmDeals={crmDeals} onMerged={onMerged} />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em', flex: 1 }}>
          Solutions ({opp.solutions.length})
        </div>
        {editable && unverified.length > 1 && (
          <VerifyAll t={t} count={unverified.length} onVerify={() => sol.verify(unverified.map(s => s.solution_id))} />
        )}
        {editable && !wizard && (
          <button type="button" onClick={() => setWizard(true)} style={iconBtn(t, t.blue)}
            title="Propose solutions from the CRM text (rule-based)">🧭 Enrichment Wizard</button>
        )}
      </div>
      {wizard && <EnrichmentWizard opp={opp} ctx={ctx} onClose={() => setWizard(false)} onApplied={o => { onChanged(o); setWizard(false) }} />}
      {opp.solutions.length === 0 && !adding && (
        <div style={{ fontSize: 12, color: t.textFaint }}>No solutions yet. A solution is the end product the customer buys, e.g. "Singapore–Tokyo Protected 100G".</div>
      )}
      {opp.solutions.map(s => (
        <SolutionCard key={s.solution_id} opp={opp} solution={s} ctx={ctx} editable={editable}
          onSave={b => sol.save(s.solution_id, b)} onDelete={() => sol.del(s.solution_id)}
          onAddOption={b => sol.addOpt(s.solution_id, b)}
          onUpdateOption={(cid, b) => sol.saveOpt(s.solution_id, cid, b)}
          onDeleteOption={cid => sol.delOpt(s.solution_id, cid)}
          onVerify={() => sol.verify([s.solution_id])} />
      ))}
      {editable && !adding && (
        <button type="button" onClick={() => setAdding(true)} style={{ ...iconBtn(t, t.blue), alignSelf: 'flex-start' }}>+ Add solution</button>
      )}
      {adding && (
        <div style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
          <SolutionForm ctx={ctx} initial={blankSolution()} onCancel={() => setAdding(false)}
            onSave={async b => { await sol.add(b); setAdding(false) }} />
        </div>
      )}
      {(viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')) && !opp.redacted && <History t={t} id={opp.id} stamp={opp.updated_at ?? ''} />}
      {confirmDelete && (
        <ConfirmDialog title="Delete this opportunity?" body={`"${opp.name}" and all its solutions will be removed from the forecast.`}
          confirmLabel="Delete" danger onCancel={() => setConfirmDelete(false)}
          onConfirm={() => { setConfirmDelete(false); void api.deleteForecastOpportunity(opp.id).then(onDeleted) }} />
      )}
    </div>
  )
}

function VerifyAll({ t, count, onVerify }: { t: T; count: number; onVerify: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null)
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      {error && <span style={{ fontSize: 11, color: t.red }}>⚠ {error}</span>}
      <button type="button" onClick={() => { setError(null); onVerify().catch(e => setError(errText(e))) }} style={iconBtn(t, t.green)}>
        ✓ Verify all {count}
      </button>
    </span>
  )
}

function SummaryBar({ t, opp }: { t: T; opp: ForecastOpportunity }) {
  const stat = (label: string, value: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ fontSize: 10, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
      <span style={{ fontSize: 15, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    </div>
  )
  return (
    <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', padding: '10px 12px', borderRadius: 8, background: t.blue + '14', border: `1px solid ${t.blue}44` }}>
      {stat('Weighted demand', fmtDemand(opp.summary.weighted_gbps, opp.summary.weighted_fp ?? 0))}
      {stat('Probability used', pct(opp.summary.probability))}
      {stat('Close', opp.close_quarter ?? '—')}
      {opp.crm_commit_status && stat('Commit status', opp.crm_commit_status)}
      {stat('Enrichment', `${ENRICHMENT[opp.enrichment_status].icon} ${ENRICHMENT[opp.enrichment_status].label}`)}
      {!opp.in_forecast && <span style={{ alignSelf: 'center', fontSize: 11, color: t.orange, fontWeight: 700 }}>Not yet in the forecast</span>}
    </div>
  )
}

function RedactedNote({ t }: { t: T }) {
  return (
    <div style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${t.orange}66`, background: t.orange + '12', fontSize: 12, color: t.text }}>
      🔒 <b>Deal under NDA.</b> Customer, names and notes are restricted to InfraDev NDA. Its quantities, paths and timing count in the forecast as normal.
    </div>
  )
}

function HeaderForm({ t, opp, viewer, editable, onSaved, onDelete }: {
  t: T; opp: ForecastOpportunity; viewer: ForecastViewer; editable: boolean
  onSaved: (o: ForecastOpportunity) => void; onDelete: () => void
}) {
  const [d, setD] = useState<Draft>(() => draftOf(opp))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = JSON.stringify(d) !== JSON.stringify(draftOf(opp))
  const set = <K extends keyof Draft>(k: K) => (v: Draft[K]) => setD({ ...d, [k]: v })
  const isPre = opp.source === 'pre_opportunity'
  const ro = !editable

  async function save() {
    setSaving(true); setError(null)
    try { onSaved(await api.updateForecastOpportunity(opp.id, toInput(d))) }
    catch (e) { setError(errText(e)) }
    finally { setSaving(false) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
        <Text t={t} label="Opportunity" value={d.name} onChange={set('name')} ro={ro} />
        <Text t={t} label="Customer" value={d.customer} onChange={set('customer')} ro={ro} />
        <Labelled t={t} label="Close quarter">
          <select disabled={ro} value={d.close_quarter} onChange={e => set('close_quarter')(e.target.value)} style={inputStyle(t)}>
            <option value="">Not set</option>
            {[...new Set([d.close_quarter, ...quarterOptions()].filter(Boolean))].map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </Labelled>
        <Text t={t} label={isPre ? 'Probability %' : 'CRM probability %'} value={d.crm_probability} onChange={set('crm_probability')} ro={ro} numeric />
        <Text t={t} label="Override %" value={d.override} onChange={set('override')} ro={ro} numeric placeholder="none" />
        {d.override.trim() !== '' && <Text t={t} label="Override reason *" value={d.reason} onChange={set('reason')} ro={ro} />}
        <Labelled t={t} label="Status">
          <select disabled={ro} value={d.status} onChange={e => set('status')(e.target.value as Draft['status'])} style={inputStyle(t)}>
            <option value="open">Open</option><option value="won">Won</option><option value="lost">Lost</option><option value="absent">Absent from CRM</option>
          </select>
        </Labelled>
        <Text t={t} label="Solution architect" value={d.solution_architect} onChange={set('solution_architect')} ro={ro} placeholder="name or email" />
        <Text t={t} label="CRM opportunity ID" value={d.opportunity_id} onChange={set('opportunity_id')} ro={ro} />
      </div>
      <Labelled t={t} label="Notes and intel">
        <textarea disabled={ro} value={d.notes} onChange={e => set('notes')(e.target.value)} rows={2} style={{ ...inputStyle(t), resize: 'vertical' }} />
      </Labelled>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, color: t.text }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" disabled={ro} checked={d.in_forecast} onChange={e => set('in_forecast')(e.target.checked)} /> Include in the forecast
        </label>
        {viewer.roles.includes('infradev_nda') && (
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" disabled={ro} checked={d.nda} onChange={e => set('nda')(e.target.checked)} /> 🔒 Deal under NDA
          </label>
        )}
        <span style={{ color: t.textFaint }}>
          {opp.pre_opportunity_id ?? opp.opportunity_id ?? ''}{opp.owner ? ` · owner ${opp.owner}` : ''}
        </span>
      </div>
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {editable && (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={() => void save()} disabled={!dirty || saving}
            style={{ ...iconBtn(t, dirty ? t.green : undefined), opacity: dirty ? 1 : 0.5 }}>{saving ? 'Saving…' : 'Save details'}</button>
          {dirty && <button type="button" onClick={() => setD(draftOf(opp))} style={iconBtn(t)}>Discard</button>}
          <button type="button" onClick={onDelete} style={{ ...iconBtn(t, t.red), marginLeft: 'auto' }}>Delete opportunity</button>
        </div>
      )}
    </div>
  )
}

function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}

function Text({ t, label, value, onChange, ro, numeric, placeholder }: {
  t: T; label: string; value: string; onChange: (v: string) => void; ro: boolean; numeric?: boolean; placeholder?: string
}) {
  return (
    <Labelled t={t} label={label}>
      <input disabled={ro} value={value} placeholder={placeholder} inputMode={numeric ? 'numeric' : undefined}
        onChange={e => onChange(e.target.value)} style={inputStyle(t)} />
    </Labelled>
  )
}

/** What the latest CRM snapshot said: stage, commit status, description,
 *  line items and every raw column. Read-only — the CRM owns it (BR-02). */
function CrmPanel({ t, opp }: { t: T; opp: ForecastOpportunity }) {
  const [open, setOpen] = useState(false)
  const lines = opp.crm_lines ?? []
  const raw = Object.entries(opp.crm_fields ?? {}).filter(([, v]) => v)
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        style={{ display: 'flex', width: '100%', gap: 8, alignItems: 'center', padding: '8px 12px', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: t.text, flex: 1 }}>
          From the CRM{opp.crm_stage ? ` · ${opp.crm_stage}` : ''}{opp.crm_commit_status ? ` · ${opp.crm_commit_status}` : ''}
          {opp.status === 'absent' && <span style={{ color: t.orange }}> · missing from the latest snapshot</span>}
        </span>
        <span style={{ fontSize: 11, color: t.textFaint }}>{opp.crm_last_seen ? `seen ${opp.crm_last_seen}` : ''} {open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div style={{ padding: '0 12px 12px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: t.text }}>
          {opp.description && <div style={{ whiteSpace: 'pre-wrap' }}>{opp.description}</div>}
          {lines.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 11.5, minWidth: 420 }}>
                <thead><tr>{Object.keys(lines[0]).map(k => <th key={k} style={{ textAlign: 'left', padding: '3px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}` }}>{k}</th>)}</tr></thead>
                <tbody>{lines.map((l, i) => (
                  <tr key={i}>{Object.keys(lines[0]).map(k => <td key={k} style={{ padding: '3px 8px', borderBottom: `1px solid ${t.border}` }}>{l[k]}</td>)}</tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {raw.length > 0 && (
            <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, max-content) 1fr', gap: '2px 12px', margin: 0, fontSize: 11.5 }}>
              {raw.map(([k, v]) => [
                <dt key={k + 'k'} style={{ color: t.textFaint }}>{k}</dt>,
                <dd key={k + 'v'} style={{ margin: 0, overflowWrap: 'anywhere' }}>{v}</dd>,
              ])}
            </dl>
          )}
        </div>
      )}
    </div>
  )
}

/** BR-17: a pre-opportunity that has reached the CRM is folded into its CRM
 *  opportunity — solutions, options, notes and override carry over, and
 *  only the CRM record counts from then on. */
function MergeBox({ t, opp, crmDeals, onMerged }: {
  t: T; opp: ForecastOpportunity; crmDeals: ForecastOpportunity[]; onMerged: (o: ForecastOpportunity) => void
}) {
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function merge() {
    setBusy(true); setError(null)
    try { onMerged(await api.mergePreOpportunity(opp.id, target)) }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.textMuted }}>
      <span>Reached the CRM? Merge into</span>
      <select value={target} onChange={e => setTarget(e.target.value)} style={{ ...inputStyle(t), flex: '1 1 220px', maxWidth: 360 }}>
        <option value="">Choose the CRM opportunity…</option>
        {crmDeals.map(d => <option key={d.id} value={d.id}>{d.opportunity_id} · {d.name}{d.customer ? ` (${d.customer})` : ''}</option>)}
      </select>
      <button type="button" onClick={() => void merge()} disabled={!target || busy} style={{ ...iconBtn(t, target ? t.blue : undefined), opacity: target ? 1 : 0.5 }}>
        {busy ? 'Merging…' : 'Merge'}
      </button>
      {error && <span style={{ color: t.red }}>⚠ {error}</span>}
    </div>
  )
}

/** Change history (BR-15) for Forecasting and InfraDev. */
function History({ t, id, stamp }: { t: T; id: string; stamp: string }) {
  const [open, setOpen] = useState(false)
  const [events, setEvents] = useState<ForecastAuditEvent[] | null>(null)
  useEffect(() => {
    if (open) api.getForecastAudit(id).then(setEvents).catch(() => setEvents([]))
  }, [open, id, stamp])
  const show = (v: unknown): string => {
    if (v == null) return '—'
    return typeof v === 'object' ? JSON.stringify(v) : String(v)
  }
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} style={{ background: 'none', border: 'none', color: t.blue, fontSize: 12, cursor: 'pointer', padding: 0 }}>
        {open ? 'Hide change history' : 'Show change history'}
      </button>
      {open && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11.5, color: t.textMuted, maxHeight: 220, overflowY: 'auto' }}>
          {events?.length === 0 && <span>No changes recorded.</span>}
          {events?.map(e => (
            <div key={e.id}>
              <span style={{ color: t.textFaint }}>{e.at.replace('T', ' ').slice(0, 16)}</span> · {e.user} · <b style={{ color: t.text }}>{e.field}</b>: {show(e.before)} → {show(e.after)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
