/**
 * ForecastWorkspace — the Demand Forecast tool (Controls → Demand Forecast).
 * Phase 1 of docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md: enter deals
 * and pre-opportunities, shape them into solutions and circuit options, and
 * capture Target Sites. Analytics arrive in Phase 3.
 *
 * Who you are decides what you see (spec §3), and the SERVER enforces it:
 *   Sales / Solutions — your own deals
 *   Forecasting       — every deal; NDA deals as quantities only
 *   InfraDev NDA      — everything
 * In admin-key deployments there is no per-user sign-in, so you type your
 * name once (it owns the deals you enter). "View as" lets someone with more
 * than one persona check what a lesser one sees — the server only ever
 * removes roles. It resets when the workspace closes.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, setForecastIdentity } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, ForecastOpportunity, ForecastRole, ForecastViewer, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import {
  PHONE_PX, backdropStyle, closeBtnStyle, dialogStyle, headerShell, iconBtn, inputStyle, scrollerStyle, useEscapeKey, useMaxWidth,
} from '../fullViewChrome'
import { OpportunityEditor } from './OpportunityEditor'
import { TargetSiteForm } from './TargetSiteForm'
import { ROLE_LABEL, errText, fmtGbps, pct, quarterOptions } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Tab = 'deals' | 'sites'
const NAME_KEY = 'rb.forecastUser'
const Z = 10500

function loadName(): string {
  try { return localStorage.getItem(NAME_KEY) ?? '' } catch { return '' }
}

export function ForecastWorkspace({ onClose, nodes, segments, systems }: {
  onClose: () => void
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
}) {
  const t = useTheme()
  const phone = useMaxWidth(PHONE_PX)
  useEscapeKey(onClose)
  const [name, setName] = useState(loadName)
  const [viewAs, setViewAs] = useState('')
  const [viewer, setViewer] = useState<ForecastViewer | null>(null)
  const [tab, setTab] = useState<Tab>('deals')
  const [sites, setSites] = useState<TargetSite[]>([])
  const [error, setError] = useState<string | null>(null)

  // Identity headers go on every request; "view as" never outlives the workspace.
  useEffect(() => {
    setForecastIdentity(name, viewAs)
    api.forecastMe().then(setViewer).catch(e => setError(errText(e)))
    api.getTargetSites().then(setSites).catch(() => setSites([]))
  }, [name, viewAs])
  useEffect(() => () => setForecastIdentity(loadName(), ''), [])

  const onSiteCreated = useCallback((s: TargetSite) => {
    setSites(prev => [...prev.filter(x => x.id !== s.id), s])
  }, [])
  const ctx = useMemo(() => ({
    nodes, sites, onSiteCreated,
    connected: new Set(segments.flatMap(s => [s.start_node_id, s.end_node_id])),
    nodesById: Object.fromEntries(nodes.map(n => [n.id, n])),
    sitesById: Object.fromEntries(sites.map(s => [s.id, s])),
    systemsById: Object.fromEntries(systems.map(s => [s.id, s])),
  }), [nodes, segments, sites, systems, onSiteCreated])

  const saveName = (v: string) => {
    setName(v)
    try { localStorage.setItem(NAME_KEY, v) } catch { /* private mode */ }
  }

  return (
    <div role="presentation" style={backdropStyle(phone, Z)} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="Demand Forecast" className="rb-anim-pop" style={{ ...dialogStyle(t, phone, 1280), height: phone ? '100%' : '92vh' }}>
        <div style={headerShell(t, phone)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 20 }}>📈</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: t.text }}>Demand Forecast</div>
              <div style={{ fontSize: 11, color: t.textFaint }}>Opportunities, solutions and Target Sites · Phase 1</div>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" style={{ ...closeBtnStyle(t, phone), marginLeft: 'auto' }}>×</button>
          </div>
          <IdentityBar t={t} viewer={viewer} name={name} onName={saveName} viewAs={viewAs} onViewAs={setViewAs} />
        </div>
        <div style={{ display: 'flex', gap: 2, padding: '0 12px', borderBottom: `1px solid ${t.border}`, background: t.bgDeep }}>
          {(['deals', 'sites'] as const).map(id => (
            <button key={id} type="button" onClick={() => setTab(id)} aria-pressed={tab === id}
              style={{ padding: '9px 12px', background: 'none', border: 'none', borderBottom: `2px solid ${tab === id ? t.blue : 'transparent'}`, color: tab === id ? t.blue : t.textMuted, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>
              {id === 'deals' ? 'Deals' : `Target Sites (${sites.length})`}
            </button>
          ))}
        </div>
        {error && <div style={{ padding: '8px 16px', fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {/* Keyed on identity + personas: switching "view as" reloads from the
            server, so nothing a fuller persona loaded lingers on screen. */}
        {viewer && tab === 'deals' && <DealsTab key={viewer.user + '|' + viewer.roles.join()} t={t} phone={phone} viewer={viewer} ctx={ctx} />}
        {viewer && tab === 'sites' && <SitesTab t={t} phone={phone} sites={sites} viewer={viewer} onChanged={setSites} />}
      </div>
    </div>
  )
}

function IdentityBar({ t, viewer, name, onName, viewAs, onViewAs }: {
  t: T; viewer: ForecastViewer | null; name: string; onName: (v: string) => void; viewAs: string; onViewAs: (v: string) => void
}) {
  const [draft, setDraft] = useState(name)
  if (!viewer) return null
  const roles = viewer.roles
  const allRoles: ForecastRole[] = ['sales', 'forecasting', 'infradev_nda']
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8, width: '100%' }}>
      {viewer.mode === 'admin_key' && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: t.textFaint }}>
          Your name
          <input value={draft} onChange={e => setDraft(e.target.value)} onBlur={() => onName(draft)}
            onKeyDown={e => { if (e.key === 'Enter') onName(draft) }} placeholder="needed to save"
            style={{ ...inputStyle(t), width: 160, flex: '0 0 auto', borderColor: viewer.needs_name ? t.orange : t.border }} />
        </label>
      )}
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
        {roles.length === 0 && <span style={{ fontSize: 11, color: t.red }}>No forecasting role</span>}
        {roles.map(r => (
          <span key={r} style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', padding: '2px 7px', borderRadius: 4, color: t.blue, border: `1px solid ${t.blue}66` }}>
            {ROLE_LABEL[r]}
          </span>
        ))}
      </div>
      {(roles.length > 1 || viewAs) && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: t.textFaint, marginLeft: 'auto' }}>
          View as
          <select value={viewAs} onChange={e => onViewAs(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
            <option value="">All my roles</option>
            {allRoles.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </label>
      )}
    </div>
  )
}

// ── Deals ────────────────────────────────────────────────────────────────────

type Ctx = Parameters<typeof OpportunityEditor>[0]['ctx']

function DealsTab({ t, phone, viewer, ctx }: { t: T; phone: boolean; viewer: ForecastViewer; ctx: Ctx }) {
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const [scope, setScope] = useState<'mine' | 'all'>(seesAll ? 'all' : 'mine')
  const [deals, setDeals] = useState<ForecastOpportunity[] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api.getForecastOpportunities(seesAll ? scope : 'mine').then(setDeals).catch(e => setError(errText(e)))
  }, [scope, seesAll])
  useEffect(() => { load() }, [load])

  const shown = (deals ?? []).filter(d => !filter || [d.name, d.customer, d.pre_opportunity_id, d.opportunity_id]
    .some(v => (v ?? '').toLowerCase().includes(filter.toLowerCase())))
  const current = deals?.find(d => d.id === selected) ?? null
  const replace = (o: ForecastOpportunity) => setDeals(prev => (prev ?? []).map(d => (d.id === o.id ? o : d)))
  const showList = !phone || (!current && !creating)

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
      {showList && (
        <div style={{ width: phone ? '100%' : 340, flexShrink: 0, borderRight: phone ? 'none' : `1px solid ${t.border}`, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8, borderBottom: `1px solid ${t.border}` }}>
            <button type="button" onClick={() => { setCreating(true); setSelected(null) }} style={iconBtn(t, t.green)}>+ New pre-opportunity</button>
            <div style={{ display: 'flex', gap: 6 }}>
              <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter deals…" style={{ ...inputStyle(t), flex: 1 }} />
              {seesAll && (
                <select value={scope} onChange={e => setScope(e.target.value as 'mine' | 'all')} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
                  <option value="all">All deals</option><option value="mine">Mine</option>
                </select>
              )}
            </div>
          </div>
          <div style={{ overflowY: 'auto', flex: 1, minHeight: 0 }}>
            {error && <div style={{ padding: 10, fontSize: 12, color: t.red }}>⚠ {error}</div>}
            {deals && shown.length === 0 && <div style={{ padding: 14, fontSize: 12, color: t.textFaint }}>No deals yet.</div>}
            {shown.map(d => <DealRow key={d.id} t={t} d={d} active={d.id === selected} onClick={() => { setSelected(d.id); setCreating(false) }} />)}
          </div>
        </div>
      )}
      {(!phone || current || creating) && (
        <div style={{ ...scrollerStyle(phone), flex: 1 }}>
          {phone && (current || creating) && (
            <button type="button" onClick={() => { setSelected(null); setCreating(false) }} style={{ ...iconBtn(t), marginBottom: 10 }}>← Deals</button>
          )}
          {creating && (
            <NewDeal t={t} viewer={viewer} onCancel={() => setCreating(false)}
              onCreated={o => { setDeals(prev => [o, ...(prev ?? [])]); setSelected(o.id); setCreating(false) }} />
          )}
          {current && !creating && (
            <OpportunityEditor key={current.id} opp={current} viewer={viewer} ctx={ctx} onChanged={replace}
              onDeleted={() => { setSelected(null); load() }} />
          )}
          {!current && !creating && !phone && (
            <div style={{ fontSize: 13, color: t.textFaint, padding: 20 }}>Select a deal, or start a new pre-opportunity.</div>
          )}
        </div>
      )}
    </div>
  )
}

function DealRow({ t, d, active, onClick }: { t: T; d: ForecastOpportunity; active: boolean; onClick: () => void }) {
  const badge = (text: string, color: string) => (
    <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color, border: `1px solid ${color}77`, borderRadius: 3, padding: '0 5px' }}>{text}</span>
  )
  return (
    <button type="button" onClick={onClick}
      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '10px 12px', border: 'none', borderBottom: `1px solid ${t.border}`, background: active ? t.bgCardSelected : 'transparent', cursor: 'pointer', fontFamily: 'inherit' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: t.text, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {d.nda ? '🔒 ' : ''}{d.name}
        </span>
        <span style={{ fontSize: 12, fontWeight: 700, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{fmtGbps(d.summary.weighted_gbps)}</span>
      </div>
      <div style={{ fontSize: 11, color: t.textFaint, marginTop: 2 }}>
        {[d.customer, d.close_quarter, pct(d.summary.probability)].filter(Boolean).join(' · ')}
      </div>
      <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
        {!d.in_forecast && badge('Not in forecast', t.orange)}
        {d.enrichment_status !== 'complete' && badge(d.enrichment_status === 'none' ? 'Not enriched' : 'Partly enriched', t.textMuted)}
        {d.status !== 'open' && badge(d.status, t.textMuted)}
        {d.source === 'pre_opportunity' && badge('Pre-opp', t.blue)}
      </div>
    </button>
  )
}

function NewDeal({ t, viewer, onCreated, onCancel }: {
  t: T; viewer: ForecastViewer; onCreated: (o: ForecastOpportunity) => void; onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [customer, setCustomer] = useState('')
  const [quarter, setQuarter] = useState('')
  const [prob, setProb] = useState('')
  const [nda, setNda] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create() {
    setSaving(true); setError(null)
    try {
      onCreated(await api.createForecastOpportunity({
        name: name.trim(), customer: customer.trim() || null, close_quarter: quarter || null,
        crm_probability: prob.trim() === '' ? null : Math.max(0, Math.min(100, Number(prob) || 0)) / 100, nda,
      }))
    } catch (e) { setError(errText(e)) }
    finally { setSaving(false) }
  }

  const label = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' } as const
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 640 }}>
      <div style={{ fontSize: 15, fontWeight: 700, color: t.text }}>New pre-opportunity</div>
      <div style={{ fontSize: 12, color: t.textMuted }}>Demand you know about before it is in the CRM: an expected RFP, customer intel, a deal with another supplier. It gets a RouteBuilder ID now and is linked when it reaches the CRM.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        <label style={label}>Name *<input value={name} onChange={e => setName(e.target.value)} placeholder="Bank X APAC refresh" style={inputStyle(t)} /></label>
        <label style={label}>Customer<input value={customer} onChange={e => setCustomer(e.target.value)} style={inputStyle(t)} /></label>
        <label style={label}>Expected close
          <select value={quarter} onChange={e => setQuarter(e.target.value)} style={inputStyle(t)}>
            <option value="">Not set</option>{quarterOptions().map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </label>
        <label style={label}>Probability %<input value={prob} onChange={e => setProb(e.target.value)} inputMode="numeric" placeholder="e.g. 30" style={inputStyle(t)} /></label>
      </div>
      {viewer.roles.includes('infradev_nda') && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" checked={nda} onChange={e => setNda(e.target.checked)} /> 🔒 Deal under NDA
        </label>
      )}
      {viewer.needs_name && <div style={{ fontSize: 12, color: t.orange }}>Enter your name at the top first — it owns this deal.</div>}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => void create()} disabled={!name.trim() || saving} style={{ ...iconBtn(t, t.green), opacity: name.trim() ? 1 : 0.5 }}>
          {saving ? 'Creating…' : 'Create'}
        </button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
      </div>
    </div>
  )
}

// ── Target Sites ─────────────────────────────────────────────────────────────

function SitesTab({ t, phone, sites, viewer, onChanged }: {
  t: T; phone: boolean; sites: TargetSite[]; viewer: ForecastViewer; onChanged: (s: TargetSite[]) => void
}) {
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')

  async function remove(id: string) {
    setError(null)
    try { await api.deleteTargetSite(id); onChanged(sites.filter(s => s.id !== id)) }
    catch (e) { setError(errText(e)) }
  }

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 900 }}>
        <div style={{ fontSize: 12, color: t.textMuted }}>
          Places where we are not present but customers want service. Demand at a Target Site counts as unmet demand, and builds the case for popping out there.
        </div>
        {!creating && <button type="button" onClick={() => setCreating(true)} style={{ ...iconBtn(t, t.green), alignSelf: 'flex-start' }}>+ New Target Site</button>}
        {creating && (
          <TargetSiteForm onCancel={() => setCreating(false)}
            onCreated={s => { api.getTargetSites().then(onChanged).catch(() => onChanged([...sites, s])); setCreating(false) }} />
        )}
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {sites.length === 0 && !creating && <div style={{ fontSize: 12, color: t.textFaint }}>No Target Sites yet.</div>}
        {sites.map(s => (
          <div key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 11px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}><code style={{ fontSize: 11.5, color: t.blue }}>{s.id}</code> · {s.name}</div>
              <div style={{ fontSize: 11, color: t.textFaint }}>
                {[s.operator, s.city, s.country].filter(Boolean).join(' · ')} · {s.lat.toFixed(4)}, {s.lng.toFixed(4)}
                {s.nearest_on_net && <> · nearest on-net: {s.nearest_on_net.node_id} ({s.nearest_on_net.distance_km} km)</>}
              </div>
              {s.notes && <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>{s.notes}</div>}
            </div>
            {(seesAll || s.created_by === viewer.user) && (
              <button type="button" onClick={() => void remove(s.id)} style={iconBtn(t, t.red)}>Delete</button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
