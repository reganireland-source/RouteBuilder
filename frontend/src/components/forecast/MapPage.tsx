/**
 * MapPage — demand on the network map, a page of RouteDemand.
 *
 * Uses the same map component as RouteBuilder (the app supplies it through `renderMap`,
 * so reference data and map styling are shared) but draws DEMAND on it rather than routes:
 * cables thicker with more demand and coloured by headroom, unmet demand at Target Sites,
 * and the deal you last opened. Click a cable for the deals behind it.
 */
import { useState } from 'react'
import type { CableNode, CableSegment, CableSystem, DealFilters, ForecastOpportunity, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import type { DemandLayerData } from '../DemandMapLayer'
import { DemandMapControls } from './DemandMapControls'
import type { CarryKind } from './DemandMapControls'
import { cableLabels } from './forecastUi'
import type { DemandViewFilters } from './demandView'
import { useDemandMapLayer } from './useDemandMapLayer'

export function MapPage({ renderMap, dv, setDv, nodes, segments, systems, sites, deal, onClearDeal, onOpenDeal, onCarry }: {
  renderMap: (layer: DemandLayerData | null) => React.ReactNode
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
  const state = useDemandMapLayer({ enabled: true, dv, qiWanted: qi, nodes, segments, sites, selected: deal, onPickSegment: setPicked })
  const dealName = deal && !deal.redacted ? deal.name : null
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
      {renderMap(state.layer)}
      <div ref={setHost} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 700 }} />
      <DemandMapControls host={host} dv={dv} setDv={setDv} state={state} setQi={setQi} picked={picked}
        onClearPick={() => setPicked(null)} onOpenDeal={onOpenDeal} dealName={dealName} describe={describe} onCarry={onCarry} />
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
