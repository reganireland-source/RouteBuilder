/**
 * cableSketch — the geometry behind the Cable Wizard's rough picture of a cable (no map library, no tiles).
 *
 * Landings and segments are laid out on a plain equirectangular canvas, scaled by cos(latitude) so a degree of longitude is not
 * drawn as wide as a degree of latitude. Longitudes are unwrapped when the cable crosses the date line (a trans-Pacific cable
 * would otherwise be drawn the long way round), and every segment's stated length is compared with the straight-line distance
 * between its ends, so a number that cannot be right is visible at a glance.
 */
import type { Ownership, WizardDoc, WizardSegment } from '../types'

export interface Placed { ref: string; x: number; y: number }
export interface Layout { width: number; height: number; at: Record<string, Placed> }

const EARTH_KM = 6371
const rad = (d: number) => (d * Math.PI) / 180

export function greatCircleKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Longitudes shifted so a set that straddles ±180° is continuous (negative ones gain 360°). */
export function unwrapLongitudes(lngs: number[]): number[] {
  const span = lngs.length ? Math.max(...lngs) - Math.min(...lngs) : 0
  return span > 180 ? lngs.map(l => (l < 0 ? l + 360 : l)) : lngs
}

/** Lay the nodes out on a width × height canvas with a margin; a single point (or a straight line) still gets a sensible box. */
export function layoutNodes(nodes: { ref: string; lat: number; lng: number }[], width = 960, height = 300, pad = 46): Layout {
  const lngs = unwrapLongitudes(nodes.map(n => n.lng))
  const lats = nodes.map(n => n.lat)
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs), minLat = Math.min(...lats), maxLat = Math.max(...lats)
  const cos = Math.max(0.2, Math.cos(rad((minLat + maxLat) / 2)))
  const spanX = Math.max(1, (maxLng - minLng) * cos), spanY = Math.max(1, maxLat - minLat)
  const k = Math.min((width - 2 * pad) / spanX, (height - 2 * pad) / spanY)
  const offX = (width - spanX * k) / 2, offY = (height - spanY * k) / 2
  const at: Record<string, Placed> = {}
  nodes.forEach((n, i) => { at[n.ref] = { ref: n.ref, x: offX + (lngs[i] - minLng) * cos * k, y: offY + (maxLat - n.lat) * k } })
  return { width, height, at }
}

export type RightsKey = 'contracted' | 'leasable' | 'prospective' | 'nda'

/** Which colour family a segment's rights fall in: the cable's own default when the segment does not override it. */
export function rightsKey(doc: WizardDoc, seg: WizardSegment): RightsKey {
  if (doc.system.cable_type === 'nda') return 'nda'
  const own: Ownership | null = seg.ownership ?? doc.system.default_ownership
  if (own === 'target') return 'prospective'
  if (own === 'leasable') return 'leasable'
  return 'contracted'
}

export type LengthVerdict = 'ok' | 'short' | 'long'

/** A stated length can never be below the straight line between the ends, and a real route is rarely more than ~2.5× it. */
export function lengthVerdict(statedKm: number, straightKm: number): { verdict: LengthVerdict; ratio: number } {
  if (straightKm <= 0.5 || Number.isNaN(straightKm)) return { verdict: 'ok', ratio: 1 }
  const ratio = statedKm / straightKm
  if (ratio < 0.9) return { verdict: 'short', ratio }
  return { verdict: ratio > 2.5 ? 'long' : 'ok', ratio }
}
