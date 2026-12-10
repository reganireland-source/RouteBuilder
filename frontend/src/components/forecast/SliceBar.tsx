/**
 * SliceBar — which deals a view covers. The same filters as the Deals list, so a
 * slice in Analytics or the pipeline view is exactly a list you can open
 * ("Show these deals"). Segment, vertical, seller and stage are read-only CRM
 * values; enrichment level is RouteBuilder's own.
 */
// Used by: the Analytics, Dashboard, Pipeline and Leads pages, along the top. It is FilterBar plus a count.
// The filters are held by the shell, so changing them here changes every page that shares the slice.
import { api } from '../../api/client'
import type { DealFilters } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn } from '../fullViewChrome'
import { FilterBar } from './FilterBar'
import { dealQuery, filtersActive } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

// The 'slice' strip at the top of a view: it narrows every chart below it to a set of deals, using the
// same filters as the Deals list. The fetch asks for one deal and the facets only (limit 1), because
// all we need is the total and the counts for the pickers. We never load the whole book (BR-29).
// scope is forced to 'all' as the demand views ignore 'My deals' (see demandView.ts), so the
// number here matches what the charts count. 'Show these deals' lets the parent open the list.
export function SliceBar({ t, slice, onChange, people, onShow }: {
  t: T; slice: DealFilters; onChange: (p: Partial<DealFilters>) => void; people: boolean; onShow: () => void
}) {
  const key = JSON.stringify(slice)
  const { data } = useFetch(() => api.searchDeals(dealQuery({ ...slice, scope: 'all' }, { limit: 1, facets: true })), [key])
  const active = filtersActive(slice)
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, padding: '8px 10px', background: t.bgCard, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span title="Segment, vertical, seller and stage are read-only CRM values; enrichment level is RouteBuilder's own." style={{ fontSize: 11, fontWeight: 700, color: t.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Slice</span>
        <span style={{ fontSize: 12, color: t.textMuted }}>
          {active ? <><b style={{ color: t.text }}>{(data?.total ?? 0).toLocaleString()}</b> deals in this slice</> : 'All deals — filter to slice the charts below'}
        </span>
        {active && <button type="button" onClick={onShow} style={{ ...iconBtn(t, t.blue), marginLeft: 'auto', padding: '5px 10px' }}>Show these deals</button>}
      </div>
      <FilterBar filters={slice} onChange={onChange} facets={data?.facets ?? null} blank={data?.facet_blank ?? null} people={people} />
    </div>
  )
}

