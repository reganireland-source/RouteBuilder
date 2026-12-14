/**
 * DashboardTab — the forecast at a glance (RouteForecaster's home page).
 *
 *   headline tiles   demand we count, firm / likely / speculative, how much of the
 *                    book is verified, unmet demand, watchlist upside
 *   demand over time cumulative demand by confidence band
 *   where it lands   top cables, city pairs, PoPs and customers
 *   pipeline health  how far enrichment has got, with the work waiting (click to act)
 *   unmet demand     what we cannot serve, by reason
 *
 * Demand is shown in both bases, named, never merged (spec §30): RouteWise — the end-to-end circuit, what we sell — and
 * SegmentWise — every segment it uses, what we build and plan.
 *
 * Every figure is the same arithmetic as the Analytics tab (the server's), and
 * respects who is looking (NDA deals are quantities only). The slice at the top
 * narrows everything on the page to a segment, vertical, seller… exactly as in Analytics.
 */
// Where this sits: the home page of RouteForecaster. DemandShell owns the demand view `dv` (unit,
// bands, dates, slice) and passes it in, so the Dashboard, Analytics and Map always agree. This
// file fetches a handful of server views with that same `dv` and lays them out. It does no demand
// maths of its own beyond adding up what the server returns.
// The idea to hold on to: everything is a small component reading the one `Data` object that
// useDashboardData builds. Each panel is its own fetch, so a slow one only blanks its own panel.
// Roles matter in two places: `seesAll` (forecasting or InfraDev NDA) decides whether the customer
// list is shown, and the server hides NDA detail either way.
import { useState } from 'react'
import { Kpi } from './Kpi'
import { api } from '../../api/client'
import type { CableExposure, DealFilters, DemandBand, DemandGroup, DemandMetric, DemandProjection, DemandView, ForecastViewer, LeadAnalytics, PipelineResult, UnmetView } from '../../types'
import { useTheme } from '../../theme'
import { scrollerStyle } from '../fullViewChrome'
import { REASON_LABEL, REASON_ORDER, RankBar, StackedBars, bandColor, reasonColor, BAND_LABEL } from './charts'
import type { Series } from './charts'
import { ProjectionToggle, overlayOf } from './projectionOverlay'
import { demandQuery } from './demandView'
import type { DemandViewFilters } from './demandView'
import { ENRICHMENT, dealQuery, enrichmentColor, fmtGbps, pct, plural, rememberPops, swMetric } from './forecastUi'
import { BASIS_EXAMPLE, BASIS_HINT, BASIS_NAME, BASIS_ROLE, basisColor, fuzzyNote, splitText } from './basis'
import { SliceBar } from './SliceBar'
import { useNarrow } from './narrow'
import { useFetch } from './useFetch'
import { AsvLine, useAsvKey, useAsvVisible } from './Asv'
import type { DealSearch, EnrichmentLevel } from '../../types'
import { Hint } from './Hint'
import { NavIcon } from './NavIcon'

type T = ReturnType<typeof useTheme>
// The three confidence bands in display order (firm, likely, speculative). Won and watchlist are
// separate and are not part of these three.
const BANDS: DemandBand[] = ['firm', 'likely', 'speculative']
// Enrichment levels from most to least trusted. Only verified and auto_high count as demand
// (BR-18).
const LEVELS: EnrichmentLevel[] = ['verified', 'auto_high', 'auto_low', 'unenriched']

/** Sum a metric over all groups, per quarter, for one band (cumulative). */
// Add one band's cumulative series over every group, quarter by quarter. `n` is the number of
// quarters. The series from the server is already cumulative, so this only sums across groups.
function totalSeries(groups: DemandGroup[], metric: DemandMetric, band: DemandBand, n: number): number[] {
  return Array.from({ length: n }, (_, i) => groups.reduce((s, g) => s + (g.series.cumulative[metric][band]?.[i] ?? 0), 0))
}

// Everything the page needs, in one object. The `useFetch` types are the loading/error/data
// wrappers, so each panel can show its own state.
interface Data {
  fp: boolean; metric: 'eq_gbps' | 'eq_fp'; fmt: (v: number) => string; seesAll: boolean
  reasons: ReturnType<typeof useFetch<DemandView>>; cables: ReturnType<typeof useFetch<DemandView>>; pairs: ReturnType<typeof useFetch<DemandView>>; pops: ReturnType<typeof useFetch<DemandView>>
  routePops: ReturnType<typeof useFetch<DemandView>>
  countryPairs: ReturnType<typeof useFetch<DemandView>>; subregionPairs: ReturnType<typeof useFetch<DemandView>>; segments: ReturnType<typeof useFetch<DemandView>>
  customers: ReturnType<typeof useFetch<DemandView>>; customerSegments: ReturnType<typeof useFetch<DemandView>>; verticals: ReturnType<typeof useFetch<DemandView>>; unmet: ReturnType<typeof useFetch<UnmetView>>; exposure: ReturnType<typeof useFetch<CableExposure>>
  pipeline: ReturnType<typeof useFetch<PipelineResult>>; leads: ReturnType<typeof useFetch<LeadAnalytics>>; deals: ReturnType<typeof useFetch<DealSearch>>
  unmetTotal: number; unmetSegmentTotal: number; bands: DemandBand[]
  // The Projection (Monte Carlo) for ASV over everything in the slice, for the P10 to P90 range on the RouteWise tile. Null unless ASV is shown.
  projAsv: ReturnType<typeof useFetch<DemandProjection>>
}

/** Everything the page shows, fetched once for the current demand view and slice. */
// All the fetches for the page. They all depend on the same `key` (dates, bands, won and
// watchlist, service type, lease or IRU, slice), so any change in the shell's demand view refetches
// them together. `limit: 8` on the top lists is what the "Top" panels show.
// `slice` is the deal filter with scope forced to 'all', so the dashboard is the whole book even if
// the user has "my deals" set in the Deals page.
function useDashboardData(viewer: ForecastViewer, dv: DemandViewFilters): Data {
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const fp = dv.unit === 'fp'
  const metric = fp ? 'eq_fp' : 'eq_gbps'
  const slice = { ...dv.slice, scope: 'all' as const }
  // The refetch key. The unit is not in it: the server returns both the Gbps and the fibre-pair
  // numbers, so switching unit needs no refetch.
  // asvKey changes when ASV is switched on or off or a new price file is loaded, so the figures are asked for again.
  const asvVisible = useAsvVisible()
  const asvKey = useAsvKey()
  const key = [dv.from, dv.to, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey, asvKey]
  const reasons = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'reason', limit: 20 })), key)
  const cables = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'system', limit: 8 })), key)
  const pairs = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'city_pair', limit: 8 })), key)
  // The other levels of aggregate demand, and the segments (network demand).
  const countryPairs = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'country_pair', limit: 8 })), key)
  const subregionPairs = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'subregion_pair', limit: 8 })), key)
  const segments = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'segment', limit: 8 })), key)
  // Handoff traffic: the 'pop' grouping counts a service at each node it terminates at (the first and last node of its route).
  const pops = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'pop', limit: 8 })), key)
  // Transiting plus handoff traffic: the 'pop_route' grouping counts it at every PoP on its route, primary and protect.
  const routePops = useFetch<DemandView>(() => api.getDemand(demandQuery(dv, { group_by: 'pop_route', limit: 8 })), key)
  const customers = useFetch<DemandView>(seesAll ? () => api.getDemand(demandQuery(dv, { group_by: 'customer', limit: 8 })) : null, key)
  // Who is asking, at three levels: the customer, the sales segment it sits in and its industry.
  const customerSegments = useFetch<DemandView>(seesAll ? () => api.getDemand(demandQuery(dv, { group_by: 'customer_segment', limit: 8 })) : null, key)
  const verticals = useFetch<DemandView>(seesAll ? () => api.getDemand(demandQuery(dv, { group_by: 'vertical', limit: 8 })) : null, key)
  const unmet = useFetch<UnmetView>(() => api.getUnmet(demandQuery(dv, {})), key)
  const projAsv = useFetch<DemandProjection>(asvVisible ? () => api.getProjection(demandQuery(dv, { group_by: 'reason', metrics: 'asv' })) : null, key)
  const exposure = useFetch<CableExposure>(() => api.getCableExposure(demandQuery(dv, {})), key)
  // The pipeline, leads and deals views use the deal filters (`slice`), not the demand view, so
  // they only depend on the slice.
  const pipeline = useFetch<PipelineResult>(() => api.getPipeline(dealQuery(slice, { group_by: 'segment' })), [dv.sliceKey])
  const leads = useFetch<LeadAnalytics>(() => api.getLeadAnalytics(dealQuery(slice)), [dv.sliceKey])
  const deals = useFetch<DealSearch>(() => api.searchDeals(dealQuery(slice, { limit: 1 })), [dv.sliceKey])
  // Add up unmet demand over every reason except 'serviceable' (which is the demand we CAN serve).
  // Done for RouteWise (`metric`) and for SegmentWise (swMetric) so the tile can show both.
  const unmetOf = (m: DemandMetric) => Object.entries(unmet.data?.by_reason ?? {}).filter(([k]) => k !== 'serviceable').reduce((s, [, v]) => s + (v.total[m] ?? 0), 0)
  const unmetTotal = unmetOf(metric)
  const unmetSegmentTotal = unmetOf(swMetric(metric))
  const fmt = (v: number) => (fp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v))
  return { fp, metric, fmt, seesAll, reasons, cables, pairs, countryPairs, subregionPairs, segments, pops, routePops, customers, customerSegments, verticals, unmet, exposure, pipeline, leads, deals, unmetTotal, unmetSegmentTotal, bands: dv.bands, projAsv }
}

// The pages the dashboard can jump to when a tile or link is clicked.
type Go = (page: 'analytics' | 'queue' | 'pipeline' | 'leads' | 'map') => void

// The page. Layout, top to bottom: toolbar, slice bar, tiles, "needs attention" chips, chart plus
// pipeline health, then the PoP lists, then top cables / city pairs / customers / unmet.
// `onShowDeals` opens the Deals page already filtered, `onGo` just changes page.
export function DashboardTab({ viewer, dv, setDv, onShowDeals, onGo }: {
  viewer: ForecastViewer
  dv: DemandViewFilters
  setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>
  onShowDeals: (f: DealFilters) => void
  onGo: Go
}) {
  const t = useTheme()
  const narrow = useNarrow()
  const d = useDashboardData(viewer, dv)
  const slice = { ...dv.slice, scope: 'all' as const }
  // Open the Deals page with the current slice, open deals only, plus whatever the clicked tile
  // adds.
  const open = (patch: Partial<DealFilters>) => onShowDeals({ ...slice, status: ['open'], ...patch })
  // Change the slice for the whole app. `sliceKey` is the slice as a string, and every fetch's
  // dependency list uses it, so it must be updated together with `slice`.
  const changeSlice = (p: Partial<DealFilters>) => setDv(prev => { const s = { ...prev.slice, ...p }; return { ...prev, slice: s, sliceKey: JSON.stringify(s) } })
  // Clicking a PoP narrows the whole page to deals whose circuits hand off there (`pop`) or end or pass through there (`popRoute`),
  // the same chip as picking it in the filter bar.
  // Clicking a PoP narrows the whole page to deals whose circuits hand off there (`pop`) or end or
  // pass through there (`popRoute`), the same chip as picking it in the filter bar. rememberPops
  // stores the PoP's name so the chip can show a label and not just the id. The group key looks
  // like 'pop:SYEQ', so we cut the prefix off to get the node id.
  const slicePopBy = (field: 'pop' | 'popRoute') => (g: DemandGroup) => {
    const id = g.key.slice('pop:'.length)
    rememberPops([{ value: id, label: g.label }], undefined)
    if (!dv.slice[field].includes(id)) changeSlice({ [field]: [...dv.slice[field], id] })
  }
  // Only two errors are shown at the top (the main demand view and the pipeline). The other panels
  // show their own empty state if they fail.
  const error = d.reasons.error ?? d.pipeline.error
  return (
    <div style={scrollerStyle(narrow)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 1500 }}>
        <Toolbar t={t} dv={dv} setDv={setDv} fp={d.fp} />
        <SliceBar t={t} slice={dv.slice} people={d.seesAll} onChange={changeSlice} onShow={() => open({})} />
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        <Tiles t={t} d={d} last={Math.max(0, (d.reasons.data?.quarters.length ?? 1) - 1)} onGo={onGo} onOpen={open} />
        <Attention t={t} d={d} onGo={onGo} onOpen={open} />
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '2 1 560px', minWidth: 0 }}><OverTime t={t} d={d} dv={dv} /></div>
          <div style={{ flex: '1 1 300px', minWidth: 0 }}><Health t={t} d={d} onOpen={open} /></div>
        </div>
        {/* The ranked lists, in four sections: where circuits land (PoP / facility), what carries them (network), how they add up
            (aggregate, from the big region pairs down to cities) and who asks (customers). */}
        <Group t={t} icon="facility" title="PoP & facility demand" hint="Where circuits are handed off and where they pass through: the demand on our buildings, floor space and equipment">
          <Top t={t} icon="handoff" grow="3 1 360px" title="Handoff Traffic" hint="The PoP where the circuit is handed off to the customer — the customer demand signal; click to slice" view={d.pops.data} metric={d.metric} fmt={d.fmt} onPick={slicePopBy('pop')} onMore={() => onGo('analytics')} />
          <Top t={t} icon="transit" grow="2 1 300px" title="Transiting plus Handoff traffic" hint="Every PoP circuits end at or pass through — floor space, total traffic, capacity and operations; click to slice" view={d.routePops.data} metric={d.metric} fmt={d.fmt} onPick={slicePopBy('popRoute')} onMore={() => onGo('analytics')} />
        </Group>
        <Group t={t} icon="network" title="Network demand" hint="What carries the circuits: the cable systems and the segments they are built from, and what we cannot serve today">
          <Top t={t} icon="cables" title="Top cables" hint="Cable systems used by the most demand (RouteWise: circuits using the cable)" view={d.cables.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
          <Top t={t} icon="segment" title="Top segments" hint="The segments carrying the most demand (every segment a circuit uses is counted, so this is SegmentWise by nature)" view={d.segments.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
          <div style={{ flex: '1 1 300px', minWidth: 0 }}><Unmet t={t} d={d} onGo={onGo} /></div>
        </Group>
        <Group t={t} icon="aggregate" title="Aggregate demand" hint="The same demand added up by where it runs, from sub-regions down to cities">
          <Top t={t} icon="market" title="Top sub-region pairs" hint="TeleGeography's 13 sub-regions: the broadest view of where demand runs" view={d.subregionPairs.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
          <Top t={t} icon="flag" title="Top country pairs" hint="Country to country: the level the TeleGeography prices (and the forecast circuit ASV) work at" view={d.countryPairs.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
          <Top t={t} icon="city" title="Top city pairs" hint="Routes customers ask for (a city is its market, so Greater Tokyo is one)" view={d.pairs.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
        </Group>
        {d.seesAll && (
          <Group t={t} icon="customers" title="Customers" hint="Who is asking, by customer, by sales segment and by industry">
            <Top t={t} icon="customers" title="Top customers" hint="Who is asking" view={d.customers.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
            <Top t={t} icon="aggregate" title="Top customer segments" hint="How the business is organised to sell: Global Accounts, Enterprise, Wholesale and so on" view={d.customerSegments.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
            <Top t={t} icon="facility" title="Top verticals" hint="The customer's industry" view={d.verticals.data} metric={d.metric} fmt={d.fmt} onMore={() => onGo('analytics')} />
          </Group>
        )}
      </div>
    </div>
  )
}

// The unit switch (Capacity or Fibre pairs) and the watchlist tick. They change the shared demand
// view, so every page follows. The watchlist is guesses and rumours: kept off the firm forecast
// unless ticked.
function Toolbar({ t, dv, setDv, fp }: { t: T; dv: DemandViewFilters; setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>; fp: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: t.text }}>Dashboard</h1>
      <Hint text="The forecast at a glance. Only verified and high-confidence demand counts." />
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
        <button type="button" aria-pressed={!fp} onClick={() => setDv(p => ({ ...p, unit: 'gbps' }))} style={chip(t, !fp)}>Capacity</button>
        <button type="button" aria-pressed={fp} onClick={() => setDv(p => ({ ...p, unit: 'fp' }))} style={chip(t, fp)}>Fibre pairs</button>
        <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center', fontSize: 12, color: t.textMuted }} title="Guesses and rumours kept off the firm forecast">
          <input type="checkbox" checked={dv.includeWatchlist} onChange={e => setDv(p => ({ ...p, includeWatchlist: e.target.checked }))} /> + watchlist
        </label>
      </span>
    </div>
  )
}

// The headline tiles. All figures are cumulative up to the last quarter (`last`), added over the
// bands the user has ticked. Two bases are shown and never merged: RouteWise (the circuit once,
// what we sell) and SegmentWise (every segment it uses, what we build). The SW metric is the
// matching `sw_` one from swMetric. While data is loading a tile shows '…' and not a zero, so
// nobody reads a missing number as nothing.
function Tiles({ t, d, last, onGo, onOpen }: { t: T; d: Data; last: number; onGo: Go; onOpen: (p: Partial<DealFilters>) => void }) {
  const groups = d.reasons.data?.groups ?? []
  const sw = swMetric(d.metric)
  const bandValue = (b: DemandBand, metric: DemandMetric) => groups.reduce((s, g) => s + (g.series.cumulative[metric][b]?.[last] ?? 0), 0)
  const bands = BANDS.filter(b => d.bands.includes(b))
  const sum = (metric: DemandMetric) => bands.reduce((s, b) => s + bandValue(b, metric), 0)
  const both = (b: DemandBand) => (d.reasons.data ? `SegmentWise ${d.fmt(bandValue(b, sw))}` : undefined)
  const bandAt = (b: DemandBand) => (d.reasons.data ? d.fmt(bandValue(b, d.metric)) : '…')
  const pt = d.pipeline.data?.totals
  const wl = d.leads.data?.watchlist.deals ?? 0
  const split = d.reasons.data?.overall_split
  const unit = d.fp ? 'fp' : 'gbps'
  // Demand locked to a cable that isn't available (a Prospective or InfraDev NDA cable). It would
  // disappear if that cable is never built. Plain Available cables are not counted.
  const atRisk = (d.exposure.data?.cables ?? []).filter(c => c.type !== 'available').reduce((s, c) => s + c.at_risk[d.metric], 0)
  // ASV, quietly, under the RouteWise figures: the expected value over the ticked bands, with the Monte Carlo P10 to P90 range on the main tile.
  // For one band there is no range (the simulation runs over all the bands that are on), so only the expected value shows.
  const asvAll = d.reasons.data ? sum('asv') : null
  const band = d.projAsv.data?.series.asv?.cumulative
  const asvLine = (v: number | null, wide = false) => (
    <AsvLine t={t} asv={v} low={wide ? band?.low[last] : undefined} high={wide ? band?.high[last] : undefined}
      est={wide ? sum('asv_est') : 0} thin={wide ? sum('asv_thin') : 0} unpricedGbps={wide ? sum('unpriced_gbps') : 0} style={{ display: 'block' }} />
  )
  const withAsv = (text: React.ReactNode, v: number | null, wide = false) => <>{text}{text ? <br /> : null}{asvLine(v, wide)}</>
  const segSplit = split ? splitText(split, unit) : undefined
  const unmetSub = d.unmet.data ? `SegmentWise ${d.fmt(d.unmetSegmentTotal)}` : undefined
  return (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <Tile t={t} label="RouteWise · what we sell" value={d.reasons.data ? d.fmt(sum(d.metric)) : '…'} tone={basisColor(t, 'route')} info={`${BASIS_HINT.route} ${BASIS_EXAMPLE}`}
        sub={withAsv(d.deals.data ? plural(d.deals.data.total, 'deal') : undefined, asvAll, true)} onClick={() => onGo('analytics')} />
      <Tile t={t} label="SegmentWise · what we build" value={d.reasons.data ? d.fmt(sum(sw)) : '…'} tone={basisColor(t, 'segment')} info={`${BASIS_HINT.segment} ${BASIS_EXAMPLE}${fuzzyNote(d.reasons.data?.overall.sw_fuzzy_gbps)}`}
        sub={segSplit} onClick={() => onGo('analytics')} />
      <Tile t={t} label="Firm · RouteWise" value={bandAt('firm')} tone={bandColor(t, 'firm')} sub={withAsv(both('firm'), d.reasons.data ? bandValue('firm', 'asv') : null)} onClick={() => onGo('analytics')} />
      <Tile t={t} label="Likely · RouteWise" value={bandAt('likely')} tone={bandColor(t, 'likely')} sub={withAsv(both('likely'), d.reasons.data ? bandValue('likely', 'asv') : null)} onClick={() => onGo('analytics')} />
      <Tile t={t} label="Speculative · RouteWise" value={bandAt('speculative')} tone={bandColor(t, 'speculative')} sub={withAsv(both('speculative'), d.reasons.data ? bandValue('speculative', 'asv') : null)} onClick={() => onGo('analytics')} />
      <Tile t={t} label="Verified" value={pt ? pct(pt.verified_share) : '…'} tone={enrichmentColor(t, 'verified')}
        sub={pt ? `${plural(pt.not_complete, 'deal')} not complete` : undefined} onClick={() => onGo('pipeline')} />
      <Tile t={t} label="Unmet · RouteWise" value={d.unmet.data ? d.fmt(d.unmetTotal) : '…'} tone={t.orange} sub={unmetSub} info="Demand we cannot serve today: no presence at an end, no route, or not on our system." onClick={() => onGo('map')} />
      <Tile t={t} label="Locked to a cable we don't have" value={d.exposure.data ? d.fmt(atRisk) : '…'} tone={t.red}
        info="This demand disappears if a Prospective or InfraDev NDA cable is not built." onClick={() => onGo('analytics')} />
      {wl > 0 && <Tile t={t} label="Watchlist upside" value={plural(wl, 'lead')} tone={t.textFaint} info="Leads kept out of the firm forecast." onClick={() => onOpen({ watchlist: 'yes' })} />}
    </div>
  )
}

// Chips for work waiting. Each one opens the deals behind it, or the queue. A chip with a zero
// count is greyed out and does nothing.
function Attention({ t, d, onGo, onOpen }: { t: T; d: Data; onGo: Go; onOpen: (p: Partial<DealFilters>) => void }) {
  const pt = d.pipeline.data?.totals
  if (!pt) return null
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 12.5, color: t.text }}>
      <b>Needs attention</b>
      <Action t={t} n={pt.by_level.auto_high} label="ready to verify" onClick={() => onOpen({ level: ['auto_high'] })} />
      <Action t={t} n={pt.by_level.auto_low + pt.by_level.unenriched} label="not counted yet" onClick={() => onOpen({ level: ['unenriched', 'auto_low'] })} />
      <Action t={t} n={pt.urgent_incomplete} label="incomplete and closing soon" onClick={() => onGo('queue')} />
      <Action t={t} n={d.leads.data?.stale.deals ?? 0} label="stale leads" onClick={() => onOpen({ stale: 'yes' })} />
    </div>
  )
}

// The two cumulative charts, one per basis, with the Monte Carlo projection (P10 / expected / P90)
// drawn over them when the switch is on. The projection is its own fetch (a Monte Carlo run on the
// server, BR-88), so it is only asked for while the switch is on.
function OverTime({ t, d, dv }: { t: T; d: Data; dv: DemandViewFilters }) {
  const quarters = d.reasons.data?.quarters ?? []
  const groups = d.reasons.data?.groups ?? []
  const [projecting, setProjecting] = useState(true)   // the P10 · expected · P90 band is shown by default; the switch turns it off
  const metrics = `${d.metric},${swMetric(d.metric)}`
  const proj = useFetch<DemandProjection>(projecting ? () => api.getProjection(demandQuery(dv, { group_by: 'reason', metrics })) : null,
    [projecting, metrics, dv.from, dv.to, dv.bands.join(), dv.includeWon, dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])
  const shown = projecting ? proj.data : null
  const seriesOf = (metric: DemandMetric): Series[] => BANDS.filter(b => dv.bands.includes(b))
    .map(b => ({ key: b, label: BAND_LABEL[b], color: bandColor(t, b), values: totalSeries(groups, metric, b, quarters.length) }))
  if (quarters.length === 0 || seriesOf(d.metric).length === 0) return <Empty t={t} loading={d.reasons.loading || !d.reasons.data} text="No counted demand in this slice yet." />
  const format = d.fp ? (v: number) => (v === 0 ? '0' : `${Math.round(v * 100) / 100}`) : (v: number) => (v === 0 ? '0' : fmtGbps(v))
  const what = d.fp ? 'fibre pairs' : 'capacity'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <StackedBars title={`${BASIS_NAME.route} · cumulative demand as ${what}`} info={`${BASIS_HINT.route} ${BASIS_ROLE.route}. ${BASIS_EXAMPLE}`} quarters={quarters} series={seriesOf(d.metric)} format={format} height={200}
        projection={overlayOf(shown, d.metric, 'cumulative')} />
      <StackedBars title={`${BASIS_NAME.segment} · cumulative demand as ${what}`} info={`${BASIS_HINT.segment} ${BASIS_ROLE.segment}. ${BASIS_EXAMPLE}`} quarters={quarters} series={seriesOf(swMetric(d.metric))} format={format} height={200}
        projection={overlayOf(shown, swMetric(d.metric), 'cumulative')} />
      <ProjectionToggle t={t} on={projecting} onChange={setProjecting} p={proj.data} loading={proj.loading} />
    </div>
  )
}

// Pipeline health: how many deals sit at each enrichment level, as one bar and a clickable list.
// Each row opens the deals at that level. The last line is demand waiting on verification against
// demand counted now.
function Health({ t, d, onOpen }: { t: T; d: Data; onOpen: (p: Partial<DealFilters>) => void }) {
  const pt = d.pipeline.data?.totals
  return (
    <Panel t={t} title="Pipeline health" hint="How far enrichment has got">
      {pt ? (
        <>
          <div role="img" aria-label={LEVELS.map(l => `${ENRICHMENT[l].label} ${pt.by_level[l]}`).join(', ')} style={{ display: 'flex', gap: 2, height: 12, borderRadius: 4, overflow: 'hidden', background: t.bgDeep }}>
            {LEVELS.filter(l => pt.by_level[l] > 0).map(l => <div key={l} style={{ flex: pt.by_level[l], background: enrichmentColor(t, l) }} />)}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {LEVELS.map(l => (
              <button key={l} type="button" onClick={() => onOpen({ level: [l] })} style={rowBtn(t)}>
                <span style={{ color: enrichmentColor(t, l) }}>{ENRICHMENT[l].icon}</span>
                <span style={{ flex: 1, textAlign: 'left' }}>{ENRICHMENT[l].label}</span>
                <b>{pt.by_level[l].toLocaleString()}</b>
              </button>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 6 }}>
            {d.fmt(d.fp ? pt.waiting_fp : pt.waiting_gbps)} waiting on verification · {d.fmt(d.fp ? pt.counted_fp : pt.counted_gbps)} counted now
          </div>
        </>
      ) : <Empty t={t} loading text="" />}
    </Panel>
  )
}

// Unmet demand by reason (no presence, no route, not on our system). 'serviceable' is left out, it
// is the opposite of unmet. The share bar is each reason's part of the unmet total.
function Unmet({ t, d, onGo }: { t: T; d: Data; onGo: Go }) {
  const by = d.unmet.data?.by_reason
  return (
    <Panel t={t} icon="unmet" title="Unmet demand by reason" hint="What we cannot serve today" action={<button type="button" onClick={() => onGo('map')} style={linkBtn(t)}>See on the map</button>}>
      {!by && <Empty t={t} loading text="" />}
      {by && REASON_ORDER.filter(r => r !== 'serviceable' && by[r]).map(r => {
        const v = by[r].total[d.metric] ?? 0
        return <RankBar key={r} t={t} label={REASON_LABEL[r]} value={d.fmt(v)} share={d.unmetTotal ? v / d.unmetTotal : 0} color={reasonColor(t, r)} sub={`${plural(by[r].deals, 'deal')} · RouteWise; SegmentWise ${d.fmt(by[r].total[swMetric(d.metric)] ?? 0)}`} />
      })}
      {by && d.unmetTotal === 0 && <div style={{ fontSize: 12, color: t.textFaint, padding: 8 }}>Everything counted can be served today.</div>}
    </Panel>
  )
}

const chip = (t: T, on: boolean): React.CSSProperties => ({
  padding: '5px 11px', borderRadius: 14, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted,
})
const linkBtn = (t: T): React.CSSProperties => ({ background: 'none', border: 'none', color: t.blue, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit', padding: '4px 2px' })
const rowBtn = (t: T): React.CSSProperties => ({ display: 'flex', gap: 8, alignItems: 'center', background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, color: t.text, padding: '2px 0' })

// A tile is just the shared Kpi card.
function Tile(p: { t: T; label: string; value: string; sub?: React.ReactNode; tone: string; onClick?: () => void; info?: string }) { return <Kpi {...p} /> }

function Action({ t, n, label, onClick }: { t: T; n: number; label: string; onClick: () => void }) {
  return (
    <button type="button" disabled={n === 0} onClick={onClick} style={{ ...chip(t, false), opacity: n === 0 ? 0.45 : 1, cursor: n === 0 ? 'default' : 'pointer' }}>
      <b style={{ color: n ? t.orange : t.textFaint }}>{n.toLocaleString()}</b> {label}
    </button>
  )
}

// A section of the dashboard: a small icon and a title, with the section's panels in a row below. The title is bigger than a panel's,
// so it reads as the heading of everything under it.
function Group({ t, icon, title, hint, children }: { t: T; icon: string; title: string; hint: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, borderBottom: `1px solid ${t.border}`, paddingBottom: 5 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 6, background: t.blue + '22', color: t.blue }}><NavIcon id={icon} size={15} /></span>
        <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: t.text }}>{title}</h3>
        <Hint text={hint} />
      </div>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>{children}</div>
    </div>
  )
}

function Panel({ t, title, hint, action, icon, children }: { t: T; title: string; hint?: string; action?: React.ReactNode; icon?: string; children: React.ReactNode }) {
  return (
    <section style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: '10px 12px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6 }}>
        {icon && <span style={{ color: t.textFaint, display: 'inline-flex' }}><NavIcon id={icon} size={14} /></span>}
        <span style={{ fontSize: 11, fontWeight: 700, color: t.textMuted, textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>{title}</span>
        {hint && <Hint text={hint} />}
        <span style={{ marginLeft: 'auto', whiteSpace: 'nowrap' }}>{action}</span>
      </div>
      {children}
    </section>
  )
}

// A ranked list of the biggest groups (cables, city pairs, PoPs, customers). We add the cumulative
// value at the end of the horizon, skip 'won' (a won deal is not forecast demand, BR-14), drop
// zeros, sort biggest first and show the top 8. The bar length is relative to the biggest row.
function Top({ t, title, hint, view, metric, fmt, onMore, keep, onPick, icon, grow = '1 1 300px' }: {
  t: T; icon?: string; title: string; hint: string; view: DemandView | null; metric: DemandMetric; fmt: (v: number) => string; onMore: () => void
  /** Which groups belong in this list (default: all). */
  keep?: (g: DemandGroup) => boolean
  /** Makes each row clickable. */
  onPick?: (g: DemandGroup) => void
  /** The flex of the panel (default: one equal share, 300px at least). */
  grow?: string
}) {
  // Cumulative demand at the end of the horizon — the same measure as the chart and the tiles.
  const last = Math.max(0, (view?.quarters.length ?? 1) - 1)
  const at = (g: DemandGroup, m: DemandMetric = metric) => (view?.bands ?? []).filter(b => b !== 'won').reduce((s, b) => s + (g.series.cumulative[m][b]?.[last] ?? 0), 0)
  const rows = (view?.groups ?? []).filter(g => !keep || keep(g)).map(g => ({ g, v: at(g) })).filter(r => r.v > 0).sort((a, b) => b.v - a.v).slice(0, 8)
  const max = Math.max(...rows.map(r => r.v), 1e-9)
  return (
    <div style={{ flex: grow, minWidth: 0 }}>
      <Panel t={t} icon={icon} title={title} hint={hint} action={<button type="button" onClick={onMore} style={linkBtn(t)}>More in Analytics</button>}>
        {!view && <Empty t={t} loading text="" />}
        {view && rows.length === 0 && <div style={{ fontSize: 12, color: t.textFaint, padding: 8 }}>Nothing counted yet.</div>}
        {rows.map(({ g, v }) => <RankBar key={g.key} t={t} label={g.label} onClick={onPick && (() => onPick(g))} value={fmt(v)} share={v / max} color={basisColor(t, 'route')} sub={`${plural(g.deals, 'deal')} · RouteWise; SegmentWise ${fmt(at(g, swMetric(metric)))}`} />)}
      </Panel>
    </div>
  )
}

function Empty({ t, loading, text }: { t: T; loading: boolean; text: string }) {
  return <div style={{ fontSize: 12.5, color: t.textFaint, padding: '14px 4px' }}>{loading ? 'Loading…' : text}</div>
}

