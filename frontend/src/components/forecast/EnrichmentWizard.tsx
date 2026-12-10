/**
 * EnrichmentWizard — turns an opportunity's CRM text into solutions
 * (spec ALG-09). Everything here is rule-based on the server; no AI service
 * is involved.
 *
 * The server reads the CRM line items (A-end, Z-end, bandwidth, product,
 * path) or, failing those, the opportunity's name, description, CRM columns
 * and notes, and proposes one solution per end-point pair with up to three
 * route options found by the normal route search. Each field shows how sure
 * the reading is (alias / exact / fuzzy / guessed / missing). Nothing is
 * saved until the architect ticks the proposals to keep and applies them.
 *
 * Correcting an end point that came from a piece of text offers "Remember
 * that '<text>' means this" — an alias rule, so the next opportunity with
 * the same wording reads correctly.
 */
// Where this sits: it opens inside the deal page when an architect wants to turn a CRM deal's text
// into real solutions. The server does all the reading (backend forecast/wizard.py) and the route
// search. This component only shows the proposals and lets a person correct them. Nothing is saved
// until "Add solutions" is pressed.
// There is a second copy of the same text reader in the browser (utils/solutionText.ts, used by the
// solution parser box). Both are rule-based, no AI, and both are tested against one shared fixture
// file, so they must be changed together.
// The idea to hold on to: a WizardProposal is what the server guessed, a Draft is what the person
// has turned it into. We keep both so we can tell what they changed (for the confidence badges, for
// dropping route options, and for the "teach" tick).
import { NumberInput } from '../NumberInput'
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { ForecastEndpoint, ForecastOpportunity, ForecastServiceType, WizardConfidence, WizardProposal } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { RoutingChips } from './RoutingChips'
import { SegmentChain } from './SegmentChain'
import { EndpointPicker } from './EndpointPicker'
import type { SolutionCard } from './SolutionCard'
import { SPECTRUM_FRACTIONS, commercialOf, errText, fmtGbps, plural, quarterOptions, routeSegmentIds } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Ctx = Parameters<typeof SolutionCard>[0]['ctx']

// The editable copy of one proposal. `keep` is the tick on the card. `options` has one boolean per
// route option the server found. `teachA` and `teachZ` mean "make an alias rule from the text that
// gave this end point".
interface Draft {
  keep: boolean
  name: string
  a_end: ForecastEndpoint | null
  z_end: ForecastEndpoint | null
  service_type: ForecastServiceType
  bandwidth_gbps: number | null
  spectrum_fraction: number | null
  quantity: number
  protected: boolean
  commercial: 'lease' | 'iru'
  rfs_quarter: string | null
  target_price: number | null
  options: boolean[]
  teachA: boolean
  teachZ: boolean
}

// How sure the server was about each reading, and the icon and word we show for it.
const CONF: Record<WizardConfidence, { icon: string; label: string }> = {
  alias: { icon: '★', label: 'taught' },
  exact: { icon: '✓', label: 'exact' },
  fuzzy: { icon: '≈', label: 'fuzzy' },
  guessed: { icon: '?', label: 'guessed' },
  missing: { icon: '✕', label: 'not found' },
}

// Are two end points the same place? Compared by level and id. A city has no id, so cities are
// compared by name (case ignored).
function sameEnd(a: ForecastEndpoint | null, b: ForecastEndpoint | null): boolean {
  if (!a || !b) return a === b
  return a.level === b.level && (a.node_id ?? null) === (b.node_id ?? null)
    && (a.target_site_id ?? null) === (b.target_site_id ?? null)
    && (a.level !== 'city' || ((a.city ?? '').toLowerCase() === (b.city ?? '').toLowerCase()))
}

// A proposal becomes a draft. It starts ticked only if BOTH end points were found, because a
// solution without two end points can't be verified (BR-20). All route options start ticked.
function draftOf(p: WizardProposal): Draft {
  return {
    keep: !!(p.a_end.endpoint && p.z_end.endpoint), name: p.name,
    a_end: p.a_end.endpoint, z_end: p.z_end.endpoint, service_type: p.service_type,
    bandwidth_gbps: p.bandwidth_gbps, spectrum_fraction: p.spectrum_fraction, quantity: p.quantity,
    protected: p.protected, commercial: commercialOf(p.commercial), rfs_quarter: p.rfs_quarter, target_price: p.target_price,
    options: p.options.map(() => true), teachA: false, teachZ: false,
  }
}

// The whole wizard. On open it asks the server for proposals (one per end-point pair it found, each
// with up to three route options from the normal route search). Then `drafts[i]` follows
// `proposals[i]`, same order, so the index is the link between them.
export function EnrichmentWizard({ opp, ctx, onApplied, onClose }: {
  opp: ForecastOpportunity
  ctx: Ctx
  onApplied: (o: ForecastOpportunity) => void
  onClose: () => void
}) {
  const t = useTheme()
  const [proposals, setProposals] = useState<WizardProposal[] | null>(null)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Load the proposals once for this deal. It runs the route search on the server, so it can take a
  // moment, hence the 'Reading...' line.
  useEffect(() => {
    api.wizardProposals(opp.id)
      .then(r => { setProposals(r.proposals); setDrafts(r.proposals.map(draftOf)) })
      .catch(e => setError(errText(e)))
  }, [opp.id])

  const setDraft = (i: number, patch: Partial<Draft>) => setDrafts(prev => prev.map((d, j) => (j === i ? { ...d, ...patch } : d)))

  // Send the ticked drafts to the server. What the server then does: saves them as verified (a
  // person confirmed them, BR-20), replaces any earlier automatic solutions on this deal, and puts
  // the deal in the forecast. Verified solutions that are already there are kept.
  async function apply() {
    if (!proposals) return
    setBusy(true); setError(null)
    try {
      const chosen = drafts.map((d, i) => ({ d, p: proposals[i] })).filter(x => x.d.keep)
      const body = chosen.map(({ d, p }) => {
        // Route options were searched for the ORIGINAL end points and protection. If the person
        // changed either end, or switched protection, those routes no longer match, so we send none
        // and they add options after applying.
        const endsKept = sameEnd(d.a_end, p.a_end.endpoint) && sameEnd(d.z_end, p.z_end.endpoint) && d.protected === p.protected
        return {
          name: d.name.trim() || p.name, a_end: d.a_end, z_end: d.z_end, service_type: d.service_type,
          bandwidth_gbps: d.service_type === 'lit' ? d.bandwidth_gbps : null,
          // Only the field that fits the service type is sent: lit has a bandwidth, spectrum has a
          // share of a fibre pair, dark fibre has neither. 0.25 is the share the picker shows when
          // nothing is chosen.
          spectrum_fraction: d.service_type === 'spectrum' ? (d.spectrum_fraction ?? 0.25) : null,
          quantity: d.quantity, protected: d.protected, commercial: d.commercial, rfs_quarter: d.rfs_quarter,
          // An IRU is paid once up front, a lease monthly (BR-64), so the price basis follows the
          // commercial choice.
          target_price: d.target_price, price_basis: d.commercial === 'iru' ? 'one_off' : 'monthly',
          // The routing read from the text (cables and places named) goes back unchanged. It is not
          // editable here.
          routing: p.routing,
          options: endsKept ? p.options.filter((_, k) => d.options[k]) : [],
        }
      })
      const updated = await api.wizardApply(opp.id, body)
      // After the apply worked, store an alias rule for each end point the person fixed AND ticked
      // "Remember". The rule maps the text the server matched (p.a_end.matched) to the end point
      // they chose, so the next deal with the same wording reads correctly. The rules are listed
      // under Settings, Alias rules. These calls run one after another after the solutions are
      // saved, so if one fails the solutions are already in.
      // Teach: corrected end points that came from a piece of text.
      for (const { d, p } of chosen) {
        const lessons: [boolean, string | null, ForecastEndpoint | null][] = [[d.teachA, p.a_end.matched, d.a_end], [d.teachZ, p.z_end.matched, d.z_end]]
        for (const [teach, text, endpoint] of lessons) {
          if (teach && text && endpoint) await api.createAliasRule({ pattern: text, kind: 'endpoint', endpoint })
        }
      }
      onApplied(updated)
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  const kept = drafts.filter(d => d.keep).length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 8, border: `1px solid ${t.blue}66`, background: t.blue + '0d' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>Enrichment Wizard</div>
          <div style={{ fontSize: 11.5, color: t.textMuted }}>
            Read from the CRM text by fixed rules. Check each proposal — tick the ones to keep, correct anything wrong, then apply.
          </div>
        </div>
        <button type="button" onClick={onClose} style={iconBtn(t)}>Close</button>
      </div>
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {!proposals && !error && <div style={{ fontSize: 12, color: t.textFaint }}>Reading the CRM text and searching routes…</div>}
      {proposals && proposals.length === 0 && (
        <div style={{ fontSize: 12, color: t.textMuted }}>
          No end points recognised in this opportunity's text. Add solutions by hand — and if the CRM uses a name we do not know, teach it under Settings → Alias rules.
        </div>
      )}
      {proposals?.map((p, i) => (
        <ProposalCard key={i} t={t} n={i + 1} p={p} d={drafts[i]} ctx={ctx} onChange={patch => setDraft(i, patch)} />
      ))}
      {proposals && proposals.length > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" onClick={() => void apply()} disabled={busy || kept === 0}
            style={{ ...iconBtn(t, kept ? t.green : undefined), opacity: kept ? 1 : 0.5 }}>
            {busy ? 'Applying…' : 'Add ' + plural(kept, 'solution')}
          </button>
          <span style={{ fontSize: 11, color: t.textFaint }}>Applying also includes the deal in the forecast.</span>
        </div>
      )}
    </div>
  )
}

// The little confidence badge (taught / exact / fuzzy / guessed / not found). Green is safe, orange
// is worth a look, red is missing.
function Conf({ t, c }: { t: T; c: WizardConfidence | undefined }) {
  if (!c) return null
  let color = t.orange
  if (c === 'exact' || c === 'alias') color = t.green
  else if (c === 'missing') color = t.red
  return (
    <span title={`Confidence: ${CONF[c].label}`} style={{ fontSize: 11, fontWeight: 700, color, whiteSpace: 'nowrap' }}>
      {CONF[c].icon} {CONF[c].label}
    </span>
  )
}

// One proposal. Top to bottom: tick and name, the text it was read from, the A and Z end pickers
// with how sure the reading was, the service fields, and the route options found. `aChanged` and
// `zChanged` hide the confidence badge once the person has changed that end, because the badge was
// about the server's guess, not their choice.
function ProposalCard({ t, n, p, d, ctx, onChange }: {
  t: T; n: number; p: WizardProposal; d: Draft; ctx: Ctx; onChange: (patch: Partial<Draft>) => void
}) {
  const aChanged = !sameEnd(d.a_end, p.a_end.endpoint)
  const zChanged = !sameEnd(d.z_end, p.z_end.endpoint)
  // True when the person changed anything the route options depend on. The options are then hidden
  // and not sent (see endsKept in apply).
  const optionsDropped = aChanged || zChanged || d.protected !== p.protected
  const label = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' } as const
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, opacity: d.keep ? 1 : 0.65 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: t.text }}>
        <input type="checkbox" checked={d.keep} onChange={e => onChange({ keep: e.target.checked })} />
        <span style={{ color: t.textFaint, fontWeight: 600 }}>{n}.</span>
        <input value={d.name} onChange={e => onChange({ name: e.target.value })} style={{ ...inputStyle(t), flex: 1, fontWeight: 700 }} />
      </label>
      <div style={{ fontSize: 11, color: t.textFaint, fontFamily: 'ui-monospace, monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {p.pairing} · “{p.source_text}”
      </div>
      {(p.routing_read?.length ?? 0) > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 11.5, color: t.textMuted }}>
          <span>Routing read from the text (used to find the circuit options):</span>
          <RoutingChips routing={p.routing} lookups={ctx} />
        </div>
      )}
      {(p.unresolved ?? []).map(u => <div key={u} style={{ fontSize: 11.5, color: t.orange }}>⚠ {u}</div>)}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
        {(['a', 'z'] as const).map(side => {
          const prop = side === 'a' ? p.a_end : p.z_end
          const changed = side === 'a' ? aChanged : zChanged
          return (
            <div key={side} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, color: t.textMuted }}>
                <Conf t={t} c={changed ? undefined : prop.confidence} />
                {prop.matched && <span>from “{prop.matched}”</span>}
              </div>
              <EndpointPicker label={side === 'a' ? 'A-end' : 'Z-end'} value={side === 'a' ? d.a_end : d.z_end}
                onChange={v => onChange(side === 'a' ? { a_end: v } : { z_end: v })}
                nodes={ctx.nodes} sites={ctx.sites} onSiteCreated={ctx.onSiteCreated} />
              {changed && prop.matched && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11.5, color: t.text }}>
                  <input type="checkbox" checked={side === 'a' ? d.teachA : d.teachZ}
                    onChange={e => onChange(side === 'a' ? { teachA: e.target.checked } : { teachZ: e.target.checked })} />
                  Remember that “{prop.matched}” means this
                </label>
              )}
            </div>
          )
        })}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
        <label style={label}><span>What is sold <Conf t={t} c={p.confidence.service_type} /></span>
          <select value={d.service_type} onChange={e => onChange({ service_type: e.target.value as ForecastServiceType })} style={inputStyle(t)}>
            <option value="lit">Lit</option><option value="fibre">Dark</option><option value="spectrum">Spectrum</option>
          </select>
        </label>
        {d.service_type === 'lit' && (
          <label style={label}><span>Bandwidth <Conf t={t} c={p.confidence.size} /></span>
            <NumberInput value={d.bandwidth_gbps} min={0.001} max={1000000} decimals={3} allowEmpty hint placeholder="Gbps" onChange={n => onChange({ bandwidth_gbps: n })} style={inputStyle(t)} />
          </label>
        )}
        {d.service_type === 'spectrum' && (
          <label style={label}><span>Share of FP <Conf t={t} c={p.confidence.size} /></span>
            <select value={String(d.spectrum_fraction ?? 0.25)} onChange={e => onChange({ spectrum_fraction: Number(e.target.value) })} style={inputStyle(t)}>
              {SPECTRUM_FRACTIONS.map(f => <option key={f.value} value={String(f.value)}>{f.label}</option>)}
            </select>
          </label>
        )}
        <label style={label}><span>Quantity <Conf t={t} c={p.confidence.quantity} /></span>
          <NumberInput value={d.quantity} min={1} max={9999} integer hint onChange={n => onChange({ quantity: n ?? 1 })} style={inputStyle(t)} />
        </label>
        <label style={label}><span>Commercial <Conf t={t} c={p.confidence.commercial} /></span>
          <select value={d.commercial} onChange={e => onChange({ commercial: e.target.value as Draft['commercial'] })} style={inputStyle(t)}>
            <option value="lease">Lease</option><option value="iru">IRU</option>
          </select>
        </label>
        <label style={label}><span>RFS <Conf t={t} c={p.confidence.rfs_quarter} /></span>
          <select value={d.rfs_quarter ?? ''} onChange={e => onChange({ rfs_quarter: e.target.value || null })} style={inputStyle(t)}>
            <option value="">Not set</option>
            {[...new Set([d.rfs_quarter, ...quarterOptions()].filter(Boolean) as string[])].map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </label>
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.text }}>
        <input type="checkbox" checked={d.protected} onChange={e => onChange({ protected: e.target.checked })} />
        Protected <Conf t={t} c={p.confidence.protected} />
        {p.term && <span style={{ color: t.textFaint, marginLeft: 8 }}>term read: {p.term}</span>}
      </label>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Circuit options found</div>
        {optionsDropped && p.options.length > 0 && (
          <div style={{ fontSize: 11.5, color: t.orange }}>End points or protection changed — these options no longer apply. Add options after applying.</div>
        )}
        {!optionsDropped && p.options.length === 0 && (
          <div style={{ fontSize: 11.5, color: t.textFaint }}>No route found yet — the solution counts at city-pair level until options are added.</div>
        )}
        {!optionsDropped && p.options.map((o, k) => (
          <label key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: t.text, padding: '5px 8px', borderRadius: 6, background: t.bgDeep }}>
            <input type="checkbox" checked={d.options[k]} onChange={e => onChange({ options: d.options.map((v, j) => (j === k ? e.target.checked : v)) })} />
            <div style={{ flex: 1, minWidth: 0 }}>
              {/* The route as a solution card shows it: its segments in order, in the code face (hover a code for the full name). */}
              <div title={o.label}><SegmentChain t={t} ids={routeSegmentIds(o.route_snapshot)} names={ctx.segmentNames} /></div>
              {o.protect_route_snapshot && <SegmentChain t={t} ids={routeSegmentIds(o.protect_route_snapshot)} names={ctx.segmentNames} protect />}
            </div>
            <span style={{ color: t.textFaint, fontSize: 11, whiteSpace: 'nowrap' }}>{o.length_km.toLocaleString()} km</span>
          </label>
        ))}
        {p.systems_hint.length > 0 && <div style={{ fontSize: 11, color: t.textFaint }}>Systems mentioned: {p.systems_hint.join(', ')}</div>}
        {d.service_type === 'lit' && d.bandwidth_gbps && <div style={{ fontSize: 11, color: t.textFaint }}>{d.quantity} × {fmtGbps(d.bandwidth_gbps)}</div>}
      </div>
    </div>
  )
}
