/**
 * MapPage — demand on the network map, a page of RouteForecaster.
 *
 * Uses the same map component as RouteBuilder (the app supplies it through `renderMap`,
 * so reference data and map styling are shared) but draws DEMAND on it rather than routes:
 * cables thicker with more demand and coloured by headroom, unmet demand at Target Sites,
 * and the deal you last opened. Click a cable for the deals behind it.
 */
import { useMemo, useState } from 'react'
import type { CableNode, CableSegment, CableSystem, DealFilters, ForecastOpportunity, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import type { DemandFocus, DemandLayerData } from '../DemandMapLayer'
import { DemandMapControls } from './DemandMapControls'
import type { CarryKind } from './DemandMapControls'
import { cableLabels } from './forecastUi'
import type { DemandViewFilters } from './demandView'
import { dealBounds, useDemandMapLayer } from './useDemandMapLayer'

/** How the shared map should be framed and cleared for the demand layer. */
export interface MapView { hideNetwork: boolean; fitBounds?: { bounds: [[number, number], [number, number]]; key: number } }

function hashKey(s: string): number {
  let h = 0
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0
  return Math.abs(h) + 1
}

export function MapPage({ renderMap, dv, setDv, nodes, segments, systems, sites, deal, onClearDeal, onOpenDeal, onCarry }: {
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
}) {
  const t = useTheme()
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [qi, setQi] = useState<number | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  // Focus: with a deal drawn, the other demand fades back (or goes) and the deal stands out; the map zooms to it.
  const [focus, setFocus] = useState<DemandFocus>('fade')
  const [hideNetwork, setHideNetwork] = useState(false)
  const [zoomN, setZoomN] = useState(0)
  const state = useDemandMapLayer({ enabled: true, dv, qiWanted: qi, nodes, segments, sites, selected: deal, onPickSegment: setPicked })
  const dealName = deal && !deal.redacted ? deal.name : null
  const layer = useMemo(() => (state.layer ? { ...state.layer, focus } : null), [state.layer, focus])
  const bounds = layer?.deal ? dealBounds(layer.deal) : null
  // A new deal (or "Zoom to deal") bumps the key, which is what makes the map move.
  const fitBounds = bounds && deal ? { bounds, key: hashKey(deal.id) * 100 + zoomN } : undefined
  const view: MapView = { hideNetwork: !!dealName && hideNetwork, fitBounds }
  const describe = (key: string) => {
    const seg = segments.find(s => s.id === key)
    const sys = seg ? systems.find(s => s.id === seg.system_id) : undefined
    return { label: seg?.name ?? key, systemId: seg?.system_id ?? null, systemLabel: sys?.name ?? seg?.system_id ?? null }
  }
  // A cable already carried onto the demand view (from here, or set elsewhere) narrows this map too.
  const carried = [...dv.slice.onSegment.map(v => ({ k: 'seg:' + v, text: 'On cable segment: ' + (cableLabels.get(v) ?? v), id: v, seg: true })),
    ...dv.slice.onSystem.map(v => ({ k: 'sys:' + v, text: 'On cable: ' + (cableLabels.get(v) ?? v), id: v, seg: false }))]
  const dropCarried = (c: { id: string; seg: boolean }) => setDv(prev => {
    const slice = { ...prev.slice, onSegment: c.seg ? prev.slice.onSegment.filter(x => x !== c.id) : prev.slice.onSegment, onSystem: c.seg ? prev.slice.onSystem : prev.slice.onSystem.filter(x => x !== c.id) }
    return { ...prev, slice, sliceKey: JSON.stringify(slice) }
  })
  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0, background: t.bgDeep }}>
      {renderMap(layer, view)}
      <div ref={setHost} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 700 }} />
      <DemandMapControls host={host} dv={dv} setDv={setDv} state={state} setQi={setQi} picked={picked}
        onClearPick={() => setPicked(null)} onOpenDeal={onOpenDeal} dealName={dealName} describe={describe} onCarry={onCarry} />
      {carried.length > 0 && (
        <div style={{ position: 'absolute', left: 64, top: dealName ? 178 : 12, zIndex: 700, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {carried.map(c => (
            <span key={c.k} style={{ display: 'inline-flex', gap: 8, alignItems: 'center', padding: '5px 10px', borderRadius: 8, background: t.bgPanel + 'f2', border: `1px solid ${t.blue}88`, fontSize: 12, color: t.text }}>
              <span>Map filtered — {c.text}</span>
              <button type="button" onClick={() => dropCarried(c)} aria-label={`Remove ${c.text}`} style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 14 }}>×</button>
            </span>
          ))}
        </div>
      )}
      {dealName && (
        <div style={{ position: 'absolute', left: 64, top: 12, zIndex: 700, display: 'flex', flexDirection: 'column', gap: 7, padding: '8px 10px', borderRadius: 10, background: t.bgPanel + 'f2', border: `1px solid ${t.border}`, boxShadow: '0 4px 18px rgba(0,0,0,0.35)', fontSize: 12, color: t.text, width: 'min(380px, 58%)' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Showing <b>{dealName}</b></span>
            <button type="button" onClick={onClearDeal} aria-label="Stop showing this deal" style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 15, lineHeight: 1 }}>×</button>
          </div>
          <Seg t={t} label="Other demand" value={focus} onChange={setFocus} options={[['show', 'Show'], ['fade', 'Fade'], ['hide', 'Hide']]} />
          <Seg t={t} label="Network" value={hideNetwork ? 'hide' : 'show'} onChange={v => setHideNetwork(v === 'hide')} options={[['show', 'Show'], ['hide', 'Hide']]} />
          <button type="button" onClick={() => setZoomN(n => n + 1)} style={{ alignSelf: 'flex-start', padding: '5px 10px', borderRadius: 14, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${t.blue}88`, background: t.blue + '1f', color: t.blue }}>⤢ Zoom to this deal</button>
        </div>
      )}
      {carried.length > 0 && (
        <div style={{ position: 'absolute', left: 64, top: dealName ? 52 : 12, zIndex: 700, display: 'flex', flexDirection: 'column', gap: 4 }}>
          {carried.map(c => (
            <span key={c.k} style={{ display: 'inline-flex', gap: 8, alignItems: 'center', padding: '5px 10px', borderRadius: 8, background: t.bgPanel + 'f2', border: `1px solid ${t.blue}88`, fontSize: 12, color: t.text }}>
              <span>Map filtered — {c.text}</span>
              <button type="button" onClick={() => dropCarried(c)} aria-label={`Remove ${c.text}`} style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 14 }}>×</button>
            </span>
          ))}
        </div>
      )}
      {dealName && (
        <div style={{ position: 'absolute', left: 64, top: 12, zIndex: 700, display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', borderRadius: 8, background: t.bgPanel + 'f2', border: `1px solid ${t.border}`, fontSize: 12, color: t.text, maxWidth: 'min(420px, 60%)' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Showing <b>{dealName}</b></span>
          <button type="button" onClick={onClearDeal} aria-label="Stop showing this deal" style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 14 }}>×</button>
        </div>
      )}
    </div>
  )
}

/** A small segmented choice ("Other demand: Show · Fade · Hide"). */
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
