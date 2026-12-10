/**
 * The reference lists the smart search suggests from — cable systems, cable segments, and the cities and
 * countries where the network has nodes. Supplied once by the shell (the shared network data); empty
 * where nothing provides them, so a filter bar still works (it just suggests fewer things).
 */
// Where it sits: DemandShell provides the real lists (from the network data it already loaded).
// SmartSearch and FilterBar read them. The context is a way to hand them down without passing props
// through every page in between.
import { createContext } from 'react'

export interface SearchRefs {
  systems: { id: string; name: string }[]
  segments: { id: string; name: string; system_id: string }[]
  cities: { city: string; country: string }[]
  /** PoPs and cable landing stations, so a place can be picked by its own name, and a PoP by its node id. */
  pops?: { id: string; name: string; city: string; country: string; kind: 'POP' | 'CLS' }[]
}

// The default is empty on purpose: a page with no provider still works, it just has fewer things to
// suggest.
export const SearchRefsContext = createContext<SearchRefs>({ systems: [], segments: [], cities: [] })
