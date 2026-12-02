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
  ForecastOpportunity, ForecastOpportunityInput, LeadCatalogue, LeadEvidence, MarketIntel,
} from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle } from '../fullViewChrome'
import { EVIDENCE_SHORT, leadLabel, statsFor, typeOf } from './leadCatalogue'
import { errText } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

/** The few lead fields a person fills in. (Date basis, need-by date, heard-on and
 *  competitors still exist on the record and in the API, but the form leaves them out:
 *  a busy salesperson should never have to think about them.) */
export interface LeadDraft {
  lead_type: string
  evidence: '' | LeadEvidence
  evidence_source: string
  decision_date: string
}

export const BLANK_LEAD: LeadDraft = { lead_type: '', evidence: '', evidence_source: '', decision_date: '' }

export function leadDraftOf(o: ForecastOpportunity): LeadDraft {
  return { lead_type: o.lead_type ?? '', evidence: o.evidence ?? '', evidence_source: o.evidence_source ?? '', decision_date: o.decision_date ?? '' }
}

/** Only these four are sent, so saving never disturbs the fields the form does not show. */
export function leadInput(d: LeadDraft): Partial<ForecastOpportunityInput> {
  return {
    lead_type: d.lead_type || null, evidence: d.evidence || null, evidence_source: d.evidence_source.trim() || null,
    decision_date: d.decision_date || null,
  }
}

/** Would this class start on the watchlist (kept out of the firm forecast)? */
export function startsOnWatchlist(cat: LeadCatalogue | null, d: Pick<LeadDraft, 'lead_type' | 'evidence'>): boolean {
  return d.evidence === 'rumour' || !!typeOf(cat, d.lead_type)?.watchlist
}

function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}

/** Optional extra detail about a lead, tucked away at the bottom of an opportunity.
 *  Nothing in it is required and nothing in it changes the demand arithmetic. */
export function OptionalLead({ t, cat, d, set, ro, defaultOpen = false }: {
  t: T; cat: LeadCatalogue | null; d: LeadDraft; set: <K extends keyof LeadDraft>(k: K) => (v: LeadDraft[K]) => void
  ro: boolean; defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen || !!d.lead_type || !!d.evidence)
  const ty = typeOf(cat, d.lead_type)
  const watch = startsOnWatchlist(cat, d)
  const sel = { ...inputStyle(t), textTransform: 'none' as const, fontWeight: 400 }
  const summary = [ty?.label, d.evidence ? leadLabel(d.evidence) : '', d.decision_date].filter(Boolean).join(' · ')
  return (
    <div style={{ borderTop: `1px dashed ${t.border}`, paddingTop: 8 }}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: t.textMuted, textAlign: 'left' }}>
        {open ? '▾' : '▸'} <b style={{ color: t.text }}>More about this lead</b> <span style={{ color: t.textFaint }}>(optional){!open && summary ? ` — ${summary}` : ''}</span>
      </button>
      {open && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
            <Labelled t={t} label="What is behind it">
              <select disabled={ro} value={d.lead_type} onChange={e => set('lead_type')(e.target.value)} style={sel}>
                <option value="">Not sure / other</option>
                {cat?.families.map(f => (
                  <optgroup key={f.code} label={f.label}>{f.types.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}</optgroup>
                ))}
              </select>
            </Labelled>
            <Labelled t={t} label="How sure are we">
              <select disabled={ro} value={d.evidence} onChange={e => set('evidence')(e.target.value as LeadDraft['evidence'])} style={sel}>
                <option value="">Not stated</option>
                {cat?.evidence.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}
              </select>
            </Labelled>
            <Labelled t={t} label="Decision expected">
              <input type="date" disabled={ro} value={d.decision_date} onChange={e => set('decision_date')(e.target.value)} style={sel} />
            </Labelled>
            <Labelled t={t} label="Who told us">
              <input disabled={ro} value={d.evidence_source} onChange={e => set('evidence_source')(e.target.value)} placeholder="optional" style={sel} />
            </Labelled>
          </div>
          {ty && <div style={{ fontSize: 11.5, color: t.textMuted }}>{ty.description}</div>}
          {watch && (
            <div style={{ fontSize: 11.5, color: t.textMuted }}>
              👁 Guesses and rumours are kept on a watchlist — visible, but not in the firm forecast. Open “More fields” above and tick “Include in the forecast” to count it anyway.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** One quiet line: the usual range for this kind of lead and, once there is enough history, how they turned out.
 *  A guide only — the probability is always the person's to set. */
export function ProbabilityGuidance({ t, cat, leadType }: { t: T; cat: LeadCatalogue | null; leadType: string }) {
  const ty = typeOf(cat, leadType)
  const st = statsFor(cat, leadType)
  if (!ty || ty.kind === 'intel' || !ty.typical_prob[1]) return null
  const history = st?.enough_for_guidance && st.win_rate != null ? ` · ${Math.round(st.win_rate * 100)}% of ${st.resolved} decided were won` : ''
  return (
    <div style={{ fontSize: 11.5, color: t.textMuted }} aria-label="Probability guidance">
      Usually {ty.typical_prob[0]}–{ty.typical_prob[1]}% for this kind of lead{history}.
    </div>
  )
}

export function LeadBadges({ t, type, evidence, watchlist, stale, compact }: {
  t: T; type?: string | null; evidence?: string | null; watchlist?: boolean; stale?: boolean; compact?: boolean
}) {
  const chip = (text: string, color: string, title?: string) => (
    <span key={text} title={title} style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.03em', color, border: `1px solid ${color}77`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap', maxWidth: compact ? 150 : undefined, overflow: 'hidden', textOverflow: 'ellipsis' }}>{text}</span>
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

  const [open, setOpen] = useState(false)
  if (!items || items.length === 0) return null
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: t.textMuted, textAlign: 'left' }}>
        {open ? '▾' : '▸'} <span style={{ color: t.blue }}>{items.length} related market note{items.length === 1 ? '' : 's'}</span> <span style={{ color: t.textFaint }}>(optional)</span>
      </button>
      {open && <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6, paddingLeft: 12, borderLeft: `2px solid ${t.border}` }}>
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
      </div>}
    </div>
  )
}
