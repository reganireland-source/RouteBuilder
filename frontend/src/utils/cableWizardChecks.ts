/**
 * utils/cableWizardChecks.ts — the cheap, client-side half of the Cable Wizard's checks, plus the node search and
 * duplicate finder behind the landing picker. Pure functions only (no React, no fetch).
 *
 * `precheck` mirrors the BLOCKING rules the server can decide from the document alone, so each step's Next button can
 * be disabled with a reason straight away. It is not the authority: POST /api/cable-wizard/check runs on entering
 * Review and again when publishing, and knows the things only the server knows (who may see what, the country coverage).
 */
import type { CableNode, Issue, WizardDoc, WizardSegment, WizardStepId } from '../types'
import { haversineKm } from './editorGeo'
import { rankNodeCandidates } from './nodeMatch'
import { lifecycleError, toNumOrNull } from './refData'

/** Per-entity id limits and characters: backend/app/id_utils.py (ids are upper-cased on write). */
export const ID_MAX = { node: 15, segment: 30, system: 15 } as const
export const ID_RE = /^[A-Za-z0-9_&-]+$/

/** What already exists in the network, for clash checks: system ids, segment id -> its system id, node ids. */
export interface NetIndex { systems: Set<string>; segments: Map<string, string>; nodes: Set<string> }

export const netIndex = (nodes: { id: string }[], segments: { id: string; system_id: string }[], systems: { id: string }[]): NetIndex => ({
  systems: new Set(systems.map(s => s.id.toUpperCase())),
  segments: new Map(segments.map(s => [s.id.toUpperCase(), s.system_id.toUpperCase()])),
  nodes: new Set(nodes.map(n => n.id.toUpperCase())),
})

export const EMPTY_NET: NetIndex = { systems: new Set(), segments: new Map(), nodes: new Set() }

export interface PrecheckCtx { net: NetIndex; canNda: boolean }

const issue = (step: WizardStepId, message: string, field: string | null = null, ref: string | null = null): Issue => ({ step, field, ref, message })

/** "" -> null, numbers and numeric text -> number, anything else -> NaN (so a bad entry is told from a blank one). */
const numOf = (v: unknown): number | null => (v == null || v === '' ? null : (toNumOrNull(v) ?? Number.NaN))

const positive = (n: number): boolean => Number.isFinite(n) && n > 0

function idProblem(raw: string, max: number, what: string): string | null {
  const id = raw.trim()
  if (!id) return `Give the ${what} an id.`
  if (!ID_RE.test(id)) return `The ${what} id may only use letters, digits, hyphens, underscores and ampersands.`
  return id.length > max ? `The ${what} id can be at most ${max} characters.` : null
}

function cableIssues(doc: WizardDoc, ctx: PrecheckCtx): Issue[] {
  const s = doc.system
  const out: Issue[] = []
  const bad = idProblem(s.id, ID_MAX.system, 'cable')
  if (bad) out.push(issue('cable', bad, 'id'))
  else if (doc.mode === 'new' && ctx.net.systems.has(s.id.trim().toUpperCase())) out.push(issue('cable', `A cable with the id ${s.id.trim().toUpperCase()} already exists.`, 'id'))
  if (!s.name.trim()) out.push(issue('cable', 'Give the cable a name.', 'name'))
  if (s.cable_type === 'nda') {
    if (!(s.code_name ?? '').trim()) out.push(issue('cable', 'An InfraDev NDA cable needs a code name.', 'code_name'))
    if (!ctx.canNda) out.push(issue('cable', 'Only InfraDev NDA viewers can build an NDA cable.', 'cable_type'))
  }
  return [...out, ...cableNumberIssues(doc)]
}

function cableNumberIssues(doc: WizardDoc): Issue[] {
  const s = doc.system
  const out: Issue[] = []
  const life = lifecycleError({ ...s })
  if (life) out.push(issue('cable', life, life.startsWith('A planned') ? 'rfs_quarter' : 'eol_quarter'))
  const cap = numOf(s.design_capacity_per_fp_t)
  if (cap != null && !positive(cap)) out.push(issue('cable', 'Design capacity per fibre pair must be a number above 0 (Tbps).', 'design_capacity_per_fp_t'))
  const fp = numOf(s.fiber_pair_count)
  if (fp != null && !(Number.isInteger(fp) && fp >= 0)) out.push(issue('cable', 'Fibre pairs must be a whole number, 0 or more.', 'fiber_pair_count'))
  return out
}

function newNodeIssues(doc: WizardDoc, ctx: PrecheckCtx): Issue[] {
  const out: Issue[] = []
  const seen = new Map<string, number>()
  for (const n of doc.nodes) seen.set(n.id.toUpperCase(), (seen.get(n.id.toUpperCase()) ?? 0) + 1)
  for (const n of doc.nodes.filter(x => !x.existing)) {
    const at = (m: string, f: string) => out.push(issue('landings', `${n.name || n.ref}: ${m}`, f, n.ref))
    if (!n.name.trim()) at('give the new landing a name.', 'name')
    const bad = idProblem(n.id, ID_MAX.node, 'landing')
    if (bad) at(bad, 'id')
    else if (ctx.net.nodes.has(n.id.toUpperCase()) || (seen.get(n.id.toUpperCase()) ?? 0) > 1) at(`the id ${n.id.toUpperCase()} is already taken.`, 'id')
    if (n.country.trim().length !== 2) at('give a 2-letter country code.', 'country')
    if (!Number.isFinite(n.lat) || !Number.isFinite(n.lng) || Math.abs(n.lat) > 90 || Math.abs(n.lng) > 180) at('latitude and longitude must be valid numbers.', 'lat')
  }
  return out
}

function landingIssues(doc: WizardDoc, ctx: PrecheckCtx): Issue[] {
  const out = doc.nodes.length < 2 ? [issue('landings', 'Pick at least two landings, in cable order.')] : []
  return [...out, ...newNodeIssues(doc, ctx)]
}

/** How many separate pieces the landings fall into once the segments join them (1 = one connected chain). */
export function componentCount(doc: WizardDoc): number {
  const parent = new Map(doc.nodes.map(n => [n.ref, n.ref]))
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r) ?? r
    parent.set(x, r)
    return r
  }
  for (const s of doc.segments) if (parent.has(s.start) && parent.has(s.end)) parent.set(find(s.start), find(s.end))
  return new Set(doc.nodes.map(n => find(n.ref))).size
}

function oneSegmentIssues(doc: WizardDoc, s: WizardSegment, ctx: PrecheckCtx, ids: Map<string, number>): Issue[] {
  const out: Issue[] = []
  const refs = new Set(doc.nodes.map(n => n.ref))
  const own = doc.system.id.trim().toUpperCase()
  const at = (m: string, f: string) => out.push(issue('segments', `${s.id || 'A segment'}: ${m}`, f, s.id))
  const bad = idProblem(s.id, ID_MAX.segment, 'segment')
  const owner = ctx.net.segments.get(s.id.toUpperCase())
  if (bad) at(bad, 'id')
  else if ((ids.get(s.id.toUpperCase()) ?? 0) > 1) at('this segment id is used twice in the cable.', 'id')
  else if (owner !== undefined && (doc.mode === 'new' || owner !== own)) at('this segment id already exists in the network.', 'id')
  if (!refs.has(s.start) || !refs.has(s.end)) at('start and end must be landings of this cable.', 'start')
  else if (s.start === s.end) at('start and end are the same landing.', 'end')
  if (!positive(s.length_km)) at('length must be above 0 km.', 'length_km')
  if (!(Number.isFinite(s.reliability) && s.reliability > 0 && s.reliability <= 1)) at('reliability must be above 0 and at most 1.', 'reliability')
  if (!(Number.isFinite(s.cost_weight) && s.cost_weight >= 0)) at('cost weight cannot be negative.', 'cost_weight')
  const life = lifecycleError({ ...s })
  if (life) at(life.toLowerCase(), 'rfs_quarter')
  const cap = numOf(s.design_capacity_per_fp_t)
  if (cap != null && !positive(cap)) at('design capacity must be above 0 Tbps.', 'design_capacity_per_fp_t')
  return out
}

function segmentIssues(doc: WizardDoc, ctx: PrecheckCtx): Issue[] {
  const ids = new Map<string, number>()
  for (const s of doc.segments) ids.set(s.id.toUpperCase(), (ids.get(s.id.toUpperCase()) ?? 0) + 1)
  const out = doc.segments.flatMap(s => oneSegmentIssues(doc, s, ctx, ids))
  if (doc.segments.length === 0) out.push(issue('segments', 'A cable needs at least one segment.'))
  else if (doc.nodes.length > 1 && componentCount(doc) > 1) out.push(issue('segments', `The landings are not all joined: they fall into ${componentCount(doc)} separate pieces.`))
  return out
}

/** Every blocking problem the browser can see by itself, in step order. */
export function precheck(doc: WizardDoc, ctx: PrecheckCtx): Issue[] {
  return [...cableIssues(doc, ctx), ...landingIssues(doc, ctx), ...segmentIssues(doc, ctx)]
}

/** The first thing stopping Next on `step` (only that step's own problems), or null. */
export function stepProblem(doc: WizardDoc, step: WizardStepId, ctx: PrecheckCtx): string | null {
  return precheck(doc, ctx).find(i => i.step === step)?.message ?? null
}

export type StepCounts = Record<WizardStepId, number>
export const countByStep = (issues: Issue[]): StepCounts => {
  const c: StepCounts = { cable: 0, landings: 0, segments: 0, review: 0 }
  for (const i of issues) c[i.step] += 1
  return c
}

// ── Landing picker ───────────────────────────────────────────────────────────

/** Existing nodes matching every word typed (id, name, city, country, owner), best first; `skip` = ids already picked. */
export function searchNodes(nodes: CableNode[], query: string, skip: ReadonlySet<string>, limit = 8): CableNode[] {
  const words = query.toLowerCase().split(/[\s,]+/).filter(Boolean)
  if (words.length === 0) return []
  const scored: { n: CableNode; score: number }[] = []
  for (const n of nodes) {
    if (skip.has(n.id)) continue
    const id = n.id.toLowerCase(), name = n.name.toLowerCase()
    const hay = `${id} ${name} ${(n.city ?? '').toLowerCase()} ${n.country.toLowerCase()} ${(n.owner ?? '').toLowerCase()}`
    if (!words.every(w => hay.includes(w))) continue
    const first = words[0]
    let score = 1
    if (id === first) score = 5
    else if (id.startsWith(first)) score = 4
    else if (name.startsWith(first)) score = 3
    else if ((n.city ?? '').toLowerCase().startsWith(first)) score = 2
    // Landing stations first: that is what a cable lands at.
    scored.push({ n, score: score + (n.type === 'landing_station' ? 0.5 : 0) })
  }
  return scored.sort((a, b) => b.score - a.score || a.n.name.localeCompare(b.n.name)).slice(0, limit).map(x => x.n)
}

export interface Duplicate { node: CableNode; distKm: number; reason: string }

/** Existing nodes a new landing is probably the same as: within ~2 km, or a similar name in the same country. */
export function likelyDuplicates(p: { name: string; city: string | null; country: string; lat: number; lng: number }, nodes: CableNode[], limit = 3): Duplicate[] {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return []
  const ranked = rankNodeCandidates({ lat: p.lat, lng: p.lng, name: p.name, city: p.city ?? undefined }, nodes, { maxKm: 20000, limit: nodes.length })
  const out: Duplicate[] = []
  for (const c of ranked) {
    const km = c.distKm
    if (km <= 2) out.push({ node: c.node, distKm: km, reason: km < 0.1 ? 'at the same spot' : `${km.toFixed(1)} km away` })
    else if (c.nameScore >= 0.5 && c.node.country.toUpperCase() === p.country.trim().toUpperCase()) out.push({ node: c.node, distKm: km, reason: 'similar name' })
  }
  return out.sort((a, b) => a.distKm - b.distKm).slice(0, limit)
}

/** "1.3294, 103.6927" -> ["1.3294", "103.6927"]; null when it is not two numbers. */
export function splitCoords(value: string): [string, string] | null {
  const parts = value.split(/[,;\s]+/).filter(Boolean)
  const isNum = (p: string) => /^-?\d+(\.\d+)?$/.test(p)
  return parts.length === 2 && parts.every(isNum) ? [parts[0], parts[1]] : null
}

export const distKm = (a: { lat: number; lng: number }, b: { lat: number; lng: number }): number => haversineKm([a.lat, a.lng], [b.lat, b.lng])
