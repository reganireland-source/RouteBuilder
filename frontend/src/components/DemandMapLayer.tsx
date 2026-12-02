/**
 * DemandMapLayer — RouteDemand's drawing on the core map.
 *
 * In RouteDemand mode the map shows demand where RouteBuilder mode shows routes:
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

export interface DemandLayerData {
  lines: DemandLine[]
  circles: DemandCircle[]
  deal: { name: string; color: string; legs: DealLeg[]; points: DealPoint[] } | null
}

export function DemandMapLayer({ data }: { data: DemandLayerData }) {
  return (
    <>
      {[...data.lines].sort((a, b) => a.weight - b.weight).map(l => (
        <Polyline key={l.id} positions={l.paths}
          pathOptions={{ color: l.color, weight: l.weight, opacity: 0.85, lineCap: 'round', dashArray: l.dashed ? '2 6' : undefined }}
          eventHandlers={l.onClick ? { click: l.onClick } : undefined}>
          <Tooltip sticky><b>{l.label}</b><br />{l.detail}</Tooltip>
        </Polyline>
      ))}
      {data.circles.map(c => (
        <CircleMarker key={c.id} center={[c.lat, c.lng]} radius={c.radius}
          pathOptions={{ color: c.color, fillColor: c.color, fillOpacity: 0.35, weight: 2 }}>
          <Tooltip><b>{c.label}</b><br />{c.detail}</Tooltip>
        </CircleMarker>
      ))}
      {data.deal && (
        <>
          {data.deal.legs.map(leg => (
            <Fragment key={leg.id}>
              {/* a pale halo so the deal reads over the demand lines */}
              <Polyline positions={leg.paths} pathOptions={{ color: '#ffffff', weight: leg.endToEnd ? 6 : 8, opacity: 0.55 }} interactive={false} />
              <Polyline positions={leg.paths} pathOptions={{ color: data.deal!.color, weight: leg.endToEnd ? 3 : 5, opacity: 1, dashArray: leg.endToEnd ? '8 6' : undefined }}>
                <Tooltip sticky><b>{data.deal!.name}</b><br />{leg.label}</Tooltip>
              </Polyline>
            </Fragment>
          ))}
          {data.deal.points.map(p => (
            <CircleMarker key={p.id} center={[p.lat, p.lng]} radius={7}
              pathOptions={{ color: '#ffffff', fillColor: data.deal!.color, fillOpacity: 1, weight: 2 }}>
              <Tooltip permanent direction="top" offset={[0, -6]}>{p.label}</Tooltip>
            </CircleMarker>
          ))}
        </>
      )}
    </>
  )
}
