/**
 * tsaBuddy — "TSABuddy" without a model: understand a route request as it is typed.
 *
 * Reads the text with the same rule-based engine as the CRM import and the Solution Parser (solutionText.ts) and maps the
 * reading onto RouteBuilder's route search: start and end node, via / avoid for nodes, segments, systems and countries,
 * diversity, hop limits, the optimise-for objective — plus the two things only a route search has: how to SORT the
 * results ("sort by margin", "push outages down") and the outage objectives ("avoid outages").
 *
 * Pure and synchronous, so the whole thing runs on every keystroke with no network call: the form can be built while the
 * person is still typing, and the search is run when they say so.
 */
import type { CableNode, NlpSortMode, ParsedSolution, ReadChip, RouteConstraints, RouteRequest } from '../types'
import { NO_ROUTING } from '../types'
import { fold, parseSolutionLines } from './solutionText'
import type { Gazetteer } from './solutionText'

export type Certainty = 'high' | 'medium' | 'low'

export interface EndNote {
  node: CableNode | null
  /** What was read ("Singapore (city)") and how sure the match was. */
  label: string
  confidence: ParsedSolution['a_end']['confidence']
  /** When the end names a city with several nodes: which one was used. */
  note: string | null
}

export interface Understood {
  /** The request so far — every field that has been read; start / end appear as soon as each is. */
  req: Partial<RouteRequest>
  complete: boolean
  start: EndNote | null
  end: EndNote | null
  routing: RouteConstraints
  sort: NlpSortMode | null
  /** The objective / sort readings that are not part of RouteConstraints (margin, outages, availability). */
  extras: ReadChip[]
  ambiguities: string[]
  certainty: Certainty
  explanation: string
}

const METRIC = 'hops|distance|latency|margin|capacity|ownership|outages|availability'
const SORT_BY_RE = new RegExp(`\\b(?:sort(?:ed)?|order(?:ed)?|rank(?:ed)?)\\s+(?:them\\s+|the\\s+)?(?:results\\s+|routes\\s+)?by\\s+(?:the\\s+)?(?:highest\\s+|lowest\\s+)?(${METRIC})\\b`)
const OPTIMISE_RE = new RegExp(`\\b(?:optimi[sz]e|optimi[sz]ing|prioriti[sz]e|prioriti[sz]ing|focus(?:ed)?\\s+on)\\s+(?:for\\s+)?(?:the\\s+)?(?:highest\\s+|lowest\\s+|best\\s+)?(${METRIC})\\b`)
const NO_OUTAGES_RE = /\b(?:avoid(?:ing)?|no|without)\s+outages?\b|\bhealthy\s+routes?\b|\boutage[ -]free\b/
const OUTAGES_DOWN_RE = /\bpush\s+outages?\s+down\b|\boutage\s+routes?\s+last\b/
const RELIABLE_RE = /\bmost\s+reliable\b|\bhighest\s+availability\b/

const SORTS = new Set<string>(['hops', 'distance', 'latency', 'availability', 'margin', 'capacity', 'ownership', 'outages'])
const OPTIMISES = new Set<string>(['hops', 'distance', 'latency', 'margin', 'capacity', 'ownership', 'outages'])

/** The sort and the objective that only a route search has (and "margin" / "outages", which a solution does not). */
function searchPreferences(text: string, routing: RouteConstraints): { optimise: string | null; sort: NlpSortMode | null } {
  const t = fold(text)
  let optimise: string | null = routing.optimise_for
  let sort: string | null = null
  const opt = OPTIMISE_RE.exec(t)
  if (opt && OPTIMISES.has(opt[1])) optimise = opt[1]
  if (NO_OUTAGES_RE.test(t)) optimise = 'outages'
  const by = SORT_BY_RE.exec(t)
  if (by && SORTS.has(by[1])) sort = by[1]
  if (OUTAGES_DOWN_RE.test(t)) sort = 'outages'
  if (RELIABLE_RE.test(t)) sort = 'availability'
  return { optimise, sort: sort as NlpSortMode | null }
}

function endNote(end: ParsedSolution['a_end'], gaz: Gazetteer, nodesById: Record<string, CableNode>): EndNote | null {
  const ep = end.endpoint
  if (!ep) return null
  if (ep.level === 'pop' && ep.node_id) {
    const node = nodesById[ep.node_id] ?? null
    return { node, label: end.label ?? ep.node_id, confidence: end.confidence, note: null }
  }
  if (ep.level === 'city') {
    // A city with no PoP named ends at a cable landing station (CLS); with none in the city, the nearest in its country.
    const landing = gaz.cityLanding(ep.city ?? '', ep.country ?? null)
    const nodes = gaz.cityNodes.get((ep.city ?? '').toLowerCase()) ?? []
    const usable = nodes.filter(n => gaz.connected.has(n.id))
    const pick = landing[0] ?? (usable.length ? usable : nodes)[0] ?? null
    const note = pick && landing.length > 1 ? `${ep.city} has ${landing.length} landing stations — using ${pick.id} (${pick.name}); name another to choose it` : null
    return { node: pick, label: end.label ?? String(ep.city), confidence: end.confidence, note }
  }
  return { node: null, label: end.label ?? 'a Target Site', confidence: end.confidence, note: 'a Target Site is not on the network — name a PoP or city' }
}

function sentence(u: Pick<Understood, 'start' | 'end' | 'routing' | 'sort'>, chips: ReadChip[], extras: string[]): string {
  const name = (e: EndNote | null) => (e?.node ? `${e.node.city ?? e.node.name} (${e.node.id})` : e?.label ?? '…')
  const via = chips.filter(c => c.polarity === 'include').map(c => c.label)
  const avoid = chips.filter(c => c.polarity === 'avoid').map(c => c.label)
  const parts = [`Routes from ${name(u.start)} to ${name(u.end)}`]
  if (via.length) parts.push(`via ${via.join(', ')}`)
  if (avoid.length) parts.push(`avoiding ${avoid.join(', ')}`)
  const tail = [...chips.filter(c => c.polarity === 'info').map(c => c.label), ...extras]
  return parts.join(' ') + (tail.length ? ` — ${tail.join('; ')}` : '')
}

/** The route-search request for a reading: each end as soon as it is a node, then every constraint that was read. */
function buildRequest(start: EndNote | null, end: EndNote | null, routing: RouteConstraints, diversity: string, optimise: string | null): Partial<RouteRequest> {
  return {
    ...(start?.node ? { start_node_id: start.node.id } : {}), ...(end?.node ? { end_node_id: end.node.id } : {}),
    must_include_nodes: routing.must_include_nodes, must_avoid_nodes: routing.must_avoid_nodes,
    must_include_segments: routing.must_include_segments, must_avoid_segments: routing.must_avoid_segments,
    must_include_systems: routing.must_include_systems, must_avoid_systems: routing.must_avoid_systems,
    must_include_countries: routing.must_include_countries, must_avoid_countries: routing.must_avoid_countries,
    diversity: diversity as RouteRequest['diversity'],
    ...(routing.max_wet_hops ? { max_wet_hops: routing.max_wet_hops } : {}),
    ...(routing.max_terrestrial_hops ? { max_terrestrial_hops: routing.max_terrestrial_hops } : {}),
    ...(optimise ? { optimise_for: optimise } : {}),
    ...(routing.include_target_cables ? { include_target_cables: true } : {}),
  }
}

const isSure = (e: EndNote | null): boolean => e?.confidence === 'exact' || e?.confidence === 'alias'

/** Understand one request. Cheap enough to call on every keystroke. */
export function understand(text: string, gaz: Gazetteer, nodesById: Record<string, CableNode>): Understood | null {
  const { proposals } = parseSolutionLines(text, gaz, null)
  const p = proposals[0]
  if (!p) return null
  const routing = { ...NO_ROUTING, ...p.routing, service_date: null }       // a route search has no RFS: the date is the form's own
  const start = endNote(p.a_end, gaz, nodesById)
  const end = endNote(p.z_end, gaz, nodesById)
  const { optimise, sort } = searchPreferences(text, routing)
  const req = buildRequest(start, end, routing, routing.diversity ?? (p.protected ? 'full' : 'none'), optimise)
  const chips = p.routing_read?.filter(c => c.what !== 'date') ?? []
  const extras: ReadChip[] = []
  if (optimise && optimise !== routing.optimise_for) extras.push({ polarity: 'info', what: 'objective', id: optimise, label: `optimise for ${optimise}`, matched: '' })
  if (sort) extras.push({ polarity: 'info', what: 'objective', id: `sort:${sort}`, label: `sort by ${sort}`, matched: '' })
  const complete = !!(start?.node && end?.node)
  const ambiguities = [...(p.unresolved ?? []), ...[start, end].flatMap(e => (e?.note ? [e.note] : []))]
  let certainty: Certainty = 'low'
  if (complete) certainty = isSure(start) && isSure(end) && ambiguities.length === 0 ? 'high' : 'medium'
  const understood: Understood = { req, complete, start, end, routing, sort, extras, ambiguities, certainty, explanation: '' }
  understood.explanation = sentence(understood, chips, extras.map(c => c.label))
  return understood
}

/** The full RouteRequest, for the search itself (everything the route search needs, with empty lists where nothing was read). */
export function toRouteRequest(u: Understood): RouteRequest | null {
  if (!u.complete || !u.req.start_node_id || !u.req.end_node_id) return null
  return {
    must_include_nodes: [], must_avoid_nodes: [], must_avoid_segments: [], must_include_segments: [], must_include_systems: [], must_avoid_systems: [],
    diversity: 'none', ...u.req, start_node_id: u.req.start_node_id, end_node_id: u.req.end_node_id,
  }
}
