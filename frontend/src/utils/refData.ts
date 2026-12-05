/**
 * utils/refData.ts — pure helpers behind the Reference Data editor (RefDataModal).
 *
 *  - cable type of a system, derived from its segments' ownership exactly as
 *    backend/app/forecast/cable_types.py does (spec §32);
 *  - form <-> API conversions for the fields the Demand Forecasting work added
 *    to systems / segments / nodes (design capacity per fibre pair, fibre pair
 *    count, consortium owners, EOL, InfraDev NDA flag + code name);
 *  - the small client-side checks that keep a save from being refused (or,
 *    worse, accepted as an inconsistent record — PUT does not re-run the
 *    model validators).
 */
import type { CableNode, CableSegment, CableSystem, CableTypeKey } from '../types'
import { cableTypeOf } from './assetFilters'

export const CABLE_KEY_LABEL: Record<CableTypeKey, string> = {
  available_contracted: 'Available · Contracted',
  available_leasable: 'Available · Leasable',
  prospective: 'Prospective',
  nda: 'InfraDev NDA',
}

/** A system's derived cable type: mirrors cable_types.system_type(). `mixed` = Available but with some Prospective segments. */
export interface SystemCableKind { key: CableTypeKey; mixed: boolean }

export function groupSegmentsBySystem(segments: CableSegment[]): Map<string, CableSegment[]> {
  const by = new Map<string, CableSegment[]>()
  for (const s of segments) {
    const list = by.get(s.system_id)
    if (list) list.push(s)
    else by.set(s.system_id, [s])
  }
  return by
}

const NO_NDA: ReadonlySet<string> = new Set()

export function systemCableKind(system: CableSystem, segs: CableSegment[]): SystemCableKind {
  if (system.confidential) return { key: 'nda', mixed: false }
  const keys = segs.map(s => cableTypeOf(s, NO_NDA))
  const mixed = keys.includes('prospective')
  if (keys.includes('available_contracted')) return { key: 'available_contracted', mixed }
  if (keys.includes('available_leasable')) return { key: 'available_leasable', mixed }
  return { key: 'prospective', mixed: false }
}

/** "" / null / undefined / NaN / non-numeric text -> null, else the number. */
export function toNumOrNull(v: unknown): number | null {
  if (v == null || (typeof v === 'string' && v.trim() === '')) return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

export const parseOwners = (text: unknown): string[] =>
  String(text ?? '').split(',').map(o => o.trim()).filter(Boolean)

const QUARTER = /^\d{4}-Q[1-4]$/
const blank = (v: unknown) => v == null || String(v).trim() === ''

/** RFS / EOL pairs: a quarter is required once planned / eol (the server only checks this on create). */
export function lifecycleError(v: Record<string, unknown>): string | null {
  if (v.rfs_status === 'planned' && !QUARTER.test(String(v.rfs_quarter ?? ''))) return 'A planned item needs an RFS quarter like 2027-Q3'
  if (v.eol_status === 'eol' && !QUARTER.test(String(v.eol_quarter ?? ''))) return 'An end-of-life item needs an EOL quarter like 2030-Q4'
  return null
}

export function designCapacityError(v: Record<string, unknown>): string | null {
  if (blank(v.design_capacity_per_fp_t)) return null
  const n = toNumOrNull(v.design_capacity_per_fp_t)
  return n != null && n > 0 ? null : 'Design capacity per fibre pair must be a number above 0 (Tbps)'
}

function fiberPairError(v: Record<string, unknown>): string | null {
  if (blank(v.fiber_pair_count)) return null
  const n = toNumOrNull(v.fiber_pair_count)
  return n != null && Number.isInteger(n) && n >= 0 ? null : 'Fibre pair count must be a whole number, 0 or more'
}

export const systemFormError = (v: Record<string, unknown>): string | null =>
  lifecycleError(v) ?? designCapacityError(v) ?? fiberPairError(v)

export function segmentFormError(v: Record<string, unknown>, nodesById: Record<string, CableNode>): string | null {
  if (!nodesById[String(v.start_node_id ?? '')] || !nodesById[String(v.end_node_id ?? '')]) return 'Select valid start and end nodes before saving'
  return lifecycleError(v) ?? designCapacityError(v)
}

/** Every editable system field, in the shape the form edits (owners as comma text, numbers as text). */
export function systemEditDefaults(s: CableSystem): Record<string, unknown> {
  return {
    name: s.name, description: s.description, margin: s.margin ?? '',
    rfs_status: s.rfs_status ?? 'in_service', rfs_quarter: s.rfs_quarter ?? null,
    eol_status: s.eol_status ?? 'active', eol_quarter: s.eol_quarter ?? null,
    design_capacity_per_fp_t: s.design_capacity_per_fp_t ?? '',
    fiber_pair_count: s.fiber_pair_count ?? '',
    consortium_owners_text: (s.consortium_owners ?? []).join(', '),
    confidential: !!s.confidential, code_name: s.code_name ?? '',
  }
}

/** The fields shared by the system create and update bodies. Quarters are cleared with their status so the record stays consistent. */
function systemCommon(v: Record<string, unknown>) {
  const owners = parseOwners(v.consortium_owners_text)
  return {
    margin: toNumOrNull(v.margin),
    rfs_status: v.rfs_status === 'planned' ? 'planned' as const : 'in_service' as const,
    rfs_quarter: v.rfs_status === 'planned' ? String(v.rfs_quarter ?? '') : null,
    eol_status: v.eol_status === 'eol' ? 'eol' as const : 'active' as const,
    eol_quarter: v.eol_status === 'eol' ? String(v.eol_quarter ?? '') : null,
    design_capacity_per_fp_t: toNumOrNull(v.design_capacity_per_fp_t),
    fiber_pair_count: toNumOrNull(v.fiber_pair_count),
    consortium_owners: owners.length > 0 ? owners : null,
  }
}

/** PUT body. `confidential` / `code_name` are only sent when they changed: the server demands InfraDev NDA for any request that mentions them. */
export function systemUpdateBody(v: Record<string, unknown>, orig: CableSystem): Partial<CableSystem> {
  const body: Partial<CableSystem> = { name: String(v.name ?? ''), description: String(v.description ?? ''), ...systemCommon(v) }
  const conf = !!v.confidential
  if (conf !== !!orig.confidential) body.confidential = conf
  const code = String(v.code_name ?? '').trim() || null
  if (conf && code !== (orig.code_name ?? null)) body.code_name = code
  return body
}

/** POST body. */
export function systemCreateBody(v: Record<string, unknown>): CableSystem {
  const conf = !!v.confidential
  return {
    id: String(v.id ?? ''), name: String(v.name ?? ''), description: String(v.description ?? ''), ...systemCommon(v),
    confidential: conf, code_name: conf ? (String(v.code_name ?? '').trim() || null) : null,
  }
}

/** Segment form values -> PUT/POST body: blank design capacity means "inherit the system's" (null). */
export function segmentBody<T extends Record<string, unknown>>(v: T): T & { design_capacity_per_fp_t: number | null } {
  return { ...v, design_capacity_per_fp_t: toNumOrNull(v.design_capacity_per_fp_t) }
}

/** Node PUT body: `confidential` is only sent when it changed (the server demands InfraDev NDA for any request that sets it). */
export function nodeUpdateBody(v: Record<string, unknown>, orig: CableNode): Partial<CableNode> {
  const { confidential, ...rest } = v
  const body = rest as Partial<CableNode>
  if (!!confidential !== !!orig.confidential) body.confidential = !!confidential
  return body
}

/** One-line RFS / EOL summary for a list cell: "RFS 2027-Q3 · EOL 2035-Q4", or "—" for a live, never-retiring item. */
export function lifecycleSummary(x: { rfs_status?: string; rfs_quarter?: string | null; eol_status?: string; eol_quarter?: string | null }): string {
  const parts: string[] = []
  if (x.rfs_status === 'planned') parts.push(`RFS ${x.rfs_quarter ?? '?'}`)
  if (x.eol_status === 'eol') parts.push(`EOL ${x.eol_quarter ?? '?'}`)
  return parts.length > 0 ? parts.join(' · ') : '—'
}
