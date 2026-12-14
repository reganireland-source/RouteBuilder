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
 *
 * Where it sits: DealsTab shows it when you open a deal, and the Enrichment queue shows it too (with
 * `autoWizard` on). It talks to the server through api.*ForecastOpportunity / *ForecastSolution / *ForecastOption.
 * The idea to hold: there are two kinds of deal, and they own different fields (BR-01, BR-26).
 *   CRM deal           name, customer, close quarter, CRM probability and so on come from the weekly CRM import.
 *                      They are shown read-only, and the server refuses edits to them. Only our own
 *                      enrichment is editable (override, notes, architect when blank, solutions).
 *   Pre-opportunity    a lead we entered ourselves, so every field is editable here.
 * Every save comes back as the whole updated opportunity, and we hand it to `onChanged`, so the parent and
 * the summary bar always show the server's numbers (weighted demand, probability used), never our own guesses.
 * Layout: header form on the left, solutions on the right when the box is wide, stacked when it is narrow.
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type {
  DealRow, ForecastAuditEvent, ForecastOpportunity, ForecastOpportunityInput, ForecastOptionInput, ForecastSolutionInput, ForecastViewer, OpportunityFeasibility, PipeStage, Route,
} from '../../types'
import { useTheme } from '../../theme'
import { ConfirmDialog } from '../ConfirmDialog'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { useBoxWidth } from './DealList'
import { DealPicker } from './DealPicker'
import { EnrichmentWizard } from './EnrichmentWizard'
import { SolutionsMap } from './SolutionsMap'
import { SolutionParser } from './SolutionParser'
import { SolutionCard, SolutionForm, blankSolution } from './SolutionCard'
import { CloseOutBox, OptionalLead, ProbabilityGuidance, RelatedIntel, leadDraftOf, leadInput, type LeadDraft } from './LeadFields'
import { useLeadCatalogue } from './leadCatalogue'
import { ProbabilitySlider } from './ProbabilitySlider'
import type { AddToSolutionNote } from '../../utils/demandHandoff'
import { SaveStatus, useAutosave } from './useAutosave'
import { PipeBadge } from './PipeBadge'
import { CODE_FONT } from './SegmentChain'
import { ENRICHMENT, PIPE, errText, fmtDemand, parsePercent, percentOk, pct, quarterOptions, titleCase, weightedWorking } from './forecastUi'

// The theme object type, for the helper components below.
type T = ReturnType<typeof useTheme>
// The shared network lookups (nodes, segments, sites ...), borrowed from SolutionCard's own props.
type Ctx = Parameters<typeof SolutionCard>[0]['ctx']

// What the header form holds while you type. Everything is a string (even the percentages) because
// that is what the input boxes give us. draftOf and toInput below convert to and from the real record.
interface Draft {
  name: string; customer: string; close_quarter: string; crm_probability: string
  override: string; reason: string; status: Exclude<ForecastOpportunity['status'], 'merged' | 'retired'>; in_forecast: boolean
  nda: boolean; solution_architect: string; account_manager: string; opportunity_id: string; notes: string
  segment: string; vertical: string
  lead: LeadDraft
}

// Record to form. Probabilities are stored as 0 to 1 and shown as whole percents ("65").
// A merged or retired deal has a status the form can't pick, so it falls back to 'open' in the draft.
// A retired deal is read-only anyway (see `ro` in HeaderForm).
function draftOf(o: ForecastOpportunity): Draft {
  const p = (v: number | null | undefined) => (v == null ? '' : String(Math.round(v * 100)))
  return {
    name: o.name ?? '', customer: o.customer ?? '', close_quarter: o.close_quarter ?? '',
    crm_probability: p(o.crm_probability), override: p(o.probability_override), reason: o.probability_override_reason ?? '',
    status: o.status === 'merged' || o.status === 'retired' ? 'open' : o.status, in_forecast: o.in_forecast, nda: o.nda, solution_architect: o.solution_architect ?? '',
    account_manager: o.account_manager ?? '', opportunity_id: o.opportunity_id ?? '', notes: o.notes ?? '',
    segment: o.segment ?? '', vertical: o.vertical ?? '', lead: leadDraftOf(o),
  }
}

// Form to a full save, for a pre-opportunity. Blank text becomes null so the server sees "not set".
// `keepStatus` leaves status out of the save. HeaderForm turns it on when the deal is already 'lost'.
// The code doesn't say why that case is special, so check the history before changing it.
function toInput(d: Draft, keepStatus = false): ForecastOpportunityInput {
  const prob = parsePercent
  return {
    name: d.name.trim(), customer: d.customer.trim() || null, close_quarter: d.close_quarter || null,
    crm_probability: prob(d.crm_probability), probability_override: prob(d.override),
    probability_override_reason: d.reason.trim() || null, ...(keepStatus ? {} : { status: d.status }), in_forecast: d.in_forecast, nda: d.nda,
    solution_architect: d.solution_architect.trim() || null, account_manager: d.account_manager.trim() || null,
    opportunity_id: d.opportunity_id.trim() || null, notes: d.notes.trim() || null,
    segment: d.segment.trim() || null, vertical: d.vertical.trim() || null,
  }
}

/** What may be saved on a CRM deal: only RouteBuilder's own fields. The CRM's
 *  fields are read-only here (the server refuses changes to them). */
// The CRM version of the save: only the fields that are ours. The server refuses a changed CRM-owned
// field with a 422 (BR-26), so we never send them.
// The architect is only included while it is blank, because once the CRM names one it owns it.
function toEnrichmentInput(d: Draft, architectBlank: boolean): ForecastOpportunityInput {
  const prob = parsePercent
  return {
    probability_override: prob(d.override), probability_override_reason: d.reason.trim() || null,
    notes: d.notes.trim() || null, nda: d.nda, in_forecast: d.in_forecast,
    ...(architectBlank ? { solution_architect: d.solution_architect.trim() || null } : {}),
  }
}

// The editor itself. The parent gives it the deal (`opp`) and reacts to changes through callbacks.
// `editable` is the one flag that gates everything: the server says whether this viewer may edit
// (`can_edit`), and a redacted NDA deal is never editable, whatever can_edit says.
export function OpportunityEditor({ opp, viewer, ctx, onChanged, onDeleted, onMerged, autoWizard, onShowOnMap, onViewRoute, onFullSelect }: {
  opp: ForecastOpportunity
  viewer: ForecastViewer
  ctx: Ctx
  onChanged: (o: ForecastOpportunity) => void
  onDeleted: () => void
  /** A pre-opportunity was merged into this CRM opportunity (BR-17): open it. */
  onMerged: (crmId: string) => void
  /** Open the Enrichment Wizard straight away (the work queue does this for deals that still need reading). */
  autoWizard?: boolean
  /** RouteForecaster: draw this deal on the map page. */
  onShowOnMap?: () => void
  /** RouteForecaster: look at a circuit in RouteBuilder. */
  onViewRoute?: (route: Route, label: string) => void
  /** RouteForecaster: hand a solution to RouteBuilder to pick its circuit options there ("Full select"). */
  onFullSelect?: (note: Omit<AddToSolutionNote, 'back'>) => void
}) {
  const t = useTheme()
  const [adding, setAdding] = useState(false)
  // The solution parser is the rule-based text reader (forecast/wizard.py on the server, utils/solutionText.ts
  // in the browser, both held to one shared fixture file). No AI. You type a solution in plain words.
  const [parser, setParser] = useState(true)               // the Solution parser is open by default: the quickest way to add a solution
  const [parserFocus, setParserFocus] = useState(false)      // focus its box when the person opened it themselves
  const [justAdded, setJustAdded] = useState<string | null>(null)   // a solution just created from the parser: circuit generation opens on it
  // The Enrichment Wizard proposes solutions from the CRM text (also rule-based). It starts open when the
  // work queue sent us here for that, but never for a read-only deal.
  const [wizard, setWizard] = useState(!!autoWizard && opp.can_edit && !opp.redacted)
  const wizardRef = useRef<HTMLDivElement>(null)
  // Opened for you by the work queue: bring it into view, it is below the deal's details.
  useEffect(() => {
    if (autoWizard && wizardRef.current) wizardRef.current.scrollIntoView({ block: 'start' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const editable = opp.can_edit && !opp.redacted
  // The lead catalogue: the families and types for classifying a manual lead (BR-34).
  const { cat } = useLeadCatalogue()
  // The cities at the PoP ends of this deal's solutions. RelatedIntel uses them to find market intel
  // about the same places (BR-42).
  const cityNames = opp.solutions.flatMap(s => [s.a_end, s.z_end]).flatMap(ep => {
    const c = ep?.level === 'pop' && ep.node_id ? ctx.nodesById[ep.node_id]?.city : null
    return c ? [c] : []
  })

  // Every solution/option call returns the whole updated opportunity. So each action below just
  // passes the result on to onChanged, and the screen re-draws from the server's version.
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
  // Solutions that still count nothing or only a guess (BR-18). Used for the "Verify all" button,
  // which only appears when there is more than one (a single one has its own Verify button).
  const unverified = opp.solutions.filter(s => s.enrichment !== 'verified')
  // Measure this box (not the window) to pick the layout, as the editor can sit in a narrower area than the screen.
  const [boxRef, boxW] = useBoxWidth()
  const wide = boxW >= 1000

  // With the whole screen (a full edit) the form and the solutions sit side by side; on a narrow screen they stack.
  // The blocks are built here once and placed in whichever layout is used below.
  // `key={opp.id}` on the forms resets their typing when you switch deal.
  // Blocks: merge box is for a pre-opportunity that may have reached the CRM; the lead block is the
  // optional extras of a manual lead; history is for people who see everything and is hidden on NDA deals.
  const headerBlock = opp.redacted
    ? <RedactedNote t={t} />
    : <HeaderForm key={opp.id} t={t} cat={cat} opp={opp} viewer={viewer} editable={editable} onSaved={onChanged} onDelete={() => setConfirmDelete(true)} />
  const mergeBlock = editable && opp.source === 'pre_opportunity' && opp.status !== 'retired' ? <MergeBox t={t} opp={opp} onMerged={onMerged} /> : null
  const leadBlock = !opp.redacted && opp.source === 'pre_opportunity'
    ? <LeadDetail key={'lead:' + opp.id} t={t} cat={cat} opp={opp} editable={editable} onChanged={onChanged} cityNames={cityNames} /> : null
  const historyBlock = (viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')) && !opp.redacted ? <History t={t} id={opp.id} stamp={opp.updated_at ?? ''} /> : null
  const column: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }

  const solutionsBlock = (
    <div style={column}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            Solutions and circuit options ({opp.solutions.length})
          </div>
          <div style={{ fontSize: 11.5, color: t.green }}>
            ✎ RouteBuilder · kept permanently — {opp.source === 'crm' ? 'the weekly CRM import never changes, replaces or removes these' : 'entered here'}
          </div>
        </div>
        {editable && unverified.length > 1 && (
          <VerifyAll t={t} count={unverified.length} onVerify={() => sol.verify(unverified.map(s => s.solution_id))} />
        )}
        {editable && !wizard && (
          <button type="button" onClick={() => setWizard(true)} style={iconBtn(t, t.blue)}
            title="Propose solutions from the CRM text (rule-based)">🧭 Enrichment Wizard</button>
        )}
      </div>
      {wizard && <div ref={wizardRef}><EnrichmentWizard opp={opp} ctx={ctx} onClose={() => setWizard(false)} onApplied={o => { onChanged(o); setWizard(false) }} /></div>}
      {opp.solutions.length === 0 && !adding && (
        <div style={{ fontSize: 12, color: t.textFaint }}>No solutions yet. A solution is the end product the customer buys, e.g. "Singapore–Tokyo Protected 100G".</div>
      )}
      {opp.solutions.length > 0 && <SolutionsMap opp={opp} ctx={ctx} />}
      {opp.solutions.map((s, i) => (
        <SolutionCard key={s.solution_id} opp={opp} solution={s} index={i} openFinder={s.solution_id === justAdded} ctx={ctx} editable={editable}
          onSave={b => sol.save(s.solution_id, b)} onDelete={() => sol.del(s.solution_id)}
          onAddOption={b => sol.addOpt(s.solution_id, b)}
          onUpdateOption={(cid, b) => sol.saveOpt(s.solution_id, cid, b)}
          onDeleteOption={cid => sol.delOpt(s.solution_id, cid)}
          onVerify={() => sol.verify([s.solution_id])} onViewRoute={onViewRoute}
          onFullSelect={onFullSelect ? (solution, target) => onFullSelect({ oppId: opp.id, dealName: opp.name, solutionId: solution.solution_id, solutionName: solution.name, protected: solution.protected, ...target }) : undefined} />
      ))}
      {/* Adding a solution — every time, not just the first: the Solution parser is open here (type it in plain words), or the form. */}
      {editable && !adding && parser && (
        <>
          <SolutionParser ctx={ctx} defaultQuarter={opp.close_quarter ?? null} focus={parserFocus} onClose={() => setParser(false)}
            onCreate={async b => { const o = await api.addForecastSolution(opp.id, b); onChanged(o); setJustAdded(o.solutions[o.solutions.length - 1]?.solution_id ?? null) }} />
          <button type="button" onClick={() => setAdding(true)} style={{ background: 'none', border: 'none', color: t.blue, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit', alignSelf: 'flex-start', padding: 0 }}>
            or add a solution with the form instead
          </button>
        </>
      )}
      {editable && !adding && !parser && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" onClick={() => { setParserFocus(true); setParser(true) }}
            style={{ ...iconBtn(t, t.blue), padding: '8px 16px', fontSize: 13, fontWeight: 800, background: t.blue + '22' }}>✎ Describe a solution in plain words</button>
          <button type="button" onClick={() => setAdding(true)} style={iconBtn(t)}>+ Add with the form</button>
        </div>
      )}
      {adding && (
        <div style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
          <SolutionForm ctx={ctx} initial={blankSolution()} onCancel={() => setAdding(false)}
            onSave={async b => { await sol.add(b); setAdding(false) }} />
        </div>
      )}
    </div>
  )

  return (
    <div ref={boxRef} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SummaryBar t={t} opp={opp} onShowOnMap={opp.redacted ? undefined : onShowOnMap} />
      {wide ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(380px, 480px) minmax(0, 1fr)', gap: 28, alignItems: 'start' }}>
          <div style={column}>{headerBlock}{mergeBlock}{leadBlock}{historyBlock}</div>
          {solutionsBlock}
        </div>
      ) : (
        <>{headerBlock}{mergeBlock}{solutionsBlock}{leadBlock}{historyBlock}</>
      )}
      {confirmDelete && (
        <ConfirmDialog title="Delete this opportunity?" body={`"${opp.name}" and all its solutions will be removed from the forecast.`}
          confirmLabel="Delete" danger onCancel={() => setConfirmDelete(false)}
          onConfirm={() => { setConfirmDelete(false); void api.deleteForecastOpportunity(opp.id).then(onDeleted) }} />
      )}
    </div>
  )
}

/** Everything optional about a manual lead, at the very bottom: a few extra fields,
 *  related market intel, and closing the lead out. Nothing here is needed for the forecast. */
function LeadDetail({ t, cat, opp, editable, onChanged, cityNames }: {
  t: T; cat: ReturnType<typeof useLeadCatalogue>['cat']; opp: ForecastOpportunity; editable: boolean
  onChanged: (o: ForecastOpportunity) => void; cityNames: string[]
}) {
  const [lead, setLeadDraft] = useState<LeadDraft>(() => leadDraftOf(opp))
  const set = <K extends keyof LeadDraft>(k: K) => (v: LeadDraft[K]) => setLeadDraft(prev => ({ ...prev, [k]: v }))
  const ro = !editable || opp.status === 'retired'
  const auto = useAutosave({ value: lead, canSave: !ro, save: async v => { onChanged(await api.updateForecastOpportunity(opp.id, leadInput(v))) } })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <OptionalLead t={t} cat={cat} d={lead} set={set} ro={!editable || opp.status === 'retired'} />
      {editable && auto.state !== 'idle' && <SaveStatus auto={auto} />}
      <RelatedIntel t={t} opp={opp} cityNames={cityNames} />
      {editable && opp.status !== 'merged' && <CloseOutBox t={t} cat={cat} opp={opp} onChanged={onChanged} />}
    </div>
  )
}

// One click to verify every solution on the deal. A refusal from the server (for example a solution
// with no bandwidth, BR-20) is shown next to the button instead of being lost.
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

// The blue strip across the top of a deal: pipe stage, weighted demand, probability used, close quarter,
// enrichment level and whether the deal counts. These are the server's figures, so they move when
// you change something. "Weighted" means capacity x probability. RouteWise means the circuit counted once.
function SummaryBar({ t, opp, onShowOnMap }: { t: T; opp: ForecastOpportunity; onShowOnMap?: () => void }) {
  const stat = (label: string, value: string, hint?: string) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
      <span style={{ fontSize: 15, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
      {hint && <span style={{ fontSize: 11, color: t.textFaint }}>{hint}</span>}
    </div>
  )
  return (
    <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', padding: '10px 12px', borderRadius: 8, background: t.blue + '14', border: `1px solid ${t.blue}44` }}>
      <PipeTile t={t} opp={opp} />
      {stat('Weighted demand · RouteWise', fmtDemand(opp.summary.weighted_gbps, opp.summary.weighted_fp ?? 0), opp.solutions.length === 1 ? weightedWorking(opp.solutions[0], opp.summary.probability) : `${opp.solutions.length} solutions, added up`)}
      {stat('Probability used', pct(opp.summary.probability))}
      {stat('Close', opp.close_quarter ?? '—')}
      {opp.crm_commit_status && stat('Commit status', opp.crm_commit_status)}
      {stat('Enrichment', `${ENRICHMENT[opp.enrichment_status].icon} ${ENRICHMENT[opp.enrichment_status].label}`)}
      {(opp.status === 'retired' || (opp.status === 'lost' && opp.source === 'pre_opportunity'))
        ? <span style={{ alignSelf: 'center', fontSize: 11, color: t.textMuted, fontWeight: 700 }}>Closed out — not counted</span>
        : !opp.in_forecast && <span style={{ alignSelf: 'center', fontSize: 11, color: t.orange, fontWeight: 700 }}>{opp.source === 'pre_opportunity' && opp.status === 'open' ? '👁 Watchlist — not in the firm forecast' : 'Not yet in the forecast'}</span>}
          {onShowOnMap && <button type="button" onClick={onShowOnMap} style={{ ...iconBtn(t, t.blue), marginLeft: 'auto', alignSelf: 'center' }} title="Draw this deal's end points and routes on the demand map">🗺 Show on map</button>}
    </div>
  )
}

// What a person without InfraDev NDA sees instead of the form for an NDA deal. The server already
// stripped the names, so this explains why. The quantities still count (BR-09).
function RedactedNote({ t }: { t: T }) {
  return (
    <div style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${t.orange}66`, background: t.orange + '12', fontSize: 12, color: t.text }}>
      🔒 <b>Deal under NDA.</b> Customer, names and notes are restricted to InfraDev NDA. Its quantities, paths and timing count in the forecast as normal.
    </div>
  )
}

/** Who owns the data in a panel, said plainly: the CRM (read-only, replaced by
 *  each weekly import) or RouteBuilder (entered by people, kept permanently). */
function PanelHead({ t, kind, note }: { t: T; kind: 'crm' | 'rb'; note: React.ReactNode }) {
  const crm = kind === 'crm'
  const color = crm ? t.textMuted : t.green
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap', marginBottom: 8 }}>
      <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color, border: `1px solid ${color}88`, borderRadius: 4, padding: '1px 7px' }}>
        {crm ? '🔒 From the CRM · read-only' : '✎ RouteBuilder · kept permanently'}
      </span>
      <span style={{ fontSize: 11.5, color: t.textMuted }}>{note}</span>
    </div>
  )
}

// A label and a value for the read-only CRM panel. An empty value shows a dash, so a blank CRM field
// doesn't look like a layout bug.
function Fact({ t, label, value }: { t: T; label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
      <span style={{ fontSize: 12.5, color: t.text, overflowWrap: 'anywhere' }}>{value === null || value === undefined || value === '' ? <span style={{ color: t.textFaint }}>—</span> : value}</span>
    </div>
  )
}

// The bordered box around each panel. The accent colour tells you who owns it: grey for the CRM,
// green for RouteBuilder (the same convention as PanelHead).
function panelStyle(t: T, accent: string): React.CSSProperties {
  return { border: `1px solid ${accent}77`, borderRadius: 8, background: t.bgCard, padding: 12 }
}

// The deal's form (everything except the solutions). It keeps its own draft of the fields and saves
// them by itself a moment after each change (useAutosave), so there is no Save button.
// CRM deal: a read-only CRM panel, then a green panel with only our own fields.
// Pre-opportunity: one green panel with every field.
function HeaderForm({ t, cat, opp, viewer, editable, onSaved, onDelete }: {
  t: T; cat: ReturnType<typeof useLeadCatalogue>['cat']; opp: ForecastOpportunity; viewer: ForecastViewer; editable: boolean
  onSaved: (o: ForecastOpportunity) => void; onDelete: () => void
}) {
  const [d, setD] = useState<Draft>(() => draftOf(opp))
  const set = <K extends keyof Draft>(k: K) => (v: Draft[K]) => setD(prev => ({ ...prev, [k]: v }))
  const isCrm = opp.source === 'crm'
  // Read-only if you may not edit, or the deal was closed out (retired).
  const ro = !editable || opp.status === 'retired'

  // Constant saving: a change is stored a moment after you make it (no Save button), and the
  // weighted demand, the summary and the deal list follow. Held back only while it is incomplete.
  // "Incomplete" means: an override without a reason (BR-04 needs one), a probability that isn't a
  // number from 0 to 100, or a pre-opportunity with no name. `holdBack` is the message that says which.
  const needsReason = d.override.trim() !== '' && d.reason.trim() === ''
  const badNumber = !percentOk(d.crm_probability) || !percentOk(d.override)
  const complete = !needsReason && !badNumber && (isCrm || d.name.trim() !== '')
  let holdBack: string | null = null
  if (badNumber) holdBack = 'Enter the probability as a number from 0 to 100 and it will save'
  else if (needsReason) holdBack = 'Add a reason for the override and it will save'
  else if (!complete) holdBack = 'Give the opportunity a name and it will save'
  // A CRM deal saves only our own fields (toEnrichmentInput). Pre-opportunities save everything.
  const auto = useAutosave({
    value: d, canSave: !ro && complete,
    save: async v => { onSaved(await api.updateForecastOpportunity(opp.id, isCrm ? toEnrichmentInput(v, !opp.solution_architect) : toInput(v, opp.status === 'lost'))) },
  })
  // If the record changes elsewhere (a solution edit, a verify), show it — unless you have unsaved typing.
  // We compare a JSON copy of the draft built from the record, so the effect only runs when the
  // record's form fields really changed. `auto.accept` tells autosave this is the stored value, so
  // the refresh isn't mistaken for an edit of yours and saved back.
  const oppDraftJson = JSON.stringify(draftOf(opp))
  useEffect(() => {
    // Synchronising the local draft with the record when it changes elsewhere is exactly what an effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!auto.dirty) { const fresh = draftOf(opp); setD(fresh); auto.accept(fresh) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oppDraftJson])

  // Notes are always there; the rest of the enrichment sits behind "More fields" so the
  // form opens as a handful of boxes, not a CRM record. (A CRM deal still shows the
  // architect box up front when the CRM has not named one: that is core, not optional.)
  // The CRM may name the solution architect. If it hasn't, we let someone fill it in (BR-26). The box
  // is shown up front, not under "More fields", because it is core (the work queue goes by architect, BR-30).
  const needsArchitect = isCrm && !opp.solution_architect
  const enrichment = (
    <>
      {needsArchitect && <Text t={t} label="Solution architect" value={d.solution_architect} onChange={set('solution_architect')} ro={ro} placeholder="name — until the CRM supplies one" />}
      <Labelled t={t} label="Notes">
        <textarea disabled={ro} value={d.notes} onChange={e => set('notes')(e.target.value)} rows={2} style={{ ...inputStyle(t), resize: 'vertical' }} />
      </Labelled>
      <Expand t={t} label="More fields" hint={isCrm ? 'probability override, include in forecast, NDA' : 'segment, vertical, status, architect, CRM ID, override, include in forecast, NDA'}
        // Open by default when an override is already set, so you can see why the numbers differ from the CRM.
        startOpen={d.override.trim() !== ''}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, alignItems: 'start' }}>
          {!isCrm && <Text t={t} label="Segment" value={d.segment} onChange={set('segment')} ro={ro} />}
          {!isCrm && <Text t={t} label="Vertical" value={d.vertical} onChange={set('vertical')} ro={ro} />}
          {!isCrm && (
            <Labelled t={t} label="Status">
              <select disabled={ro} value={d.status} onChange={e => set('status')(e.target.value as Draft['status'])} style={inputStyle(t)}>
                <option value="open">Open</option><option value="won">Won</option><option value="lost">Lost</option>
              </select>
            </Labelled>
          )}
          {!isCrm && <Text t={t} label="Solution architect" value={d.solution_architect} onChange={set('solution_architect')} ro={ro} placeholder="name or email" />}
          {!isCrm && <Text t={t} label="CRM opportunity ID" value={d.opportunity_id} onChange={set('opportunity_id')} ro={ro} />}
          <div style={{ gridColumn: 'span 2', minWidth: 0 }}><Labelled t={t} label="Probability override">
            <ProbabilitySlider value={parsePercent(d.override)} allowUnset disabled={ro} unsetText="None" label="Probability override"
              onChange={v => set('override')(v == null ? '' : String(Math.round(v * 100)))} />
          </Labelled></div>
          {d.override.trim() !== '' && <Text t={t} label="Override reason *" value={d.reason} onChange={set('reason')} ro={ro} />}
        </div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, color: t.text }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" disabled={ro} checked={d.in_forecast} onChange={e => set('in_forecast')(e.target.checked)} /> Include in the forecast
          </label>
          {viewer.roles.includes('infradev_nda') && (
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" disabled={ro} checked={d.nda} onChange={e => set('nda')(e.target.checked)} /> 🔒 Deal under NDA
            </label>
          )}
        </div>
      </Expand>
    </>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {isCrm ? (
        <>
          <CrmSection t={t} opp={opp} />
          <div style={panelStyle(t, t.green)}>
            <PanelHead t={t} kind="rb" note="Your enrichment on this deal. An import never changes it — the solutions below are part of it." />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>{enrichment}</div>
          </div>
        </>
      ) : (
        <div style={panelStyle(t, t.green)}>
          <PanelHead t={t} kind="rb" note={<>Entered here, so you can edit it. When it reaches the CRM, merge it below — your solutions and notes carry over.</>} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, alignItems: 'start' }}>
              <Text t={t} label="Opportunity" value={d.name} onChange={set('name')} ro={ro} />
              <Text t={t} label="Customer" value={d.customer} onChange={set('customer')} ro={ro} />
              <Labelled t={t} label="Close quarter">
                <select disabled={ro} value={d.close_quarter} onChange={e => set('close_quarter')(e.target.value)} style={inputStyle(t)}>
                  <option value="">Not set</option>
                  {[...new Set([d.close_quarter, ...quarterOptions()].filter(Boolean))].map(q => <option key={q} value={q}>{q}</option>)}
                </select>
              </Labelled>
              <div style={{ gridColumn: 'span 2', minWidth: 0 }}><Labelled t={t} label="Probability">
                <ProbabilitySlider value={parsePercent(d.crm_probability)} allowUnset disabled={ro}
                  onChange={v => set('crm_probability')(v == null ? '' : String(Math.round(v * 100)))} />
              </Labelled></div>
            </div>
            <ProbabilityGuidance t={t} cat={cat} leadType={d.lead.lead_type} />
            {enrichment}
          </div>
        </div>
      )}
      <div style={{ fontSize: 11.5, color: t.textFaint }}>{opp.pre_opportunity_id ?? opp.opportunity_id ?? ''}{opp.owner ? ` · seller ${opp.owner}` : ''}</div>
      {editable && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <SaveStatus auto={auto} hint={holdBack} />
          {!isCrm && <button type="button" onClick={onDelete} style={{ ...iconBtn(t, t.red), marginLeft: 'auto' }}>Delete opportunity</button>}
        </div>
      )}
    </div>
  )
}

/** "1 feasibility" / "2 feasibilities" (just the word: the number is written beside it). */
function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many
}

/** The pipe stage of a deal: the server's, else worked out from where it came from and whether feasibilities came with it. */
// Use the server's pipe_stage when there is one. Otherwise work it out here from where the deal came
// from and, for a CRM deal, whether any Engineering feasibility arrived with it.
function stageOf(opp: ForecastOpportunity): PipeStage {
  if (opp.pipe_stage) return opp.pipe_stage
  if (opp.source === 'pre_opportunity') return 'pre_opportunity'
  return (opp.feasibilities?.length ?? 0) > 0 ? 'opp_with_feasibility' : 'opp_no_feasibility'
}

/** Top of the deal: what kind of record this is — a pre-opportunity or a CRM opportunity, and whether Engineering's feasibility came with it. */
function PipeTile({ t, opp }: { t: T; opp: ForecastOpportunity }) {
  const stage = stageOf(opp)
  const n = opp.feasibilities?.length ?? 0
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: 260 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Record type</span>
      <span><PipeBadge stage={stage} large /></span>
      <span style={{ fontSize: 11, color: t.textFaint }}>{PIPE[stage].line}{n > 0 && ` ${n} ${plural(n, 'feasibility', 'feasibilities')} included.`}</span>
    </div>
  )
}

/** The Engineering feasibilities that came with a CRM opportunity: number, the two PoP codes, the cable path as written, and whether it was all understood. */
// The feasibilities listed under the CRM facts. `resolved === false` means some PoP code or cable
// path could not be matched to our network. Those codes wait on the Unmapped Node Codes page, and the
// deal keeps counting at the city pair meanwhile.
function FeasibilityList({ t, items }: { t: T; items: OpportunityFeasibility[] }) {
  return (
    <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Feasibility · {items.length}</span>
      <div tabIndex={0} role="region" aria-label="Feasibilities (scrolls)" style={{ maxHeight: 190, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map(f => (
          <div key={f.number} style={{ padding: '6px 9px', borderRadius: 6, background: t.bgDeep, border: `1px solid ${t.border}`, fontSize: 12, color: t.text, overflowWrap: 'anywhere' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <code style={{ fontFamily: CODE_FONT, fontSize: 11.5, color: t.blue }}>{f.number}</code>
              <span style={{ fontFamily: CODE_FONT }}>{f.a_code || '?'} → {f.z_code || '?'}</span>
              {f.created && <span style={{ color: t.textFaint }}>{f.created}</span>}
              {f.resolved === false && <span title="Some of the PoP codes or the cable path could not be mapped to our network — see Unmapped Node Codes" style={{ fontSize: 11, fontWeight: 700, color: t.orange }}>not fully mapped</span>}
            </div>
            {f.path_text && <div style={{ color: t.textMuted, marginTop: 2 }}>{f.path_text}</div>}
            {(f.a_info || f.z_info) && <div style={{ color: t.textFaint, marginTop: 2 }}>{[f.a_info && 'A: ' + f.a_info, f.z_info && 'Z: ' + f.z_info].filter(Boolean).join(' · ')}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** One raw CRM column by any of its likely names (case and punctuation aside), for the facts the import keeps in `crm_fields`. */
// The CRM file has many columns that we don't model as fields. They are kept as raw text in
// `crm_fields`. Column names differ between CRM exports, so we match on a simplified name (lower
// case, letters and digits only) and accept several spellings.
function crmColumn(opp: ForecastOpportunity, ...names: string[]): string | null {
  const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '')
  const wanted = names.map(norm)
  const hit = Object.entries(opp.crm_fields ?? {}).find(([k, v]) => v && wanted.includes(norm(k)))
  return hit ? String(hit[1]) : null
}

/** The contract term in months, when the CRM supplies one (a later column): "24 months". */
function contractTerm(opp: ForecastOpportunity): string | null {
  const v = crmColumn(opp, 'contract term', 'contract term months', 'term')
  return v === null ? null : v.replace(/\.0+$/, '') + ' months'
}

/** The CRM's key-deal flag (1 / 0) in words, or null when the column is absent. */
function keyDeal(opp: ForecastOpportunity): string | null {
  const v = crmColumn(opp, 'key deal')
  if (v === null) return null
  return v === '1' ? 'Yes' : 'No'
}

/** Annual sales value as the CRM states it: "USD 600,000". */
// ASV is shown as the CRM wrote it. We don't convert currency. Plain text, so a non-numeric value is passed through.
function fmtAnnualValue(opp: ForecastOpportunity): string | null {
  const raw = crmColumn(opp, 'asv', 'new asv', 'new asv converted', 'annual sales value')
  if (raw === null) return null
  const n = Number(raw.replace(/,/g, ''))
  if (Number.isNaN(n)) return raw
  const cur = crmColumn(opp, 'new asv converted currency', 'asv currency', 'currency')
  return (cur ? cur + ' ' : '') + n.toLocaleString()
}

/** The CRM description in a box of its own: long-winded text and technical jargon scroll inside it instead of stretching the deal. */
function DescriptionBox({ t, text }: { t: T; text: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Description</span>
      <div tabIndex={0} role="region" aria-label="CRM description (scrolls)"
        style={{ maxHeight: 150, overflowY: 'auto', padding: '8px 10px', borderRadius: 6, background: t.bgDeep, border: `1px solid ${t.border}`, fontSize: 12, lineHeight: 1.55, color: t.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {text}
      </div>
    </div>
  )
}

/** What the weekly CRM snapshot says about this deal. Read-only: the CRM is
 *  the source of truth and replaces every one of these at the next import. */
// The read-only panel of CRM facts. Nothing here can be edited, because the next weekly import
// overwrites it (BR-26, BR-27). The panel header says so. Optional columns (ASV, term, key deal) show
// a dash when the CRM file doesn't have them. The raw columns and line items are folded away.
function CrmSection({ t, opp }: { t: T; opp: ForecastOpportunity }) {
  const [open, setOpen] = useState(false)
  const lines = opp.crm_lines ?? []
  const raw = Object.entries(opp.crm_fields ?? {}).filter(([, v]) => v)
  const asv = fmtAnnualValue(opp)
  return (
    <div style={panelStyle(t, t.textFaint)}>
      <PanelHead t={t} kind="crm" note={<>Replaced by every weekly import{opp.crm_last_seen ? ` (last seen ${opp.crm_last_seen})` : ''}. Change these in the CRM, not here.
        {opp.status === 'absent' && <b style={{ color: t.orange }}> This deal is missing from the latest snapshot, so it has left the forecast; its enrichment is kept.</b>}</>} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px 14px' }}>
        <Fact t={t} label="Opportunity" value={opp.name} />
        <Fact t={t} label="Customer" value={opp.customer} />
        <Fact t={t} label="Segment" value={opp.segment} />
        <Fact t={t} label="Vertical" value={opp.vertical} />
        <Fact t={t} label="Seller" value={opp.owner ? titleCase(opp.owner) : null} />
        <Fact t={t} label="Solution architect" value={opp.solution_architect ? titleCase(opp.solution_architect) : null} />
        <Fact t={t} label="Stage" value={opp.crm_stage} />
        <Fact t={t} label="Commit status" value={opp.crm_commit_status} />
        <Fact t={t} label="CRM probability" value={pct(opp.crm_probability)} />
        <Fact t={t} label="Close quarter" value={opp.close_quarter} />
        <Fact t={t} label="Status" value={opp.status} />
        <Fact t={t} label="CRM opportunity ID" value={opp.opportunity_id} />
        {asv && <Fact t={t} label="CRM ASV (Annual Sales Value)" value={asv} />}
        <Fact t={t} label="Order type" value={crmColumn(opp, 'order type')} />
        <Fact t={t} label="Product" value={crmColumn(opp, 'products', 'product')} />
        <Fact t={t} label="Key deal" value={keyDeal(opp)} />
        <Fact t={t} label="Created" value={crmColumn(opp, 'created date')} />
        <Fact t={t} label="Contract term" value={contractTerm(opp)} />
      </div>
      {opp.description && <div style={{ marginTop: 10 }}><DescriptionBox t={t} text={opp.description} /></div>}
      {(opp.feasibilities?.length ?? 0) > 0 && <FeasibilityList t={t} items={opp.feasibilities ?? []} />}
      {(lines.length > 0 || raw.length > 0) && (
        <>
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
            style={{ marginTop: 8, background: 'none', border: 'none', color: t.blue, fontSize: 12, cursor: 'pointer', padding: 0 }}>
            {open ? 'Hide' : 'Show'} the CRM line items and every column{open ? ' ▴' : ' ▾'}
          </button>
          {open && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: t.text, marginTop: 6 }}>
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
                <dl tabIndex={0} aria-label="Every CRM column (scrolls)" style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, max-content) 1fr', gap: '2px 12px', margin: 0, fontSize: 11.5, maxHeight: 220, overflowY: 'auto' }}>
                  {raw.map(([k, v]) => [
                    <dt key={k + 'k'} style={{ color: t.textFaint }}>{k}</dt>,
                    <dd key={k + 'v'} style={{ margin: 0, overflowWrap: 'anywhere' }}>{v}</dd>,
                  ])}
                </dl>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** A small expander for the fields most people never need. */
function Expand({ t, label, hint, startOpen = false, children }: { t: T; label: string; hint?: string; startOpen?: boolean; children: React.ReactNode }) {
  const [open, setOpen] = useState(startOpen)
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: t.blue, textAlign: 'left' }}>
        {open ? '▾' : '▸'} {label}{!open && hint ? <span style={{ color: t.textFaint }}> — {hint}</span> : null}
      </button>
      {open && <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>{children}</div>}
    </div>
  )
}

// A small-caps label wrapped around a field, so clicking the label focuses the field.
function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}

// A labelled text box. `ro` greys it out (read-only deal). `numeric` only changes the phone keyboard.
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

/** BR-17: a pre-opportunity that has reached the CRM is folded into its CRM
 *  opportunity — solutions, options, notes and override carry over, and
 *  only the CRM record counts from then on. */
function MergeBox({ t, opp, onMerged }: { t: T; opp: ForecastOpportunity; onMerged: (crmId: string) => void }) {
  const [target, setTarget] = useState<DealRow | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function merge() {
    if (!target) return
    setBusy(true); setError(null)
    try { const crm = await api.mergePreOpportunity(opp.id, target.id); onMerged(crm.id) }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.textMuted }}>
      <span>Reached the CRM? Merge into</span>
      <DealPicker extra={{ source: 'crm' }} placeholder="Find the CRM opportunity by name, customer or ID…" onPick={setTarget} />
      {target && <b style={{ color: t.text }}>{target.code} · {target.name}</b>}
      <button type="button" onClick={() => void merge()} disabled={!target || busy} style={{ ...iconBtn(t, target ? t.blue : undefined), opacity: target ? 1 : 0.5 }}>
        {busy ? 'Merging…' : 'Merge'}
      </button>
      {error && <span style={{ color: t.red }}>⚠ {error}</span>}
    </div>
  )
}

/** Change history (BR-15) for Forecasting and InfraDev. */
// The change log for this deal, read from the audit trail only when you open it. `stamp` is the
// deal's last-updated time. It is in the effect's deps so an open history re-reads after each edit.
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
