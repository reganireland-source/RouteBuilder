// Scheduled capacity upgrades (Future Build Capacity), grouped by segment, for RouteBuilder's badges. App loads the list (and reloads it
// whenever reference data changes) and provides it here, so the route list, the segment panel and the full view can each show a badge without
// the list being passed through every component in between. An empty map (the default) means no badges.
import { createContext, useContext, useMemo } from 'react'
import type { FutureBuild } from '../types'

export type BuildsBySegment = Record<string, FutureBuild[]>
const FutureBuildsCtx = createContext<BuildsBySegment>({})

export function FutureBuildsProvider({ builds, children }: { builds: FutureBuild[]; children: React.ReactNode }) {
  const bySegment = useMemo(() => {
    const out: BuildsBySegment = {}
    for (const b of builds) {
      if (!out[b.segment_id]) out[b.segment_id] = []
      out[b.segment_id].push(b)
    }
    for (const list of Object.values(out)) list.sort((a, b) => a.quarter.localeCompare(b.quarter) || a.timeframe.localeCompare(b.timeframe))
    return out
  }, [builds])
  return <FutureBuildsCtx.Provider value={bySegment}>{children}</FutureBuildsCtx.Provider>
}

export const useFutureBuilds = (): BuildsBySegment => useContext(FutureBuildsCtx)
