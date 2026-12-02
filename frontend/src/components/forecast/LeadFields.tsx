/**
 * Lead classification for a manual (non-CRM) entry — spec §27.
 *
 *   LeadClassFields      driver (family → type), evidence + source + heard-on,
 *                        decision / need-by dates with their basis
 *   ProbabilityGuidance  the typical range for the class and, once there is
 *                        enough history, what actually happened. Guidance only:
 *                        the probability is always typed by a person.
 *   LeadBadges           type / evidence / watchlist chips for lists and headers
 *   CloseOutBox          retire or mark lost, with a reason; reopen later
 *   RelatedIntel         market intel that touches this deal's customer, places or systems
 */
import { useState } from 'react'
import { api } from '../../api/client'
import type {
  DateBasis, ForecastOpportunity, ForecastOpportunityInput, LeadCatalogue, LeadEvidence, MarketIntel,
} from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle } from '../fullViewChrome'
import { EVIDENCE_SHORT, leadLabel, statsFor, typeOf } from './leadCatalogue'
import { errText } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

export interface LeadDraft {
  lead_type: string
  evidence: '' | LeadEvidence
  evidence_source: string
  heard_on: string
  date_basis: '' | DateBasis
  decision_date: string
  need_by_date: string
  competitors: string
}

export const BLANK_LEAD: LeadDraft = {
  lead_type: '', evidence: '', evidence_source: '', heard_on: '', date_basis: '', decision_date: '', need_by_date: '', competitors: '',
}

export function leadDraftOf(o: ForecastOpportunity): LeadDraft {
  return {
    lead_type: o.lead_type ?? '', evidence: o.evidence ?? '', evidence_source: o.evidence_source ?? '', heard_on: o.heard_on ?? '',
    date_basis: o.date_basis ?? '', decision_date: o.decision_date ?? '', need_by_date: o.need_by_date ?? '',
    competitors: (o.competitors ?? []).join(', '),
  }
}

export function leadInput(d: LeadDraft): Partial<ForecastOpportunityInput> {
  return {
    lead_type: d.lead_type || null, evidence: d.evidence || null, evidence_source: d.evidence_source.trim() || null,
    heard_on: d.heard_on || null, date_basis: d.date_basis || null, decision_date: d.decision_date || null,
    need_by_date: d.need_by_date || null,
    competitors: d.competitors.split(',').map(s => s.trim()).filter(Boolean),
  }
}

/** Would this class start on the watchlist (kept out of the firm forecast)? */
export function startsOnWatchlist(cat: LeadCatalogue | null, d: Pick<LeadDraft, 'lead_type' | 'evidence'>): boolean {
  return d.evidence === 'rumour' || !!typeOf(cat, d.lead_type)?.watchlist
}

const REQ_LABEL: Record<string, string> = {
  customer: 'a customer', decision_date: 'a decision date', evidence_source: 'where you heard it (source)',
  competitors: 'the competitor(s)',
}

/** What the chosen class still needs before it can be saved. `have` says what the form already holds.
 *  (A route or Target Site is advice, not a gate — see `wantsRoute`.) */
export function missingFor(cat: LeadCatalogue | null, d: LeadDraft, have: { customer: boolean }): string[] {
  const ty = typeOf(cat, d.lead_type)
  if (!ty) return []
  return ty.requires.filter(k => (
    (k === 'customer' && !have.customer) || (k === 'decision_date' && !d.decision_date) ||
    (k === 'evidence_source' && !d.evidence_source.trim()) || (k === 'competitors' && !d.competitors.trim())
  )).map(k => REQ_LABEL[k] ?? k)
}

/** This kind of signal is about a place: it only counts in demand once a route or Target Site is added. */
export function wantsRoute(cat: LeadCatalogue | null, d: LeadDraft, have: { route: boolean }): boolean {
  return !have.route && !!typeOf(cat, d.lead_type)?.requires.includes('route_or_site')
}

function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}

export function LeadClassFields({ t, cat, d, set, ro, have }: {
  t: T; cat: LeadCatalogue | null; d: LeadDraft; set: <K extends keyof LeadDraft>(k: K) => (v: LeadDraft[K]) => void
  ro: boolean; have: { customer: boolean; route: boolean }
}) {
  const ty = typeOf(cat, d.lead_type)
  const ev = cat?.evidence.find(e => e.code === d.evidence)
  const basis = cat?.date_basis.find(b => b.code === d.date_basis)
  const missing = missingFor(cat, d, have)
  const watch = startsOnWatchlist(cat, d)
  const sel = (extra?: React.CSSProperties) => ({ ...inputStyle(t), textTransform: 'none' as const, fontWeight: 400, ...extra })
  const hint = { fontSize: 11.5, color: t.textMuted, lineHeight: 1.4 } as const
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
        <Labelled t={t} label="What is driving it">
          <select disabled={ro} value={d.lead_type} onChange={e => set('lead_type')(e.target.value)} style={sel()}>
            <option value="">Not classified</option>
            {cat?.families.map(f => (
              <optgroup key={f.code} label={f.label}>
                {f.types.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}
              </optgroup>
            ))}
          </select>
        </Labelled>
        <Labelled t={t} label="How sure are we it is real">
          <select disabled={ro} value={d.evidence} onChange={e => set('evidence')(e.target.value as LeadDraft['evidence'])} style={sel()}>
            <option value="">Not stated</option>
            {cat?.evidence.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Source (who or what)">
          <input disabled={ro} value={d.evidence_source} onChange={e => set('evidence_source')(e.target.value)} placeholder="e.g. CIO at the QBR, partner X" style={sel()} />
        </Labelled>
        <Labelled t={t} label="Heard on">
          <input type="date" disabled={ro} value={d.heard_on} onChange={e => set('heard_on')(e.target.value)} style={sel()} />
        </Labelled>
      </div>
      {ty && <div style={hint}><b style={{ color: t.text }}>{ty.label}.</b> {ty.description}</div>}
      {ev && <div style={hint}><b style={{ color: t.text }}>{ev.label}.</b> {ev.description}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
        <Labelled t={t} label="Decision date">
          <input type="date" disabled={ro} value={d.decision_date} onChange={e => set('decision_date')(e.target.value)} style={sel()} />
        </Labelled>
        <Labelled t={t} label="Need-by date (service wanted)">
          <input type="date" disabled={ro} value={d.need_by_date} onChange={e => set('need_by_date')(e.target.value)} style={sel()} />
        </Labelled>
        <Labelled t={t} label="How certain is the date">
          <select disabled={ro} value={d.date_basis} onChange={e => set('date_basis')(e.target.value as LeadDraft['date_basis'])} style={sel()}>
            <option value="">Not stated</option>
            {cat?.date_basis.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Competitors (comma separated)">
          <input disabled={ro} value={d.competitors} onChange={e => set('competitors')(e.target.value)} placeholder="optional" style={sel()} />
        </Labelled>
      </div>
      {basis && <div style={hint}><b style={{ color: t.text }}>{basis.label}.</b> {basis.description}</div>}
      {!ro && missing.length > 0 && (
        <div style={{ ...hint, color: t.orange }}>⚠ “{ty?.label}” needs {missing.join(', ')} before it can be saved.</div>
      )}
      {!ro && wantsRoute(cat, d, have) && (
        <div style={hint}>📍 “{ty?.label}” is about a place: add a solution with a route or Target Site so it shows up in demand by route.</div>
      )}
      {watch && (
        <div style={{ ...hint, padding: '6px 10px', borderRadius: 6, border: `1px solid ${t.border}`, background: t.bgDeep }}>
          👁 <b style={{ color: t.text }}>Starts on the watchlist.</b> {d.evidence === 'rumour' ? 'Rumour-grade evidence' : 'This kind of signal'} is
          kept visible but left out of the firm forecast. Tick “Include in the forecast” if you want it counted anyway.
        </div>
      )}
    </div>
  )
}

/** The typical range and, when there is enough history, what actually happened. */
export function ProbabilityGuidance({ t, cat, leadType }: { t: T; cat: LeadCatalogue | null; leadType: string }) {
  const ty = typeOf(cat, leadType)
  const st = statsFor(cat, leadType)
  if (!ty || ty.kind === 'intel') return null
  const [lo, hi] = ty.typical_prob
  const min = cat?.stats.min_sample ?? 5
  return (
    <div style={{ fontSize: 11.5, color: t.textMuted, lineHeight: 1.45 }} aria-label="Probability guidance">
      <b style={{ color: t.text }}>Guide, not a default — you set the probability.</b>{' '}
      {hi > 0 ? <>Signals of this kind typically sit at <b style={{ color: t.text }}>{lo}–{hi}%</b>. </> : null}
      {st && st.enough_for_guidance ? (
        <>Here, of {st.resolved} that have been decided: {st.win_rate != null ? <b style={{ color: t.text }}>{Math.round(st.win_rate * 100)}% won</b> : '—'}
          {st.conversion_rate != null && <>, <b style={{ color: t.text }}>{Math.round(st.conversion_rate * 100)}%</b> reached the CRM</>}.</>
      ) : (
        <span style={{ color: t.textFaint }}>Not enough history yet ({st?.resolved ?? 0} of {min} decided signals) to show how these have turned out.</span>
      )}
    </div>
  )
}

export function LeadBadges({ t, type, evidence, watchlist, stale, compact }: {
  t: T; type?: string | null; evidence?: string | null; watchlist?: boolean; stale?: boolean; compact?: boolean
}) {
  const chip = (text: string, color: string, title?: string) => (
    <span key={text} title={title} style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.03em', color, border: `1px solid ${color}77`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>{text}</span>
  )
  const weak = evidence === 'rumour' || evidence === 'inference'
  return (
    <span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
      {type && chip(leadLabel(type), t.blue, 'What is driving this signal')}
      {evidence && !compact && chip(EVIDENCE_SHORT[evidence] ?? evidence, weak ? t.orange : t.textMuted, leadLabel(evidence))}
      {watchlist && chip('👁 Watchlist', t.textMuted, 'Visible, but not in the firm forecast')}
      {stale && chip('⏳ Stale', t.orange, 'Nobody has touched this for a while')}
    </span>
  )
}

/** Retire, mark lost or reopen a manual entry. */
export function CloseOutBox({ t, cat, opp, onChanged }: {
  t: T; cat: LeadCatalogue | null; opp: ForecastOpportunity; onChanged: (o: ForecastOpportunity) => void
}) {
  const [open, setOpen] = useState(false)
  const [outcome, setOutcome] = useState<'retired' | 'lost'>('retired')
  const [reason, setReason] = useState('no_longer_relevant')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reasons = (cat?.retire_reasons ?? []).filter(r => r.code !== 'absorbed_into_crm')
  const closed = opp.status === 'retired' || opp.status === 'lost'

  async function run(p: Promise<ForecastOpportunity>) {
    setBusy(true); setError(null)
    try { onChanged(await p); setOpen(false) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }

  if (closed) {
    return (
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.textMuted }}>
        <span><b style={{ color: t.text }}>{opp.status === 'lost' ? 'Lost' : 'Retired'}</b>{opp.retired_reason ? ` — ${leadLabel(opp.retired_reason)}` : ''}{opp.retired_on ? ` on ${opp.retired_on}` : ''}. It no longer counts.</span>
        <button type="button" disabled={busy} onClick={() => void run(api.reopenOpportunity(opp.id))} style={iconBtn(t, t.blue)}>Reopen</button>
        {error && <span style={{ color: t.red }}>⚠ {error}</span>}
      </div>
    )
  }
  if (!open) {
    return <button type="button" onClick={() => setOpen(true)} style={{ ...iconBtn(t), alignSelf: 'flex-start' }}>Close out this signal…</button>
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgDeep, maxWidth: 560 }}>
      <div style={{ fontSize: 12, color: t.textMuted }}>It stays on record (with the reason) so we can learn which kinds of signal turn into deals. It stops counting in the forecast.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        <Labelled t={t} label="What happened">
          <select value={outcome} onChange={e => setOutcome(e.target.value as 'retired' | 'lost')} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400 }}>
            <option value="retired">Retired — no longer a live prospect</option><option value="lost">Lost — it went elsewhere</option>
          </select>
        </Labelled>
        <Labelled t={t} label="Reason">
          <select value={reason} onChange={e => setReason(e.target.value)} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400 }}>
            {reasons.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
        </Labelled>
      </div>
      <Labelled t={t} label="Note (optional)">
        <input value={note} onChange={e => setNote(e.target.value)} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400 }} />
      </Labelled>
      {error && <div style={{ fontSize: 11.5, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={busy} onClick={() => void run(api.closeOutOpportunity(opp.id, { outcome, reason, note: note.trim() || null }))} style={iconBtn(t, t.orange)}>
          {busy ? 'Saving…' : 'Close out'}
        </button>
        <button type="button" onClick={() => setOpen(false)} style={iconBtn(t)}>Cancel</button>
      </div>
    </div>
  )
}

/** The intel lookup for a deal: its customer, the cities it touches and its Target Sites. */
function relatedQuery(opp: ForecastOpportunity, cityNames: string[]): string {
  const p = new URLSearchParams()
  if (opp.customer) p.set('customer', opp.customer)
  const ends = opp.solutions.flatMap(s => [s.a_end, s.z_end])
  const sites = new Set(ends.flatMap(ep => (ep?.level === 'target_site' && ep.target_site_id ? [ep.target_site_id] : [])))
  const cities = new Set([...cityNames, ...ends.flatMap(ep => (ep?.level === 'city' && ep.city ? [ep.city] : []))].map(c => c.toLowerCase()))
  if (cities.size) p.set('cities', [...cities].join(','))
  if (sites.size) p.set('sites', [...sites].join(','))
  return p.toString()
}

/** Open market intel that touches this deal's customer, cities or Target Sites. */
export function RelatedIntel({ t, opp, cityNames, onOpenIntel }: {
  t: T; opp: ForecastOpportunity; cityNames: string[]; onOpenIntel?: (id: string) => void
}) {
  const query = relatedQuery(opp, cityNames)
  const { data: items } = useFetch<MarketIntel[]>(query ? () => api.getRelatedIntel(query) : null, [query])

  if (!items || items.length === 0) return null
  return (
    <div style={{ padding: 10, borderRadius: 8, border: `1px solid ${t.border}`, borderLeft: `3px solid ${t.blue}`, background: t.bgCard }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 6 }}>
        Related market intel ({items.length})
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {items.map(i => (
          <div key={i.id} style={{ fontSize: 12, color: t.text }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              {onOpenIntel
                ? <button type="button" onClick={() => onOpenIntel(i.id)} style={{ background: 'none', border: 'none', padding: 0, color: t.blue, cursor: 'pointer', fontWeight: 700, fontSize: 12, fontFamily: 'inherit', textAlign: 'left' }}>{i.title}</button>
                : <b>{i.title}</b>}
              <LeadBadges t={t} type={i.type} evidence={i.evidence} />
              <span style={{ fontSize: 11, color: t.textFaint }}>{(i.why ?? []).join(' · ')}</span>
            </div>
            {i.summary && <div style={{ fontSize: 11.5, color: t.textMuted }}>{i.summary}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}
