/**
 * MapPage — demand on the network map, a page of RouteDemand.
 *
 * Uses the same map component as RouteBuilder (the app supplies it through `renderMap`,
 * so reference data and map styling are shared) but draws DEMAND on it rather than routes:
 * cables thicker with more demand and coloured by headroom, unmet demand at Target Sites,
 * and the deal you last opened. Click a cable for the deals behind it.
 */
import { useState } from 'react'
import type { CableNode, CableSegment, ForecastOpportunity, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import type { DemandLayerData } from '../DemandMapLayer'
import { DemandMapControls } from './DemandMapControls'
import type { DemandViewFilters } from './demandView'
import { useDemandMapLayer } from './useDemandMapLayer'

export function MapPage({ renderMap, dv, setDv, nodes, segments, sites, deal, onClearDeal, onOpenDeal }: {
  renderMap: (layer: DemandLayerData | null) => React.ReactNode
  dv: DemandViewFilters
  setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>
  nodes: CableNode[]
  segments: CableSegment[]
  sites: TargetSite[]
  /** The deal last opened in Deals, drawn on the map until cleared. */
  deal: ForecastOpportunity | null
  onClearDeal: () => void
  onOpenDeal: (id: string) => void
}) {
  const t = useTheme()
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [qi, setQi] = useState<number | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const state = useDemandMapLayer({ enabled: true, dv, qiWanted: qi, nodes, segments, sites, selected: deal, onPickSegment: setPicked })
  const dealName = deal && !deal.redacted ? deal.name : null
  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0, background: t.bgDeep }}>
      {renderMap(state.layer)}
      <div ref={setHost} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 700 }} />
      <DemandMapControls host={host} dv={dv} setDv={setDv} state={state} setQi={setQi} picked={picked}
        onClearPick={() => setPicked(null)} onOpenDeal={onOpenDeal} dealName={dealName} />
      {dealName && (
        <div style={{ position: 'absolute', left: 64, top: 12, zIndex: 700, display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', borderRadius: 8, background: t.bgPanel + 'f2', border: `1px solid ${t.border}`, fontSize: 12, color: t.text, maxWidth: 'min(420px, 60%)' }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Showing <b>{dealName}</b></span>
          <button type="button" onClick={onClearDeal} aria-label="Stop showing this deal" style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 14 }}>×</button>
        </div>
      )}
    </div>
  )
}
