/**
 * ForecastWorkspace — the Demand Forecast tool (Controls → Demand Forecast).
 * Spec: docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md.
 *
 * Tabs:
 *   Deals         opportunities and pre-opportunities, filtered by enrichment
 *                 level; the opportunity editor, Enrichment Wizard and Verify
 *   Analytics     demand over time, unmet demand, the demand map, price curves
 *   Linked deals  direct + indirect deals that are one need (Forecasting, InfraDev)
 *   Target Sites  places we are not present; promotion to a PoP
 *   CRM import    weekly snapshot upload with a preview (Forecasting, InfraDev)
 *   Settings      bands, currency, CRM columns, alias rules, roles
 *
 * Who you are decides what you see (spec §3), and the SERVER enforces it:
 *   Sales / Solutions — your own deals (plus aggregate charts)
 *   Forecasting       — every deal; NDA deals as quantities only
 *   InfraDev NDA      — everything
 * In admin-key deployments there is no per-user sign-in, so you type your
 * name once (it owns the deals you enter). "View as" lets someone with more
 * than one persona check what a lesser one sees — the server only ever
 * removes roles. It resets when the workspace closes.
 *
 * Enrichment (spec §4a): only verified and high-confidence automatic
 * solutions count. The Deals tab shows coverage and puts the work —
 * unenriched, low confidence, then high confidence to verify — first.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { api, setForecastIdentity } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, DealFilters, ForecastRole, ForecastSettings, ForecastViewer, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import {
  PHONE_PX, backdropStyle, closeBtnStyle, dialogStyle, headerShell, iconBtn, inputStyle, scrollerStyle, useEscapeKey, useMaxWidth,
} from '../fullViewChrome'
import { DealsTab } from './DealsTab'
import { TargetSiteForm } from './TargetSiteForm'
import { ROLE_LABEL, errText } from './forecastUi'

const AnalyticsTab = lazy(() => import('./AnalyticsTab').then(m => ({ default: m.AnalyticsTab })))
const QueueTab = lazy(() => import('./QueueTab').then(m => ({ default: m.QueueTab })))
const PipelineTab = lazy(() => import('./PipelineTab').then(m => ({ default: m.PipelineTab })))
const ImportTab = lazy(() => import('./ImportTab').then(m => ({ default: m.ImportTab })))
const LinkedTab = lazy(() => import('./LinkedTab').then(m => ({ default: m.LinkedTab })))
const LeadsTab = lazy(() => import('./LeadsTab').then(m => ({ default: m.LeadsTab })))
const SettingsTab = lazy(() => import('./SettingsTab').then(m => ({ default: m.SettingsTab })))

type T = ReturnType<typeof useTheme>
type Tab = 'deals' | 'queue' | 'pipeline' | 'analytics' | 'leads' | 'linked' | 'sites' | 'import' | 'settings'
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
  const [settings, setSettings] = useState<ForecastSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [focusDeal, setFocusDeal] = useState<string | null>(null)
  // How many deals are waiting on this person as architect (the tab's badge).
  const [queueCount, setQueueCount] = useState<number | null>(null)
  // "Show these deals" from Analytics opens the Deals tab with the same slice.
  const [dealFilters, setDealFilters] = useState<DealFilters | null>(null)

  // Identity headers go on every request; "view as" never outlives the workspace.
  useEffect(() => {
    setForecastIdentity(name, viewAs)
    api.forecastMe().then(setViewer).catch(e => setError(errText(e)))
    api.getTargetSites().then(setSites).catch(() => setSites([]))
    api.getForecastSettings().then(setSettings).catch(() => setSettings(null))
    api.getQueue('architect=me&limit=1').then(q => setQueueCount(q.counts.not_started + q.counts.needs_completing + q.counts.ready)).catch(() => setQueueCount(null))
  }, [name, viewAs])
  useEffect(() => () => setForecastIdentity(loadName(), ''), [])

  const onSiteCreated = useCallback((s: TargetSite) => {
    setSites(prev => [...prev.filter(x => x.id !== s.id), s])
  }, [])
  const ctx = useMemo(() => ({
    nodes, sites, onSiteCreated, currency: settings?.currency ?? 'USD',
    connected: new Set(segments.flatMap(s => [s.start_node_id, s.end_node_id])),
    nodesById: Object.fromEntries(nodes.map(n => [n.id, n])),
    sitesById: Object.fromEntries(sites.map(s => [s.id, s])),
    systemsById: Object.fromEntries(systems.map(s => [s.id, s])),
  }), [nodes, segments, sites, systems, onSiteCreated, settings?.currency])

  const saveName = (v: string) => {
    setName(v)
    try { localStorage.setItem(NAME_KEY, v) } catch { /* private mode */ }
  }

  const seesAll = !!viewer && (viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda'))
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'deals', label: 'Deals', show: true },
    { id: 'queue', label: queueCount ? `Enrichment queue (${queueCount})` : 'Enrichment queue', show: true },
    { id: 'pipeline', label: 'Enrichment pipeline', show: true },
    { id: 'analytics', label: 'Analytics', show: true },
    { id: 'leads', label: 'Leads & intel', show: true },
    { id: 'linked', label: 'Linked deals', show: seesAll },
    { id: 'sites', label: `Target Sites (${sites.filter(s => !s.promoted_to_node_id).length})`, show: true },
    { id: 'import', label: 'CRM import', show: seesAll },
    { id: 'settings', label: 'Settings', show: true },
  ]
  const identityKey = viewer ? viewer.user + '|' + viewer.roles.join() : ''

  return (
    <div role="presentation" style={backdropStyle(phone, Z)} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="Demand Forecast" className="rb-anim-pop" style={{ ...dialogStyle(t, phone, 1440), height: phone ? '100%' : '94vh' }}>
        <div style={headerShell(t, phone)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 20 }}>📈</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: t.text }}>Demand Forecast</div>
              <div style={{ fontSize: 11, color: t.textFaint }}>Opportunities, enrichment, unmet demand and Target Sites</div>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" style={{ ...closeBtnStyle(t, phone), marginLeft: 'auto' }}>×</button>
          </div>
          <IdentityBar t={t} viewer={viewer} name={name} onName={saveName} viewAs={viewAs} onViewAs={setViewAs} />
        </div>
        <div role="tablist" style={{ display: 'flex', gap: 2, padding: '0 12px', borderBottom: `1px solid ${t.border}`, background: t.bgDeep, overflowX: 'auto', flexShrink: 0 }}>
          {tabs.filter(x => x.show).map(x => (
            <button key={x.id} type="button" role="tab" onClick={() => setTab(x.id)} aria-selected={tab === x.id}
              style={{ padding: '9px 12px', background: 'none', border: 'none', borderBottom: `2px solid ${tab === x.id ? t.blue : 'transparent'}`, color: tab === x.id ? t.blue : t.textMuted, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
              {x.label}
            </button>
          ))}
        </div>
        {error && <div style={{ padding: '8px 16px', fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {/* Keyed on identity + personas: switching "view as" reloads from the
            server, so nothing a fuller persona loaded lingers on screen. */}
        <Suspense fallback={<div style={{ padding: 20, fontSize: 12, color: t.textFaint }}>Loading…</div>}>
          {viewer && tab === 'deals' && <DealsTab key={identityKey} viewer={viewer} ctx={ctx} focus={focusDeal} initialFilters={dealFilters} />}
          {viewer && tab === 'queue' && (
            <QueueTab key={identityKey} viewer={viewer} ctx={ctx} onCount={setQueueCount}
              onOpenDeal={id => { setFocusDeal(id); setDealFilters(null); setTab('deals') }} />
          )}
          {viewer && tab === 'pipeline' && (
            <PipelineTab key={identityKey} viewer={viewer} onShowDeals={f => { setDealFilters(f); setFocusDeal(null); setTab('deals') }}
              onOpenDeal={id => { setFocusDeal(id); setDealFilters(null); setTab('deals') }} />
          )}
          {viewer && tab === 'analytics' && (
            <AnalyticsTab key={identityKey} viewer={viewer} nodes={nodes} segments={segments} systems={systems} sites={sites}
              currency={settings?.currency ?? 'USD'} onOpenDeal={id => { setFocusDeal(id); setDealFilters(null); setTab('deals') }}
              onShowDeals={f => { setDealFilters(f); setFocusDeal(null); setTab('deals') }} />
          )}
          {viewer && tab === 'leads' && (
            <LeadsTab key={identityKey} viewer={viewer} onShowDeals={f => { setDealFilters(f); setFocusDeal(null); setTab('deals') }}
              onOpenDeal={id => { setFocusDeal(id); setDealFilters(null); setTab('deals') }} />
          )}
          {viewer && tab === 'linked' && <LinkedTab key={identityKey} />}
          {viewer && tab === 'sites' && <SitesTab t={t} phone={phone} sites={sites} viewer={viewer} nodes={nodes} onChanged={setSites} />}
          {viewer && tab === 'import' && <ImportTab key={identityKey} viewer={viewer} />}
          {viewer && tab === 'settings' && (
            <SettingsTab key={identityKey} viewer={viewer} settings={settings} onSettings={setSettings} nodes={nodes} sites={sites} systems={systems} />
          )}
        </Suspense>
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

// ── Target Sites ─────────────────────────────────────────────────────────────

function SitesTab({ t, phone, sites, viewer, nodes, onChanged }: {
  t: T; phone: boolean; sites: TargetSite[]; viewer: ForecastViewer; nodes: CableNode[]; onChanged: (s: TargetSite[]) => void
}) {
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')

  async function remove(id: string) {
    setError(null)
    try { await api.deleteTargetSite(id); onChanged(sites.filter(s => s.id !== id)) }
    catch (e) { setError(errText(e)) }
  }

  async function promote(id: string, nodeId: string) {
    setError(null)
    try {
      const updated = await api.promoteTargetSite(id, nodeId)
      onChanged(sites.map(s => (s.id === id ? { ...s, promoted_to_node_id: updated.promoted_to_node_id } : s)))
    } catch (e) { setError(errText(e)) }
  }

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 900 }}>
        <div style={{ fontSize: 12, color: t.textMuted }}>
          Places where we are not present but customers want service. Demand at a Target Site counts as unmet demand (no presence) and builds the case for popping out there. Once we are there, promote the site to its new PoP: its demand moves with it.
        </div>
        {!creating && <button type="button" onClick={() => setCreating(true)} style={{ ...iconBtn(t, t.green), alignSelf: 'flex-start' }}>+ New Target Site</button>}
        {creating && (
          <TargetSiteForm onCancel={() => setCreating(false)}
            onCreated={s => { api.getTargetSites().then(onChanged).catch(() => onChanged([...sites, s])); setCreating(false) }} />
        )}
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {sites.length === 0 && !creating && <div style={{ fontSize: 12, color: t.textFaint }}>No Target Sites yet.</div>}
        {sites.map(s => (
          <div key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 11px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, flexWrap: 'wrap', opacity: s.promoted_to_node_id ? 0.75 : 1 }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>
                <code style={{ fontSize: 11.5, color: t.blue }}>{s.id}</code> · {s.name}
                {s.promoted_to_node_id && <span style={{ fontSize: 11, color: t.green, marginLeft: 8 }}>● now PoP {s.promoted_to_node_id}</span>}
              </div>
              <div style={{ fontSize: 11, color: t.textFaint }}>
                {[s.operator, s.city, s.country].filter(Boolean).join(' · ')} · {s.lat.toFixed(4)}, {s.lng.toFixed(4)}
                {s.nearest_on_net && <> · nearest on-net: {s.nearest_on_net.node_id} ({s.nearest_on_net.distance_km} km)</>}
              </div>
              {s.notes && <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>{s.notes}</div>}
            </div>
            {seesAll && !s.promoted_to_node_id && <PromoteSite t={t} nodes={nodes} site={s} onPromote={nodeId => void promote(s.id, nodeId)} />}
            {(seesAll || s.created_by === viewer.user) && !s.promoted_to_node_id && (
              <button type="button" onClick={() => void remove(s.id)} style={iconBtn(t, t.red)}>Delete</button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function PromoteSite({ t, nodes, site, onPromote }: { t: T; nodes: CableNode[]; site: TargetSite; onPromote: (nodeId: string) => void }) {
  const [open, setOpen] = useState(false)
  const [nodeId, setNodeId] = useState('')
  const near = useMemo(() => nodes.filter(n => n.country === site.country)
    .sort((a, b) => Math.hypot(a.lat - site.lat, a.lng - site.lng) - Math.hypot(b.lat - site.lat, b.lng - site.lng)).slice(0, 12), [nodes, site])
  if (!open) return <button type="button" onClick={() => setOpen(true)} style={iconBtn(t, t.blue)} title="We are now present here">Promote to PoP…</button>
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <select value={nodeId} onChange={e => setNodeId(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto', maxWidth: 240 }} aria-label="PoP this site became">
        <option value="">PoP it became (create it in Reference Data first)…</option>
        {near.map(n => <option key={n.id} value={n.id}>{n.id} · {n.name}</option>)}
      </select>
      <button type="button" disabled={!nodeId} onClick={() => onPromote(nodeId)} style={{ ...iconBtn(t, nodeId ? t.green : undefined), opacity: nodeId ? 1 : 0.5 }}>Promote</button>
      <button type="button" onClick={() => setOpen(false)} style={iconBtn(t)}>Cancel</button>
    </span>
  )
}
