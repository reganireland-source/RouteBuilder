/**
 * DemandApp — the RouteForecaster application page: loads the shared network reference data,
 * owns the theme, and mounts the full-screen shell (components/forecast/DemandShell.tsx).
 *
 * The map on the Map page is RouteBuilder's own map component (NetworkMap), given a demand
 * layer instead of routes. To look at a circuit in detail, RouteForecaster hands the route to
 * RouteBuilder (a sessionStorage note, then a jump to "/") — see App.tsx where it is picked up.
 */
// Where it sits: this is the top of the RouteForecaster page. main.tsx mounts it inside sign-in. It
// loads the network once, owns the theme, and gives everything else to DemandShell.
// Idea: this file knows about the network and the browser. It knows nothing about deals or demand,
// the shell and the tabs do.
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api/client'
import type { AppConfig, CableNode, CableSegment, CableSystem, InterconnectRule, KmlPathInfo, Route, SegmentCapacity, SegmentOutage } from '../types'
import { NetworkMap } from '../components/Map'
import type { MapStyle } from '../components/Map'
import type { DemandLayerData } from '../components/DemandMapLayer'
import { DemandShell } from '../components/forecast/DemandShell'

// The guide and the Reference Data manager are lazy: their code is only fetched when somebody
// opens them.
const UserGuide = lazy(() => import('../components/UserGuide').then(m => ({ default: m.UserGuide })))
const RefDataModal = lazy(() => import('../components/RefDataModal').then(m => ({ default: m.RefDataModal })))
import type { MapView } from '../components/forecast/MapPage'
import { ADD_TO_SOLUTION_KEY } from '../utils/demandHandoff'
import type { AddToSolutionNote } from '../utils/demandHandoff'
import { ThemeContext, darkTheme, duskTheme, lightTheme, type Theme, type ThemeMode } from '../theme'
import { useThemeMode } from '../utils/themeStore'

/** sessionStorage key RouteBuilder reads to show a circuit handed over from RouteForecaster. */
export const SHOW_ROUTE_KEY = 'rb.showRoute'

// dark, dusk and light. The theme choice is shared with RouteBuilder, through utils/themeStore.
const THEMES: Record<ThemeMode, Theme> = { dark: darkTheme, dusk: duskTheme, light: lightTheme }
// The icon on the theme button hints at the theme it switches to next (dark, dusk, light, back to
// dark).
const ICON: Record<ThemeMode, string> = { dark: '🌅', dusk: '☀️', light: '🌙' }

// The network data (nodes, segments, systems, capacity, config) is what the shell and the map need
// before they can draw. Until the first two lists have arrived we only show "Loading
// RouteForecaster…".
export function DemandApp() {
  const [mode, toggleTheme] = useThemeMode()      // shared with RouteBuilder (utils/themeStore.ts)
  const theme = THEMES[mode]
  const [nodes, setNodes] = useState<CableNode[]>([])
  const [segments, setSegments] = useState<CableSegment[]>([])
  const [systems, setSystems] = useState<CableSystem[]>([])
  const [capacity, setCapacity] = useState<SegmentCapacity[]>([])
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [mapStyle, setMapStyle] = useState<MapStyle>('standard')
  const [error, setError] = useState<string | null>(null)
  const [guideOpen, setGuideOpen] = useState(false)
  // The standard Reference Data manager, opened from the rail. Its extra tables (outages, rules, surveyed routes) are read when it opens.
  const [refDataOpen, setRefDataOpen] = useState(false)
  const [outages, setOutages] = useState<SegmentOutage[]>([])
  const [rules, setRules] = useState<InterconnectRule[]>([])
  const [kmlPaths, setKmlPaths] = useState<Record<string, KmlPathInfo>>({})
  // Which guide page it opens on: the logo opens the overview (as in RouteBuilder), How it works opens Demand Logic (11).
  const [guidePage, setGuidePage] = useState<number | undefined>(undefined)

  // Read all the network data in one go. Also called again (`onNetworkChanged`) when the shell or
  // Reference Data changes the network.
  const load = useCallback(() => {
    Promise.all([api.getNodes(), api.getSegments(), api.getSystems(), api.getCapacity(), api.getConfig()])
      .then(([n, s, sys, c, cfg]) => { setNodes(n); setSegments(s); setSystems(sys); setCapacity(c); setConfig(cfg) })
      .catch(e => setError(e instanceof Error ? e.message : String(e)))
  }, [])
  useEffect(() => { load() }, [load])
  // The extra tables Reference Data needs. They are only read when it is opened, and a failure just
  // gives an empty list.
  const loadRefExtras = useCallback(() => {
    api.getOutages().then(setOutages).catch(() => setOutages([]))
    api.getRules().then(setRules).catch(() => setRules([]))
    api.getKmlPaths().then(r => setKmlPaths(r.paths)).catch(() => setKmlPaths({}))
  }, [])
  const openRefData = useCallback(() => { loadRefExtras(); setRefDataOpen(true) }, [loadRefExtras])
  const refDataChanged = useCallback(() => { load(); loadRefExtras() }, [load, loadRefExtras])

  // Same bridge to browser-native surfaces (focus ring, scrollbars) as RouteBuilder.
  useEffect(() => {
    // Pass the theme to the browser's own surfaces too (focus ring, scrollbars, page background),
    // the same as RouteBuilder does, so nothing looks out of place.
    const root = document.documentElement.style
    root.setProperty('--rb-accent', theme.blue)
    root.setProperty('--rb-bg-deep', theme.bgDeep)
    root.setProperty('--rb-border-subtle', theme.borderSubtle)
    root.setProperty('--rb-text-faintest', theme.textFaintest)
    root.colorScheme = mode === 'light' ? 'light' : 'dark'
    document.body.style.background = theme.bgBase
  }, [theme, mode])

  const themeButton = (
    <button type="button" onClick={toggleTheme} title="Switch theme" aria-label="Switch theme"
      style={{ background: 'transparent', border: `1px solid ${theme.border}`, borderRadius: 6, color: theme.textMuted, cursor: 'pointer', padding: '4px 9px', fontSize: 14 }}>
      {ICON[mode]}
    </button>
  )

  // RouteForecaster never draws or edits a circuit (BR-49). To look at one, we leave the route in
  // sessionStorage under a key RouteBuilder reads (SHOW_ROUTE_KEY) and go to RouteBuilder at "/".
  // `back` is where its "Back to RouteForecaster" returns to, and the shell has already saved the
  // page, deal and filters. The try/catch is for private windows, where storage can throw.
  const onViewRoute = useCallback((route: Route, label: string) => {
    // `back` is where RouteBuilder's "Back to RouteForecaster" returns to; the shell has already saved the page, deal and filters.
    try { sessionStorage.setItem(SHOW_ROUTE_KEY, JSON.stringify({ route, label, back: '/forecaster.html' + window.location.hash })) } catch { /* private mode */ }
    window.location.href = '/'
  }, [])

  // "Full select": the shell has saved where you were; RouteBuilder gets the solution and sends you back after.
  // "Full select": the same hand-over in the other direction. RouteBuilder gets the solution, and
  // sends you back afterwards.
  const onAddToSolution = useCallback((note: Omit<AddToSolutionNote, 'back'>) => {
    try { sessionStorage.setItem(ADD_TO_SOLUTION_KEY, JSON.stringify({ ...note, back: '/forecaster.html' + window.location.hash })) } catch { /* private mode */ }
    window.location.href = '/'
  }, [])

  // The shell asks us for the map, because the map needs the network data that lives here. It is
  // RouteBuilder's own NetworkMap, given a demand layer in place of routes.
  const renderMap = useCallback((layer: DemandLayerData | null, view: MapView) => (
    <NetworkMap nodes={nodes} segments={segments} selectedRoutes={[]} capacity={capacity} pinnedRoutes={[]} selectedSystems={[]}
      livingWorld={false} mapsProvider={config?.maps_provider} mapStyle={mapStyle} onMapStyleChange={setMapStyle} demandLayer={layer}
      hideNonActive={view.hideNetwork} hideNonActiveSegments={view.hideSegments} fitBounds={view.fitBounds} />
  ), [nodes, segments, capacity, config?.maps_provider, mapStyle])

  // No point showing the shell until there is a network to work with.
  const ready = useMemo(() => nodes.length > 0 && segments.length > 0, [nodes, segments])
  return (
    <ThemeContext.Provider value={theme}>
      {error && <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 20000, padding: 8, background: theme.red, color: '#fff', fontSize: 12 }}>⚠ Could not load the network: {error}</div>}
      {ready
        ? <DemandShell nodes={nodes} segments={segments} systems={systems} onNetOwnership={config?.on_net_ownership} renderMap={renderMap} themeButton={themeButton} onViewRoute={onViewRoute} onAddToSolution={onAddToSolution} onOpenGuide={page => { setGuidePage(page); setGuideOpen(true) }} onOpenRefData={openRefData} onNetworkChanged={load} mapsProvider={config?.maps_provider} />
        : <div style={{ position: 'fixed', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: theme.bgBase, color: theme.textFaint, fontSize: 13 }}>Loading RouteForecaster…</div>}
      {refDataOpen && config && (
        <Suspense fallback={null}>
          <RefDataModal nodes={nodes} segments={segments} systems={systems} capacity={capacity} outages={outages} rules={rules} config={config} kmlPaths={kmlPaths}
            onDataChange={refDataChanged} onClose={() => setRefDataOpen(false)} />
        </Suspense>
      )}
      {guideOpen && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 2000, background: theme.bgBase, overflowY: 'auto' }}>
          <button type="button" onClick={() => setGuideOpen(false)} title="Close guide" aria-label="Close guide"
            style={{ position: 'fixed', top: 16, right: 20, zIndex: 2001, background: theme.bgCard, border: `1px solid ${theme.border}`, borderRadius: '50%', width: 36, height: 36, fontSize: 18, lineHeight: 1, cursor: 'pointer', color: theme.textMuted, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 2px 8px rgba(0,0,0,0.3)' }}>×</button>
          <ThemeContext.Provider value={theme}>
            <Suspense fallback={null}><UserGuide nodes={nodes} segments={segments} systems={systems} initialPage={guidePage} /></Suspense>
          </ThemeContext.Provider>
        </div>,
        document.body,
      )}
    </ThemeContext.Provider>
  )
}
