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
import { useState } from 'react'
import { api } from '../../api/client'
import type {
  ForecastOpportunity, ForecastOpportunityInput, ForecastOptionInput, ForecastSolutionInput, ForecastViewer,
} from '../../types'
import { useTheme } from '../../theme'
import { ConfirmDialog } from '../ConfirmDialog'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { SolutionCard, SolutionForm, blankSolution } from './SolutionCard'
import { errText, fmtGbps, pct, quarterOptions } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Ctx = Parameters<typeof SolutionCard>[0]['ctx']

interface Draft {
  name: string; customer: string; close_quarter: string; crm_probability: string
  override: string; reason: string; status: ForecastOpportunity['status']; in_forecast: boolean
  nda: boolean; solution_architect: string; account_manager: string; opportunity_id: string; notes: string
}

function draftOf(o: ForecastOpportunity): Draft {
  const p = (v: number | null | undefined) => (v == null ? '' : String(Math.round(v * 100)))
  return {
    name: o.name ?? '', customer: o.customer ?? '', close_quarter: o.close_quarter ?? '',
    crm_probability: p(o.crm_probability), override: p(o.probability_override), reason: o.probability_override_reason ?? '',
    status: o.status, in_forecast: o.in_forecast, nda: o.nda, solution_architect: o.solution_architect ?? '',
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

export function OpportunityEditor({ opp, viewer, ctx, onChanged, onDeleted }: {
  opp: ForecastOpportunity
  viewer: ForecastViewer
  ctx: Ctx
  onChanged: (o: ForecastOpportunity) => void
  onDeleted: () => void
}) {
  const t = useTheme()
  const [adding, setAdding] = useState(false)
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
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SummaryBar t={t} opp={opp} />
      {opp.redacted
        ? <RedactedNote t={t} />
        : <HeaderForm key={opp.id + (opp.updated_at ?? '')} t={t} opp={opp} viewer={viewer} editable={editable} onSaved={onChanged} onDelete={() => setConfirmDelete(true)} />}
      <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
        Solutions ({opp.solutions.length})
      </div>
      {opp.solutions.length === 0 && !adding && (
        <div style={{ fontSize: 12, color: t.textFaint }}>No solutions yet. A solution is the end product the customer buys, e.g. "Singapore–Tokyo Protected 100G".</div>
      )}
      {opp.solutions.map(s => (
        <SolutionCard key={s.solution_id} opp={opp} solution={s} ctx={ctx} editable={editable}
          onSave={b => sol.save(s.solution_id, b)} onDelete={() => sol.del(s.solution_id)}
          onAddOption={b => sol.addOpt(s.solution_id, b)}
          onUpdateOption={(cid, b) => sol.saveOpt(s.solution_id, cid, b)}
          onDeleteOption={cid => sol.delOpt(s.solution_id, cid)} />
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
      {confirmDelete && (
        <ConfirmDialog title="Delete this opportunity?" body={`"${opp.name}" and all its solutions will be removed from the forecast.`}
          confirmLabel="Delete" danger onCancel={() => setConfirmDelete(false)}
          onConfirm={() => { setConfirmDelete(false); void api.deleteForecastOpportunity(opp.id).then(onDeleted) }} />
      )}
    </div>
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
      {stat('Weighted demand', fmtGbps(opp.summary.weighted_gbps))}
      {stat('Probability used', pct(opp.summary.probability))}
      {stat('Close', opp.close_quarter ?? '—')}
      {stat('Enrichment', opp.enrichment_status)}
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
