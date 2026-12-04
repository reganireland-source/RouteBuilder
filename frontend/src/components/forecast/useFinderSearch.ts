/**
 * useFinderSearch — runs the Option Finder's search for ALL the kinds of cable at once, in the background, in one go.
 *
 * Available, Prospective and InfraDev NDA are searched one after another under one progress bar; each tab's list appears as soon as its
 * search is done. Switching tabs never starts, stops or restarts anything — a tab is only a view of what has been (or is being) found.
 * A new question (other nodes, protection, routing, "Search again") cancels the old search and starts one for the new question.
 */
import { useRef, useState } from 'react'
import type { DiversityType, RouteConstraints } from '../../types'
import { searchPairs } from './finderSearch'
import type { Candidate, FinderTab } from './finderSearch'
import { errText } from './forecastUi'
import { useFetch } from './useFetch'

export interface Run { key: string; events: string[]; done: number; total: number; tab: FinderTab | null }
export interface TabResult { list: Candidate[]; error: string | null }
export type Results = Partial<Record<FinderTab, TabResult>>

export function useFinderSearch(args: {
  ready: boolean; base: string; pairs: [string, string][]; tabs: FinderTab[]; protectedSolution: boolean; diversity: DiversityType
  routing: RouteConstraints | undefined; confidential: ReadonlySet<string>
}): { results: Results; searching: boolean; run: Run; forget: () => void } {
  const { ready, base, pairs, tabs, protectedSolution, diversity, routing, confidential } = args
  const memory = useRef(new Map<string, Results>())            // what each question has found so far (survives cancelling and returning)
  const active = useRef('')                                    // the question being searched; any other is cancelled
  const [view, setView] = useState<Record<string, Results>>({})
  const [run, setRun] = useState<Run>({ key: '', events: [], done: 0, total: 0, tab: null })
  const { loading } = useFetch<true>(ready ? async () => {
    active.current = base
    const have = memory.current.get(base) ?? {}
    const todo = tabs.filter(x => !have[x])
    const total = pairs.length * todo.length
    setRun({ key: base, events: [], done: 0, total, tab: todo[0] ?? null })
    for (const [i, tab] of todo.entries()) {
      const offset = i * pairs.length
      const mine = (f: (r: Run) => Run) => setRun(r => (r.key === base ? f(r) : r))
      const hooks = {
        event: (line: string) => mine(r => ({ ...r, tab, events: [...r.events, line].slice(-60) })),
        progress: (done: number) => mine(r => ({ ...r, tab, done: offset + done })),
        cancelled: () => active.current !== base,
      }
      let result: TabResult
      try { result = { list: await searchPairs(pairs, protectedSolution, diversity, tab, routing, confidential, hooks), error: null } }
      catch (e) { result = { list: [], error: errText(e) } }
      if (active.current !== base) break                       // cancelled part-way: this tab is incomplete, so it is not kept
      memory.current.set(base, { ...memory.current.get(base), [tab]: result })
      setView(v => ({ ...v, [base]: { ...v[base], [tab]: result } }))
    }
    return true
  } : null, [base])
  const forget = () => { memory.current.clear(); setView({}) }
  return { results: view[base] ?? {}, searching: loading, run, forget }
}
