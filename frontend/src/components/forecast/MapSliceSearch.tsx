/**
 * MapSliceSearch — the demand slicer on the map, cut down to the search: the smart search box (pick a customer, place, cable, PoP … and it
 * becomes a chip) plus the chips of what is picked. It edits the same slice as the Dashboard and Analytics, so the map, the charts and the
 * Deals list always cover the same deals; the full set of pickers stays on those pages.
 */
// Used by: MapPage, top left of the map. It calls the deal search only for the total and the
// facet counts.
import { api } from '../../api/client'
import type { DealFilters } from '../../types'
import { useTheme } from '../../theme'
import { FilterBar } from './FilterBar'
import { dealQuery, filtersActive } from './forecastUi'
import { useFetch } from './useFetch'

// The fetch asks for a single deal (limit 1) with facets. We don't want deals here, only the
// total and the counts the search needs to suggest values. The whole book is never loaded
// into the browser (BR-29). scope is forced to 'all' because demand views ignore 'My deals'
// (demandView.ts says scope is not a slice), so the count would otherwise not match the map.
export function MapSliceSearch({ slice, onChange, people }: { slice: DealFilters; onChange: (patch: Partial<DealFilters>) => void; people: boolean }) {
  const t = useTheme()
  const key = JSON.stringify(slice)
  const { data } = useFetch(() => api.searchDeals(dealQuery({ ...slice, scope: 'all' }, { limit: 1, facets: true })), [key])
  const active = filtersActive(slice)
  return (
    <div style={{ pointerEvents: 'auto', display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 10px', borderRadius: 10, background: t.bgPanel + 'f2', border: `1px solid ${t.border}`, boxShadow: '0 4px 18px rgba(0,0,0,0.35)' }}>
      <FilterBar searchOnly filters={slice} onChange={onChange} facets={data?.facets ?? null} blank={data?.facet_blank ?? null} people={people} />
      {active && <div style={{ fontSize: 11.5, color: t.textMuted }}><b style={{ color: t.text }}>{(data?.total ?? 0).toLocaleString()}</b> deals in this slice — the map shows their demand</div>}
    </div>
  )
}
