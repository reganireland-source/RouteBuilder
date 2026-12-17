/**
 * MapPage — demand on the network map, a page of RouteForecaster.
 *
 * Uses the same map component as RouteBuilder (the app supplies it through `renderMap`,
 * so reference data and map styling are shared) but draws DEMAND on it rather than routes:
 * cables thicker with more demand and coloured by headroom, unmet demand at Target Sites,
 * and the deal you last opened. Click a cable for the deals behind it.
 */
// Where it sits: the Map page of RouteForecaster, opened from DemandShell. It calls useDemandMapLayer
// to get the lines, and DemandMapControls for the card. The one idea: the map is RouteBuilder's own
// map component, passed in as renderMap. We draw demand on it, we do not make a second map.
import { useMemo, useState } from 'react'
import { api } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, DealFilters, ForecastOpportunity, MarketStatus, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import type { DemandFocus, DemandLayerData } from '../DemandMapLayer'
import { DemandMapControls } from './DemandMapControls'
import type { CarryKind } from './DemandMapControls'
import { MapSliceSearch } from './MapSliceSearch'
import type { DemandViewFilters } from './demandView'
import { dealBounds, useDemandMapLayer } from './useDemandMapLayer'
import { useFetch } from './useFetch'
import type { MapGrain, MapMode, MarketOverlay, NvMapOptions, SegView, ServiceAs } from './mapModes'
import { NV_DEFAULTS } from './mapModes'

/** How the shared map should be framed and cleared for the demand layer. */
export interface MapView { hideNetwork: boolean; hideSegments?: boolean; fitBounds?: { bounds: [[number, number], [number, number]]; key: number } }

// Turns a deal id into a small positive number. The map re-zooms when this key changes, so the
// same deal gives the same key and we don't zoom again unless something real has changed.
function hashKey(s: string): number {
  let h = 0
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0
  return Math.abs(h) + 1
}

/** Is TeleGeography data loaded, and may this viewer see it (Forecasting / InfraDev NDA)? */
// The market data is a licensed file that is never in the repo, so it may not be loaded at all.
// Only people with the right to see it (people = Forecasting or InfraDev NDA) even ask. For
// everyone else the call is skipped (null) and the overlay is simply unavailable.
function useMarketAvailable(people: boolean): boolean {
  const status = useFetch<MarketStatus>(people ? () => api.getMarket() : null, [people])
  return !!status.data?.loaded
}

// This page owns the map's own choices (mode, grain, quarter, which cable is picked, deal focus),
// and asks useDemandMapLayer to turn those plus the demand filters into lines to draw. The map
// itself is passed in as renderMap, so RouteBuilder's own map component is reused and we only
// supply the layer. The shared demand filters (dv) come from the shell, not from here, which is
// why the Dashboard and Analytics agree with the map.
export function MapPage({ renderMap, dv, setDv, nodes, segments, systems, sites, deal, onClearDeal, onOpenDeal, onCarry, people }: {
  /** The shared map, drawing the layer; `view` says whether to hide the network underneath and where to zoom. */
  renderMap: (layer: DemandLayerData | null, view: MapView) => React.ReactNode
  dv: DemandViewFilters
  setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
  sites: TargetSite[]
  /** The deal last opened in Deals, drawn on the map until cleared. */
  deal: ForecastOpportunity | null
  onClearDeal: () => void
  onOpenDeal: (id: string) => void
  /** Carry a picked cable across to the Deals list or the Dashboard/Analytics slice. */
  onCarry: (kind: CarryKind, filter: Partial<DealFilters>) => void
  /** May the viewer search deals by customer, seller and free text? (Forecasting and InfraDev NDA.) */
  people: boolean
}) {
  const t = useTheme()
  // The element the control card is drawn into. A callback ref (setHost) puts it in state, so the
  // card appears as soon as the element exists.
  const [host, setHost] = useState<HTMLElement | null>(null)
  // Which quarter the slider is on. null means 'not chosen yet', and the hook then starts on
  // its own default (the fourth quarter).
  const [qi, setQi] = useState<number | null>(null)
  // A cable clicked on the map (in Demand and Serviceability). In Segment use mode a click sets
  // segFocus instead, see onPickSegment below.
  const [picked, setPicked] = useState<string | null>(null)
  const [mode, setMode] = useState<MapMode>('demand')
  const [serviceAs, setServiceAs] = useState<ServiceAs>('abs')
  const [grain, setGrain] = useState<MapGrain>('segment')
  const [marketOverlay, setMarketOverlay] = useState<MarketOverlay>('off')
  // The one segment Segment use mode is looking at.
  const [segFocus, setSegFocus] = useState<string | null>(null)
  const [segView, setSegView] = useState<SegView>('by')
  const [nvOptions, setNvOptions] = useState<NvMapOptions>(NV_DEFAULTS)         // Network value mode: which allocation, what segments show, gap arcs
  const marketAvailable = useMarketAvailable(people)
  // Focus: with a deal drawn, the other demand fades back (or goes) and the deal stands out; the map zooms to it.
  const [focus, setFocus] = useState<DemandFocus>('fade')
  const [hideNetwork, setHideNetwork] = useState(false)
  const [zoomN, setZoomN] = useState(0)
  // All the data work happens in this hook. The market overlay is forced off when the data
  // isn't available, so a stale 'on' choice can't ask for something we can't show.
  const state = useDemandMapLayer({ enabled: true, dv, qiWanted: qi, nodes, segments, sites, selected: deal, onPickSegment: mode === 'segmentuse' ? setSegFocus : setPicked, mode, serviceAs, grain, marketOverlay: marketAvailable ? marketOverlay : 'off', segFocus, segView, nvOptions })
  // The name is null for a deal the viewer may not see (NDA redacted), so nothing about it is shown.
  const dealName = deal && !deal.redacted ? deal.name : null
  // Memoised so the map doesn't redraw unless the layer or the focus really changed.
  const layer = useMemo(() => (state.layer ? { ...state.layer, focus } : null), [state.layer, focus])
  const bounds = layer?.deal ? dealBounds(layer.deal) : null
  // A new deal (or "Zoom to deal") bumps the key, which is what makes the map move.
  const fitBounds = bounds && deal ? { bounds, key: hashKey(deal.id) * 100 + zoomN } : undefined
  // Segment use mode hides the core map's own cable lines (the nodes stay): only the segment you are looking at and the ones it is used with should stand out.
  // The other segments that carry demand are still there, drawn almost invisible by the demand layer, so they can be clicked.
  const view: MapView = { hideNetwork: !!dealName && hideNetwork, hideSegments: mode === 'segmentuse' || mode === 'networkvalue', fitBounds }
  // Looks up a segment's name and cable system for the carry-over buttons. Falls back to the id
  // when a segment is not in the list we hold.
  const describe = (key: string) => {
    const seg = segments.find(s => s.id === key)
    const sys = seg ? systems.find(s => s.id === seg.system_id) : undefined
    return { label: seg?.name ?? key, systemId: seg?.system_id ?? null, systemLabel: sys?.name ?? seg?.system_id ?? null }
  }
  // The map's search edits the slice inside the shared demand filters. sliceKey is the slice as
  // text, so the data hooks that depend on it re-run exactly when the slice changes.
  const changeSlice = (p: Partial<DealFilters>) => setDv(prev => { const sl = { ...prev.slice, ...p }; return { ...prev, slice: sl, sliceKey: JSON.stringify(sl) } })
  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0, background: t.bgDeep }}>
      {renderMap(layer, view)}
      <div ref={setHost} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 700 }} />
      <DemandMapControls host={host} dv={dv} setDv={setDv} state={state} setQi={setQi} picked={picked} mode={mode} setMode={setMode} serviceAs={serviceAs} setServiceAs={setServiceAs} grain={grain} setGrain={setGrain} marketAvailable={marketAvailable} marketOverlay={marketOverlay} setMarketOverlay={setMarketOverlay} segView={segView} setSegView={setSegView} nvAvailable={people} nvOptions={nvOptions} setNvOptions={setNvOptions} nodes={nodes} segments={segments} systems={systems} onPickSegment={setSegFocus}
        onClearPick={() => setPicked(null)} onOpenDeal={onOpenDeal} dealName={dealName} describe={describe} onCarry={onCarry} />
      {/* Top left, beside the zoom buttons and clear of the legend at the right: the slicer's search, then the deal being shown. */}
      <div style={{ position: 'absolute', left: 64, top: 12, right: 380, maxWidth: 640, zIndex: 700, display: 'flex', flexDirection: 'column', gap: 8, pointerEvents: 'none' }}>
        <MapSliceSearch slice={dv.slice} onChange={changeSlice} people={people} />
        {dealName && (
          <div style={{ pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: 7, padding: '8px 10px', borderRadius: 10, background: t.bgPanel + 'f2', border: `1px solid ${t.border}`, boxShadow: '0 4px 18px rgba(0,0,0,0.35)', fontSize: 12, color: t.text, width: 'min(380px, 100%)' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Showing <b>{dealName}</b></span>
              <button type="button" onClick={onClearDeal} aria-label="Stop showing this deal" style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 15, lineHeight: 1 }}>×</button>
            </div>
            <Seg t={t} label="Other demand" value={focus} onChange={setFocus} options={[['show', 'Show'], ['fade', 'Fade'], ['hide', 'Hide']]} />
            <Seg t={t} label="Network" value={hideNetwork ? 'hide' : 'show'} onChange={v => setHideNetwork(v === 'hide')} options={[['show', 'Show'], ['hide', 'Hide']]} />
            <button type="button" onClick={() => setZoomN(n => n + 1)} style={{ alignSelf: 'flex-start', padding: '5px 10px', borderRadius: 14, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${t.blue}88`, background: t.blue + '1f', color: t.blue }}>⤢ Zoom to this deal</button>
          </div>
        )}
      </div>
    </div>
  )
}

/** A small segmented choice ("Other demand: Show · Fade · Hide"). */
// A small segmented choice, for example Other demand: Show / Fade / Hide.
function Seg<V extends string>({ t, label, value, onChange, options }: {
  t: ReturnType<typeof useTheme>; label: string; value: V; onChange: (v: V) => void; options: [V, string][]
}) {
  return (
    <div role="group" aria-label={label} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <span style={{ width: 92, fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: t.textFaint }}>{label}</span>
      <span style={{ display: 'inline-flex', border: `1px solid ${t.border}`, borderRadius: 14, overflow: 'hidden' }}>
        {options.map(([v, text]) => (
          <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
            style={{ padding: '4px 12px', fontSize: 11.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', border: 'none', background: value === v ? t.blue + '30' : 'transparent', color: value === v ? t.blue : t.textMuted }}>{text}</button>
        ))}
      </span>
    </div>
  )
}
