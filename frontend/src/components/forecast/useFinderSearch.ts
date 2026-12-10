/**
 * useFinderSearch — runs the Option Finder's search for ALL the kinds of cable at once, in the background, in stages.
 *
 * The cheapest stage (landing stations only, subsea) runs for Available, Prospective and InfraDev NDA first, so every tab has options
 * within moments; the next stage (the primary PoP and its backhaul) then adds routes the first could not see, after the ones already
 * offered. Switching tabs never starts, stops or restarts anything — a tab is only a view of what has been (or is being) found. A new
 * question (other nodes, protection, routing, "Search again") cancels the old search and starts one for the new question; asking to
 * search deeper keeps everything found and adds a stage.
 */
// Where it sits: OptionFinder calls this and shows `results` per tab. The actual routing requests
// are in finderSearch.ts (`searchPairs`); this hook decides what to run, in which order, and
// remembers what came back.
// Idea: the search is a list of jobs, stage by stage and tab by tab. A "question" is identified by
// the string `base` (end points, protection, routing limits, and a re-run counter). Same question
// means same memory.
import { useRef, useState } from 'react'
import type { DiversityType, RouteConstraints } from '../../types'
import { mergeStage, searchPairs } from './finderSearch'
import type { Candidate, FinderTab, StageId, StagePlan } from './finderSearch'
import { errText } from './forecastUi'
import { useFetch } from './useFetch'

export interface Run { key: string; events: string[]; done: number; total: number; tab: FinderTab | null; stage: StageId | null }
/** What one tab has found; `stages` is how many of the planned stages have answered for it. */
export interface TabResult { list: Candidate[]; error: string | null; stages: number }
export type Results = Partial<Record<FinderTab, TabResult>>

interface Job { st: StagePlan; si: number; tab: FinderTab }

export function useFinderSearch(args: {
  ready: boolean; base: string; stages: StagePlan[]; deep: boolean; tabs: FinderTab[]; protectedSolution: boolean; diversity: DiversityType
  routing: RouteConstraints | undefined; confidential: ReadonlySet<string>
}): { results: Results; searching: boolean; run: Run; forget: () => void } {
  const { ready, base, stages, deep, tabs, protectedSolution, diversity, routing, confidential } = args
  // Results per question, kept so going back to an earlier question shows what was found without
  // searching again.
  const memory = useRef(new Map<string, Results>())            // what each question has found so far (survives cancelling and returning)
  // A counter that marks the current search. Starting a new one bumps it, and any older one sees it
  // is no longer current and stops.
  const active = useRef(0)                                     // the search being run (a counter): any older one is cancelled — also React's double start in development
  const [view, setView] = useState<Record<string, Results>>({})
  const [run, setRun] = useState<Run>({ key: '', events: [], done: 0, total: 0, tab: null, stage: null })
  // useFetch is used here only to start the search when `base` or `deep` changes. Switching tabs
  // isn't in the deps, so it never restarts anything.
  const { loading } = useFetch<true>(ready ? async () => {
    const me = ++active.current
    // The deep stage is left out unless the architect asked to search deeper.
    const plan = stages.filter(s => deep || s.id !== 'deep')
    // What this question already found, so a deeper search adds a stage instead of starting over.
    const have = memory.current.get(base) ?? {}
    // One job per stage per tab, skipping stages a tab has already done. The order is stage by
    // stage with every tab inside it, so all three tabs get their cheap first results before any
    // tab starts the next stage.
    const jobs: Job[] = plan.flatMap((st, si) => tabs.filter(tab => (have[tab]?.stages ?? 0) <= si).map(tab => ({ st, si, tab })))   // stage by stage, every tab each
    setRun({ key: base, events: [], done: 0, total: jobs.reduce((n, j) => n + j.st.pairs.length, 0), tab: jobs[0]?.tab ?? null, stage: jobs[0]?.st.id ?? null })
    let offset = 0
    for (const { st, si, tab } of jobs) {
      // Update the progress log only if it still belongs to this question.
      const mine = (f: (r: Run) => Run) => setRun(r => (r.key === base ? f(r) : r))
      const at = offset
      const hooks = {
        event: (line: string) => mine(r => ({ ...r, tab, stage: st.id, events: [...r.events, line].slice(-60) })),
        progress: (done: number) => mine(r => ({ ...r, tab, stage: st.id, done: at + done })),
        cancelled: () => active.current !== me,
      }
      offset += st.pairs.length
      let found: Candidate[] = []
      let error: string | null = null
      try { found = await searchPairs(st.pairs, protectedSolution, diversity, tab, st.id === 'subsea', routing, confidential, hooks) }
      catch (e) { error = errText(e) }
      // Cancelled part-way: this stage is incomplete, so we throw it away rather than keep half a
      // result.
      if (active.current !== me) break                      // cancelled part-way: this stage is incomplete, so it is not kept
      const prev = memory.current.get(base)?.[tab]
      // A later stage adds routes after the ones already offered, so the list grows without
      // reshuffling what the architect is looking at.
      const list = mergeStage(prev?.list ?? [], found)
      // An error is only kept if nothing was found. If some routes came back we show those.
      const result: TabResult = { list, error: list.length ? null : error, stages: si + 1 }
      memory.current.set(base, { ...memory.current.get(base), [tab]: result })
      setView(v => ({ ...v, [base]: { ...v[base], [tab]: result } }))
    }
    return true
  } : null, [base, deep])
  // Clears everything remembered. Used by "Search again".
  const forget = () => { memory.current.clear(); setView({}) }
  return { results: view[base] ?? {}, searching: loading, run, forget }
}
