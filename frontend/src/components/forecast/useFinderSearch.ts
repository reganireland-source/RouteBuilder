/**
 * useFinderSearch — runs one tab's search (once; answers are kept per search so switching tabs back is instant) and reports its progress:
 * the log lines and the pairings done so far, for the progress bar and the terminal.
 */
import { useRef, useState } from 'react'
import type { DiversityType, RouteConstraints } from '../../types'
import { searchPairs } from './finderSearch'
import type { Candidate, FinderTab } from './finderSearch'
import { useFetch } from './useFetch'

export interface Run { key: string; events: string[]; done: number; total: number }

export function useFinderSearch(args: {
  ready: boolean; key: string; pairs: [string, string][]; protectedSolution: boolean; diversity: DiversityType; tab: FinderTab
  routing: RouteConstraints | undefined; confidential: ReadonlySet<string>
}): { shown: Candidate[] | null; loading: boolean; error: string | null; run: Run; counts: Record<string, number>; forget: () => void } {
  const { ready, key, pairs, protectedSolution, diversity, tab, routing, confidential } = args
  const cache = useRef(new Map<string, Candidate[]>())
  const [run, setRun] = useState<Run>({ key: '', events: [], done: 0, total: 0 })
  const [counts, setCounts] = useState<Record<string, number>>({})
  const { data, error, loading } = useFetch<Candidate[]>(ready ? async () => {
    const hit = cache.current.get(key)
    if (hit) return hit
    setRun({ key, events: [], done: 0, total: pairs.length })
    const hooks = {
      event: (line: string) => setRun(r => (r.key === key ? { ...r, events: [...r.events, line].slice(-60) } : r)),
      progress: (done: number, total: number) => setRun(r => (r.key === key ? { ...r, done, total } : r)),
    }
    const list = await searchPairs(pairs, protectedSolution, diversity, tab, routing, confidential, hooks)
    cache.current.set(key, list)
    setCounts(c => ({ ...c, [key]: list.length }))
    return list
  } : null, [key])
  const forget = () => { cache.current.clear(); setCounts({}) }
  return { shown: loading ? null : data, loading, error, run, counts, forget }
}
