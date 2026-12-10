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
 *
 * Where it sits: components/NlpChat.tsx (the bar above the route search) calls understand() on every keystroke and shows what was
 * read, then toRouteRequest() when the person asks for the search. There is no AI or LLM anywhere in this path (BR-61).
 * The reading of places and constraints is in solutionText.ts. That reader exists twice, here in the browser and on the server in
 * forecast/wizard.py, and both are held to one shared fixture file, so a change to the reading rules has to be made in both.
 * This file only adds the route-search extras on top (sort and objective phrases) and shapes the answer.
 */
import type { CableNode, NlpSortMode, ParsedSolution, ReadChip, RouteConstraints, RouteRequest } from '../types'
import { NO_ROUTING } from '../types'
import { fold, parseSolutionLines } from './solutionText'
import type { Gazetteer } from './solutionText'

// How far to trust a reading. high: both ends found with an exact or alias match and nothing ambiguous.
// medium: both ends found, but one was a looser match or something was ambiguous.
// low: an end is missing.
export type Certainty = 'high' | 'medium' | 'low'

// One end of the route (start or end) as it was understood.
export interface EndNote {
  node: CableNode | null
  /** What was read ("Singapore (city)") and how sure the match was. */
  label: string
  confidence: ParsedSolution['a_end']['confidence']
  /** When the end names a city with several nodes: which one was used. */
  note: string | null
}

// Everything read from the text so far. `req` is partial until both ends are known (`complete`).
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

// The words a person can say after "sort by" or "optimise for". The patterns run on folded text
// (lower-case, accents removed, see fold in solutionText.ts), so they are all lower-case.
const METRIC = 'hops|distance|latency|margin|capacity|ownership|outages|availability'
const SORT_BY_RE = new RegExp(`\\b(?:sort(?:ed)?|order(?:ed)?|rank(?:ed)?)\\s+(?:them\\s+|the\\s+)?(?:results\\s+|routes\\s+)?by\\s+(?:the\\s+)?(?:highest\\s+|lowest\\s+)?(${METRIC})\\b`)
const OPTIMISE_RE = new RegExp(`\\b(?:optimi[sz]e|optimi[sz]ing|prioriti[sz]e|prioriti[sz]ing|focus(?:ed)?\\s+on)\\s+(?:for\\s+)?(?:the\\s+)?(?:highest\\s+|lowest\\s+|best\\s+)?(${METRIC})\\b`)
// Phrases with a fixed meaning. "avoid outages" and its cousins set the objective. "push outages
// down" and "most reliable" set the sort.
const NO_OUTAGES_RE = /\b(?:avoid(?:ing)?|no|without)\s+outages?\b|\bhealthy\s+routes?\b|\boutage[ -]free\b/
const OUTAGES_DOWN_RE = /\bpush\s+outages?\s+down\b|\boutage\s+routes?\s+last\b/
const RELIABLE_RE = /\bmost\s+reliable\b|\bhighest\s+availability\b/

// "availability" can be sorted on but is not allowed as an optimise-for objective, so the two
// lists differ.
const SORTS = new Set<string>(['hops', 'distance', 'latency', 'availability', 'margin', 'capacity', 'ownership', 'outages'])
const OPTIMISES = new Set<string>(['hops', 'distance', 'latency', 'margin', 'capacity', 'ownership', 'outages'])

/** The sort and the objective that only a route search has (and "margin" / "outages", which a solution does not). */
// Reads the two things only a route search has: the objective and the sort. The checks run in
// order and a later one overwrites an earlier one, so "avoid outages" beats a plain "optimise for
// hops" said in the same text. The objective starts from whatever the main reader already found.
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

// Turns one end of the reading into a node. Three cases. A named PoP is used as it is. A city is
// resolved to one node (below). Anything else is a Target Site, which is not on the network, so
// there is no node and we say so.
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
    // Choice order: first landing station, else a connected node in the city, else any node in it.
    // With more than one landing station we use the first and tell the person how to pick another.
    const pick = landing[0] ?? (usable.length ? usable : nodes)[0] ?? null
    const note = pick && landing.length > 1 ? `${ep.city} has ${landing.length} landing stations — using ${pick.id} (${pick.name}); name another to choose it` : null
    return { node: pick, label: end.label ?? String(ep.city), confidence: end.confidence, note }
  }
  return { node: null, label: end.label ?? 'a Target Site', confidence: end.confidence, note: 'a Target Site is not on the network — name a PoP or city' }
}

// Builds the one-line plain-English echo of the reading ("Routes from A to B via X avoiding Y"),
// so the person can see what we understood before running anything.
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
// Maps the reading onto the fields of a route search request. The start and end are left out until
// they are nodes, and the hop limits, objective and target cables are left out unless they were
// read, so the request stays partial until it is ready.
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

// Only an exact or alias match counts as sure. Anything fuzzier lowers the certainty.
const isSure = (e: EndNote | null): boolean => e?.confidence === 'exact' || e?.confidence === 'alias'

/** Understand one request. Cheap enough to call on every keystroke. */
// Steps: 1) read the text with the shared parser. 2) take the first proposal, since a route
// request has one pair of ends. 3) work out each end. 4) add the sort and objective. 5) build the
// request, the notes about anything unclear, and the certainty. 6) write the plain-English sentence.
// Returns null when the parser found nothing at all.
export function understand(text: string, gaz: Gazetteer, nodesById: Record<string, CableNode>): Understood | null {
  const { proposals } = parseSolutionLines(text, gaz, null)
  const p = proposals[0]
  if (!p) return null
  const routing = { ...NO_ROUTING, ...p.routing, service_date: null }       // a route search has no RFS: the date is the form's own
  const start = endNote(p.a_end, gaz, nodesById)
  const end = endNote(p.z_end, gaz, nodesById)
  const { optimise, sort } = searchPreferences(text, routing)
  // With no diversity said, a protected reading means full diversity, else none.
  const req = buildRequest(start, end, routing, routing.diversity ?? (p.protected ? 'full' : 'none'), optimise)
  // The date chip is dropped: a route search has no date (see the routing line above).
  const chips = p.routing_read?.filter(c => c.what !== 'date') ?? []
  // Sort and objective readings are not part of RouteConstraints, so they are kept here as extra
  // chips to show.
  const extras: ReadChip[] = []
  if (optimise && optimise !== routing.optimise_for) extras.push({ polarity: 'info', what: 'objective', id: optimise, label: `optimise for ${optimise}`, matched: '' })
  if (sort) extras.push({ polarity: 'info', what: 'objective', id: `sort:${sort}`, label: `sort by ${sort}`, matched: '' })
  const complete = !!(start?.node && end?.node)
  const ambiguities = [...(p.unresolved ?? []), ...[start, end].flatMap(e => (e?.note ? [e.note] : []))]
  // Low until both ends are nodes. Then high only if both are sure matches with nothing unclear.
  let certainty: Certainty = 'low'
  if (complete) certainty = isSure(start) && isSure(end) && ambiguities.length === 0 ? 'high' : 'medium'
  // The sentence needs the other fields, so it is filled in after the object exists.
  const understood: Understood = { req, complete, start, end, routing, sort, extras, ambiguities, certainty, explanation: '' }
  understood.explanation = sentence(understood, chips, extras.map(c => c.label))
  return understood
}

/** The full RouteRequest, for the search itself (everything the route search needs, with empty lists where nothing was read). */
// Returns null until both ends are nodes. The list fields are filled with empty arrays because
// the real request type needs them, and anything read overrides those defaults.
export function toRouteRequest(u: Understood): RouteRequest | null {
  if (!u.complete || !u.req.start_node_id || !u.req.end_node_id) return null
  return {
    must_include_nodes: [], must_avoid_nodes: [], must_avoid_segments: [], must_include_segments: [], must_include_systems: [], must_avoid_systems: [],
    diversity: 'none', ...u.req, start_node_id: u.req.start_node_id, end_node_id: u.req.end_node_id,
  }
}
