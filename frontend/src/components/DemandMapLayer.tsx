/**
 * DemandMapLayer — RouteForecaster's drawing on the core map.
 *
 * In RouteForecaster mode the map shows demand where RouteBuilder mode shows routes:
 *   lines    each cable segment, thicker the more weighted demand it carries
 *            (colour = headroom against the segment's Free capacity)
 *   circles  unmet demand at a Target Site (a place we are not present)
 *   deal     the deal that is open in the panel: its A–Z legs and routed options
 *
 * Everything arrives already placed in the map's Pacific-normalised space by the
 * forecast code (forecast/useDemandMapLayer.ts), so this component is only a
 * drawing. It renders inside NetworkMap's MapContainer.
 */
import { Fragment } from 'react'
import { CircleMarker, Polyline, Tooltip } from 'react-leaflet'

export interface DemandLine {
  id: string
  /** One or more polylines (lat, lng), already normalised for the map. */
  paths: [number, number][][]
  weight: number
  color: string
  dashed?: boolean
  label: string
  detail: string
  onClick?: () => void
  /** A faint background line drawn first (the market under our demand), at this opacity. */
  under?: boolean
  opacity?: number
}

export interface DemandCircle {
  id: string
  lat: number
  lng: number
  radius: number
  color: string
  label: string
  detail: string
}

export interface DealLeg {
  id: string
  paths: [number, number][][]
  label: string
  /** An A–Z leg between end points (dashed) rather than a routed option (solid). */
  endToEnd: boolean
}

export interface DealPoint { id: string; lat: number; lng: number; label: string }

/** With a deal drawn: what to do with all the other demand — leave it, fade it back, or hide it. */
export type DemandFocus = 'show' | 'fade' | 'hide'

export interface DemandLayerData {
  lines: DemandLine[]
  circles: DemandCircle[]
  focus?: DemandFocus
  deal: { name: string; color: string; legs: DealLeg[]; points: DealPoint[] } | null
}

export function DemandMapLayer({ data }: { data: DemandLayerData }) {
  // The focus only applies while a deal is drawn: the other demand fades back or goes, so the deal stands out.
  const focus: DemandFocus = data.deal ? (data.focus ?? 'show') : 'show'
  const lines = focus === 'hide' ? [] : data.lines
  const circles = focus === 'hide' ? [] : data.circles
  const faded = focus === 'fade'
  return (
    <>
      {[...lines].sort((a, b) => Number(!!b.under) - Number(!!a.under) || a.weight - b.weight).map(l => (
        <Polyline key={l.id} positions={l.paths}
          pathOptions={{ color: l.color, weight: faded ? Math.max(2, l.weight * 0.55) : l.weight, opacity: faded ? 0.2 : (l.opacity ?? 0.85), lineCap: 'round', dashArray: l.dashed ? '2 6' : undefined }}
          eventHandlers={l.onClick ? { click: l.onClick } : undefined}>
          <Tooltip sticky><b>{l.label}</b><br />{l.detail}</Tooltip>
        </Polyline>
      ))}
      {circles.map(c => (
        <CircleMarker key={c.id} center={[c.lat, c.lng]} radius={c.radius}
          pathOptions={{ color: c.color, fillColor: c.color, fillOpacity: faded ? 0.08 : 0.35, opacity: faded ? 0.25 : 1, weight: 2 }}>
          <Tooltip><b>{c.label}</b><br />{c.detail}</Tooltip>
        </CircleMarker>
      ))}
      {data.deal && (
        <>
          {data.deal.legs.map(leg => (
            <Fragment key={leg.id}>
              {/* a pale halo so the deal reads over the demand lines */}
              <Polyline positions={leg.paths} pathOptions={{ color: '#ffffff', weight: leg.endToEnd ? 9 : 13, opacity: 0.85 }} interactive={false} />
              <Polyline positions={leg.paths} pathOptions={{ color: data.deal!.color, weight: leg.endToEnd ? 4 : 7, opacity: 1, dashArray: leg.endToEnd ? '10 7' : undefined }}>
                <Tooltip sticky><b>{data.deal!.name}</b><br />{leg.label}</Tooltip>
              </Polyline>
            </Fragment>
          ))}
          {data.deal.points.map(p => (
            <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={10}
              pathOptions={{ color: '#ffffff', fillColor: data.deal!.color, fillOpacity: 1, weight: 3 }}>
              <Tooltip permanent direction="top" offset={[0, -6]}>{p.label}</Tooltip>
            </CircleMarker>
          ))}
        </>
      )}
    </>
  )
}
