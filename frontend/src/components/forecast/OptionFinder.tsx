/**
 * OptionFinder — add circuit options to a forecast solution.
 *
 * QUICK SELECT (the default). You are never asked to pick a PoP. The solution's end points say where
 * it starts and ends: a PoP is itself; a CITY (or a Target Site) stands for ALL the nodes there — its
 * cable landing stations and PoPs. The finder searches every pairing (nearest few at each end) with
 * RouteBuilder's own route search, merges the answers, drops duplicates, and ranks them by the same
 * weighted cost RouteBuilder sorts by (its default weighting), best first. Tick the ones you want and
 * add them in one go.
 *
 * A protected solution searches with diversity, so each result is a matched primary + protect pair and
 * the option gets both paths (spec BR-07). "Include Prospective Cables" lets the architect path demand over
 * cables we hold no rights on (BR-11) — off by default, like every other search.
 *
 * FULL SELECT is for a long list or fine control: it hands the solution to RouteBuilder (the full tool),
 * where you generate routes and tick "add to the solution"; then it brings you back here.
 * "Choose the PoPs myself" is the old way — one specific pair — kept behind a link.
 */
import { useMemo, useState } from 'react'
import { api } from '../../api/client'
import type {
  CableNode, CableSystem, DiversityType, ForecastOptionInput, ForecastSolution, Route, RouteConstraints, RouteRequest, TargetSite,
} from '../../types'
import { useTheme } from '../../theme'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { SegmentChain } from './SegmentChain'
import { RoutingChips, hasRouting } from './RoutingChips'
import type { ChipLookups } from './RoutingChips'
import { candidateNodes, endpointLabel, nodeSystemsOf, plural, routeSegmentIds, routeSystems, routeUsesAssumedLoop, routeUsesTargetCable } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

interface Candidate { primary: Route; protect: Route | null; pair: string }

/** What "Full select" hands to RouteBuilder: the nodes to prefill the search with, and a name for the banner. */
export interface FullSelectTarget { from: string; to: string; fromLabel: string; toLabel: string }

/** At each end, the nearest few nodes are searched (landing stations first); the pairings are capped. */
const PER_END = 3
const MAX_RESULTS = 8
const PARALLEL = 2

const DIVERSITY: { id: DiversityType; label: string }[] = [
  { id: 'full', label: 'Fully diverse (no shared segments or nodes)' },
  { id: 'wet', label: 'Diverse subsea (no shared wet segments)' },
  { id: 'full_nodes', label: 'Diverse nodes (no shared nodes)' },
  { id: 'terrestrial_both', label: 'Diverse terrestrial at both ends' },
  { id: 'terrestrial_origin', label: 'Diverse terrestrial at the origin' },
  { id: 'terrestrial_destination', label: 'Diverse terrestrial at the destination' },
]

/** One search: the pair, the diversity, and the solution's own routing constraints (via / avoid, hop caps, objective, date). */
function request(start: string, end: string, diversity: DiversityType, includeTarget: boolean, routing?: RouteConstraints, includeNda = false, assumeLoops = true): RouteRequest {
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
    diversity, include_target_cables: includeTarget, ...(includeNda ? { include_nda_cables: true } : {}), ...(assumeLoops ? { include_assumed_loops: true } : {}),
  }
}

/** The same route reached from the same ends is one option however it was found. */
const sameRoute = (c: Candidate) => c.primary.nodes.join('>') + '|' + (c.protect?.nodes.join('>') ?? '')

/** The core of a route: its wet segments (primary and protect together). Routes over the same wet segments differ only in backhaul — the
 *  same solution to the customer — so only the first is offered; an all-terrestrial route has no wet segments, so its whole path is its key. */
function coreOf(c: Candidate): string {
  const segs = [...c.primary.segments, ...(c.protect?.segments ?? [])]
  const wet = segs.filter(s => s.type === 'wet').map(s => s.segment_id)
  return [...new Set(wet.length ? wet : segs.map(s => s.segment_id))].sort().join('|')
}

/** Merge candidates: one route reached from the same ends is one option, and routes over different wet segments come first
 *  (one per distinct core, best weighted cost first) — not the same core with another backhaul wound onto it. */
function rank(found: Candidate[]): Candidate[] {
  const seen = new Set<string>()
  const cores = new Set<string>()
  // A real backhaul always beats an assumed local loop: routes that need fewer assumed loops come first, then the best weighted cost.
  const loops = (c: Candidate) => Number(routeUsesAssumedLoop(c.primary)) + Number(routeUsesAssumedLoop(c.protect))
  return [...found].sort((a, b) => loops(a) - loops(b) || a.primary.total_cost - b.primary.total_cost)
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

/** Search every pairing (a couple at a time). `onPartial` is told the best-so-far after each pairing, so the
 *  list appears as soon as the first answer is in rather than after the slowest. */
async function searchPairs(pairs: [string, string][], protectedSolution: boolean, diversity: DiversityType, includeTarget: boolean, includeNda: boolean,
  routing: RouteConstraints | undefined, onPartial: (list: Candidate[]) => void): Promise<Candidate[]> {
  const found: Candidate[] = []
  const queue = [...pairs]
  let lastError: unknown = null
  const worker = async () => {
    for (let pair = queue.shift(); pair; pair = queue.shift()) {
      try {
        const res = await api.searchRoutes(request(pair[0], pair[1], protectedSolution ? diversity : 'none', includeTarget, routing, includeNda))
        const label = `${pair[0]} → ${pair[1]}`
        const got = protectedSolution
          ? res.primary_routes.map((p, i) => ({ primary: p, protect: res.diverse_routes[i] ?? null, pair: label })).filter(c => c.protect)
          : res.routes.map(r => ({ primary: r, protect: null, pair: label }))
        found.push(...got)
        onPartial(rank(found))
      } catch (e) { lastError = e }          // a pairing with no route is normal; only an all-fail is an error
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, pairs.length) }, worker))
  if (found.length === 0 && lastError) throw lastError
  return rank(found)
}

/** The pairings to search: nearest few nodes at each end — landing stations first, so the likeliest pairings answer first. */
function pairsFor(fromNodes: CableNode[], toNodes: CableNode[], only: { from: string; to: string } | null): [string, string][] {
  const a = only ? fromNodes.filter(n => n.id === only.from) : fromNodes.slice(0, PER_END)
  const z = only ? toNodes.filter(n => n.id === only.to) : toNodes.slice(0, PER_END)
  return a.flatMap(x => z.filter(y => y.id !== x.id).map(y => [x.id, y.id] as [string, string]))
}

export function OptionFinder({ solution, nodes, segments = [], canNda = false, connected, sites, systemsById, segmentNames, onAdd, onCancel, onFullSelect }: {
  solution: ForecastSolution
  nodes: CableNode[]
  /** The network's segments: which cable systems land where, so a named system picks its landing station. */
  segments?: { start_node_id: string; end_node_id: string; system_id: string }[]
  /** The viewer holds InfraDev NDA: offer to include InfraDev NDA cables (an option on one makes the deal an NDA deal). */
  canNda?: boolean
  /** Node ids with at least one cable — route search can only start there. */
  connected: Set<string>
  sites: TargetSite[]
  systemsById: Record<string, CableSystem>
  /** Segment id → full name, for the tooltip on a segment code. */
  segmentNames?: Record<string, string>
  onAdd: (option: ForecastOptionInput) => Promise<void>
  onCancel: () => void
  /** RouteForecaster: hand this solution to RouteBuilder to pick routes there. */
  onFullSelect?: (target: FullSelectTarget) => void
}) {
  const t = useTheme()
  const sitesById = useMemo(() => Object.fromEntries(sites.map(s => [s.id, s])), [sites])
  const nodesById = useMemo(() => Object.fromEntries(nodes.map(n => [n.id, n])), [nodes])
  const named = solution.routing?.must_include_systems
  const landings = useMemo(() => nodeSystemsOf(segments), [segments])
  const fromNodes = useMemo(() => candidateNodes(solution.a_end, nodes, sitesById, connected, named, landings), [solution.a_end, nodes, sitesById, connected, named, landings])
  const toNodes = useMemo(() => candidateNodes(solution.z_end, nodes, sitesById, connected, named, landings), [solution.z_end, nodes, sitesById, connected, named, landings])
  const routing = solution.routing
  const [diversity, setDiversity] = useState<DiversityType>(initialDiversity(routing))
  const [includeTarget, setIncludeTarget] = useState(!!routing?.include_target_cables)
  const [includeNda, setIncludeNda] = useState(false)
  const [rerun, setRerun] = useState(0)
  const [choose, setChoose] = useState<{ from: string; to: string } | null>(null)    // "I'll choose the PoPs myself"
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [partial, setPartial] = useState<{ key: string; list: Candidate[] }>({ key: '', list: [] })

  const pairs = useMemo(() => pairsFor(fromNodes, toNodes, choose), [fromNodes, toNodes, choose])
  const ready = !!solution.a_end && !!solution.z_end && pairs.length > 0
  const key = [pairs.map(p => p.join('>')).join(','), solution.protected, diversity, includeTarget, includeNda, JSON.stringify(routing ?? null), rerun].join('|')
  const { data: results, error: searchError, loading } = useFetch<Candidate[]>(
    ready ? () => searchPairs(pairs, solution.protected, diversity, includeTarget, includeNda, routing, list => setPartial({ key, list })) : null, [key])
  const shown = results ?? (partial.key === key ? partial.list : [])
  const chosen = shown.filter(c => ticked.has(sameRoute(c)))

  if (!solution.a_end || !solution.z_end) return <Note t={t}>Set both end points before adding options.</Note>

  const toOption = (c: Candidate): ForecastOptionInput => ({
    label: routeSystems(c.primary, systemsById) + (c.protect ? ` / protect ${routeSystems(c.protect, systemsById)}` : ''),
    search_label: c.pair, route_snapshot: c.primary, protect_route_snapshot: c.protect, share_overridden: false,
  })
  const toggle = (k: string) => setTicked(prev => {
    const n = new Set(prev)
    if (n.has(k)) n.delete(k)
    else n.add(k)
    return n
  })
  async function addAll(list: Candidate[]) {
    setAdding(true); setAddError(null)
    try {
      for (const c of list) await onAdd(toOption(c))        // one at a time: each answer is the whole updated deal
      onCancel()                                              // done: close the finder (the new options are on the solution)
    } catch (e) { setAddError(e instanceof Error ? e.message : String(e)) }
    finally { setAdding(false) }
  }
  const fromLabel = endpointLabel(solution.a_end, nodesById, sitesById)
  const toLabel = endpointLabel(solution.z_end, nodesById, sitesById)
  const error = searchError ?? addError
  const lookups = { nodesById, systemsById, segmentNames }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, border: `1px dashed ${t.border}` }}>
      <Intro t={t} choose={!!choose} a={Math.min(fromNodes.length, PER_END)} z={Math.min(toNodes.length, PER_END)} />
      <Options t={t} protectedSolution={solution.protected} diversity={diversity} onDiversity={setDiversity} includeTarget={includeTarget} onIncludeTarget={setIncludeTarget} canNda={canNda} includeNda={includeNda} onIncludeNda={setIncludeNda} />
      <RoutingApplied t={t} routing={routing} lookups={lookups} />
      {!ready && <Note t={t}>No node with a cable at {fromNodes.length === 0 ? 'the first' : 'the other'} end point — choose another place.</Note>}
      {loading && ready && <Note t={t}>Searching {plural(pairs.length, 'pairing')}{shown.length ? ' — best so far below' : ''}…</Note>}
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {shown.length > 0 && <div style={{ fontSize: 11, color: t.textFaint }}>Each option runs over different wet segments. Routes that only change the terrestrial backhaul around the same wet route are shown once.</div>}
      {results && results.length === 0 && <NoRoute t={t} protectedSolution={solution.protected} constrained={hasRouting(routing, lookups)} />}
      {shown.map((c, i) => (
        <ResultRow key={sameRoute(c)} t={t} n={i + 1} c={c} systemsById={systemsById} segmentNames={segmentNames} busy={adding} showPair={!choose && pairs.length > 1}
          ticked={ticked.has(sameRoute(c))} onTick={() => toggle(sameRoute(c))} onAdd={() => void addAll([c])} />
      ))}
      <Footer t={t} count={chosen.length} hasResults={shown.length > 0} adding={adding} canSearch={ready && !loading}
        onAddSelected={() => void addAll(chosen)} onSearchAgain={() => setRerun(n => n + 1)} onClose={onCancel}
        onFullSelect={onFullSelect ? () => onFullSelect({ from: fromNodes[0]?.id ?? '', to: toNodes[0]?.id ?? '', fromLabel, toLabel }) : undefined}
        choosing={!!choose} onToggleChoose={() => setChoose(c => (c ? null : { from: fromNodes[0]?.id ?? '', to: toNodes[0]?.id ?? '' }))} />
      {choose && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
          <NodeSelect t={t} label="From" value={choose.from} options={fromNodes} onChange={v => setChoose({ ...choose, from: v })} />
          <NodeSelect t={t} label="To" value={choose.to} options={toNodes} onChange={v => setChoose({ ...choose, to: v })} />
        </div>
      )}
    </div>
  )
}

/** The diversity a search starts with: the one the solution's routing asked for, else full. */
function initialDiversity(routing: RouteConstraints | undefined): DiversityType {
  return routing?.diversity && routing.diversity !== 'none' ? routing.diversity : 'full'
}

function RoutingApplied({ t, routing, lookups }: { t: T; routing: RouteConstraints | undefined; lookups: ChipLookups }) {
  if (!hasRouting(routing, lookups)) return null
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.textMuted }}>
      <span>Applying this solution’s routing:</span><RoutingChips routing={routing} lookups={lookups} />
    </div>
  )
}

function NoRoute({ t, protectedSolution, constrained }: { t: T; protectedSolution: boolean; constrained: boolean }) {
  const why = constrained ? ' that meets this solution’s routing constraints — edit the solution to relax one' : ''
  return <Note t={t}>No route found between these places{protectedSolution ? ' with a diverse protect path' : ''}{why}. Try “Full select”, or include Prospective Cables.</Note>
}

function Intro({ t, choose, a, z }: { t: T; choose: boolean; a: number; z: number }) {
  if (choose) return <div style={{ fontSize: 12, color: t.textMuted }}>Searching the one pair of nodes you chose.</div>
  const side = (n: number) => (n === 1 ? '1 node' : `the nearest ${n} nodes`)
  return (
    <div style={{ fontSize: 12, color: t.textMuted }}>
      Searching <b style={{ color: t.text }}>{side(a)}</b> at one end and <b style={{ color: t.text }}>{side(z)}</b> at the other, and ranking the routes by RouteBuilder's default weighting — best first. Tick the ones you want.
    </div>
  )
}

function Options({ t, protectedSolution, diversity, onDiversity, includeTarget, onIncludeTarget, canNda, includeNda, onIncludeNda }: {
  t: T; protectedSolution: boolean; diversity: DiversityType; onDiversity: (d: DiversityType) => void; includeTarget: boolean; onIncludeTarget: (b: boolean) => void
  canNda: boolean; includeNda: boolean; onIncludeNda: (b: boolean) => void
}) {
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
      {protectedSolution && (
        <label style={{ ...labelStyle(t), flexDirection: 'row', alignItems: 'center', gap: 6 }}>Protection
          <select value={diversity} onChange={e => onDiversity(e.target.value as DiversityType)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
            {DIVERSITY.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
      )}
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.textMuted }}>
        <input type="checkbox" checked={includeTarget} onChange={e => onIncludeTarget(e.target.checked)} />
        Include Prospective Cables (cables we hold no rights on)
      </label>
      {canNda && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.pink }} title="InfraDev NDA only: an option on a confidential cable makes this deal an NDA deal.">
          <input type="checkbox" checked={includeNda} onChange={e => onIncludeNda(e.target.checked)} />
          Include InfraDev NDA cables (makes the deal an NDA deal)
        </label>
      )}
    </div>
  )
}

function Footer({ t, count, hasResults, adding, canSearch, choosing, onAddSelected, onSearchAgain, onFullSelect, onToggleChoose, onClose }: {
  t: T; count: number; hasResults: boolean; adding: boolean; canSearch: boolean; choosing: boolean
  onAddSelected: () => void; onSearchAgain: () => void; onFullSelect?: () => void; onToggleChoose: () => void; onClose: () => void
}) {
  const label = count ? `Add ${plural(count, 'selected route')}` : 'Add selected'
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      {hasResults && (
        <button type="button" disabled={adding || count === 0} onClick={onAddSelected} style={{ ...iconBtn(t, count ? t.green : undefined), opacity: count ? 1 : 0.5 }}>
          {adding ? 'Adding…' : label}
        </button>
      )}
      <button type="button" onClick={onSearchAgain} disabled={!canSearch} style={iconBtn(t)}>Search again</button>
      {onFullSelect && <button type="button" onClick={onFullSelect} title="A long list, or fine control: pick routes in RouteBuilder, then come back" style={iconBtn(t, t.blue)}>Full select in RouteBuilder ↗</button>}
      <button type="button" onClick={onToggleChoose} style={{ background: 'none', border: 'none', color: t.blue, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }}>
        {choosing ? 'Search all the nodes instead' : 'Choose the PoPs myself'}
      </button>
      <button type="button" onClick={onClose} style={{ ...iconBtn(t), marginLeft: 'auto' }}>Close</button>
    </div>
  )
}

function labelStyle(t: T) {
  return { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' } as const
}

function NodeSelect({ t, label, value, options, onChange }: {
  t: T; label: string; value: string; options: CableNode[]; onChange: (v: string) => void
}) {
  return (
    <label style={labelStyle(t)}>{label}
      <select value={value} onChange={e => onChange(e.target.value)} style={inputStyle(t)}>
        {options.length === 0 && <option value="">No node for this end point</option>}
        {options.map(n => <option key={n.id} value={n.id}>{n.id} · {n.name}{n.type === 'landing_station' ? ' (CLS)' : ''}</option>)}
      </select>
    </label>
  )
}

function ResultRow({ t, n, c, systemsById, segmentNames, busy, showPair, ticked, onTick, onAdd }: {
  t: T; n: number; c: Candidate; systemsById: Record<string, CableSystem>; segmentNames?: Record<string, string>; busy: boolean; showPair: boolean
  ticked: boolean; onTick: () => void; onAdd: () => void
}) {
  const target = routeUsesTargetCable(c.primary) || routeUsesTargetCable(c.protect)
  const loop = routeUsesAssumedLoop(c.primary) || routeUsesAssumedLoop(c.protect)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 9px', borderRadius: 6, background: ticked ? t.blue + '18' : t.bgDeep, flexWrap: 'wrap' }}>
      <input type="checkbox" checked={ticked} onChange={onTick} aria-label={`Select route ${n}`} />
      <span style={{ fontSize: 11, color: t.textFaint, fontVariantNumeric: 'tabular-nums' }}>{n}</span>
      <div style={{ flex: 1, minWidth: 0, fontSize: 12 }}>
        <div title={routeSystems(c.primary, systemsById)}><SegmentChain t={t} ids={routeSegmentIds(c.primary)} names={segmentNames} /></div>
        <div style={{ color: t.textFaint, fontSize: 11 }}>
          {showPair && <>{c.pair} · </>}
          {Math.round(c.primary.total_length_km).toLocaleString()} km · {c.primary.total_latency.toFixed(1)} ms
          {c.protect && <> · protect path {Math.round(c.protect.total_length_km).toLocaleString()} km</>}
        </div>
        {c.protect && <SegmentChain t={t} ids={routeSegmentIds(c.protect)} names={segmentNames} protect />}
      </div>
      {target && <span style={{ fontSize: 11, fontWeight: 700, color: t.orange, border: `1px solid ${t.orange}88`, borderRadius: 3, padding: '0 5px' }}>PROSPECTIVE CABLE</span>}
      {loop && <span title="A leased cable's landing is not ours: a local loop to our site in that city is assumed, not owned" style={{ fontSize: 11, fontWeight: 700, color: t.yellow, border: `1px solid ${t.yellow}88`, borderRadius: 3, padding: '0 5px' }}>ASSUMED LOOP</span>}
      <button type="button" onClick={onAdd} disabled={busy} style={{ ...iconBtn(t, t.green), padding: '4px 10px' }}>Add option</button>
    </div>
  )
}

function Note({ t, children }: { t: T; children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: t.textFaint, padding: '4px 0' }}>{children}</div>
}
