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
 * the option gets both paths (spec BR-07).
 *
 * TABS across the top say where to look (spec §32): Available cables (the default), Prospective cables (publicly known, no rights of
 * ours — off by default in solutions, BR-11) and InfraDev NDA cables (InfraDev NDA only). Tick routes on any of them — the ticks
 * are kept as you move between tabs — then give each its percentage in the tray and add them all.
 *
 * A search runs once per tab, shows a progress bar and a running log of the network being walked, and only then shows its list, so
 * the list never reshuffles while you read it.
 *
 * FULL SELECT is for a long list or fine control: it hands the solution to RouteBuilder (the full tool),
 * where you generate routes and tick "add to the solution"; then it brings you back here.
 * "Choose the PoPs myself" is the old way — one specific pair — kept behind a link.
 */
import { useMemo, useState } from 'react'
import type {
  CableNode, CableSegment, CableSystem, DiversityType, ForecastOptionInput, ForecastSolution, RouteConstraints, TargetSite,
} from '../../types'
import { useTheme } from '../../theme'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { FinderTabs, FinderTray, ResultRow, TAB_HINT, TAB_LABEL, evenShares, toOption } from './FinderParts'
import type { Picked } from './FinderParts'
import { STAGE_LABEL, TAB_ORDER, crawlLines, describePlan, sameRoute, stagePlans } from './finderSearch'
import type { Candidate, FinderTab } from './finderSearch'
import { RoutingChips, hasRouting } from './RoutingChips'
import type { ChipLookups } from './RoutingChips'
import { SearchBar, SearchShell } from './SearchShell'
import { endStages, endpointLabel, nodeSystemsOf } from './forecastUi'
import { useFinderSearch } from './useFinderSearch'
import type { Run } from './useFinderSearch'

type T = ReturnType<typeof useTheme>

/** What "Full select" hands to RouteBuilder: the nodes to prefill the search with, and a name for the banner. */
export interface FullSelectTarget { from: string; to: string; fromLabel: string; toLabel: string }

const DIVERSITY: { id: DiversityType; label: string }[] = [
  { id: 'full', label: 'Fully diverse (no shared segments or nodes)' },
  { id: 'wet', label: 'Diverse subsea (no shared wet segments)' },
  { id: 'full_nodes', label: 'Diverse nodes (no shared nodes)' },
  { id: 'terrestrial_both', label: 'Diverse terrestrial at both ends' },
  { id: 'terrestrial_origin', label: 'Diverse terrestrial at the origin' },
  { id: 'terrestrial_destination', label: 'Diverse terrestrial at the destination' },
]

export function OptionFinder({ solution, nodes, segments = [], canNda = false, connected, sites, systemsById, segmentNames, onAdd, onCancel, onFullSelect }: {
  solution: ForecastSolution
  nodes: CableNode[]
  /** The network's segments: which cable systems land where (so a named system picks its landing station), and what the search log crawls. */
  segments?: CableSegment[]
  /** The viewer holds InfraDev NDA: the InfraDev NDA tab is offered (an option on one makes the deal an NDA deal). */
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
  const confidential = useMemo(() => new Set(Object.values(systemsById).filter(s => s.confidential).map(s => s.id)), [systemsById])
  const fromStages = useMemo(() => endStages(solution.a_end, nodes, sitesById, connected, named, landings), [solution.a_end, nodes, sitesById, connected, named, landings])
  const toStages = useMemo(() => endStages(solution.z_end, nodes, sitesById, connected, named, landings), [solution.z_end, nodes, sitesById, connected, named, landings])
  const fromNodes = fromStages.deep
  const toNodes = toStages.deep
  const routing = solution.routing
  const tabs = TAB_ORDER.filter(x => x !== 'nda' || canNda)
  const [diversity, setDiversity] = useState<DiversityType>(initialDiversity(routing))
  const [tab, setTab] = useState<FinderTab>('available')
  const [rerun, setRerun] = useState(0)
  const [deep, setDeep] = useState(false)                                              // "Search deeper": the third stage
  const [choose, setChoose] = useState<{ from: string; to: string } | null>(null)    // "I'll choose the PoPs myself"
  const [picked, setPicked] = useState<Record<string, Picked>>({})
  const [pct, setPct] = useState<Record<string, number> | null>(null)                 // null = shared evenly; set once the architect types a percentage
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const stages = useMemo(() => stagePlans(fromStages, toStages, choose), [fromStages, toStages, choose])
  const ready = !!solution.a_end && !!solution.z_end && stages.length > 0
  const { base, pairCount, hasDeep } = describePlan(stages, solution.protected, diversity, routing, rerun)
  const crawl = useMemo(() => crawlLines(stages[0]?.pairs[0]?.[0] ?? '', segments, nodesById, systemsById, tab), [stages, segments, nodesById, systemsById, tab])

  const { results, searching, run, forget } = useFinderSearch({ ready, base, stages, deep, tabs, protectedSolution: solution.protected, diversity, routing, confidential })
  const current = results[tab]
  const shown = current?.list ?? null                         // null: this tab's search is not finished yet (it is queued or running)

  const pickedList = TAB_ORDER.flatMap(x => Object.values(picked).filter(p => p.tab === x))
  const shares = pct ? pickedList.map(p => pct[sameRoute(p.c)] ?? 0) : evenShares(pickedList.length)
  const tickedPerTab = Object.fromEntries(TAB_ORDER.map(x => [x, pickedList.filter(p => p.tab === x).length])) as Record<FinderTab, number>
  const countsPerTab = Object.fromEntries(tabs.flatMap(x => (results[x] ? [[x, results[x].list.length]] : []))) as Partial<Record<FinderTab, number>>

  if (!solution.a_end || !solution.z_end) return <Note t={t}>Set both end points before adding options.</Note>

  const toggle = (c: Candidate) => {
    const k = sameRoute(c)
    setPct(null)                                                // the selection changed: back to an even split
    setPicked(prev => {
      const next = { ...prev }
      if (next[k]) delete next[k]
      else next[k] = { c, tab }
      return next
    })
  }
  async function addList(list: Picked[], percents: number[] | null) {
    setAdding(true); setAddError(null)
    try {
      for (const [i, p] of list.entries()) await onAdd(toOption(p.c, systemsById, percents ? percents[i] : null))      // one at a time: each answer is the whole updated deal
      onCancel()                                                                                                        // done: close the finder (the new options are on the solution)
    } catch (e) { setAddError(e instanceof Error ? e.message : String(e)) }
    finally { setAdding(false) }
  }
  const fromLabel = endpointLabel(solution.a_end, nodesById, sitesById)
  const toLabel = endpointLabel(solution.z_end, nodesById, sitesById)
  const error = current?.error ?? addError
  const lookups = { nodesById, systemsById, segmentNames }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, border: `1px dashed ${t.border}` }}>
      <Intro t={t} choose={!!choose} subsea={stages[0]?.id === 'subsea'} />
      <Options t={t} protectedSolution={solution.protected} diversity={diversity} onDiversity={setDiversity} />
      <RoutingApplied t={t} routing={routing} lookups={lookups} />
      <FinderTabs t={t} tabs={tabs} active={tab} counts={countsPerTab} searching={searching} ticked={tickedPerTab} onPick={setTab} />
      <div style={{ fontSize: 11.5, color: t.textFaint }}>{TAB_HINT[tab]}</div>
      {!ready && <Note t={t}>No node with a cable at {fromNodes.length === 0 ? 'the first' : 'the other'} end point — choose another place.</Note>}
      {ready && <SearchStatus run={run} base={base} tab={tab} crawl={crawl} found={!!current} searching={searching} />}
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {shown && shown.length > 0 && <div style={{ fontSize: 11, color: t.textFaint }}>Each option runs over different wet segments. Routes that only change the terrestrial backhaul around the same wet route are shown once.</div>}
      {shown && shown.length === 0 && <NoRoute t={t} tab={tab} protectedSolution={solution.protected} constrained={hasRouting(routing, lookups)} />}
      {shown?.map((c, i) => (
        <ResultRow key={sameRoute(c)} t={t} n={i + 1} c={c} tab={tab} systemsById={systemsById} segmentNames={segmentNames} busy={adding} showPair={!choose && pairCount > 1}
          ticked={!!picked[sameRoute(c)]} onTick={() => toggle(c)} onAdd={() => void addList([{ c, tab }], null)} />
      ))}
      <FinderTray t={t} picked={pickedList} shares={shares} manual={!!pct} busy={adding}
        onShare={(k, v) => setPct(prev => ({ ...(prev ?? Object.fromEntries(pickedList.map((p, i) => [sameRoute(p.c), shares[i]]))), [k]: v }))}
        onEven={() => setPct(null)}
        onRemove={k => { setPct(null); setPicked(prev => Object.fromEntries(Object.entries(prev).filter(([x]) => x !== k))) }}
        onAdd={() => void addList(pickedList, pct ? shares : null)} />
      <Footer t={t} canSearch={ready && !searching} onSearchAgain={() => { forget(); setRerun(n => n + 1) }} onClose={onCancel}
        onFullSelect={onFullSelect ? () => onFullSelect({ from: fromNodes[0]?.id ?? '', to: toNodes[0]?.id ?? '', fromLabel, toLabel }) : undefined}
        onDeeper={hasDeep && !deep ? () => setDeep(true) : undefined}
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

function NoRoute({ t, tab, protectedSolution, constrained }: { t: T; tab: FinderTab; protectedSolution: boolean; constrained: boolean }) {
  const why = constrained ? ' that meets this solution’s routing constraints — edit the solution to relax one' : ''
  const where = tab === 'available' ? '' : ` over ${TAB_LABEL[tab]} cables`
  return <Note t={t}>No route found between these places{where}{protectedSolution ? ' with a diverse protect path' : ''}{why}. Try another tab, or “Full select”.</Note>
}

/** The search at work: the progress bar and terminal while this tab has nothing yet, then a slim bar while later stages keep looking. */
function SearchStatus({ run, base, tab, crawl, found, searching }: { run: Run; base: string; tab: FinderTab; crawl: string[]; found: boolean; searching: boolean }) {
  const mine = run.key === base
  const done = mine ? run.done : 0
  const total = mine ? run.total : 0
  if (!found) {
    const elsewhere = run.tab && run.tab !== tab
    const note = elsewhere ? `${TAB_LABEL[run.tab as FinderTab]} cables are being searched first — ${TAB_LABEL[tab]} follows. Switching tabs does not restart anything.` : undefined
    return <SearchShell events={mine ? run.events : []} crawl={crawl} done={done} total={total} note={note} />
  }
  if (!searching) return null
  const where = run.stage ? STAGE_LABEL[run.stage] : 'next stage'
  return <SearchBar done={done} total={total} label={`Looking for more — ${where}, ${run.tab ? TAB_LABEL[run.tab] : 'other'} cables. Anything new is added at the end of the list.`} />
}

function Intro({ t, choose, subsea }: { t: T; choose: boolean; subsea: boolean }) {
  if (choose) return <div style={{ fontSize: 12, color: t.textMuted }}>Searching the one pair of nodes you chose.</div>
  return (
    <div style={{ fontSize: 12, color: t.textMuted }}>
      {subsea
        ? <>Searching <b style={{ color: t.text }}>landing station to landing station</b> first — subsea only, so a city pair is answered by its wet routes — then adding the city’s <b style={{ color: t.text }}>primary PoP</b> and its backhaul.</>
        : <>Searching the nodes at each end.</>}
      {' '}Routes are ranked by RouteBuilder’s default weighting, best first. Tick the ones you want on any tab, then give each its percentage.
    </div>
  )
}

function Options({ t, protectedSolution, diversity, onDiversity }: { t: T; protectedSolution: boolean; diversity: DiversityType; onDiversity: (d: DiversityType) => void }) {
  if (!protectedSolution) return null
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
      <label style={{ ...labelStyle(t), flexDirection: 'row', alignItems: 'center', gap: 6 }}>Protection
        <select value={diversity} onChange={e => onDiversity(e.target.value as DiversityType)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          {DIVERSITY.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      </label>
    </div>
  )
}

function Footer({ t, canSearch, choosing, onSearchAgain, onDeeper, onFullSelect, onToggleChoose, onClose }: {
  t: T; canSearch: boolean; choosing: boolean
  onSearchAgain: () => void; onDeeper?: () => void; onFullSelect?: () => void; onToggleChoose: () => void; onClose: () => void
}) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <button type="button" onClick={onSearchAgain} disabled={!canSearch} style={iconBtn(t)}>Search again</button>
      {onDeeper && <button type="button" onClick={onDeeper} disabled={!canSearch} title="Also search the other nodes at each end — slower" style={iconBtn(t)}>Search deeper</button>}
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

function Note({ t, children }: { t: T; children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: t.textFaint, padding: '4px 0' }}>{children}</div>
}
