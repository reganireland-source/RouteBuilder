/**
 * DemandShell — the RouteForecaster application, full screen.
 * Spec: docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md (§28).
 *
 * RouteForecaster is a separate application in the RouteSuite (its own page, forecaster.html),
 * at the same level as RouteBuilder. It shares the infrastructure — sign-in, the API,
 * the network reference data, the theme and the map component — but none of
 * RouteBuilder's route-design screens. To see a circuit it hands off to RouteBuilder.
 *
 * Layout: a header (app name, suite links, who you are), a navigation rail, and one page
 * at a time using the full width:
 *   Overview   Dashboard · Map · Analytics
 *   Work       Deals · Enrichment queue · Auto-enrichment · Pipeline · Linked deals · Signals & intel
 *   Reference  Target Sites · InfraDev NDA Cables · Cable wizard · Master export
 *   Admin      CRM import · Unmapped Node Codes · Settings
 * The current page is kept in the URL hash, so a reload (or a link from RouteBuilder)
 * lands where you were.
 *
 * Who you are decides what you see (spec §3) and the SERVER enforces it. In admin-key
 * deployments there is no per-user sign-in, so you type your name once; "View as" lets
 * someone with several personas check what a lesser one sees.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, setForecastIdentity } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, DealFilters, ForecastOpportunity, ForecastRole, ForecastSettings, ForecastViewer, Route, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import { useAuth } from '../../context/AuthContext'
import { PHONE_PX, inputStyle, useMaxWidth } from '../fullViewChrome'
import type { DemandLayerData } from '../DemandMapLayer'
import { DealsTab } from './DealsTab'
import { DEFAULT_DEMAND_VIEW } from './demandView'
import type { CarryKind } from './DemandMapControls'
import type { MapView } from './MapPage'
import type { AddToSolutionNote } from '../../utils/demandHandoff'
import type { DemandViewFilters } from './demandView'
import { NarrowContext } from './narrow'
import { SearchRefsContext } from './searchRefs'
import type { SearchRefs } from './searchRefs'
import { NavIcon } from './NavIcon'
import { AdminBar } from '../AdminBar'
import { HealthBar } from '../HealthBar'
import { NdaCablesTab } from './NdaCablesTab'
import { SitesTab } from './SitesTab'
import { EMPTY_FILTERS, ROLE_LABEL, errText } from './forecastUi'

const DashboardTab = lazy(() => import('./DashboardTab').then(m => ({ default: m.DashboardTab })))
const MapPage = lazy(() => import('./MapPage').then(m => ({ default: m.MapPage })))
const AnalyticsTab = lazy(() => import('./AnalyticsTab').then(m => ({ default: m.AnalyticsTab })))
const QueueTab = lazy(() => import('./QueueTab').then(m => ({ default: m.QueueTab })))
const PipelineTab = lazy(() => import('./PipelineTab').then(m => ({ default: m.PipelineTab })))
const ImportTab = lazy(() => import('./ImportTab').then(m => ({ default: m.ImportTab })))
const ExportTab = lazy(() => import('./ExportTab').then(m => ({ default: m.ExportTab })))
const LinkedTab = lazy(() => import('./LinkedTab').then(m => ({ default: m.LinkedTab })))
const LeadsTab = lazy(() => import('./LeadsTab').then(m => ({ default: m.LeadsTab })))
const CableWizard = lazy(() => import('../cablewizard/CableWizard').then(m => ({ default: m.CableWizard })))
const EnrichmentStatusTab = lazy(() => import('./EnrichmentStatusTab').then(m => ({ default: m.EnrichmentStatusTab })))
const UnmappedCodesTab = lazy(() => import('./UnmappedCodesTab').then(m => ({ default: m.UnmappedCodesTab })))
const SettingsTab = lazy(() => import('./SettingsTab').then(m => ({ default: m.SettingsTab })))

type T = ReturnType<typeof useTheme>
export type Page = 'dashboard' | 'map' | 'analytics' | 'deals' | 'queue' | 'enrichment' | 'pipeline' | 'linked' | 'leads' | 'sites' | 'nda' | 'cables' | 'export' | 'import' | 'codes' | 'settings'
const PAGES: Page[] = ['dashboard', 'map', 'analytics', 'deals', 'queue', 'enrichment', 'pipeline', 'linked', 'leads', 'sites', 'nda', 'cables', 'export', 'import', 'codes', 'settings']
const NAME_KEY = 'rb.forecastUser'
/** sessionStorage key for where you were, saved when you leave for RouteBuilder to look at a circuit. */
const SAVED_KEY = 'rb.demandState'

interface Saved { page: Page; focusDeal: string | null; dealFilters: DealFilters | null; dv: DemandViewFilters; openDealId: string | null }

/** Where you were before jumping to RouteBuilder — read once on arrival, cleared after the first paint. */
function loadSaved(): Saved | null {
  try {
    const raw = sessionStorage.getItem(SAVED_KEY)
    if (!raw) return null
    // Filters saved before a filter existed lack its key; fill them in so an old note never breaks a new page.
    const saved = JSON.parse(raw) as Saved
    return { ...saved, dealFilters: saved.dealFilters ? { ...EMPTY_FILTERS, ...saved.dealFilters } : saved.dealFilters,
      dv: saved.dv ? { ...saved.dv, slice: { ...EMPTY_FILTERS, ...saved.dv.slice } } : saved.dv }
  } catch { return null }
}

/** `refdata` is not a page: it opens the standard Reference Data manager over whatever page is showing. */
interface NavItem { id: Page | 'refdata'; label: string; show: boolean; badge?: number | null }
interface NavGroup { title: string; items: NavItem[] }

function loadName(): string {
  try { return localStorage.getItem(NAME_KEY) ?? '' } catch { return '' }
}

function pageFromHash(): Page {
  const h = window.location.hash.replace('#', '') as Page
  return PAGES.includes(h) ? h : 'dashboard'
}

const canSeeAll = (v: ForecastViewer | null) => !!v && (v.roles.includes('forecasting') || v.roles.includes('infradev_nda'))
const identityKeyOf = (v: ForecastViewer | null) => (v ? v.user + '|' + v.roles.join() : '')

/** Who is using this, the Target Sites, the settings and the architect's queue size.
 *  Identity headers go on every request; "view as" never outlives the page. */
function useForecastData(name: string, viewAs: string, isAdmin: boolean) {
  const [viewer, setViewer] = useState<ForecastViewer | null>(null)
  const [sites, setSites] = useState<TargetSite[]>([])
  const [settings, setSettings] = useState<ForecastSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [queueCount, setQueueCount] = useState<number | null>(null)
  useEffect(() => {
    setForecastIdentity(name, viewAs)
    api.forecastMe().then(setViewer).catch(e => setError(errText(e)))
    api.getTargetSites().then(setSites).catch(() => setSites([]))
    api.getForecastSettings().then(setSettings).catch(() => setSettings(null))
    api.getQueue('architect=me&limit=1').then(q => setQueueCount(q.counts.not_started + q.counts.needs_completing + q.counts.ready)).catch(() => setQueueCount(null))
  // isAdmin: unlocking (or locking) admin mode changes who the server sees, so the roles and everything that follows from them are read again.
  }, [name, viewAs, isAdmin])
  useEffect(() => () => setForecastIdentity(loadName(), ''), [])
  return { viewer, sites, setSites, settings, setSettings, error, queueCount, setQueueCount }
}

/** How many node codes from the feasibility import are still unmapped (the badge on the Unmapped Node Codes page); only for those who see it. */
function useOpenCodes(seesAll: boolean, identityKey: string) {
  const [open, setOpen] = useState<number | null>(null)
  useEffect(() => {
    if (!seesAll) return
    let alive = true
    api.getUnmappedCodes('open', '', 1).then(r => { if (alive) setOpen(r.counts.open) }).catch(() => { if (alive) setOpen(null) })
    return () => { alive = false }
  }, [seesAll, identityKey])
  return [seesAll ? open : null, setOpen] as const
}

/** How many opportunities wait for auto-enrichment (the badge on the Auto-enrichment page); only for those who see it. */
function usePendingEnrichment(seesAll: boolean, identityKey: string) {
  const [pending, setPending] = useState<number | null>(null)
  useEffect(() => {
    if (!seesAll) return
    let alive = true
    api.getEnrichmentStatus().then(r => { if (alive) setPending(r.counts.pending) }).catch(() => { if (alive) setPending(null) })
    return () => { alive = false }
  }, [seesAll, identityKey])
  return [seesAll ? pending : null, setPending] as const
}

function navFor(seesAll: boolean, seesNda: boolean, queueCount: number | null, siteCount: number, codesOpen: number | null, pending: number | null): NavGroup[] {
  return [
    { title: 'Overview', items: [
      { id: 'dashboard', label: 'Dashboard', show: true },
      { id: 'map', label: 'Map', show: true },
      { id: 'analytics', label: 'Analytics', show: true },
    ] },
    { title: 'Work', items: [
      { id: 'deals', label: 'Deals', show: true },
      { id: 'queue', label: 'Enrichment queue', show: true, badge: queueCount },
      { id: 'enrichment', label: 'Auto-enrichment', show: seesAll, badge: pending },
      { id: 'pipeline', label: 'Pipeline', show: true },
      { id: 'linked', label: 'Linked deals', show: seesAll },
      { id: 'leads', label: 'Signals & intel', show: true },
    ] },
    { title: 'Reference', items: [
      { id: 'sites', label: 'Target Sites', show: true, badge: siteCount },
      { id: 'nda', label: 'InfraDev NDA Cables', show: seesNda },
      { id: 'cables', label: 'Cable wizard', show: seesAll },
      { id: 'export', label: 'Master export', show: true },
      { id: 'refdata', label: 'Ref data', show: true },
    ] },
    { title: 'Admin', items: [
      { id: 'import', label: 'CRM import', show: seesAll },
      { id: 'codes', label: 'Unmapped Node Codes', show: seesAll, badge: codesOpen },
      { id: 'settings', label: 'Settings', show: true },
    ] },
  ]
}

export function DemandShell({ nodes, segments, systems, renderMap, themeButton, onViewRoute, onAddToSolution, onOpenGuide, onOpenRefData, onNetworkChanged, mapsProvider }: {
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
  /** Which basemap the Maps health dot checks (the app config's maps_provider). */
  mapsProvider?: 'osm' | 'google'
  /** The shared map component, drawing the given demand layer (supplied by the page that mounts the shell). */
  renderMap: (layer: DemandLayerData | null, view: MapView) => React.ReactNode
  /** The theme toggle, supplied by the page that owns the theme. */
  themeButton: React.ReactNode
  /** Hand a circuit's route to RouteBuilder to look at it there. */
  onViewRoute: (route: Route, label: string) => void
  /** Hand a solution to RouteBuilder to pick its circuit options ("Full select"); it comes back here after. */
  onAddToSolution: (note: Omit<AddToSolutionNote, 'back'>) => void
  /** Open the guide's "How demand works" page. */
  onOpenGuide?: (page?: number) => void
  /** Open the standard Reference Data manager (as RouteBuilder's Controls menu does). */
  onOpenRefData?: () => void
  /** The network was changed here (the Cable Wizard published a cable): re-read nodes, segments and systems. */
  onNetworkChanged?: () => void
}) {
  const t = useTheme()
  const phone = useMaxWidth(PHONE_PX)
  const { isAdmin } = useAuth()
  const [name, setName] = useState(loadName)
  const [viewAs, setViewAs] = useState('')
  const [saved] = useState(loadSaved)
  const [page, setPageState] = useState<Page>(pageFromHash)
  const { viewer, sites, setSites, settings, setSettings, error, queueCount, setQueueCount } = useForecastData(name, viewAs, isAdmin)
  const [focusDeal, setFocusDeal] = useState<string | null>(saved?.focusDeal ?? null)
  const [dealFilters, setDealFilters] = useState<DealFilters | null>(saved?.dealFilters ?? null)
  const [dv, setDv] = useState<DemandViewFilters>(saved?.dv ?? DEFAULT_DEMAND_VIEW)
  const [openDeal, setOpenDeal] = useState<ForecastOpportunity | null>(null)
  const liveFilters = useRef<DealFilters | null>(null)       // the Deals list's filters right now

  // Arrived back from RouteBuilder: forget the saved note (it has been used), and bring back the deal
  // that was being drawn on the map.
  useEffect(() => {
    if (!saved) return
    try { sessionStorage.removeItem(SAVED_KEY) } catch { /* private mode */ }
    if (saved.openDealId) api.getForecastOpportunity(saved.openDealId).then(setOpenDeal).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const go = useCallback((p: Page) => {
    setPageState(p)
    try { window.history.replaceState(null, '', `#${p}`) } catch { /* sandboxed */ }
  }, [])
  const onNav = (id: Page | 'refdata') => { if (id === 'refdata') onOpenRefData?.(); else go(id) }
  useEffect(() => {
    const on = () => setPageState(pageFromHash())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])

  const onSiteCreated = useCallback((s: TargetSite) => { setSites(prev => [...prev.filter(x => x.id !== s.id), s]) }, [setSites])
  const ctx = useMemo(() => ({
    nodes, segments, segmentNames: Object.fromEntries(segments.map(s => [s.id, s.name])), sites, onSiteCreated, currency: settings?.currency ?? 'USD',
    canNda: !!viewer?.roles.includes('infradev_nda'),
    connected: new Set(segments.flatMap(s => [s.start_node_id, s.end_node_id])),
    nodesById: Object.fromEntries(nodes.map(n => [n.id, n])),
    sitesById: Object.fromEntries(sites.map(s => [s.id, s])),
    systemsById: Object.fromEntries(systems.map(s => [s.id, s])),
  }), [nodes, segments, sites, systems, onSiteCreated, settings?.currency, viewer])

  // What the smart search can suggest besides the deals' own values: cables and places from the network.
  const searchRefs = useMemo<SearchRefs>(() => ({
    systems: systems.map(s => ({ id: s.id, name: s.name })),
    segments: segments.map(s => ({ id: s.id, name: s.name, system_id: s.system_id })),
    cities: nodes.filter(n => n.city && n.country).map(n => ({ city: n.city!, country: n.country })),
    pops: nodes.filter(n => n.type.includes('pop') || n.type === 'landing_station').map(n => ({ id: n.id, name: n.name, city: n.city ?? '', country: n.country, kind: n.type === 'landing_station' ? 'CLS' as const : 'POP' as const })),
  }), [nodes, segments, systems])

  const saveName = (v: string) => {
    setName(v)
    try { localStorage.setItem(NAME_KEY, v) } catch { /* private mode */ }
  }
  const seesAll = canSeeAll(viewer)
  const identityKey = identityKeyOf(viewer)
  const [codesOpen, setCodesOpen] = useOpenCodes(seesAll, identityKey)
  const [pendingEnrich, setPendingEnrich] = usePendingEnrichment(seesAll, identityKey)
  const status = <StatusFooter dataLoaded={nodes.length > 0} mapsProvider={mapsProvider} />
  const nav = navFor(seesAll, !!viewer?.roles.includes('infradev_nda'), queueCount, sites.filter(s => !s.promoted_to_node_id).length, codesOpen, pendingEnrich)
  // Leaving for RouteBuilder to look at a circuit: remember the page, the open deal and its filters so that
  // "Back to RouteForecaster" there lands exactly here.
  const leaveForRouteBuilder = () => {
    const state: Saved = { page, focusDeal: openDeal?.id ?? focusDeal, dealFilters: liveFilters.current ?? dealFilters, dv, openDealId: openDeal?.id ?? null }
    try { sessionStorage.setItem(SAVED_KEY, JSON.stringify(state)) } catch { /* private mode */ }
  }
  const viewRoute = (route: Route, label: string) => { leaveForRouteBuilder(); onViewRoute(route, label) }
  const fullSelect = (note: Omit<AddToSolutionNote, 'back'>) => { leaveForRouteBuilder(); onAddToSolution(note) }
  const goDeal = (id: string) => { setFocusDeal(id); setDealFilters(null); go('deals') }
  const showDeals = (f: DealFilters) => { setDealFilters(f); setFocusDeal(null); go('deals') }
  // A cable picked on the map, carried across: onto the Deals list (open deals that run over it),
  // or onto the demand view's slice so the Dashboard, Analytics and the map all follow it.
  const carry = (kind: CarryKind, filter: Partial<DealFilters>) => {
    if (kind === 'deals') { showDeals({ ...EMPTY_FILTERS, ...dv.slice, scope: 'all', status: dv.slice.status.length ? dv.slice.status : ['open'], ...filter }); return }
    setDv(prev => { const slice = { ...prev.slice, ...filter }; return { ...prev, slice, sliceKey: JSON.stringify(slice) } })
    go('dashboard')
  }

  const body = viewer && (
    <PageBody page={page} viewer={viewer} identityKey={identityKey} ctx={ctx} nodes={nodes} segments={segments} systems={systems}
      sites={sites} setSites={setSites} settings={settings} setSettings={setSettings} dv={dv} setDv={setDv}
      focusDeal={focusDeal} dealFilters={dealFilters} openDeal={openDeal} setOpenDeal={setOpenDeal} setQueueCount={setQueueCount} setCodesOpen={setCodesOpen} setPendingEnrich={setPendingEnrich}
      goDeal={goDeal} showDeals={showDeals} go={go} onNetworkChanged={onNetworkChanged} renderMap={renderMap} onViewRoute={viewRoute} onFullSelect={fullSelect} onCarry={carry} onFiltersChange={f => { liveFilters.current = f }} />
  )

  return (
    <NarrowContext.Provider value={phone}>
      <SearchRefsContext.Provider value={searchRefs}>
      <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: t.bgBase, color: t.text, fontFamily: 'inherit', fontVariantNumeric: 'tabular-nums' }}>
        <a href="#main" onClick={e => { e.preventDefault(); document.getElementById('main')?.focus() }} className="rb-skip">Skip to content</a>
        <Header t={t} phone={phone} viewer={viewer} name={name} onName={saveName} viewAs={viewAs} onViewAs={setViewAs} themeButton={themeButton} onGuide={onOpenGuide} />
        {phone && <PhoneNav t={t} nav={nav} page={page} go={onNav} />}
        <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
          {!phone && <Rail t={t} nav={nav} page={page} go={onNav} footer={status} />}
          <main id="main" tabIndex={-1} style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            {error && <div role="alert" style={{ padding: '8px 16px', fontSize: 12, color: t.red }}>⚠ {error}</div>}
            <PageTitle t={t} page={page} phone={phone} />
            <Suspense fallback={<div style={{ padding: 20, fontSize: 12, color: t.textFaint }}>Loading…</div>}>{body}</Suspense>
          </main>
        </div>
        {phone && page === 'settings' && status}
      </div>
      </SearchRefsContext.Provider>
    </NarrowContext.Provider>
  )
}

// Every page has one heading. The Dashboard draws its own (beside its controls); the Map and Deals pages need
// every pixel, so theirs is there for screen readers only.
const PAGE_TITLE: Record<Page, string> = {
  dashboard: 'Dashboard', map: 'Demand map', analytics: 'Analytics', deals: 'Deals', queue: 'Enrichment queue', enrichment: 'Auto-enrichment', pipeline: 'Pipeline',
  linked: 'Linked deals', leads: 'Signals & intel', sites: 'Target Sites', nda: 'InfraDev NDA Cables', cables: 'Cable wizard', export: 'Master export', import: 'CRM import', codes: 'Unmapped Node Codes', settings: 'Settings',
}
const SR_ONLY: React.CSSProperties = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

function PageTitle({ t, page, phone }: { t: T; page: Page; phone: boolean }) {
  if (page === 'dashboard') return null
  const quiet = page === 'map' || page === 'deals'
  return <h1 style={quiet ? SR_ONLY : { margin: 0, padding: phone ? '10px 12px 0' : '14px 16px 0', fontSize: 18, fontWeight: 700, color: t.text, flexShrink: 0 }}>{PAGE_TITLE[page]}</h1>
}

// ── Chrome ───────────────────────────────────────────────────────────────────

function Header({ t, phone, viewer, name, onName, viewAs, onViewAs, themeButton, onGuide }: {
  t: T; phone: boolean; viewer: ForecastViewer | null; name: string; onName: (v: string) => void; viewAs: string; onViewAs: (v: string) => void; themeButton: React.ReactNode
  /** Open the guide: no page = the overview (the logo, as in RouteBuilder); 11 = Demand Logic (How it works). */
  onGuide?: (page?: number) => void
}) {
  const link: React.CSSProperties = { fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', textDecoration: 'none', padding: '5px 9px', borderRadius: 4, whiteSpace: 'nowrap', border: `1px solid ${t.border}`, color: t.textMuted }
  // As in RouteBuilder, the logo and name open the platform guide (its overview).
  const logoBody = (
    <>
      <img src="/favicon.svg" alt="" style={{ width: 26, height: 26 }} />
      <div style={{ lineHeight: 1.15, textAlign: 'left' }}>
        <div style={{ fontSize: 17, fontWeight: 800, color: t.text }}>RouteForecaster</div>
        {!phone && <div style={{ fontSize: 11, color: t.textFaint }}>Demand forecasting · RouteSuite</div>}
      </div>
    </>
  )
  const logo = onGuide
    ? <button type="button" onClick={() => onGuide()} title="Open platform guide" aria-label="Open platform guide" style={{ display: 'flex', alignItems: 'center', gap: 9, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit' }}>{logoBody}</button>
    : <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>{logoBody}</div>
  const builder = (
    <>
      <a href="/" style={link} title="Open RouteBuilder to design or look at routes">RouteBuilder ↗</a>
      {onGuide && <button type="button" onClick={() => onGuide(11)} style={{ ...link, background: 'none', cursor: 'pointer', fontFamily: 'inherit' }} title="Pictures of how demand is built, added up and drilled into">How it works</button>}
    </>
  )
  const identity = <IdentityBar t={t} phone={phone} viewer={viewer} name={name} onName={onName} viewAs={viewAs} onViewAs={onViewAs} />
  // A phone gets two compact rows (the app and its way out; who you are) instead of a wrapped pile.
  if (phone) {
    return (
      <header style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 12px', borderBottom: `1px solid ${t.border}`, background: t.bgPanel, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{logo}<span style={{ flex: 1 }} />{builder}{themeButton}</div>
        {identity}
      </header>
    )
  }
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '8px 16px', borderBottom: `1px solid ${t.border}`, background: t.bgPanel, flexShrink: 0 }}>
      {logo}
      <a href="/suite.html" style={link} title="Back to the RouteSuite portal">RouteSuite ↗</a>
      {builder}
      <span style={{ flex: 1 }} />
      {identity}
      {themeButton}
    </header>
  )
}

/** The same admin lock and system-health strip RouteBuilder carries at the foot of its left panel. */
function StatusFooter({ dataLoaded, mapsProvider }: { dataLoaded: boolean; mapsProvider?: 'osm' | 'google' }) {
  return (
    <div style={{ flexShrink: 0 }}>
      <AdminBar />
      <HealthBar dataLoaded={dataLoaded} mapsProvider={mapsProvider} />
    </div>
  )
}

function Rail({ t, nav, page, go, footer }: { t: T; nav: NavGroup[]; page: Page; go: (p: Page | 'refdata') => void; footer: React.ReactNode }) {
  return (
    <div style={{ width: 208, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0, borderRight: `1px solid ${t.border}`, background: t.bgPanel }}>
    <nav aria-label="RouteForecaster" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 12 }}>
      {nav.map(g => {
        const items = g.items.filter(i => i.show)
        if (!items.length) return null
        return (
          <div key={g.title}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase', color: t.textFaint, padding: '0 8px 4px' }}>{g.title}</div>
            {items.map(i => (
              <button key={i.id} type="button" onClick={() => go(i.id)} aria-current={page === i.id ? 'page' : undefined}
                style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left', padding: '7px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: page === i.id ? 700 : 500,
                  background: page === i.id ? t.blue + '22' : 'transparent', color: page === i.id ? t.blue : t.text }}>
                <NavIcon id={i.id} />
                <span style={{ flex: 1 }}>{i.label}</span>
                {!!i.badge && <span style={{ fontSize: 11, fontWeight: 700, padding: '0 7px', borderRadius: 8, background: t.bgDeep, color: t.textMuted, fontVariantNumeric: 'tabular-nums' }}>{i.badge}</span>}
              </button>
            ))}
          </div>
        )
      })}
    </nav>
    {footer}
    </div>
  )
}

function PhoneNav({ t, nav, page, go }: { t: T; nav: NavGroup[]; page: Page; go: (p: Page | 'refdata') => void }) {
  return (
    <nav aria-label="RouteForecaster" style={{ display: 'flex', gap: 2, overflowX: 'auto', padding: '0 8px', borderBottom: `1px solid ${t.border}`, background: t.bgDeep, flexShrink: 0 }}>
      {nav.flatMap(g => g.items).filter(i => i.show).map(i => (
        <button key={i.id} type="button" onClick={() => go(i.id)} aria-current={page === i.id ? 'page' : undefined}
          style={{ padding: '9px 11px', background: 'none', border: 'none', borderBottom: `2px solid ${page === i.id ? t.blue : 'transparent'}`, color: page === i.id ? t.blue : t.textMuted, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap' }}>
          {i.label}{i.badge ? ` (${i.badge})` : ''}
        </button>
      ))}
    </nav>
  )
}

function IdentityBar({ t, phone, viewer, name, onName, viewAs, onViewAs }: {
  t: T; phone: boolean; viewer: ForecastViewer | null; name: string; onName: (v: string) => void; viewAs: string; onViewAs: (v: string) => void
}) {
  const [draft, setDraft] = useState(name)
  if (!viewer) return null
  const roles = viewer.roles
  const allRoles: ForecastRole[] = ['sales', 'forecasting', 'infradev_nda']
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: phone ? 'nowrap' : 'wrap' }}>
      {viewer.mode === 'admin_key' && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: t.textFaint, flex: phone ? 1 : undefined, minWidth: 0 }}>
          {!phone && 'Your name'}
          <input aria-label="Your name" value={draft} onChange={e => setDraft(e.target.value)} onBlur={() => onName(draft)}
            onKeyDown={e => { if (e.key === 'Enter') onName(draft) }} placeholder={phone ? 'Your name (to save)' : 'needed to save'}
            style={{ ...inputStyle(t), width: phone ? '100%' : 150, flex: '0 0 auto', borderColor: viewer.needs_name ? t.orange : t.border }} />
        </label>
      )}
      {!phone && (
        <div role="group" aria-label="Your access" title="What you can see and do here" style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {roles.length === 0 && <span style={{ fontSize: 11, color: t.red }}>No forecasting role</span>}
          {roles.map(r => (
            <span key={r} style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10, color: t.textMuted, background: t.bgDeep }}>{ROLE_LABEL[r]}</span>
          ))}
        </div>
      )}
      {(roles.length > 1 || viewAs) && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: t.textFaint }}>
          {!phone && 'View as'}
          <select aria-label="View as" value={viewAs} onChange={e => onViewAs(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
            <option value="">All my roles</option>
            {allRoles.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </label>
      )}
    </div>
  )
}

// ── Pages ────────────────────────────────────────────────────────────────────

type Ctx = Parameters<typeof DealsTab>[0]['ctx']

function PageBody(p: {
  page: Page; viewer: ForecastViewer; identityKey: string; ctx: Ctx
  nodes: CableNode[]; segments: CableSegment[]; systems: CableSystem[]
  sites: TargetSite[]; setSites: (s: TargetSite[]) => void
  settings: ForecastSettings | null; setSettings: (s: ForecastSettings | null) => void
  dv: DemandViewFilters; setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>
  focusDeal: string | null; dealFilters: DealFilters | null
  openDeal: ForecastOpportunity | null; setOpenDeal: (o: ForecastOpportunity | null) => void
  setQueueCount: (n: number | null) => void
  setCodesOpen: (n: number | null) => void
  setPendingEnrich: (n: number | null) => void
  goDeal: (id: string) => void; showDeals: (f: DealFilters) => void; go: (p: Page) => void
  renderMap: (layer: DemandLayerData | null, view: MapView) => React.ReactNode
  onViewRoute: (route: Route, label: string) => void
  onCarry: (kind: CarryKind, filter: Partial<DealFilters>) => void
  onFiltersChange: (f: DealFilters) => void
  onFullSelect: (note: Omit<AddToSolutionNote, 'back'>) => void
  onNetworkChanged?: () => void
}) {
  const t = useTheme()
  const { page, viewer, identityKey: key } = p
  switch (page) {
    case 'dashboard': return <DashboardTab key={key} viewer={viewer} dv={p.dv} setDv={p.setDv} onShowDeals={p.showDeals} onGo={p.go} />
    case 'map': return <MapPage renderMap={p.renderMap} dv={p.dv} setDv={p.setDv} nodes={p.nodes} segments={p.segments} systems={p.systems} sites={p.sites} deal={p.openDeal} onClearDeal={() => p.setOpenDeal(null)} onOpenDeal={p.goDeal} onCarry={p.onCarry} people={canSeeAll(viewer)} />
    case 'analytics': return (
      <AnalyticsTab key={key} viewer={viewer} nodes={p.nodes} segments={p.segments} systems={p.systems} sites={p.sites}
        currency={p.settings?.currency ?? 'USD'} onOpenDeal={p.goDeal} f={p.dv} setF={p.setDv} embedded onShowDeals={p.showDeals} />
    )
    case 'deals': return (
      <DealsTab key={key} viewer={viewer} ctx={p.ctx} focus={p.focusDeal} initialFilters={p.dealFilters} onDealChange={p.setOpenDeal}
        onShowOnMap={() => p.go('map')} onViewRoute={p.onViewRoute} onFiltersChange={p.onFiltersChange} onFullSelect={p.onFullSelect} />
    )
    case 'queue': return <QueueTab key={key} viewer={viewer} ctx={p.ctx} onCount={p.setQueueCount} onOpenDeal={p.goDeal} />
    case 'enrichment': return <EnrichmentStatusTab key={key} viewer={viewer} onOpenDeal={p.goDeal} onPending={p.setPendingEnrich} />
    case 'pipeline': return <PipelineTab key={key} viewer={viewer} onShowDeals={p.showDeals} onOpenDeal={p.goDeal} />
    case 'linked': return <LinkedTab key={key} />
    case 'leads': return <LeadsTab key={key} viewer={viewer} onShowDeals={p.showDeals} onOpenDeal={p.goDeal} />
    case 'sites': return <SitesTab t={t} phone={false} sites={p.sites} viewer={viewer} nodes={p.nodes} onChanged={p.setSites} />
    case 'nda': return <NdaCablesTab t={t} phone={false} viewer={viewer} onNetworkChanged={p.onNetworkChanged} />
    case 'cables': return <CableWizard key={key} variant="page" onPublished={() => p.onNetworkChanged?.()} />
    case 'export': return <ExportTab key={key} viewer={viewer} />
    case 'import': return <ImportTab key={key} viewer={viewer} onCodesOpen={p.setCodesOpen} onReviewCodes={() => p.go('codes')} onEnrichment={() => p.go('enrichment')} onPending={p.setPendingEnrich} />
    case 'codes': return <UnmappedCodesTab key={key} viewer={viewer} nodes={p.nodes} sites={p.sites} onSites={p.setSites} onOpenDeal={p.goDeal} onCount={p.setCodesOpen} onEnrichment={() => p.go('enrichment')} />
    default: return <SettingsTab key={key} viewer={viewer} settings={p.settings} onSettings={p.setSettings} nodes={p.nodes} sites={p.sites} systems={p.systems} />
  }
}
