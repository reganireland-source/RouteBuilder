/**
 * ForecastWorkspace — the RouteDemand tool.
 * Spec: docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md.
 *
 * Two ways it is shown:
 *   embedded   the left panel of RouteDemand mode (a top-level mode beside
 *              RouteBuilder). The core map to its right draws the demand: the
 *              workspace owns the demand view and the open deal and publishes
 *              what to draw through `onMapLayer`; a small control card is
 *              portalled onto the map (`mapHost`).
 *   popup      a full-screen dialog — kept for the phone layout, which has no
 *              side panel.
 *
 * Tabs:
 *   Deals         opportunities and pre-opportunities, filtered by enrichment
 *                 level; the opportunity editor, Enrichment Wizard and Verify
 *   Analytics     demand over time, unmet demand, price curves (+ the map, in the popup)
 *   Linked deals  direct + indirect deals that are one need (Forecasting, InfraDev)
 *   Target Sites  places we are not present; promotion to a PoP
 *   Signals       manual leads by driver, watchlist, intel (optional)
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
import type { CableNode, CableSegment, CableSystem, DealFilters, ForecastOpportunity, ForecastRole, ForecastSettings, ForecastViewer, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import {
  PHONE_PX, backdropStyle, closeBtnStyle, dialogStyle, headerShell, iconBtn, inputStyle, scrollerStyle, useEscapeKey, useMaxWidth,
} from '../fullViewChrome'
import type { DemandLayerData } from '../DemandMapLayer'
import { DealsTab } from './DealsTab'
import { DemandMapControls } from './DemandMapControls'
import { DEFAULT_DEMAND_VIEW } from './demandView'
import type { DemandViewFilters } from './demandView'
import { NarrowContext } from './narrow'
import { useDemandMapLayer } from './useDemandMapLayer'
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

function workspaceTabs(embedded: boolean, queueCount: number | null, seesAll: boolean, siteCount: number): { id: Tab; label: string; show: boolean }[] {
  const queue = embedded ? 'Queue' : 'Enrichment queue'
  return [
    { id: 'deals', label: 'Deals', show: true },
    { id: 'queue', label: queueCount ? `${queue} (${queueCount})` : queue, show: true },
    { id: 'pipeline', label: embedded ? 'Pipeline' : 'Enrichment pipeline', show: true },
    { id: 'analytics', label: 'Analytics', show: true },
    { id: 'linked', label: 'Linked deals', show: seesAll },
    { id: 'sites', label: `Target Sites (${siteCount})`, show: true },
    { id: 'leads', label: 'Signals & intel', show: true },
    { id: 'import', label: 'CRM import', show: seesAll },
    { id: 'settings', label: 'Settings', show: true },
  ]
}

/** Hand the map layer to the app (and take it back off the map when this unmounts). */
function usePublishLayer(onMapLayer: ((l: DemandLayerData | null) => void) | undefined, layer: DemandLayerData | null) {
  useEffect(() => { onMapLayer?.(layer) }, [layer, onMapLayer])
  useEffect(() => () => onMapLayer?.(null), [onMapLayer])
}

/** Who is using this, the Target Sites, the settings and the architect's queue size.
 *  Identity headers go on every request; "view as" never outlives the workspace. */
function useForecastData(name: string, viewAs: string) {
  const [viewer, setViewer] = useState<ForecastViewer | null>(null)
  const [sites, setSites] = useState<TargetSite[]>([])
  const [settings, setSettings] = useState<ForecastSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  // How many deals are waiting on this person as architect (the tab's badge).
  const [queueCount, setQueueCount] = useState<number | null>(null)
  useEffect(() => {
    setForecastIdentity(name, viewAs)
    api.forecastMe().then(setViewer).catch(e => setError(errText(e)))
    api.getTargetSites().then(setSites).catch(() => setSites([]))
    api.getForecastSettings().then(setSettings).catch(() => setSettings(null))
    api.getQueue('architect=me&limit=1').then(q => setQueueCount(q.counts.not_started + q.counts.needs_completing + q.counts.ready)).catch(() => setQueueCount(null))
  }, [name, viewAs])
  useEffect(() => () => setForecastIdentity(loadName(), ''), [])
  return { viewer, sites, setSites, settings, setSettings, error, queueCount, setQueueCount }
}

const canSeeAll = (v: ForecastViewer | null) => !!v && (v.roles.includes('forecasting') || v.roles.includes('infradev_nda'))
const identityKeyOf = (v: ForecastViewer | null) => (v ? v.user + '|' + v.roles.join() : '')
const visibleName = (o: ForecastOpportunity | null) => (o && !o.redacted ? o.name : null)
/** The demand is drawn on the core map only while RouteDemand is embedded, showing, and signed in. */
const shows = (embedded: boolean, active: boolean, signedIn: unknown) => embedded && active && !!signedIn

function loadName(): string {
  try { return localStorage.getItem(NAME_KEY) ?? '' } catch { return '' }
}

export function ForecastWorkspace({ onClose, nodes, segments, systems, embedded = false, active = true, mapHost = null, onMapLayer }: {
  onClose: () => void
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
  /** Shown as RouteDemand's left panel instead of a popup. */
  embedded?: boolean
  /** False while another mode is showing (the workspace stays mounted to keep its place). */
  active?: boolean
  /** Where the map control card is drawn (the map area in App). */
  mapHost?: HTMLElement | null
  /** What the core map should draw for demand (null = nothing). */
  onMapLayer?: (layer: DemandLayerData | null) => void
}) {
  const t = useTheme()
  const phone = useMaxWidth(PHONE_PX)
  useEscapeKey(embedded ? () => undefined : onClose)
  const [name, setName] = useState(loadName)
  const [viewAs, setViewAs] = useState('')
  const [tab, setTab] = useState<Tab>('deals')
  const { viewer, sites, setSites, settings, setSettings, error, queueCount, setQueueCount } = useForecastData(name, viewAs)
  const [focusDeal, setFocusDeal] = useState<string | null>(null)
  // "Show these deals" from Analytics opens the Deals tab with the same slice.
  const [dealFilters, setDealFilters] = useState<DealFilters | null>(null)
  // The demand view drives both the Analytics charts and, when embedded, the core map.
  const [dv, setDv] = useState<DemandViewFilters>(DEFAULT_DEMAND_VIEW)
  const [qiWanted, setQiWanted] = useState<number | null>(null)
  const [openDeal, setOpenDeal] = useState<ForecastOpportunity | null>(null)
  const [pickedSegment, setPickedSegment] = useState<string | null>(null)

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

  const mapState = useDemandMapLayer({
    enabled: shows(embedded, active, viewer), dv, qiWanted, nodes, segments, sites, selected: openDeal, onPickSegment: setPickedSegment,
  })
  const layer = mapState.layer
  usePublishLayer(onMapLayer, shows(embedded, active, true) ? layer : null)
  const goDeal = (id: string) => { setFocusDeal(id); setDealFilters(null); setTab('deals') }

  const seesAll = canSeeAll(viewer)
  const tabs = workspaceTabs(embedded, queueCount, seesAll, sites.filter(x => !x.promoted_to_node_id).length)
  const identityKey = identityKeyOf(viewer)

  const tabBar = <TabBar t={t} tabs={tabs} tab={tab} onTab={setTab} />
  const content = (
    <>
      {error && <div style={{ padding: '8px 16px', fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {/* Keyed on identity + personas: switching "view as" reloads from the
          server, so nothing a fuller persona loaded lingers on screen. */}
      <Suspense fallback={<div style={{ padding: 20, fontSize: 12, color: t.textFaint }}>Loading…</div>}>
        {viewer && (
          <TabBody tab={tab} viewer={viewer} identityKey={identityKey} ctx={ctx} nodes={nodes} segments={segments} systems={systems}
            sites={sites} setSites={setSites} settings={settings} setSettings={setSettings} dv={dv} setDv={setDv} embedded={embedded}
            phone={phone} focusDeal={focusDeal} dealFilters={dealFilters} setOpenDeal={setOpenDeal} setQueueCount={setQueueCount}
            goDeal={goDeal} showDeals={f => { setDealFilters(f); setFocusDeal(null); setTab('deals') }} />
        )}
      </Suspense>
    </>
  )
  const identity = <IdentityBar t={t} viewer={viewer} name={name} onName={saveName} viewAs={viewAs} onViewAs={setViewAs} compact={embedded} />
  if (embedded) {
    const controls = active && (
      <DemandMapControls host={mapHost} dv={dv} setDv={setDv} state={mapState} setQi={setQiWanted}
        picked={pickedSegment} onClearPick={() => setPickedSegment(null)} onOpenDeal={goDeal} dealName={visibleName(openDeal)} />
    )
    return (
      <NarrowContext.Provider value>
        <div style={{ display: active ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <div style={{ padding: '0 14px 8px', flexShrink: 0 }}>{identity}</div>
          {tabBar}
          {content}
        </div>
        {controls}
      </NarrowContext.Provider>
    )
  }
  return <PopupShell t={t} phone={phone} onClose={onClose} identity={identity} tabBar={tabBar} content={content} />
}

/** The full-screen dialog form (used on phones, which have no side panel). */
function PopupShell({ t, phone, onClose, identity, tabBar, content }: {
  t: T; phone: boolean; onClose: () => void; identity: React.ReactNode; tabBar: React.ReactNode; content: React.ReactNode
}) {
  return (
    <div role="presentation" style={backdropStyle(phone, Z)} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="RouteDemand" className="rb-anim-pop" style={{ ...dialogStyle(t, phone, 1440), height: phone ? '100%' : '94vh' }}>
        <div style={headerShell(t, phone)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: 20 }}>📈</span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: t.text }}>RouteDemand</div>
              <div style={{ fontSize: 11, color: t.textFaint }}>Opportunities, enrichment, unmet demand and Target Sites</div>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" style={{ ...closeBtnStyle(t, phone), marginLeft: 'auto' }}>×</button>
          </div>
          {identity}
        </div>
        {tabBar}
        {content}
      </div>
    </div>
  )
}

function TabBar({ t, tabs, tab, onTab }: { t: T; tabs: { id: Tab; label: string; show: boolean }[]; tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <div role="tablist" style={{ display: 'flex', gap: 2, padding: '0 12px', borderBottom: `1px solid ${t.border}`, background: t.bgDeep, overflowX: 'auto', flexShrink: 0 }}>
      {tabs.filter(x => x.show).map(x => (
        <button key={x.id} type="button" role="tab" onClick={() => onTab(x.id)} aria-selected={tab === x.id}
          style={{ padding: '9px 12px', background: 'none', border: 'none', borderBottom: `2px solid ${tab === x.id ? t.blue : 'transparent'}`, color: tab === x.id ? t.blue : t.textMuted, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
          {x.label}
        </button>
      ))}
    </div>
  )
}

type Ctx = Parameters<typeof DealsTab>[0]['ctx']

/** The body of the active tab. Keyed on identity + personas: switching "view as"
 *  reloads from the server, so nothing a fuller persona loaded lingers on screen. */
function TabBody(p: {
  tab: Tab; viewer: ForecastViewer; identityKey: string; ctx: Ctx
  nodes: CableNode[]; segments: CableSegment[]; systems: CableSystem[]
  sites: TargetSite[]; setSites: (s: TargetSite[]) => void
  settings: ForecastSettings | null; setSettings: (s: ForecastSettings | null) => void
  dv: DemandViewFilters; setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>
  embedded: boolean; phone: boolean; focusDeal: string | null; dealFilters: DealFilters | null
  setOpenDeal: (o: ForecastOpportunity | null) => void; setQueueCount: (n: number | null) => void
  goDeal: (id: string) => void; showDeals: (f: DealFilters) => void
}) {
  const t = useTheme()
  const { tab, viewer, identityKey: key } = p
  switch (tab) {
    case 'deals': return <DealsTab key={key} viewer={viewer} ctx={p.ctx} focus={p.focusDeal} initialFilters={p.dealFilters} onDealChange={p.setOpenDeal} />
    case 'queue': return <QueueTab key={key} viewer={viewer} ctx={p.ctx} onCount={p.setQueueCount} onOpenDeal={p.goDeal} />
    case 'pipeline': return <PipelineTab key={key} viewer={viewer} onShowDeals={p.showDeals} onOpenDeal={p.goDeal} />
    case 'analytics': return (
      <AnalyticsTab key={key} viewer={viewer} nodes={p.nodes} segments={p.segments} systems={p.systems} sites={p.sites}
        currency={p.settings?.currency ?? 'USD'} onOpenDeal={p.goDeal} f={p.dv} setF={p.setDv} embedded={p.embedded} onShowDeals={p.showDeals} />
    )
    case 'leads': return <LeadsTab key={key} viewer={viewer} onShowDeals={p.showDeals} onOpenDeal={p.goDeal} />
    case 'linked': return <LinkedTab key={key} />
    case 'sites': return <SitesTab t={t} phone={p.phone || p.embedded} sites={p.sites} viewer={viewer} nodes={p.nodes} onChanged={p.setSites} />
    case 'import': return <ImportTab key={key} viewer={viewer} />
    default: return <SettingsTab key={key} viewer={viewer} settings={p.settings} onSettings={p.setSettings} nodes={p.nodes} sites={p.sites} systems={p.systems} />
  }
}

function IdentityBar({ t, viewer, name, onName, viewAs, onViewAs, compact = false }: {
  t: T; viewer: ForecastViewer | null; name: string; onName: (v: string) => void; viewAs: string; onViewAs: (v: string) => void; compact?: boolean
}) {
  const [draft, setDraft] = useState(name)
  if (!viewer) return null
  const roles = viewer.roles
  const allRoles: ForecastRole[] = ['sales', 'forecasting', 'infradev_nda']
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: compact ? 0 : 8, width: '100%' }}>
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
