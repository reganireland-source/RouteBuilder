/**
 * utils/cableWizard.ts — pure helpers behind the Cable Wizard (components/cablewizard/): the blank document, the
 * defaults every number starts from, the chain of segments between the landings, ids for new records, and the
 * document <-> draft conversions. No React, no fetch, so they can be tested (scripts/test-cable-wizard.mjs).
 *
 * The numbers mirror the server's POST /api/cable-wizard/estimate so a segment looks the same whoever computed it:
 * length = great-circle distance x 1.2 (wet) or x 1.3 (terrestrial), latency = length x 0.005 ms, cost weight 1,
 * reliability 0.9999 (wet) / 0.999 (terrestrial). The wizard shows them as "estimated" until edited or confirmed.
 */
import type {
  CableNode, Draft, Estimate, NodeType, Ownership, SegmentType, WizardCableType, WizardDoc, WizardMode, WizardNode,
  WizardSegment, WizardStepId, WizardSystem,
} from '../types'
import { distKm, ID_MAX, type NetIndex } from './cableWizardChecks'

export * from './cableWizardChecks'

export const STEPS: { id: WizardStepId; label: string }[] = [
  { id: 'cable', label: 'Cable' }, { id: 'landings', label: 'Landings' }, { id: 'segments', label: 'Segments' }, { id: 'review', label: 'Review' },
]
export const stepIndex = (s: WizardStepId): number => STEPS.findIndex(x => x.id === s)

export const CABLE_TYPES: { id: WizardCableType; label: string; hint: string }[] = [
  { id: 'contracted', label: 'Available · contracted', hint: 'We hold rights on it: owned, IRU, consortium, lit lease or off-net resale.' },
  { id: 'leasable', label: 'Available · leasable', hint: 'In service and can be leased, but no rights are contracted yet.' },
  { id: 'prospective', label: 'Prospective', hint: 'Planned or rumoured: no rights held. Demand is counted, never routed over.' },
  { id: 'nda', label: 'InfraDev NDA', hint: 'A confidential project known by a code name. Hidden from everyone without InfraDev NDA.' },
]
export const CABLE_TYPE_LABEL: Record<WizardCableType, string> = { contracted: 'Available · contracted', leasable: 'Available · leasable', prospective: 'Prospective', nda: 'InfraDev NDA' }

export const CONTRACTED_RIGHTS: Ownership[] = ['owned', 'iru', 'consortium', 'integrated_lit_lease', 'offnet_resell']
export const OWNERSHIP_LABEL: Record<Ownership, string> = {
  owned: 'Owned', iru: 'IRU', consortium: 'Consortium', integrated_lit_lease: 'Integrated lit lease', offnet_resell: 'Offnet resell',
  leasable: 'Leasable (not contracted)', target: 'Prospective (no rights)',
}
export const NEW_NODE_TYPES: { value: NodeType; label: string }[] = [
  { value: 'landing_station', label: 'Landing station (CLS)' }, { value: 'branching_unit', label: 'Branching unit' },
  { value: 'primary_pop', label: 'Primary PoP' }, { value: 'secondary_pop', label: 'Secondary PoP' }, { value: 'extension_pop', label: 'Extension PoP' },
]

// ── Defaults ─────────────────────────────────────────────────────────────────

/** The ownership every segment of a cable starts with: contracted takes the chosen right, leasable and prospective/NDA are fixed. */
export function defaultOwnership(cableType: WizardCableType, contractedRight?: Ownership | null): Ownership {
  if (cableType === 'contracted') return contractedRight && CONTRACTED_RIGHTS.includes(contractedRight) ? contractedRight : 'iru'
  return cableType === 'leasable' ? 'leasable' : 'target'
}
export const effectiveOwnership = (seg: Pick<WizardSegment, 'ownership'>, sys: Pick<WizardSystem, 'default_ownership'>): Ownership => seg.ownership ?? sys.default_ownership

export function blankDoc(mode: WizardMode, nda = false): WizardDoc {
  const cableType: WizardCableType = nda ? 'nda' : 'prospective'
  return {
    mode, verify: mode === 'review', nodes: [], segments: [],
    system: {
      id: '', name: '', code_name: nda ? '' : null, description: '', cable_type: cableType, default_ownership: defaultOwnership(cableType),
      rfs_status: 'planned', rfs_quarter: null, eol_status: 'active', eol_quarter: null,
      fiber_pair_count: null, design_capacity_per_fp_t: null, consortium_owners: [], margin: null,
    },
  }
}

const round = (v: number, places: number): number => Math.round(v * 10 ** places) / 10 ** places

/** The server's default numbers for a segment between two points. */
export function estimateSegment(start: { lat: number; lng: number }, end: { lat: number; lng: number }, type: SegmentType): Estimate {
  const length = round(distKm(start, end) * (type === 'wet' ? 1.2 : 1.3), 1)
  return { length_km: length, latency: round(length * 0.005, 3), cost_weight: 1, reliability: type === 'wet' ? 0.9999 : 0.999 }
}

/** Wet unless an end is a PoP: a landing station or branching unit joined to another is submarine, a PoP hop is on land. */
export function defaultSegmentType(a: Pick<WizardNode, 'type'>, b: Pick<WizardNode, 'type'>): SegmentType {
  const wetEnd = (n: Pick<WizardNode, 'type'>) => n.type === 'landing_station' || n.type === 'branching_unit'
  return wetEnd(a) && wetEnd(b) ? 'wet' : 'terrestrial'
}

/** Normalise an id the way the server does (upper case; it will reject anything outside letters, digits, `-`, `_`, `&`). */
export const cleanId = (raw: string, max: number): string => raw.toUpperCase().replace(/[^A-Z0-9_&-]/g, '').slice(0, max)

// ── Nodes ────────────────────────────────────────────────────────────────────

export function nodeFromExisting(n: CableNode): WizardNode {
  return {
    ref: n.id, existing: true, id: n.id, name: n.name, type: n.type, country: n.country, city: n.city ?? null, lat: n.lat, lng: n.lng,
    owner: n.owner ?? '', on_net: n.on_net ?? null, confidential: !!n.confidential, description: n.description ?? null,
  }
}

/** A temporary ref for a new landing: NEW-1, NEW-2, ... (never clashing with a ref already in the document). */
export function newNodeRef(doc: WizardDoc): string {
  const used = new Set(doc.nodes.map(n => n.ref))
  let i = 1
  while (used.has(`NEW-${i}`)) i += 1
  return `NEW-${i}`
}

/** A suggested id for a new landing in the dataset's style: three letters of the city and a digit (SYD1; PoPs end 2, 3), or <CABLE>BU1. */
export function suggestNodeId(p: { name: string; city: string | null; type: NodeType }, systemId: string, taken: ReadonlySet<string>): string {
  const isBu = p.type === 'branching_unit'
  const letters = (p.city || p.name).toUpperCase().replace(/[^A-Z]/g, '')
  const stem = isBu ? `${cleanId(systemId, 10).replace(/-/g, '') || 'NEW'}BU` : (letters.slice(0, 3) || 'NEW').padEnd(3, 'X')
  const first = ({ landing_station: 1, primary_pop: 2, secondary_pop: 3, extension_pop: 4 } as Partial<Record<NodeType, number>>)[p.type] ?? 1
  for (let n = first; n < 100; n += 1) {
    const id = `${stem}${n}`.slice(0, ID_MAX.node)
    if (!taken.has(id)) return id
  }
  return stem
}
export const takenNodeIds = (doc: WizardDoc, net: NetIndex): Set<string> => new Set([...net.nodes, ...doc.nodes.map(n => n.id.toUpperCase())])

export function blankNode(doc: WizardDoc): WizardNode {
  return {
    ref: newNodeRef(doc), existing: false, id: '', name: '', type: 'landing_station', country: '', city: null, lat: Number.NaN, lng: Number.NaN,
    owner: '', on_net: null, confidential: doc.system.cable_type === 'nda', description: null,
  }
}

// ── Segments ─────────────────────────────────────────────────────────────────

/** A segment id in the dataset's style: <SYSTEM>-<A>-<B>, with -2, -3, ... when taken. */
export function segmentId(systemId: string, a: string, b: string, taken: ReadonlySet<string>): string {
  const base = cleanId(`${systemId}-${a}-${b}`, ID_MAX.segment)
  if (!taken.has(base)) return base
  for (let i = 2; i < 100; i += 1) {
    const id = cleanId(`${base}-${i}`, ID_MAX.segment)
    if (!taken.has(id)) return id
  }
  return base
}
export const takenSegmentIds = (doc: WizardDoc, net: NetIndex): Set<string> => new Set([...net.segments.keys(), ...doc.segments.map(s => s.id.toUpperCase())])

function segmentName(sys: WizardSystem, a: WizardNode, b: WizardNode, type: SegmentType): string {
  return `${type === 'terrestrial' ? 'Terrestrial' : (sys.id || sys.name)} ${a.name || a.id}–${b.name || b.id}`.trim()
}

/** A new segment between two landings, its numbers estimated and its lifecycle the cable's. */
export function newSegment(doc: WizardDoc, a: WizardNode, b: WizardNode, net: NetIndex): WizardSegment {
  const type = defaultSegmentType(a, b)
  const sys = doc.system
  return {
    id: segmentId(sys.id, a.id, b.id, takenSegmentIds(doc, net)), name: segmentName(sys, a, b, type), start: a.ref, end: b.ref, type, ownership: null,
    ...estimateSegment(a, b, type), waypoints: null,
    rfs_status: sys.rfs_status, rfs_quarter: sys.rfs_quarter, eol_status: sys.eol_status, eol_quarter: sys.eol_quarter,
    design_capacity_per_fp_t: null, estimated: true,
  }
}

const linked = (doc: WizardDoc, a: string, b: string): boolean => doc.segments.some(s => (s.start === a && s.end === b) || (s.start === b && s.end === a))

/** Join the landings at `pairs` (index i = landings i and i+1) that no segment joins yet. */
export function linkPairs(doc: WizardDoc, pairs: number[], net: NetIndex): WizardDoc {
  let out = doc
  for (const i of [...new Set(pairs)]) {
    const a = out.nodes[i], b = out.nodes[i + 1]
    if (a && b && !linked(out, a.ref, b.ref)) out = { ...out, segments: [...out.segments, newSegment(out, a, b, net)] }
  }
  return out
}
/** The landing pairs (by index) no segment joins. */
export const missingPairs = (doc: WizardDoc): number[] => doc.nodes.slice(1).map((_, i) => i).filter(i => !linked(doc, doc.nodes[i].ref, doc.nodes[i + 1].ref))
/** Does the segment join two landings that are next to each other in the cable order (as opposed to a branch)? */
export const isChainSegment = (doc: WizardDoc, s: WizardSegment): boolean => {
  const i = doc.nodes.findIndex(n => n.ref === s.start), j = doc.nodes.findIndex(n => n.ref === s.end)
  return i >= 0 && j >= 0 && Math.abs(i - j) === 1
}

export function addLanding(doc: WizardDoc, node: WizardNode, net: NetIndex): WizardDoc {
  const n = doc.system.cable_type === 'nda' && !node.existing ? { ...node, confidential: true } : node
  const next = { ...doc, nodes: [...doc.nodes, n] }
  return linkPairs(next, [doc.nodes.length - 1], net)
}

export function removeLanding(doc: WizardDoc, ref: string, net: NetIndex): WizardDoc {
  const k = doc.nodes.findIndex(n => n.ref === ref)
  if (k < 0) return doc
  const next = { ...doc, nodes: doc.nodes.filter(n => n.ref !== ref), segments: doc.segments.filter(s => s.start !== ref && s.end !== ref) }
  return linkPairs(next, [k - 1], net)
}

export function moveLanding(doc: WizardDoc, index: number, dir: -1 | 1, net: NetIndex): WizardDoc {
  const j = index + dir
  if (j < 0 || j >= doc.nodes.length) return doc
  const nodes = [...doc.nodes]
  ;[nodes[index], nodes[j]] = [nodes[j], nodes[index]]
  const lo = Math.min(index, j)
  return linkPairs({ ...doc, nodes }, [lo - 1, lo, lo + 1], net)
}

export const replaceNode = (doc: WizardDoc, node: WizardNode): WizardDoc => ({ ...doc, nodes: doc.nodes.map(n => (n.ref === node.ref ? node : n)) })

const numericKeys = ['length_km', 'latency', 'cost_weight', 'reliability'] as const

/** Change a segment. Editing a number confirms it; changing the ends or the medium of an estimated segment re-estimates it; editing the length moves an untouched latency with it. */
export function patchSegment(doc: WizardDoc, id: string, patch: Partial<WizardSegment>): WizardDoc {
  const segments = doc.segments.map(s => {
    if (s.id !== id) return s
    let next: WizardSegment = { ...s, ...patch }
    if (patch.length_km !== undefined && patch.latency === undefined && (s.latency == null || s.latency === round(s.length_km * 0.005, 3))) next.latency = round(patch.length_km * 0.005, 3)
    if (numericKeys.some(k => patch[k] !== undefined) && patch.estimated === undefined) next.estimated = false
    const a = doc.nodes.find(n => n.ref === next.start), b = doc.nodes.find(n => n.ref === next.end)
    const reshaped = patch.start !== undefined || patch.end !== undefined || patch.type !== undefined
    if (reshaped && s.estimated && patch.estimated === undefined && a && b) next = { ...next, ...estimateSegment(a, b, next.type), estimated: true }
    return next
  })
  return { ...doc, segments }
}
/** Take the server's estimate for a segment that is still only estimated. */
export const applyEstimate = (doc: WizardDoc, id: string, e: Estimate): WizardDoc => ({ ...doc, segments: doc.segments.map(s => (s.id === id && s.estimated ? { ...s, ...e } : s)) })
export const confirmEstimates = (doc: WizardDoc): WizardDoc => ({ ...doc, segments: doc.segments.map(s => ({ ...s, estimated: false })) })
export const removeSegment = (doc: WizardDoc, id: string): WizardDoc => ({ ...doc, segments: doc.segments.filter(s => s.id !== id) })

/** A branch: a segment between any two landings of the cable. */
export function addBranch(doc: WizardDoc, aRef: string, bRef: string, net: NetIndex): WizardDoc {
  const a = doc.nodes.find(n => n.ref === aRef), b = doc.nodes.find(n => n.ref === bRef)
  return a && b && a.ref !== b.ref ? { ...doc, segments: [...doc.segments, newSegment(doc, a, b, net)] } : doc
}

// ── The cable itself ─────────────────────────────────────────────────────────

/**
 * Change the cable's own fields. Keeps the rest of the document in step: the default ownership follows the cable type,
 * NDA clears or asks for a code name and flags new landings confidential, a changed id renames the segments built on it,
 * and a segment whose lifecycle was the cable's follows the cable's new one.
 */
export function patchSystem(doc: WizardDoc, patch: Partial<WizardSystem>): WizardDoc {
  const old = doc.system
  const sys: WizardSystem = { ...old, ...patch }
  if (patch.cable_type && patch.default_ownership === undefined) sys.default_ownership = defaultOwnership(sys.cable_type, CONTRACTED_RIGHTS.includes(old.default_ownership) ? old.default_ownership : null)
  if (sys.cable_type !== 'nda') sys.code_name = null
  else if (sys.code_name == null) sys.code_name = ''
  if (sys.rfs_status !== 'planned') sys.rfs_quarter = null
  if (sys.eol_status !== 'eol') sys.eol_quarter = null
  const rfsSame = (s: WizardSegment) => s.rfs_status === old.rfs_status && s.rfs_quarter === old.rfs_quarter
  const eolSame = (s: WizardSegment) => s.eol_status === old.eol_status && s.eol_quarter === old.eol_quarter
  const prefix = old.id ? `${old.id}-` : ''
  const segments = doc.segments.map(s => {
    let n = s
    if (rfsSame(s)) n = { ...n, rfs_status: sys.rfs_status, rfs_quarter: sys.rfs_quarter }
    if (eolSame(s)) n = { ...n, eol_status: sys.eol_status, eol_quarter: sys.eol_quarter }
    if (doc.mode === 'new' && prefix && sys.id !== old.id && n.id.startsWith(prefix)) n = { ...n, id: cleanId(`${sys.id}-${n.id.slice(prefix.length)}`, ID_MAX.segment), name: n.name.replace(old.id, sys.id) }
    return n
  })
  const nodes = sys.cable_type === 'nda' && old.cable_type !== 'nda' ? doc.nodes.map(n => (n.existing ? n : { ...n, confidential: true })) : doc.nodes
  return { ...doc, system: sys, segments, nodes }
}

// ── Waypoints ────────────────────────────────────────────────────────────────

export const waypointsText = (w: [number, number][] | null | undefined): string => (w ?? []).map(([a, b]) => `${a}, ${b}`).join('\n')

/** "lat, lng" per line -> points; an error names the first bad line. Blank = no waypoints. */
export function parseWaypoints(text: string): { points: [number, number][] | null; error: string | null } {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  const points: [number, number][] = []
  for (const [i, line] of lines.entries()) {
    const parts = line.split(/[,;\s]+/).filter(Boolean).map(Number)
    const ok = parts.length === 2 && parts.every(Number.isFinite) && Math.abs(parts[0]) <= 90 && Math.abs(parts[1]) <= 180
    if (!ok) return { points: null, error: `Line ${i + 1} is not "lat, lng".` }
    points.push([parts[0], parts[1]])
  }
  return { points: points.length > 0 ? points : null, error: null }
}

// ── Documents and drafts ─────────────────────────────────────────────────────

/** A document as the server sent it, with every field present (a draft saved by an older version, or a partial one, still opens). */
export function normaliseDoc(raw: Partial<WizardDoc> | null | undefined, mode: WizardMode = 'new'): WizardDoc {
  const base = blankDoc(raw?.mode ?? mode)
  const sys = { ...base.system, ...(raw?.system ?? {}) }
  return {
    mode: raw?.mode ?? mode, verify: raw?.verify ?? base.verify,
    system: { ...sys, consortium_owners: sys.consortium_owners ?? [], default_ownership: sys.default_ownership ?? defaultOwnership(sys.cable_type) },
    nodes: (raw?.nodes ?? []).map(n => ({ ...n, existing: !!n.existing, id: n.id || n.ref, owner: n.owner ?? '', city: n.city ?? null, on_net: n.on_net ?? null, confidential: !!n.confidential, description: n.description ?? null })),
    segments: (raw?.segments ?? []).map(s => ({ ...s, ownership: s.ownership ?? null, latency: s.latency ?? null, waypoints: s.waypoints ?? null, design_capacity_per_fp_t: s.design_capacity_per_fp_t ?? null, estimated: !!s.estimated })),
  }
}

export interface WizardSession { draftId: string | null; doc: WizardDoc; step: WizardStepId }

/** A stored draft -> where the wizard resumes. */
export const sessionFromDraft = (d: Draft): WizardSession => ({ draftId: d.id, doc: normaliseDoc(d.doc), step: STEPS.some(s => s.id === d.step) ? d.step : 'cable' })
/** The wizard's state -> the body the server stores (`{doc, step}`). */
export const draftBody = (doc: WizardDoc, step: WizardStepId): { doc: WizardDoc; step: WizardStepId } => ({ doc, step })

/** A title for a draft the user has not named: the cable's name, else its id, else a placeholder. */
export const docTitle = (doc: WizardDoc): string => doc.system.name.trim() || doc.system.id.trim() || 'Untitled cable'

/** Where a wizard session begins: a blank cable, a stored draft, or a review of an existing cable. */
export type WizardStart = { kind: 'blank' } | { kind: 'draft'; id: string } | { kind: 'review'; systemId: string }
