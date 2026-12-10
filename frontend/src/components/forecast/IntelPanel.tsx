/**
 * IntelPanel — market intel (spec §27): qualitative knowledge that is not a
 * deal with a quantity yet. A competitor's price move, a cable consortium
 * forming, a data-centre opening, a rule change. It attaches to customers,
 * places or systems, shows up beside related deals, and can raise a demand
 * signal ("spawn") that inherits its evidence and links back to it.
 *
 * Intel is RouteBuilder's own and kept permanently; it is never part of the
 * firm forecast on its own. NDA intel is visible to InfraDev NDA only.
 */
// Where this sits: the Market intel page of RouteForecaster (BR-42). LeadsTab shows it as one of
// its views. It is a list with search and filters, plus two small forms: IntelForm (create or edit one piece
// of intel) and SpawnForm (turn intel into a demand signal). The server does the real work and the
// permission checks. We only show or hide buttons from what it tells us (`can_edit`).
// The idea to hold on to: intel has no quantity, so it never counts toward demand. A "signal" is
// the thing that does. Raising a signal copies the evidence over and links the two, and the intel
// is marked actioned.
import { useState } from 'react'
import { api } from '../../api/client'
import type { DateBasis, ForecastViewer, IntelImpact, LeadCatalogue, LeadEvidence, MarketIntel, MarketIntelInput } from '../../types'
import { useTheme } from '../../theme'
import { ConfirmDialog } from '../ConfirmDialog'
import { iconBtn, inputStyle } from '../fullViewChrome'
import { LeadBadges } from './LeadFields'
import { ProbabilitySlider } from './ProbabilitySlider'
import { leadLabel, typeOf } from './leadCatalogue'
import { errText, parsePercent, plural } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

// The small 'effective 2026-03-01 (hard)' text. Empty when the intel has no effective date.
function effectiveText(i: MarketIntel): string {
  if (!i.effective_date) return ''
  const basis = i.date_basis ? ' (' + leadLabel(i.date_basis).toLowerCase() + ')' : ''
  return 'effective ' + i.effective_date + basis
}

// Intel status values from the server, with the words we show. 'actioned' is set by the server when
// a signal is raised from it.
const STATUS_LABEL: Record<string, string> = { open: 'Open', actioned: 'Actioned', expired: 'Expired' }

// A small uppercase label wrapped around a form control, so each field has a real label for screen
// readers.
function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}

// The list page. `cat` is the lead catalogue (families, types, evidence levels) loaded by the
// parent. `onSpawned` tells the parent to open the new signal. `version` is a counter we bump to
// force the fetch to run again after a save or delete. `editing` is either an intel to edit, 'new',
// or null, and when it is set the whole page is replaced by the form.
export function IntelPanel({ cat, viewer, onSpawned }: {
  cat: LeadCatalogue | null; viewer: ForecastViewer; onSpawned: (dealId: string) => void
}) {
  const t = useTheme()
  const [q, setQ] = useState('')
  const [family, setFamily] = useState('')
  const [status, setStatus] = useState('open')
  const [version, setVersion] = useState(0)
  const [editing, setEditing] = useState<MarketIntel | 'new' | null>(null)
  const [spawning, setSpawning] = useState<MarketIntel | null>(null)
  const [deleting, setDeleting] = useState<MarketIntel | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The query for the list. Only filled-in filters are sent. 100 is the page size we ask for, there
  // is no paging here.
  const params = new URLSearchParams({ limit: '100' })
  if (q.trim()) params.set('q', q.trim())
  if (family) params.append('family', family)
  if (status) params.append('status', status)
  const { data, error: loadError, loading } = useFetch<{ total: number; families: Record<string, number>; items: MarketIntel[] }>(
    () => api.getIntel(params.toString()), [q, family, status, version])
  // Bumping `version` is what makes useFetch run again.
  const refresh = () => setVersion(v => v + 1)
  const sel = { ...inputStyle(t), flex: '0 0 auto' } as const

  if (editing) {
    return <IntelForm t={t} cat={cat} viewer={viewer} initial={editing === 'new' ? null : editing}
      onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontSize: 12.5, color: t.text }}>
        <b>Market intel</b> is what you know that is not yet a deal with a quantity: a competitor's move, a cable forming, a data-centre opening, a rule change.
        It appears beside deals for the same customer, city or Target Site, and can raise a demand signal. Never counted in the forecast on its own.
        <span style={{ color: t.green }}> ✎ RouteBuilder · kept permanently.</span>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input type="search" value={q} onChange={e => setQ(e.target.value)} aria-label="Search intel" placeholder="Search title, customer, competitor, source…" style={{ ...inputStyle(t), flex: 1, minWidth: 180 }} />
        <select aria-label="Driver" value={family} onChange={e => setFamily(e.target.value)} style={sel}>
          <option value="">All drivers</option>
          {cat?.families.map(f => <option key={f.code} value={f.code}>{f.label}{data?.families[f.code] ? ` (${data.families[f.code]})` : ''}</option>)}
        </select>
        <select aria-label="Status" value={status} onChange={e => setStatus(e.target.value)} style={sel}>
          <option value="">Any status</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button type="button" onClick={() => setEditing('new')} style={iconBtn(t, t.green)}>+ New intel</button>
      </div>
      {(error || loadError) && <div style={{ fontSize: 12, color: t.red }}>⚠ {error ?? loadError}</div>}
      {!data && !loadError && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && data.items.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>No intel matches. Add what you know — even a one-line note about a competitor is useful context next to a deal.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: loading ? 0.6 : 1 }}>
        {data?.items.map(i => (
          <div key={i.id} id={i.id} style={{ padding: 10, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <b style={{ fontSize: 13, color: t.text }}>{i.nda ? '🔒 ' : ''}{i.title}</b>
              <LeadBadges t={t} type={i.type} evidence={i.evidence} />
              <span style={{ fontSize: 11, color: t.textMuted, border: `1px solid ${t.border}`, borderRadius: 3, padding: '0 5px' }}>{leadLabel(i.impact)}</span>
              <span style={{ fontSize: 11, color: i.status === 'open' ? t.green : t.textFaint }}>{STATUS_LABEL[i.status]}</span>
              <span style={{ fontSize: 11, color: t.textFaint, marginLeft: 'auto' }}>{i.id}</span>
            </div>
            {i.summary && <div style={{ fontSize: 12, color: t.textMuted, marginTop: 3 }}>{i.summary}</div>}
            <div style={{ fontSize: 11, color: t.textFaint, marginTop: 4 }}>
              {[
                i.customers.length ? `Customers: ${i.customers.join(', ')}` : '',
                i.competitors.length ? `Competitors: ${i.competitors.join(', ')}` : '',
                i.places.length ? `Places: ${i.places.map(p => p.city ?? p.target_site_id ?? p.node_id).join(', ')}` : '',
                i.evidence_source ? `Source: ${i.evidence_source}` : '', i.heard_on ? `heard ${i.heard_on}` : '',
                effectiveText(i),
                i.spawned_ids.length ? `${plural(i.spawned_ids.length, 'signal')} raised` : '',
              ].filter(Boolean).join(' · ')}
            </div>
            <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              {i.status !== 'expired' && <button type="button" onClick={() => setSpawning(i)} style={iconBtn(t, t.blue)}>Raise a demand signal…</button>}
              {i.can_edit && <button type="button" onClick={() => setEditing(i)} style={iconBtn(t)}>Edit</button>}
              {i.can_edit && <button type="button" onClick={() => setDeleting(i)} style={iconBtn(t, t.red)}>Delete</button>}
            </div>
            {spawning?.id === i.id && (
              <SpawnForm t={t} cat={cat} intel={i} onCancel={() => setSpawning(null)} onSpawned={id => { setSpawning(null); refresh(); onSpawned(id) }} />
            )}
          </div>
        ))}
      </div>
      {deleting && (
        <ConfirmDialog title="Delete this intel?" body={`"${deleting.title}" will be removed. Demand signals raised from it are kept.`} confirmLabel="Delete" danger
          onCancel={() => setDeleting(null)}
          onConfirm={() => { const d = deleting; setDeleting(null); api.deleteIntel(d.id).then(refresh).catch(e => setError(errText(e))) }} />
      )}
    </div>
  )
}

/** The kind of demand signal that best follows from a piece of intel. */
// Pick a starting type for the new signal: the same type as the intel if it is also a demand type,
// else 'whitespace' (the account-team hunch or white-space target type), else the first one. It is only a
// suggestion, the user can change it.
function suggestedSignalType(demandCodes: string[], intelType: string): string {
  if (demandCodes.includes(intelType)) return intelType
  if (demandCodes.includes('whitespace')) return 'whitespace'
  return demandCodes[0] ?? ''
}

// The inline form under an intel card for raising a demand signal. Only demand types are offered
// (intel-only types are filtered out). The probability starts empty and is never filled in for the
// user: it is theirs to set (BR-38, BR-42). The server decides whether the new signal starts on the
// watchlist, based on its type and evidence (BR-36).
function SpawnForm({ t, cat, intel, onCancel, onSpawned }: {
  t: T; cat: LeadCatalogue | null; intel: MarketIntel; onCancel: () => void; onSpawned: (id: string) => void
}) {
  const demandTypes = cat?.families.flatMap(f => f.types.filter(x => x.kind !== 'intel').map(x => ({ ...x, family: f.label }))) ?? []
  const suggested = suggestedSignalType(demandTypes.map(x => x.code), intel.type)
  const [name, setName] = useState(intel.title)
  const [leadType, setLeadType] = useState(suggested)
  const [customer, setCustomer] = useState(intel.customers[0] ?? '')
  const [date, setDate] = useState(intel.effective_date ?? '')
  const [basis, setBasis] = useState<'' | DateBasis>((intel.date_basis ?? '') as '' | DateBasis)
  const [prob, setProb] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ty = typeOf(cat, leadType)
  async function go() {
    setBusy(true); setError(null)
    try {
      const o = await api.spawnFromIntel(intel.id, {
        name: name.trim(), lead_type: leadType, customer: customer.trim() || null, decision_date: date || null, date_basis: basis || null,
        crm_probability: parsePercent(prob),
      })
      onSpawned(o.id)
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const sel = { ...inputStyle(t), textTransform: 'none', fontWeight: 400 } as const
  return (
    <div style={{ marginTop: 8, padding: 10, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgDeep, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, color: t.textMuted }}>The signal inherits this intel's evidence and source, links back to it, and starts on the watchlist if the kind of signal is weak. Add a route and quantity once you open it.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8 }}>
        <Labelled t={t} label="Signal name *"><input value={name} onChange={e => setName(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="What kind of signal">
          <select value={leadType} onChange={e => setLeadType(e.target.value)} style={sel}>
            {demandTypes.map(x => <option key={x.code} value={x.code}>{x.family} — {x.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Customer"><input value={customer} onChange={e => setCustomer(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="Decision date"><input type="date" value={date} onChange={e => setDate(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="How certain is the date">
          <select value={basis} onChange={e => setBasis(e.target.value as '' | DateBasis)} style={sel}>
            <option value="">Not stated</option>{cat?.date_basis.map(b => <option key={b.code} value={b.code}>{b.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Probability (yours to set)"><ProbabilitySlider value={parsePercent(prob)} allowUnset onChange={v => setProb(v == null ? '' : String(Math.round(v * 100)))} />{ty && ty.typical_prob[1] > 0 && <span style={{ fontSize: 11, fontWeight: 400, textTransform: 'none', letterSpacing: 0, color: t.textFaint }}>Usually {ty.typical_prob[0]}–{ty.typical_prob[1]}% for this kind of lead</span>}</Labelled>
      </div>
      {error && <div style={{ fontSize: 11.5, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={busy || !name.trim()} onClick={() => void go()} style={iconBtn(t, t.green)}>{busy ? 'Raising…' : 'Raise signal'}</button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
      </div>
    </div>
  )
}

// Create or edit one piece of intel. `initial` is null for a new one. Comma separated text boxes
// for competitors and customers are split into lists on save. The NDA tick is only offered to
// InfraDev NDA viewers, because only they can see NDA intel anyway.
function IntelForm({ t, cat, viewer, initial, onCancel, onSaved }: {
  t: T; cat: LeadCatalogue | null; viewer: ForecastViewer; initial: MarketIntel | null; onCancel: () => void; onSaved: () => void
}) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [type, setType] = useState(initial?.type ?? 'comp_pricing')
  const [summary, setSummary] = useState(initial?.summary ?? '')
  const [evidence, setEvidence] = useState<LeadEvidence>(initial?.evidence ?? 'third_party')
  const [source, setSource] = useState(initial?.evidence_source ?? '')
  const [heard, setHeard] = useState(initial?.heard_on ?? '')
  const [effective, setEffective] = useState(initial?.effective_date ?? '')
  const [basis, setBasis] = useState<'' | DateBasis>((initial?.date_basis ?? '') as '' | DateBasis)
  const [impact, setImpact] = useState<IntelImpact>(initial?.impact ?? 'neutral')
  const [competitors, setCompetitors] = useState((initial?.competitors ?? []).join(', '))
  const [customers, setCustomers] = useState((initial?.customers ?? []).join(', '))
  const [places, setPlaces] = useState<{ city: string; country: string }[]>((initial?.places ?? []).filter(p => p.level === 'city').map(p => ({ city: p.city ?? '', country: p.country ?? '' })))
  const [status, setStatus] = useState<MarketIntel['status']>(initial?.status ?? 'open')
  const [nda, setNda] = useState(initial?.nda ?? false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ty = typeOf(cat, type)
  const list = (v: string) => v.split(',').map(s => s.trim()).filter(Boolean)
  const sel = { ...inputStyle(t), textTransform: 'none', fontWeight: 400 } as const

  async function save() {
    setBusy(true); setError(null)
    // Keep any Target Site / PoP places the form cannot edit.
    // The form can only edit city places. Target Site and PoP places that came from elsewhere are
    // kept as they are, otherwise saving would silently drop them.
    const kept = (initial?.places ?? []).filter(p => p.level !== 'city')
    const body: MarketIntelInput = {
      title: title.trim(), type, summary: summary.trim() || null, evidence, evidence_source: source.trim() || null, heard_on: heard || null,
      effective_date: effective || null, date_basis: basis || null, impact, competitors: list(competitors), customers: list(customers),
      // A place needs a city and a 2-letter country code, anything else is dropped here. The code
      // is sent in capitals.
      places: [...places.filter(p => p.city.trim() && p.country.trim().length === 2).map(p => ({ level: 'city' as const, city: p.city.trim(), country: p.country.trim().toUpperCase() })), ...kept],
      system_ids: initial?.system_ids ?? [], status, nda,
    }
    try { await (initial ? api.updateIntel(initial.id, body) : api.createIntel(body)); onSaved() }
    catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 820 }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: t.text }}>{initial ? 'Edit market intel' : 'New market intel'}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 8 }}>
        <Labelled t={t} label="Headline *"><input value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Rival cuts SIN–HKG 100G pricing" style={sel} /></Labelled>
        <Labelled t={t} label="What kind of intel">
          <select value={type} onChange={e => setType(e.target.value)} style={sel}>
            {cat?.families.map(f => <optgroup key={f.code} label={f.label}>{f.types.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}</optgroup>)}
          </select>
        </Labelled>
        <Labelled t={t} label="What it means for us">
          <select value={impact} onChange={e => setImpact(e.target.value as IntelImpact)} style={sel}>
            {cat?.intel_impact.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="How sure are we">
          <select value={evidence} onChange={e => setEvidence(e.target.value as LeadEvidence)} style={sel}>
            {cat?.evidence.map(x => <option key={x.code} value={x.code}>{x.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Source"><input value={source} onChange={e => setSource(e.target.value)} placeholder="who or what" style={sel} /></Labelled>
        <Labelled t={t} label="Heard on"><input type="date" value={heard} onChange={e => setHeard(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="Effective date (if any)"><input type="date" value={effective} onChange={e => setEffective(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="How certain is that date">
          <select value={basis} onChange={e => setBasis(e.target.value as '' | DateBasis)} style={sel}>
            <option value="">Not stated</option>{cat?.date_basis.map(b => <option key={b.code} value={b.code}>{b.label}</option>)}
          </select>
        </Labelled>
        <Labelled t={t} label="Competitors (comma separated)"><input value={competitors} onChange={e => setCompetitors(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="Customers (comma separated)"><input value={customers} onChange={e => setCustomers(e.target.value)} style={sel} /></Labelled>
        <Labelled t={t} label="Status">
          <select value={status} onChange={e => setStatus(e.target.value as MarketIntel['status'])} style={sel}>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Labelled>
      </div>
      {ty && <div style={{ fontSize: 11.5, color: t.textMuted }}><b style={{ color: t.text }}>{ty.label}.</b> {ty.description}{ty.requires.length ? ` Needs: ${ty.requires.map(r => r.replace(/_/g, ' ')).join(', ')}.` : ''}</div>}
      <Labelled t={t} label="Detail"><textarea value={summary} onChange={e => setSummary(e.target.value)} rows={3} style={{ ...sel, resize: 'vertical' }} /></Labelled>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Places it touches (city and 2-letter country)</span>
        {places.map((p, i) => (
          <div key={i} style={{ display: 'flex', gap: 6 }}>
            <input aria-label="City" value={p.city} placeholder="City" onChange={e => setPlaces(places.map((x, j) => j === i ? { ...x, city: e.target.value } : x))} style={{ ...sel, flex: 1 }} />
            <input aria-label="Country code" value={p.country} placeholder="SG" maxLength={2} onChange={e => setPlaces(places.map((x, j) => j === i ? { ...x, country: e.target.value } : x))} style={{ ...sel, width: 56 }} />
            <button type="button" aria-label="Remove place" onClick={() => setPlaces(places.filter((_, j) => j !== i))} style={iconBtn(t)}>×</button>
          </div>
        ))}
        <button type="button" onClick={() => setPlaces([...places, { city: '', country: '' }])} style={{ ...iconBtn(t), alignSelf: 'flex-start' }}>+ Add place</button>
      </div>
      {viewer.roles.includes('infradev_nda') && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" checked={nda} onChange={e => setNda(e.target.checked)} /> 🔒 Under NDA — visible to InfraDev NDA only
        </label>
      )}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={busy || !title.trim()} onClick={() => void save()} style={{ ...iconBtn(t, t.green), opacity: title.trim() ? 1 : 0.5 }}>{busy ? 'Saving…' : 'Save intel'}</button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
      </div>
    </div>
  )
}
