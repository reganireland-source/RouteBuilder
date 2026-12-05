/**
 * finderSearch — the search behind the Option Finder (no React).
 *
 * Circuit options are found in three places, one tab each (spec §32): AVAILABLE cables (the default search), PROSPECTIVE cables (publicly
 * known, no rights of ours — the search includes them and keeps the routes that use one) and InfraDev NDA cables (InfraDev NDA only —
 * the search includes them and keeps the routes that use one). Every pairing of nearby nodes is searched with RouteBuilder's route
 * search; the answers are merged, de-duplicated by wet core and ranked. Progress is reported as it goes, so the screen can show a
 * progress bar and a running log instead of a list that keeps changing under the user's hands.
 */
import { api } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, DiversityType, Route, RouteConstraints, RouteRequest } from '../../types'
import { routeUsesAssumedLoop } from './forecastUi'
import type { EndStages } from './forecastUi'

export type FinderTab = 'available' | 'prospective' | 'nda'
export const TAB_ORDER: FinderTab[] = ['available', 'prospective', 'nda']

export interface Candidate { primary: Route; protect: Route | null; pair: string }

/** The search runs in stages, cheapest first, and each stage only adds what the earlier ones did not find (spec §32):
 *  subsea   — landing station to landing station with no terrestrial at all: which wet cores connect the two cities (about a second);
 *  backhaul — adds the city's primary PoP, so routes that need a terrestrial backhaul to it are found;
 *  deep     — every candidate node at each end, on request ("Search deeper"). */
export type StageId = 'subsea' | 'backhaul' | 'deep'
export interface StagePlan { id: StageId; pairs: [string, string][] }
export const STAGE_LABEL: Record<StageId, string> = {
  subsea: 'landing stations only, subsea', backhaul: 'adding the primary PoP and its backhaul', deep: 'more nodes at each end',
}
export const MAX_RESULTS = 8
const MORE_RESULTS = 4              // later stages may add up to this many more, each over a wet core not yet offered
const DEEP_PER_END = 4
/** An option longer than this many times the shortest one found is a detour (wet hops out and back), not a different way of doing the job. */
export const DETOUR = 1.6
/** How many candidate paths one search enumerates before ranking (the route search's default is 1,000). The finder keeps one route per
 *  distinct wet core, so it does not need a thousand variants of the same backhaul — this is several times faster for the same options. */
export const CANDIDATE_POOL = 400
/** The subsea-only stage is cheap (no backhaul variants), so it enumerates the full pool: a cable that is only a little longer is not missed. */
const SUBSEA_POOL = 1000
const PARALLEL = 2

/** One search: the pair, the diversity, the tab's cable kinds, and the solution's own routing constraints (via / avoid, hop caps, objective, date). */
export function request(start: string, end: string, diversity: DiversityType, tab: FinderTab, routing?: RouteConstraints, subsea = false): RouteRequest {
  const r = routing
  return {
    start_node_id: start, end_node_id: end,
    must_include_nodes: r?.must_include_nodes ?? [], must_avoid_nodes: r?.must_avoid_nodes ?? [],
    must_avoid_segments: r?.must_avoid_segments ?? [], must_include_segments: r?.must_include_segments ?? [],
    must_include_systems: r?.must_include_systems ?? [], must_avoid_systems: r?.must_avoid_systems ?? [],
    must_include_countries: r?.must_include_countries ?? [], must_avoid_countries: r?.must_avoid_countries ?? [],
    ...(r?.max_wet_hops ? { max_wet_hops: r.max_wet_hops } : {}),
    ...(r?.max_terrestrial_hops ? { max_terrestrial_hops: r.max_terrestrial_hops } : {}),
    ...(r?.optimise_for ? { optimise_for: r.optimise_for } : {}),
    ...(r?.service_date ? { service_date: r.service_date } : {}),
    diversity, candidate_pool: subsea ? SUBSEA_POOL : CANDIDATE_POOL, include_target_cables: tab !== 'available', ...(tab === 'nda' ? { include_nda_cables: true } : {}),
    ...(subsea ? { subsea_only: true, include_assumed_loops: false } : { include_assumed_loops: true }),
  }
}

/** The same route reached from the same ends is one option however it was found. */
export const sameRoute = (c: Candidate) => c.primary.nodes.join('>') + '|' + (c.protect?.nodes.join('>') ?? '')

/** The core of a route: its wet segments (primary and protect together). Routes over the same wet segments differ only in backhaul — the
 *  same solution to the customer — so only the first is offered; an all-terrestrial route has no wet segments, so its whole path is its key. */
export function coreOf(c: Candidate): string {
  const segs = [...c.primary.segments, ...(c.protect?.segments ?? [])]
  const wet = segs.filter(s => s.type === 'wet').map(s => s.segment_id)
  return [...new Set(wet.length ? wet : segs.map(s => s.segment_id))].sort().join('|')
}

/** Which tab a route belongs on: an InfraDev NDA cable puts it on that tab, else any Prospective segment, else it is Available. */
export function categoryOf(c: Candidate, confidentialSystems: ReadonlySet<string>): FinderTab {
  const segs = [...c.primary.segments, ...(c.protect?.segments ?? [])]
  if (segs.some(s => confidentialSystems.has(s.system_id))) return 'nda'
  return segs.some(s => s.ownership === 'target') ? 'prospective' : 'available'
}

/** Merge candidates: one route reached from the same ends is one option, and routes over different wet segments come first
 *  (one per distinct core, best weighted cost first) — not the same core with another backhaul wound onto it. */
export function rank(found: Candidate[]): Candidate[] {
  const seen = new Set<string>()
  const cores = new Set<string>()
  // A real backhaul always beats an assumed local loop: routes that need fewer assumed loops come first, then the best weighted cost.
  const loops = (c: Candidate) => Number(routeUsesAssumedLoop(c.primary)) + Number(routeUsesAssumedLoop(c.protect))
  const best = found.length ? Math.min(...found.map(c => c.primary.total_length_km)) : 0
  return [...found].sort((a, b) => loops(a) - loops(b) || a.primary.total_cost - b.primary.total_cost)
    .filter(c => c.primary.total_length_km <= best * DETOUR)
    .filter(c => {
      const k = sameRoute(c)
      const core = coreOf(c)
      if (seen.has(k) || cores.has(core)) return false
      seen.add(k)
      cores.add(core)
      return true
    })
    .slice(0, MAX_RESULTS)
}

/** What a search reports as it goes: a line for the log, and how many pairings are done. */
export interface SearchHooks {
  event: (line: string) => void
  progress: (done: number, total: number) => void
  /** True once the search is no longer wanted (the architect changed the question): no further pairings are started. */
  cancelled?: () => boolean
}

const cores = (list: Candidate[]) => new Set(list.map(coreOf)).size

/** Search every pairing (a couple at a time) for one tab. Nothing is shown until the whole search is done, so the list never reshuffles. */
export async function searchPairs(pairs: [string, string][], protectedSolution: boolean, diversity: DiversityType, tab: FinderTab, subsea: boolean,
  routing: RouteConstraints | undefined, confidentialSystems: ReadonlySet<string>, hooks: SearchHooks): Promise<Candidate[]> {
  const found: Candidate[] = []
  const queue = [...pairs]
  const started = performance.now()
  let done = 0
  let lastError: unknown = null
  hooks.event(`$ rb-route search --tab ${tab} --pairs ${pairs.length} --diversity ${protectedSolution ? diversity : 'none'} ${subsea ? '--subsea-only' : '--assume-loops'}`)
  hooks.progress(0, pairs.length)
  const worker = async (id: number) => {
    for (let pair = queue.shift(); pair && !hooks.cancelled?.(); pair = queue.shift()) {
      const label = `${pair[0]} → ${pair[1]}`
      hooks.event(`» [w${id}] ${label}  POST /api/routes`)
      const t0 = performance.now()
      try {
        const res = await api.searchRoutes(request(pair[0], pair[1], protectedSolution ? diversity : 'none', tab, routing, subsea))
        const got = protectedSolution
          ? res.primary_routes.map((p, i) => ({ primary: p, protect: res.diverse_routes[i] ?? null, pair: label })).filter(c => c.protect)
          : res.routes.map(r => ({ primary: r, protect: null, pair: label }))
        found.push(...got)
        const best = got.length ? ` · best ${Math.round(Math.min(...got.map(g => g.primary.total_length_km))).toLocaleString()} km` : ''
        hooks.event(`✓ [w${id}] ${label}  ${got.length} paths · ${cores(got)} wet cores${best} · ${Math.round(performance.now() - t0)} ms`)
      } catch (e) {
        lastError = e                         // a pairing with no route is normal; only an all-fail is an error
        hooks.event(`· [w${id}] ${label}  no route`)
      }
      done += 1
      hooks.progress(done, pairs.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, pairs.length) }, (_, i) => worker(i + 1)))
  if (found.length === 0 && lastError) throw lastError
  const mine = found.filter(c => categoryOf(c, confidentialSystems) === tab)
  hooks.event(`rank  ${found.length} candidate routes → ${mine.length} on ${tab} cables → de-duplicate by wet core → ${rank(mine).length} options`)
  hooks.event(`done  ${((performance.now() - started) / 1000).toFixed(1)} s`)
  return rank(mine)
}

const crossPairs = (a: CableNode[], z: CableNode[]) => a.flatMap(x => z.filter(y => y.id !== x.id).map(y => [x.id, y.id] as [string, string]))

/** The stages to run: each pairing is searched once, in the first stage that has it. A chosen pair is one full search. */
export function stagePlans(from: EndStages, to: EndStages, only: { from: string; to: string } | null): StagePlan[] {
  if (only) return [{ id: 'backhaul', pairs: [[only.from, only.to]] }]
  const seen = new Set<string>()
  const fresh = (a: CableNode[], z: CableNode[]) => crossPairs(a, z).filter(([x, y]) => !seen.has(`${x}>${y}`) && !!seen.add(`${x}>${y}`))
  const plans: StagePlan[] = [
    { id: 'subsea', pairs: fresh(from.subsea, to.subsea) },
    { id: 'backhaul', pairs: fresh(from.backhaul, to.backhaul) },
    { id: 'deep', pairs: fresh(from.deep.slice(0, DEEP_PER_END), to.deep.slice(0, DEEP_PER_END)) },
  ]
  return plans.filter(p => p.pairs.length > 0)
}

/** What identifies a question (the search is restarted only when this changes), how many pairings it holds and whether it can go deeper. */
export function describePlan(stages: StagePlan[], protectedSolution: boolean, diversity: DiversityType, routing: RouteConstraints | undefined, rerun: number):
  { base: string; pairCount: number; hasDeep: boolean } {
  const early = stages.filter(x => x.id !== 'deep').map(x => `${x.id}:${x.pairs.map(p => p.join('>')).join(',')}`).join(';')
  return {
    base: [early, protectedSolution, diversity, JSON.stringify(routing ?? null), rerun].join('|'),
    pairCount: stages.reduce((n, x) => n + x.pairs.length, 0),
    hasDeep: stages.some(x => x.id === 'deep'),
  }
}

/** Add a later stage's routes after the ones already offered — only over wet cores not yet offered, so the list grows without reshuffling. */
export function mergeStage(prev: Candidate[], found: Candidate[]): Candidate[] {
  if (prev.length === 0) return found
  const cores = new Set(prev.map(coreOf))
  const keys = new Set(prev.map(sameRoute))
  const best = Math.min(...[...prev, ...found].map(c => c.primary.total_length_km))
  return [...prev, ...found.filter(c => !cores.has(coreOf(c)) && !keys.has(sameRoute(c)) && c.primary.total_length_km <= best * DETOUR)].slice(0, MAX_RESULTS + MORE_RESULTS)
}

// ── The crawl ────────────────────────────────────────────────────────────────

const fmtKm = (km: number) => Math.round(km).toLocaleString()

/**
 * A breadth-first walk of the real network from the first start node — the way a route search expands outwards across the subsea
 * network — written out as log lines: each segment relaxed with its system, kind and cumulative distance, and each segment pruned for
 * this tab (a Prospective or InfraDev NDA cable while looking at Available ones, and so on). It is shown while the real search runs.
 */
function adjacencyOf(segments: CableSegment[]): Map<string, CableSegment[]> {
  const adj = new Map<string, CableSegment[]>()
  for (const s of segments) {
    for (const n of [s.start_node_id, s.end_node_id]) adj.set(n, [...(adj.get(n) ?? []), s])
  }
  return adj
}

interface Crawl {
  adj: Map<string, CableSegment[]>
  dist: Map<string, number>
  seen: Set<string>
  queue: string[]
  lines: string[]
}

/** Write out one node's segments: each relaxed (with its cumulative distance) or pruned for this tab. */
function expand(c: Crawl, here: string, head: number, name: (id: string) => string, systemsById: Record<string, CableSystem>, tab: FinderTab): void {
  for (const s of (c.adj.get(here) ?? []).filter(x => !c.seen.has(x.id))) {
    c.seen.add(s.id)
    const sys = systemsById[s.system_id]
    const reason = pruneReason(s, sys, tab)
    if (reason) {
      c.lines.push(`✗ prune ${s.id.padEnd(16)} ${reason}`)
      continue
    }
    const there = s.start_node_id === here ? s.end_node_id : s.start_node_id
    const total = (c.dist.get(here) ?? 0) + s.length_km
    if (!c.dist.has(there)) { c.dist.set(there, total); c.queue.push(there) }
    c.lines.push(`→ relax ${s.id.padEnd(16)} ${name(here)} ⇢ ${name(there)}  ${sys?.name ?? s.system_id} · ${s.type} · +${fmtKm(s.length_km)} km · Σ ${fmtKm(total)} km`)
    if (c.lines.length % 23 === 0) c.lines.push(`· frontier ${c.queue.length - head - 1} · visited ${c.dist.size} nodes · ${c.seen.size} segments`)
  }
}

export function crawlLines(startId: string, segments: CableSegment[], nodesById: Record<string, CableNode>, systemsById: Record<string, CableSystem>,
  tab: FinderTab): string[] {
  const c: Crawl = { adj: adjacencyOf(segments), dist: new Map([[startId, 0]]), seen: new Set(), queue: [startId], lines: [] }
  const name = (id: string) => (nodesById[id]?.city ?? nodesById[id]?.name ?? id)
  for (let head = 0; head < c.queue.length && c.lines.length < 600; head++) expand(c, c.queue[head], head, name, systemsById, tab)
  return c.lines.length ? c.lines : ['· (no network to crawl)']
}

function pruneReason(s: CableSegment, sys: CableSystem | undefined, tab: FinderTab): string {
  if (sys?.confidential && tab !== 'nda') return 'InfraDev NDA cable — never routed here'
  if (s.ownership === 'target' && tab === 'available') return 'Prospective cable — not on the Available tab'
  return ''
}
