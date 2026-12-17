/**
 * Capacity over time for one segment (Future Build Capacity): cumulative demand on the segment, quarter by quarter, against its supply: today's
 * Free plus the sellable part of each scheduled build, which steps up in the quarter the build lands. It answers "when does this segment run
 * out, and does a scheduled build get there first?".
 */
// Where it sits: the Interrogate segment mode of the Segment use tab, between how the segment is consumed and its affinity. It fetches
// /forecast/demand/segment-supply for the picked segment with the same filters as every other view. The bars are SegmentWise Gbps by
// confidence band (never won or watchlist, as for "owned but full"); a build is not built yet, so only its sellable part is supply.
import { api } from '../../api/client'
import type { SegmentSupply } from '../../types'
import { useTheme } from '../../theme'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { BAND_LABEL, StackedBars, bandColor } from './charts'
import { fmtGbps } from './forecastUi'
import { Hint } from './Hint'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

// The one sentence that matters: when demand goes above supply, or that supply covers it. Orange when a scheduled build comes after the
// shortfall begins (it helps, but late), red when no build is due in the window at all.
function Headline({ t, d }: { t: T; d: SegmentSupply }) {
  if (!d.has_capacity && d.builds.length === 0) return <div style={{ fontSize: 12.5, color: t.textFaint }}>No capacity record and no scheduled build for this segment, so there is nothing to compare its demand with.</div>
  if (!d.runs_short_from) return <div style={{ fontSize: 12.5, color: t.green, fontWeight: 600 }}>Supply covers the demand through {d.quarters[d.quarters.length - 1]}.</div>
  const late = d.builds.filter(b => b.status === 'scheduled' && b.quarter >= (d.runs_short_from ?? ''))
  const next = late.length > 0 ? late[0] : null
  return (
    <div style={{ fontSize: 12.5, color: next ? t.orange : t.red, fontWeight: 600 }}>
      ⚠ Demand goes above supply from {d.runs_short_from}.
      {next ? <span style={{ fontWeight: 400 }}> A scheduled build lands {next.timeframe}: +{fmtGbps(next.build_gbps)}{next.reserved_gbps > 0 ? `, ${fmtGbps(next.reserved_gbps)} of it reserved` : ''}.</span>
        : <span style={{ fontWeight: 400 }}> No scheduled build lands in this window to help.</span>}
    </div>
  )
}

// The segment's builds, one line each.
function BuildLines({ t, d }: { t: T; d: SegmentSupply }) {
  if (d.builds.length === 0) return null
  return (
    <div style={{ fontSize: 12, color: t.textMuted, display: 'flex', flexDirection: 'column', gap: 2 }}>
      {d.builds.map(b => (
        <div key={b.id} style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <b style={{ color: b.status === 'due' ? t.orange : t.text, minWidth: 74 }}>{b.timeframe}</b>
          <span>+{fmtGbps(b.build_gbps)} build</span>
          {b.reserved_gbps > 0 && <span>{fmtGbps(b.reserved_gbps)} reserved · {fmtGbps(Math.max(0, b.build_gbps - b.reserved_gbps))} sellable</span>}
          <span style={{ color: b.status === 'due' ? t.orange : t.textFaint }}>{b.status === 'due' ? 'due: no longer counted, should be in the capacity file' : `counts from the end of ${b.quarter}`}</span>
        </div>
      ))}
    </div>
  )
}

export function SegmentSupplyChart({ f, segment }: { f: Filters; segment: string }) {
  const t = useTheme()
  const { data, error, loading } = useFetch<SegmentSupply>(() => api.getSegmentSupply(query(f, { segment_id: segment })),
    [segment, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !data && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && (
        <>
          <Headline t={t} d={data} />
          {(data.has_capacity || data.builds.length > 0) && (
            <StackedBars title={`${data.segment.name} · cumulative demand against supply`} quarters={data.quarters} format={fmtGbps} height={240}
              info="SegmentWise demand on this segment by confidence band (never won or watchlist), against supply: today's Free capacity plus the sellable part (build less reserved) of each scheduled future build, which counts from the end of the quarter it lands in. A build whose quarter has passed no longer counts."
              series={(['firm', 'likely', 'speculative'] as const).map(b => ({ key: b, label: BAND_LABEL[b], color: bandColor(t, b), values: data.demand[b] }))}
              line={{ label: 'Supply: Free + scheduled builds', value: data.supply.map(x => x.supply_gbps), color: t.green }} />
          )}
          <BuildLines t={t} d={data} />
        </>
      )}
    </div>
  )
}

/** The heading and its hint, for the panel to put above the chart. */
export function SegmentSupplyHint() {
  return <Hint text="Capacity over time for this segment: how much could be sold each quarter (Free now, plus scheduled future builds less what is reserved) against the demand on it. Builds come from the Future builds tab of Reference Data." />
}
