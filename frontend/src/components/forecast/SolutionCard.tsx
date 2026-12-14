// One solution inside a deal, drawn as a card, plus the form to create or edit it. A solution is the thing
// we sell ("Singapore-Tokyo protected 100G"). Its circuit options are the real cable routes that could carry
// it. Used by OpportunityEditor (the deal screen, the Queue tab and the Deals tab all open that).
// The pieces: SolutionCard (the card), OptionRow (one route option), SolutionForm (the editor, also used when
// a new solution is added) and a few small helpers. Routes are found by OptionFinder, which this file opens.
// The idea to hold: a solution is demand, an option is a route, and the customer takes ONE option. So the
// options share the solution's demand between them (they add up to 100%). The maths is on the server (ALG-01
// and ALG-03 in algorithms.md). The card only shows the numbers it is given, in `opp.summary`.
/**
 * SolutionCard — one solution of an opportunity (the end product, e.g.
 * "Singapore–Tokyo Protected 100G") with its circuit options.
 *
 * Options are alternatives the customer will choose ONE of, so their shares
 * split 100% between them: evenly by default, or overridden where an option
 * is clearly more attractive (spec ALG-03, never more than 100% in total).
 * Each option shows its weighted demand:
 *   bandwidth × quantity × P(opportunity) × P(solution) × share   (ALG-01)
 * A protected solution's options carry a primary and a protect path.
 */
import { useState } from 'react'
import type {
  CableNode, CableSegment, CableSystem, ForecastOpportunity, ForecastOptionInput, ForecastSolution, ForecastSolutionInput,
  ProjectCircuit, Route, TargetSite,
} from '../../types'
import { useTheme } from '../../theme'
import { SegmentChain } from './SegmentChain'
import { RoutingChips, hasRouting } from './RoutingChips'
import { LineSample, patternFor, solutionColor, SolutionSwatch } from './SolutionStyle'
import type { CircuitPattern } from './SolutionStyle'
import { ConfirmDialog } from '../ConfirmDialog'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { ProbabilitySlider } from './ProbabilitySlider'
import { SaveStatus, useAutosave } from './useAutosave'
import { NumberInput } from '../NumberInput'
import { EndpointPicker } from './EndpointPicker'
import { OptionFinder } from './OptionFinder'
import { OptionBadges } from './OptionBadges'
import type { FullSelectTarget } from './OptionFinder'
import {
  COMMERCIAL_HINT, COMMERCIAL_LABEL, ENRICHMENT, SPECTRUM_FRACTIONS, enrichmentColor, endpointLabel, errText, fmtDemand, fmtGbps, fmtMoney, pct, quarterOptions, routeSystems,
  routeSegmentIds, routeUsesAssumedLoop, routeUsesTargetCable, solutionSize, spectrumLabel, weightedWorking,
  parsePercent,
} from './forecastUi'

type T = ReturnType<typeof useTheme>

// The sizes offered in the "Bandwidth per circuit" list, in Gbps. If a solution already has some other
// size (the parser can read odd ones), the form adds it to the list so it can still be shown.
const BANDWIDTHS = [1, 10, 100, 400, 800, 1000]

// The starting point for a new solution: one 100G lit lease, direct sale, probability 100%.
// Used by the "add a solution" form. `probability: 1` means this solution does not reduce the deal's own probability.
export function blankSolution(): ForecastSolutionInput {
  return {
    name: '', a_end: null, z_end: null, service_type: 'lit', bandwidth_gbps: 100, spectrum_fraction: null, quantity: 1,
    protected: false, commercial: 'lease', rfs_quarter: null, probability: 1, channel: 'direct', channel_partner: null,
    channel_share: 1, target_price: null, win_price: null, price_basis: 'monthly',
  }
}

// The lookups every part of a solution needs: the nodes, segments, systems and Target Sites to turn ids into
// names and to pick end points, and the currency for prices. The deal screen builds it once and passes it down.
// `canNda` is true only for InfraDev NDA users, and lets the Option Finder offer InfraDev NDA cables.
interface Ctx {
  nodes: CableNode[]
  /** The network's segments, so the deal's map can draw a circuit along its cables. */
  segments?: CableSegment[]
  /** Segment id → its full name, for the tooltip on a segment code. */
  segmentNames?: Record<string, string>
  connected: Set<string>
  /** The viewer holds InfraDev NDA: the Option Finder may include InfraDev NDA cables. */
  canNda?: boolean
  sites: TargetSite[]
  nodesById: Record<string, CableNode>
  sitesById: Record<string, TargetSite>
  systemsById: Record<string, CableSystem>
  /** Ownership types that count as on-net (from the Config), for the ownership badge on a route. */
  onNetSet?: Set<string>
  onSiteCreated: (s: TargetSite) => void
  currency: string
}

export type SolutionFormCtx = Ctx

// The card for one solution. Top block: name, enrichment level, the two ends, the facts line, the weighted
// demand and the buttons. Then the edit form (when open) and the list of circuit options, with the Option Finder under them.
//   editable   the viewer may change this deal. Without it every button is hidden.
//   onVerify   confirms the solution as correct. The server may refuse (BR-20), so we show its reason on the card.
//   openFinder opens the Option Finder straight away, for a solution that was just made from text.
// Weighted demand here is the RouteWise figure (the whole circuit counted once, which is what we sell).
// The same demand counted on every segment (SegmentWise) is in Analytics.
export function SolutionCard({ opp, solution, index = 0, openFinder = false, ctx, editable, onSave, onDelete, onAddOption, onUpdateOption, onDeleteOption, onVerify, onViewRoute, onFullSelect }: {
  opp: ForecastOpportunity
  solution: ForecastSolution
  /** Its position among the deal's solutions — picks its colour (as on the deal's map). */
  index?: number
  /** Open circuit generation as soon as the card appears (a solution just created from the parser). */
  openFinder?: boolean
  ctx: Ctx
  editable: boolean
  onSave: (body: ForecastSolutionInput) => Promise<void>
  onDelete: () => Promise<void>
  onAddOption: (body: ForecastOptionInput) => Promise<void>
  onUpdateOption: (cid: string, body: ForecastOptionInput) => Promise<void>
  onDeleteOption: (cid: string) => Promise<void>
  onVerify: () => Promise<void>
  /** Open this circuit in RouteBuilder (RouteForecaster hands routes over rather than drawing them). */
  onViewRoute?: (route: Route, label: string) => void
  /** RouteForecaster: pick this solution's routes in RouteBuilder ("Full select"). */
  onFullSelect?: (solution: ForecastSolution, target: FullSelectTarget) => void
}) {
  const t = useTheme()
  const [editing, setEditing] = useState(false)
  const [finding, setFinding] = useState(openFinder)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [verifyError, setVerifyError] = useState<string | null>(null)
  // The server's default for a solution is `verified` (models.py), so we do the same when the field is missing.
  const level = ENRICHMENT[solution.enrichment ?? 'verified']
  const levelColor = enrichmentColor(t, solution.enrichment ?? 'verified')
  // The server's own numbers for this solution and for each option (weighted demand and share). We do not
  // recompute them here, so the card cannot disagree with the Deals list or Analytics.
  const sum = opp.summary.solutions[solution.solution_id]
  const options = opp.circuits.filter(c => c.solution_id === solution.solution_id)

  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
      <div style={{ padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'flex-start', flexWrap: 'wrap', borderBottom: `1px solid ${t.border}` }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <SolutionSwatch color={solutionColor(t, index)} />
            <span style={{ fontSize: 13, fontWeight: 700, color: t.text }}>{solution.name}</span>
            <span title={level.hint} style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.04em', color: levelColor, border: `1px solid ${levelColor}77`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>
              {level.icon} {level.label}{level.counts ? '' : ' · not counted'}
            </span>
          </div>
          <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>
            {endpointLabel(solution.a_end, ctx.nodesById, ctx.sitesById)} → {endpointLabel(solution.z_end, ctx.nodesById, ctx.sitesById)}
          </div>
          <SolutionFacts t={t} s={solution} currency={ctx.currency} />
          {hasRouting(solution.routing, ctx) && <div style={{ marginTop: 4 }}><RoutingChips routing={solution.routing} lookups={ctx} /></div>}
          {solution.enrichment !== 'verified' && solution.auto_source && (
            <div style={{ fontSize: 11, color: t.textFaint, marginTop: 3, overflowWrap: 'anywhere' }}>Read from: “{solution.auto_source}”</div>
          )}
          {solution.enrichment === 'verified' && solution.verified_by && (
            <div style={{ fontSize: 11, color: t.textFaint, marginTop: 2 }}>Verified by {solution.verified_by}{solution.verified_at ? ` · ${solution.verified_at.slice(0, 10)}` : ''}</div>
          )}
          {verifyError && <div style={{ fontSize: 11, color: t.red, marginTop: 3 }}>⚠ {verifyError}</div>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{fmtDemand(sum?.weighted_gbps ?? 0, sum?.weighted_fp ?? 0)}</div>
          <div title="The end-to-end circuit, counted once — what we sell. The capacity on every segment it uses (SegmentWise) is in Analytics." style={{ fontSize: 11, color: t.textFaint }}>weighted demand · RouteWise</div>
          <div title="size × quantity × probability" style={{ fontSize: 11, color: t.textFaint }}>= {weightedWorking(solution, opp.summary.probability)}</div>
        </div>
        {editable && !editing && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {solution.enrichment !== 'verified' && (
              <button type="button" title="Confirm this reading is right — it then counts as verified"
                onClick={() => { setVerifyError(null); onVerify().catch(e => setVerifyError(errText(e))) }} style={iconBtn(t, t.green)}>✓ Verify</button>
            )}
            <button type="button" onClick={() => setEditing(true)} style={iconBtn(t, t.blue)}>Edit</button>
            <button type="button" onClick={() => setConfirmDelete(true)} style={iconBtn(t, t.red)}>Delete</button>
          </div>
        )}
      </div>
      {confirmDelete && (
        <ConfirmDialog title="Delete this solution?" body={`"${solution.name}" and its circuit options will be removed from the forecast.`}
          confirmLabel="Delete" danger onCancel={() => setConfirmDelete(false)}
          onConfirm={() => { setConfirmDelete(false); void onDelete() }} />
      )}
      {editing && (
        <div style={{ padding: 12, borderBottom: `1px solid ${t.border}` }}>
          <SolutionForm ctx={ctx} initial={solution} autosave onCancel={() => setEditing(false)} onSave={onSave} />
        </div>
      )}
      <div style={{ padding: '8px 12px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          Circuit options {options.length > 1 && <span style={{ textTransform: 'none', fontWeight: 500 }}>· the customer picks one</span>}
        </div>
        {options.length === 0 && !finding && (
          <div style={{ fontSize: 12, color: t.textFaint }}>No options yet — this solution counts at city-pair level until one is added.</div>
        )}
        {options.map((c, j) => (
          <OptionRow key={c.circuit_id} t={t} c={c} solution={solution} color={solutionColor(t, index)} pattern={patternFor(j)} ctx={ctx} editable={editable} onViewRoute={onViewRoute}
            share={sum?.options?.[c.circuit_id]?.share ?? 0}
            weighted={fmtDemand(sum?.options?.[c.circuit_id]?.weighted_gbps ?? 0, sum?.options?.[c.circuit_id]?.weighted_fp ?? 0)}
            onUpdate={body => onUpdateOption(c.circuit_id, body)} onDelete={() => onDeleteOption(c.circuit_id)} />
        ))}
        {editable && !finding && (
          <button type="button" onClick={() => setFinding(true)} style={{ ...iconBtn(t, t.blue), alignSelf: 'flex-start' }}>+ Add circuit option</button>
        )}
        {finding && (
          <OptionFinder solution={solution} nodes={ctx.nodes} segments={ctx.segments} canNda={ctx.canNda} connected={ctx.connected} sites={ctx.sites} systemsById={ctx.systemsById} onNetSet={ctx.onNetSet} segmentNames={ctx.segmentNames}
            onCancel={() => setFinding(false)} onAdd={onAddOption}
            onFullSelect={onFullSelect ? target => onFullSelect(solution, target) : undefined} />
        )}
      </div>
    </div>
  )
}

// Only an indirect sale (through a partner) gets a note. channel_share is the part of the circuit that is ours.
function channelFact(s: ForecastSolution): string | null {
  if (s.channel !== 'indirect') return null
  const via = s.channel_partner ? ' via ' + s.channel_partner : ''
  return 'indirect' + via + ' · channel ' + pct(s.channel_share)
}

/** The price basis follows the commercial construct: an IRU is paid once, up front; a lease monthly. */
const basisOf = (c: ForecastSolutionInput['commercial']): ForecastSolutionInput['price_basis'] => (c === 'iru' ? 'one_off' : 'monthly')

// The grey one-line summary: size, protected or not, lease or IRU, RFS (ready for service) quarter, the
// solution's own probability, target and win prices, and channel. Empty ones are dropped by filter(Boolean).
// An IRU is paid once, so its price is shown "one-off". A lease is shown "/mo".
function SolutionFacts({ t, s, currency }: { t: T; s: ForecastSolution; currency: string }) {
  const per = s.commercial === 'iru' ? ' one-off' : '/mo'
  const facts = [
    solutionSize(s),
    s.protected ? 'protected' : 'unprotected',
    COMMERCIAL_LABEL[s.commercial],
    s.rfs_quarter ? `RFS ${s.rfs_quarter}` : 'RFS not set',
    `solution ${pct(s.probability)}`,
    s.target_price != null ? `target ${fmtMoney(s.target_price, currency)}${per}` : null,
    s.win_price != null ? `won at ${fmtMoney(s.win_price, currency)}${per}` : null,
    channelFact(s),
  ].filter(Boolean)
  return <div style={{ fontSize: 11, color: t.textFaint, marginTop: 3 }}>{facts.join(' · ')}</div>
}

// One circuit option: its route as a chain of segment codes (with the protect path under it when the solution
// is protected), the length, any warnings, the share and the weighted demand.
// `share` and `weighted` come from the server (the card passes them in). The share box is the only thing
// you can edit here: typing a number overrides the even split for that option. "reset" goes back to even.
// The server refuses overridden shares that total more than 100% (ALG-03), and we show its message under the route.
// The box is read with parsePercent (so "50%" works). Text that is not a number is saved as 0%.
function OptionRow({ t, c, solution, color, pattern, ctx, editable, share, weighted, onUpdate, onDelete, onViewRoute }: {
  t: T; c: ProjectCircuit; solution: ForecastSolution; color: string; pattern: CircuitPattern; ctx: Ctx; editable: boolean
  onViewRoute?: (route: Route, label: string) => void
  share: number; weighted: string
  onUpdate: (body: ForecastOptionInput) => Promise<void>; onDelete: () => Promise<void>
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The route is stored as a snapshot on the option, so the deal does not change if the network is edited later.
  // `protect` is the second path, only there for a protected solution.
  const route = c.route_snapshot as Route
  const protect = (c.protect_route_snapshot ?? null) as Route | null

  // Saves a new share. The whole option is sent back with only the share changed, because the update replaces the
  // option. `null` means "back to even", and the server then works the split out again (share_overridden false).
  async function setShare(value: number | null) {
    setError(null)
    try {
      await onUpdate({ label: c.label, search_label: c.search_label, route_snapshot: route, protect_route_snapshot: protect,
        share: value, share_overridden: value !== null })
      setDraft(null)
    } catch (e) { setError(errText(e)) }
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 9px', borderRadius: 6, background: t.bgDeep, flexWrap: 'wrap' }}>
      <LineSample color={color} pattern={pattern} />
      <div style={{ flex: 1, minWidth: 180, fontSize: 12 }}>
        <div title={c.label || routeSystems(route, ctx.systemsById)}><SegmentChain t={t} ids={routeSegmentIds(route)} names={ctx.segmentNames} /></div>
        {protect && <SegmentChain t={t} ids={routeSegmentIds(protect)} names={ctx.segmentNames} protect />}
        <div style={{ color: t.textFaint, fontSize: 11 }}>
          {Math.round(route.total_length_km).toLocaleString()} km{solution.protected && protect ? ' · with protect path' : ''}
          {(routeUsesTargetCable(route) || routeUsesTargetCable(protect)) && <span style={{ color: t.orange }}> · uses a Prospective Cable</span>}
          {(routeUsesAssumedLoop(route) || routeUsesAssumedLoop(protect)) && <span style={{ color: t.yellow }} title="A leased cable's landing is not ours: a local loop to our site in that city is assumed, not owned"> · assumes a local loop</span>}
          <span style={{ marginLeft: 8 }}><OptionBadges route={route} systemsById={ctx.systemsById} onNetSet={ctx.onNetSet} /></span>
        </div>
        {error && <div style={{ color: t.red, fontSize: 11 }}>⚠ {error}</div>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {editable ? (
          <input aria-label="Option share %" value={draft ?? String(Math.round(share * 100))} inputMode="numeric"
            onChange={e => setDraft(e.target.value)}
            onBlur={() => { if (draft !== null && draft !== String(Math.round(share * 100))) void setShare(parsePercent(draft) ?? 0) }}
            style={{ ...inputStyle(t), width: 52, flex: '0 0 auto', textAlign: 'right' }} />
        ) : <span style={{ fontSize: 12, color: t.text }}>{Math.round(share * 100)}</span>}
        <span style={{ fontSize: 11, color: t.textFaint }}>%{c.share_overridden ? '' : ' (even)'}</span>
        {editable && c.share_overridden && (
          <button type="button" onClick={() => void setShare(null)} style={{ background: 'none', border: 'none', color: t.blue, fontSize: 11, cursor: 'pointer' }}>reset</button>
        )}
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, color: t.text, fontVariantNumeric: 'tabular-nums', minWidth: 54, textAlign: 'right' }}>{weighted}</div>
      {onViewRoute && (
        <button type="button" onClick={() => onViewRoute(route, c.label || c.search_label || solution.name)} title="Open this circuit in RouteBuilder" style={{ ...iconBtn(t, t.blue), padding: '3px 8px', fontSize: 11 }}>View in RouteBuilder ↗</button>
      )}
      {editable && <button type="button" aria-label="Remove option" onClick={() => void onDelete()} style={{ ...iconBtn(t), padding: '3px 8px' }}>✕</button>}
    </div>
  )
}

// The form for a solution's definition. It has two modes.
//   autosave = true   editing an existing solution: every change is saved a moment later, no Save button
//                     (see useAutosave). "Done" just flushes any pending save and closes.
//   autosave = false  adding a new solution: nothing is saved until you press the button.
// Prices, probability and the like all go into one object `d`, and every control writes back into it.
/** Create or edit a solution's definition. */
export function SolutionForm({ ctx, initial, onSave, onCancel, autosave = false, saveLabel = 'Save solution' }: {
  ctx: Ctx
  saveLabel?: string
  initial: ForecastSolutionInput
  onSave: (body: ForecastSolutionInput) => Promise<void>
  onCancel: () => void
  /** Editing an existing solution: every change is stored a moment after you make it (no Save button). */
  autosave?: boolean
}) {
  const t = useTheme()
  // `d` is a working copy. We start from `initial` and never touch the saved solution until a save goes through.
  const [d, setD] = useState<ForecastSolutionInput>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const quarters = quarterOptions()

  // Used only when autosave is off. Two things are filled in on the way out: the price basis (it always
  // follows lease or IRU, so it is not asked for) and a name made from the ends if the name was left empty.
  async function save() {
    setSaving(true); setError(null)
    try { await onSave({ ...d, price_basis: basisOf(d.commercial), name: d.name.trim() || autoName(d, ctx) }) }
    catch (e) { setError(errText(e)) }
    finally { setSaving(false) }
  }
  // `canSave` is the autosave switch. When it is false the hook never fires, so a new solution is not saved by accident.
  // Editing an existing solution saves itself (constant saving); adding a new one still waits for "Add".
  const auto = useAutosave({ value: d, canSave: autosave, save: v => onSave({ ...v, price_basis: basisOf(v.commercial), name: v.name.trim() || autoName(v, ctx) }) })
  async function done() {
    if (autosave) await auto.saveNow()
    onCancel()
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
        <EndpointPicker label="A-end" value={d.a_end} onChange={a_end => setD({ ...d, a_end })} nodes={ctx.nodes} sites={ctx.sites} onSiteCreated={ctx.onSiteCreated} />
        <EndpointPicker label="Z-end" value={d.z_end} onChange={z_end => setD({ ...d, z_end })} nodes={ctx.nodes} sites={ctx.sites} onSiteCreated={ctx.onSiteCreated} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, alignItems: 'start' }}>
        <Labelled t={t} label="Name"><input value={d.name} placeholder={autoName(d, ctx)} onChange={e => setD({ ...d, name: e.target.value })} style={inputStyle(t)} /></Labelled>
        <Labelled t={t} label="What is sold">
          <select value={d.service_type} onChange={e => setD(withServiceType(d, e.target.value as ForecastSolutionInput['service_type']))} style={inputStyle(t)}>
            <option value="lit">Lit</option><option value="fibre">Dark</option><option value="spectrum">Spectrum</option>
          </select>
        </Labelled>
        {d.service_type === 'lit' && (
          <Labelled t={t} label="Bandwidth per circuit">
            <select value={d.bandwidth_gbps ?? ''} onChange={e => setD({ ...d, bandwidth_gbps: e.target.value ? Number(e.target.value) : null })} style={inputStyle(t)}>
              {[...new Set([...BANDWIDTHS, ...(d.bandwidth_gbps ? [d.bandwidth_gbps] : [])])].sort((a, b) => a - b)
                .map(b => <option key={b} value={b}>{fmtGbps(b)}</option>)}
            </select>
          </Labelled>
        )}
        {d.service_type === 'spectrum' && (
          <Labelled t={t} label="Share of a fibre pair">
            <select value={String(d.spectrum_fraction ?? 0.25)} onChange={e => setD({ ...d, spectrum_fraction: Number(e.target.value) })} style={inputStyle(t)}>
              {SPECTRUM_FRACTIONS.map(f => <option key={f.value} value={String(f.value)}>{f.label}</option>)}
            </select>
          </Labelled>
        )}
        <Labelled t={t} label={QTY_LABEL[d.service_type]}><NumberInput value={d.quantity} min={1} max={9999} integer hint onChange={n => setD({ ...d, quantity: n ?? 1 })} style={inputStyle(t)} /></Labelled>
        <Labelled t={t} label="Target RFS">
          <select value={d.rfs_quarter ?? ''} onChange={e => setD({ ...d, rfs_quarter: e.target.value || null })} style={inputStyle(t)}>
            <option value="">Not set</option>
            {quarters.map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Commercial">
          <select value={d.commercial} onChange={e => setD({ ...d, commercial: e.target.value as ForecastSolutionInput['commercial'] })} style={inputStyle(t)}>
            <option value="lease">Lease</option><option value="iru">IRU</option>
          </select>
          <span style={{ fontSize: 11, color: t.textFaint }}>{COMMERCIAL_HINT[d.commercial]}</span>
        </Labelled>
        <Labelled t={t} label="Solution probability">
          <ProbabilitySlider value={d.probability} label="Solution probability" chips={false} onChange={v => setD({ ...d, probability: v ?? 1 })} />
        </Labelled>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
        <Labelled t={t} label={`Customer target price (${ctx.currency})`}>
          <NumberInput value={d.target_price} min={0} decimals={2} allowEmpty hint placeholder="per circuit" onChange={n => setD({ ...d, target_price: n })} style={inputStyle(t)} />
        </Labelled>
        <Labelled t={t} label={`Win price (${ctx.currency})`}>
          <NumberInput value={d.win_price} min={0} decimals={2} allowEmpty hint placeholder="once agreed" onChange={n => setD({ ...d, win_price: n })} style={inputStyle(t)} />
        </Labelled>
        <Labelled t={t} label="Price is">
          <span style={{ fontSize: 12.5, color: t.text, padding: '6px 0' }}>{d.commercial === 'iru' ? 'One-off, paid up front (IRU)' : 'Monthly (lease)'}</span>
        </Labelled>
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.text }}>
        <input type="checkbox" checked={d.protected} onChange={e => setD({ ...d, protected: e.target.checked })} />
        Protected — each option has a primary and a protect path
      </label>
      {hasRouting(d.routing, ctx) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Routing constraints</span>
          <RoutingChips routing={d.routing} lookups={ctx} onChange={routing => setD({ ...d, routing })} />
          <span style={{ fontSize: 11, color: t.textFaint }}>Applied when circuit options are generated. Remove one to relax it; the Solution parser reads new ones from words.</span>
        </div>
      )}
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {autosave ? (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" onClick={() => void done()} style={iconBtn(t, t.green)}>Done</button>
          <SaveStatus auto={auto} />
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={() => void save()} disabled={saving} style={iconBtn(t, t.green)}>{saving ? 'Saving…' : saveLabel}</button>
          <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
        </div>
      )}
    </div>
  )
}

// What the "quantity" box counts, by what is sold.
const QTY_LABEL: Record<ForecastSolutionInput['service_type'], string> = {
  lit: 'Circuits', fibre: 'Fibre pairs', spectrum: 'Spectrum slices',
}

// A lit solution needs a bandwidth, a spectrum one a fraction, a dark fibre one neither. When the type
// changes we clear the field that no longer applies, so the server never sees a half-filled mix.
// Lit falls back to 100G and spectrum to a quarter when there was nothing.
/** Switching what is sold keeps only the size field that applies. */
function withServiceType(d: ForecastSolutionInput, service_type: ForecastSolutionInput['service_type']): ForecastSolutionInput {
  if (service_type === 'lit') return { ...d, service_type, bandwidth_gbps: d.bandwidth_gbps ?? 100, spectrum_fraction: null }
  if (service_type === 'spectrum') return { ...d, service_type, bandwidth_gbps: null, spectrum_fraction: d.spectrum_fraction ?? 0.25 }
  return { ...d, service_type, bandwidth_gbps: null, spectrum_fraction: null }
}

// The name we give a solution when none is typed: "Singapore-Tokyo Protected 100G".
// A PoP end shows its city, otherwise the end's own city is used (BR-62: names use the place, not the station).
function autoName(d: ForecastSolutionInput, ctx: Ctx): string {
  const end = (ep: ForecastSolutionInput['a_end']) => {
    if (!ep) return '?'
    if (ep.level === 'pop') return ctx.nodesById[ep.node_id ?? '']?.city ?? ep.node_id ?? '?'
    return ep.city ?? '?'
  }
  let bw = d.bandwidth_gbps ? ' ' + fmtGbps(d.bandwidth_gbps).replace(' ', '') : ''
  if (d.service_type === 'fibre') bw = ' Dark Fibre'
  if (d.service_type === 'spectrum') bw = ` ${spectrumLabel(d.spectrum_fraction)} Spectrum`
  return `${end(d.a_end)}–${end(d.z_end)}${d.protected ? ' Protected' : ''}${bw}`
}

function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}
