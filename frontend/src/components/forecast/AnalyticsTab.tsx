/**
 * AnalyticsTab — the forward view of demand (spec §6, Phase 3).
 *
 *   Demand       a ranked list (system, segment, city pair, country pair, site,
 *                customer) and, for the one you pick, demand over time stacked
 *                by confidence; click a quarter for the top contributing deals
 *   Unmet demand demand we cannot serve — no presence, not on our system, no
 *                route yet, owned but full — with Top Target Sites / Target
 *                Cables and "what if we popped out / leased it" toggles
 *   Map          segment thickness = demand, colour = headroom against Free
 *   Price        demand by customer target price on one route against the Free
 *                capacity we have: a supply / demand view to set price points
 *
 * Only verified and high-confidence automatic demand counts (spec §4a); the
 * banner above every view says how much of the pipeline that is.
 *
 * Every figure comes in two bases that are never merged (spec §30): RouteWise, the capacity of the end-to-end
 * circuit (what we sell), and SegmentWise, the capacity of every segment it uses (what we build and plan) — a 100 G
 * circuit over 2 wet and 2 terrestrial hops is 100 G RouteWise and 400 G SegmentWise. Both are named wherever a
 * demand number appears.
 *
 * Mixed demand — lit capacity and fibre pairs / spectrum — can be shown side
 * by side ("1.5 FP + 2 T lit"), all as capacity, or all as fibre pairs, using
 * each cable's design capacity per fibre pair. Anything that cannot convert
 * is marked *.
 *
 * Where it sits: one page of the RouteForecaster shell (DemandShell), also usable inside RouteBuilder. It does
 * no sums. Every number comes from the server's demand endpoints (api.getDemand, getUnmet, getProjection,
 * getDrilldown, getPriceCurve), and this file only asks for them and draws them with the chart pieces in
 * charts.tsx. The frame (filter panel above, view tabs below) is in AnalyticsChrome.tsx. Each tab is its
 * own panel component further down, and each fetches its own data.
 * The idea to hold: ONE set of filters (`f`, the demand view) feeds every tab, and it lives in the shell, not
 * here, so the Dashboard and the Map show the same slice. A change in the filter panel changes every tab.
 * Units: gbps is lit capacity in Gbps, fp is fibre pairs, eq_ means "converted to one unit using the cable's
 * design capacity per fibre pair". sw_ is the SegmentWise version of the same figure. The numbers are weighted
 * (capacity x probability) and only counted deals are in them (BR-18).
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../api/client'
import type {
  DealFilters, CableNode, CableSegment, CableSystem, DemandBand, DemandGrouping, DemandGroup, DemandMetric, DemandProjection, DemandView, Drilldown, ForecastCoverage,
  ForecastViewer, PriceCurve, TargetSite, UnmetView,
} from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import {
  BAND_LABEL, Legend, PriceStaircase, REASON_LABEL, REASON_ORDER, RankBar, StackedBars, bandColor, reasonColor, shortQuarter,
} from './charts'
import type { Series } from './charts'
import { ProjectionToggle, overlayOf } from './projectionOverlay'
import { UNIT_LABEL, fmtFp, fmtGbps, fmtMoney, fmtSegTotal, fmtTotal, plural, quarterOptions, swMetric } from './forecastUi'
import { BASIS_EXAMPLE, BASIS_HINT, BASIS_NAME, BasisLine, BasisStrip, basisColor } from './basis'
import type { Basis } from './basis'
import { CablesPanel } from './CablesPanel'
import { PyramidPanel } from './PyramidPanel'
import { MarketPanel } from './MarketPanel'
import { SegmentUsePanel } from './SegmentUsePanel'
import { FilterPanel, ViewPanel } from './AnalyticsChrome'
import type { ViewTab } from './AnalyticsChrome'
import { SliceBar } from './SliceBar'
import { useFetch } from './useFetch'
import { AsvLine, fmtUsd, useAsvKey, useAsvVisible } from './Asv'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters, Mode } from './demandView'
import type { UnitMode } from './forecastUi'
import { Hint } from './Hint'

// The map tab is lazy because it pulls in the whole map library, which most visits to this page never need.
const DemandMap = lazy(() => import('./DemandMap').then(m => ({ default: m.DemandMap })))

// The theme object type, for the panels below.
type T = ReturnType<typeof useTheme>
// The tabs. Which of these show depends on the viewer (see `tabs` in AnalyticsTab).
type View = 'demand' | 'pyramid' | 'segments' | 'terrestrial' | 'unmet' | 'cables' | 'map' | 'price' | 'market'
const VIEW_TABS: ViewTab<View>[] = [
  { id: 'demand', label: 'Demand', icon: 'demandbars' },
  { id: 'pyramid', label: 'Pyramid', icon: 'pyramid' },
  { id: 'segments', label: 'Segment use', icon: 'segmentuse' },
  { id: 'terrestrial', label: 'Terrestrial', icon: 'terrestrial' },
  { id: 'unmet', label: 'Unmet demand', icon: 'unmet' },
  { id: 'cables', label: 'Cables', icon: 'cables' },
  { id: 'map', label: 'Map', icon: 'map' },
  { id: 'price', label: 'Price', icon: 'price' },
  { id: 'market', label: 'Market', icon: 'market' },
]

// What the "Group demand by" choices are called. These match the server's group_by values. Note that
// 'segment' here is a CABLE segment, and 'customer_segment' is the customer's market segment (BR-28).
// 'pop' and 'pop_route' are the two PoP views (BR-72): where circuits end, and where they end or pass through.
const GROUP_LABEL: Record<DemandGrouping, string> = {
  system: 'Cable system', segment: 'Cable segment', city_pair: 'City pair', country_pair: 'Country pair', subregion_pair: 'Sub-region pair', site: 'Into a site / PoP', pop: 'Handoff Traffic',
  pop_route: 'Transiting plus Handoff traffic',
  reason: 'Reason', customer: 'Customer (CRM)', customer_segment: 'Customer segment (CRM)', vertical: 'Vertical (CRM)',
  owner: 'Seller (CRM)', architect: 'Solution architect', terrestrial_country: 'Terrestrial, by country',
}

/** The unit(s) to chart for a mode: one chart per metric. */
// 'separate' is the only mode with two charts, because lit capacity (Gbps) and fibre pairs can't be
// added together without a design capacity, so they stay apart. The other two modes convert everything
// into one unit and need only one chart.
function metricsFor(unit: UnitMode): { metric: DemandMetric; title: string; kind: 'gbps' | 'fp' }[] {
  if (unit === 'gbps') return [{ metric: 'eq_gbps', title: 'Demand as capacity', kind: 'gbps' }]
  if (unit === 'fp') return [{ metric: 'eq_fp', title: 'Demand as fibre pairs', kind: 'fp' }]
  return [{ metric: 'gbps', title: 'Lit capacity', kind: 'gbps' }, { metric: 'fp', title: 'Dark fibre and spectrum', kind: 'fp' }]
}

// How to print a number on a chart axis, depending on whether the chart is capacity or fibre pairs.
const fmtKind = (kind: 'gbps' | 'fp') => (kind === 'fp' ? (v: number) => (v === 0 ? '0' : `${Math.round(v * 100) / 100}`) : (v: number) => (v === 0 ? '0' : fmtGbps(v)))

// The page. It keeps only UI state that is local to Analytics: which tab is open, and which segment the
// Demand tab asked the Segment use tab to focus on. The demand view `f` is owned by the parent.
export function AnalyticsTab({ viewer, nodes, segments, systems, sites, currency, onOpenDeal, onShowDeals, f, setF, embedded = false }: {
  viewer: ForecastViewer
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
  sites: TargetSite[]
  currency: string
  onOpenDeal: (id: string) => void
  /** Open the Deals tab showing exactly the deals in this slice. */
  onShowDeals: (filters: DealFilters) => void
  /** The demand view. Owned by the workspace so the core map (RouteForecaster mode) shows the same thing. */
  f: Filters
  setF: React.Dispatch<React.SetStateAction<Filters>>
  /** In RouteForecaster mode the map is the main map, so the Map sub-tab is not needed. */
  embedded?: boolean
}) {
  const t = useTheme()
  const phone = useNarrow()
  const [view, setView] = useState<View>('demand')
  // "How is this segment consumed?" on the Demand tab jumps to the Segment use tab with that segment picked.
  const [segFocus, setSegFocus] = useState<string | null>(null)
  const openSegment = (key: string) => { setSegFocus(key); setView('segments') }
  // How much of the pipeline is counted. The Demand tab gets it back with its data and passes it up to
  // here, so the banner and the folded summary can show it above every tab.
  const [coverage, setCoverage] = useState<ForecastCoverage | null>(null)
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  // The Map tab is dropped when embedded (the shell has a full Map page). The Market tab is for
  // Forecasting and InfraDev NDA only, as it compares our demand with the market file.
  const tabs = VIEW_TABS.filter(x => !(embedded && x.id === 'map') && (x.id !== 'market' || seesAll))
  // Two ways to change the shared filters. Both use the functional form of setF so two quick changes
  // don't overwrite each other.
  const set = (patch: Partial<Filters>) => setF(prev => ({ ...prev, ...patch }))
  // Changing the deal slice also rewrites `sliceKey`, a JSON copy of the slice. The panels put that
  // one string in their fetch dependencies, so they refetch when the slice changes without each
  // having to compare a nested object.
  const setSlice = (patch: Partial<DealFilters>) => setF(prev => {
    const slice = { ...prev.slice, ...patch }
    return { ...prev, slice, sliceKey: JSON.stringify(slice) }
  })
  const toggleBand = (b: DemandBand) => set({ bands: f.bands.includes(b) ? f.bands.filter(x => x !== b) : [...f.bands, b] })

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <FilterPanel t={t} phone={phone} summary={filterSummary(f, coverage)} note={embedded ? 'These settings also drive the demand drawn on the map.' : undefined}>
          <CoverageBanner t={t} c={coverage} />
          <SliceBar t={t} slice={f.slice} onChange={setSlice} people={seesAll} onShow={() => onShowDeals(f.slice)} />
          <Toolbar t={t} f={f} set={set} toggleBand={toggleBand} showWhatIf={view === 'unmet'} />
        </FilterPanel>
        <ViewPanel t={t} tabs={tabs} value={view} onChange={setView}>
          <Suspense fallback={<div style={{ fontSize: 12, color: t.textFaint }}>Loading…</div>}>
            {view === 'demand' && <DemandPanel t={t} phone={phone} f={f} seesAll={seesAll} onCoverage={setCoverage} onOpenDeal={onOpenDeal} onSegmentUse={openSegment} />}
            {view === 'segments' && <SegmentUsePanel t={t} phone={phone} f={f} focus={segFocus} onFocus={setSegFocus} nodes={nodes} segments={segments} systems={systems} />}
            {view === 'terrestrial' && <DemandPanel t={t} phone={phone} f={f} seesAll={seesAll} onCoverage={setCoverage} onOpenDeal={onOpenDeal} onSegmentUse={openSegment} only="terrestrial_country" />}
            {view === 'pyramid' && <PyramidPanel t={t} phone={phone} f={f} />}
            {view === 'unmet' && <UnmetPanel t={t} phone={phone} f={f} set={set} sites={sites} systems={systems} />}
            {view === 'cables' && <CablesPanel f={f} />}
            {view === 'map' && <MapPanel t={t} f={f} nodes={nodes} segments={segments} />}
            {view === 'price' && <PricePanel t={t} f={f} currency={currency} seesAll={seesAll} />}
            {view === 'market' && seesAll && <MarketPanel t={t} phone={phone} f={f} />}
          </Suspense>
        </ViewPanel>
      </div>
    </div>
  )
}

// ── Banner and toolbar ───────────────────────────────────────────────────────

/** One line of what is counted, shown when the filter panel is folded away. */
// "Counted" means verified plus auto-high-confidence, the two levels that add to demand (BR-18).
function filterSummary(f: Filters, c: ForecastCoverage | null): string {
  const counted = c ? `${c.levels.verified.deals + c.levels.auto_high.deals} of ${c.deals} deals counted` : 'Filters'
  const slice = Object.values(f.slice).some(v => (Array.isArray(v) ? v.length > 0 : Boolean(v))) ? ' · slice applied' : ' · all deals'
  return `${counted} · ${f.bands.join(' + ')}${slice}`
}

// The gap warning at the top of the filters: how many deals actually count, how many don't yet, and
// roughly how much demand is being left out. BR-18 says this has to be visible on every demand view,
// so nobody mistakes a partly-enriched pipeline for the whole picture.
function CoverageBanner({ t, c }: { t: T; c: ForecastCoverage | null }) {
  if (!c || c.deals === 0) return null
  const notCounted = c.levels.unenriched.deals + c.levels.auto_low.deals
  return (
    <div role="status" style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'baseline', padding: '8px 12px', borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}`, fontSize: 12, color: t.text }}>
      <span><b>{c.levels.verified.deals + c.levels.auto_high.deals}</b> of {c.deals} deals counted</span>
      <span style={{ color: t.textMuted }}>{c.levels.verified.deals} verified · {c.levels.auto_high.deals} auto high confidence</span>
      {notCounted > 0 && <span style={{ color: t.orange }}>{notCounted} not counted yet ({c.levels.unenriched.deals} unenriched, {c.levels.auto_low.deals} low confidence)</span>}
      {c.excluded_low.solutions > 0 && <span style={{ color: t.textFaint }}>≈ {fmtGbps(c.excluded_low.gbps)}{c.excluded_low.fp > 0 ? ` + ${fmtFp(c.excluded_low.fp)}` : ''} left out</span>}
    </div>
  )
}

// The row of controls that decide what is counted: unit, cumulative or new, date range, service type,
// lease or IRU, and which probability bands (and won / watchlist) to include.
// `showWhatIf` is only true on the Unmet tab, where the "Clear what-if" button makes sense.
function Toolbar({ t, f, set, toggleBand, showWhatIf }: {
  t: T; f: Filters; set: (p: Partial<Filters>) => void; toggleBand: (b: DemandBand) => void; showWhatIf: boolean
}) {
  // The next 20 quarters, for the From and To dropdowns.
  const qs = quarterOptions(20)
  // One labelled dropdown. Written as a helper because the toolbar has six of them.
  const sel = (v: string, on: (v: string) => void, opts: [string, string][], label: string) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
      <select value={v} onChange={e => on(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
        {opts.map(([val, text]) => <option key={val} value={val}>{text}</option>)}
      </select>
    </label>
  )
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      {sel(f.unit, v => set({ unit: v as UnitMode }), Object.entries(UNIT_LABEL), 'Measure')}
      {sel(f.mode, v => set({ mode: v as Mode }), [['cumulative', 'Cumulative'], ['new', 'New each quarter']], 'Mode')}
      {sel(f.from, v => set({ from: v }), [['', 'This quarter'], ...qs.map(q => [q, `From ${q}`] as [string, string])], 'From quarter')}
      {sel(f.to, v => set({ to: v }), [['', 'Default horizon'], ...qs.map(q => [q, `To ${q}`] as [string, string])], 'To quarter')}
      {sel(f.serviceType, v => set({ serviceType: v as Filters['serviceType'] }), [['', 'Dark + Spectrum + Lit'], ['fibre', 'Dark'], ['spectrum', 'Spectrum'], ['lit', 'Lit']], 'Service')}
      {sel(f.commercial, v => set({ commercial: v as Filters['commercial'] }), [['', 'IRU + Lease'], ['iru', 'IRU'], ['lease', 'Lease']], 'Commercial')}
      <span style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 12, color: t.text }}>
        {(['firm', 'likely', 'speculative'] as DemandBand[]).map(b => (
          <label key={b} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={f.bands.includes(b)} onChange={() => toggleBand(b)} />
            <span aria-hidden style={{ width: 9, height: 9, borderRadius: 2, background: bandColor(t, b), display: 'inline-block' }} />{BAND_LABEL[b]}
          </label>
        ))}
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <input type="checkbox" checked={f.includeWon} onChange={e => set({ includeWon: e.target.checked })} /> Include won
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }} title="Weak, speculative and rumour-grade manual signals are kept out of the firm forecast. Tick to see them as upside.">
          <input type="checkbox" checked={f.includeWatchlist} onChange={e => set({ includeWatchlist: e.target.checked })} />
          <span aria-hidden style={{ width: 9, height: 9, borderRadius: 2, background: bandColor(t, 'watchlist'), display: 'inline-block' }} /> Include watchlist (upside)
        </label>
      </span>
      {showWhatIf && (f.assumeSites.length > 0 || f.assumeCables.length > 0) && (
        <button type="button" onClick={() => set({ assumeSites: [], assumeCables: [] })} style={iconBtn(t, t.orange)}>Clear what-if</button>
      )}
    </div>
  )
}

// A quiet line used for loading, empty and error states inside the panels.
function Message({ t, children, tone }: { t: T; children: React.ReactNode; tone?: string }) {
  return <div style={{ fontSize: 12.5, color: tone ?? t.textFaint, padding: '14px 4px' }}>{children}</div>
}

// ── Demand ───────────────────────────────────────────────────────────────────

// Should this band be drawn? Won and watchlist have their own switches. The rest follow the ticked
// firm / likely / speculative boxes.
function bandShown(b: DemandBand, includeWon: boolean, includeWatchlist: boolean, enabled: DemandBand[]): boolean {
  if (b === 'won') return includeWon
  if (b === 'watchlist') return includeWatchlist
  return enabled.includes(b)
}

// Turn one group's numbers into the stacked series for a chart, one colour per band.
// `src` is the group's data for the chosen mode (cumulative or new) and metric.
function bandSeries(t: T, g: DemandGroup, metric: DemandMetric, mode: Mode, includeWon: boolean, enabled: DemandBand[], includeWatchlist = false): Series[] {
  const src = g.series[mode][metric]
  return (['firm', 'likely', 'speculative', 'won', 'watchlist'] as DemandBand[])
    .filter(b => bandShown(b, includeWon, includeWatchlist, enabled))
    .map(b => ({ key: b, label: BAND_LABEL[b], color: bandColor(t, b), values: src[b] }))
}

// The Demand tab. Left: a ranked list of groups (cable systems, city pairs, customers ...). Right: the
// picked group's detail and, after you click a quarter, the top deals for it. The list asks the server
// for up to 200 groups, already ranked, so we don't sort anything here.
// `only` fixes the grouping (the Terrestrial tab is this same view grouped by country, ranked by SegmentWise because that is what terrestrial is for).
function DemandPanel({ t, phone, f, seesAll, onCoverage, onOpenDeal, onSegmentUse, only }: {
  t: T; phone: boolean; f: Filters; seesAll: boolean; onCoverage: (c: ForecastCoverage) => void; onOpenDeal: (id: string) => void; onSegmentUse: (key: string) => void
  only?: DemandGrouping
}) {
  const [groupBy, setGroupBy] = useState<DemandGrouping>(only ?? 'system')
  // ASV (Annual Sales Value) shows as a quiet second line, only to those who may see it. asvKey makes the figures load again when it is switched or a price file changes.
  const asvVisible = useAsvVisible()
  const asvKey = useAsvKey()
  // RouteWise (circuits, what we sell) or SegmentWise (every segment used, what we build). It changes
  // the ranking as well as the numbers shown. They are never added together (spec §30).
  const [basis, setBasis] = useState<Basis>(only ? 'segment' : 'route')
  // `picked` is the group key you clicked. `qIndex` is the clicked quarter column in the chart, which
  // opens the "top deals" box. Both reset when the grouping changes, as the old keys no longer apply.
  const [picked, setPicked] = useState<string | null>(null)
  const [qIndex, setQIndex] = useState<number | null>(null)
  const [projecting, setProjecting] = useState(true)   // the P10 · expected · P90 band is shown by default; the Projection switch turns it off
  // The dependency list names every filter that changes the answer. We list them one by one instead of
  // passing `f`, because `f` also holds things this tab ignores (like the what-if lists), and those
  // shouldn't trigger a refetch.
  const { data, error, loading } = useFetch<DemandView>(() => api.getDemand(query(f, { group_by: groupBy, limit: 200, basis })), [groupBy, basis, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey, asvKey])
  // Pass the coverage numbers up so the banner above all tabs stays in step.
  useEffect(() => { if (data) onCoverage(data.coverage) }, [data, onCoverage])

  const groups = data?.groups ?? []
  // Show the clicked group, or the top one until you click something.
  const current = groups.find(g => g.key === picked) ?? groups[0] ?? null
  // Which total to size the rank bars by. On the SegmentWise basis it's the sw_ version of the metric.
  const gKey = basis === 'segment' ? 'sw_eq_gbps' : 'eq_gbps'
  const fKey = basis === 'segment' ? 'sw_eq_fp' : 'eq_fp'
  // The tiny 1e-9 stops a divide by zero when every group is empty.
  const max = Math.max(...groups.map(g => g.total[gKey]), 1e-9)
  const maxFp = Math.max(...groups.map(g => g.total[fKey]), 1e-9)
  // The grouping choices. 'reason' belongs to the Unmet tab. Customer, seller and architect are people
  // data, so only Forecasting and InfraDev NDA get them (the server enforces it too, BR-09).
  const options = (Object.keys(GROUP_LABEL) as DemandGrouping[]).filter(g => g !== 'reason' && g !== 'terrestrial_country' && (seesAll || !['customer', 'owner', 'architect'].includes(g)))

  // A row's ASV for its small text, when this person may see it and there is some. It goes before the SegmentWise figure, because the row is
  // narrow and the end of the line is what gets cut off.
  const asvTail = (g: DemandGroup) => (asvVisible && g.total.asv > 0 ? ' · ≈ ' + fmtUsd(g.total.asv) + ' ASV' : '')
  // How long a group's bar is, from 0 to 1. In "separate" mode a group with no lit demand is sized by
  // its fibre pairs instead, so fibre-only groups don't show an empty bar.
  const rankShare = (g: DemandGroup) => (f.unit === 'fp' || (f.unit === 'separate' && g.total[gKey] === 0) ? g.total[fKey] / maxFp : g.total[gKey] / max)
  // The big number on a row is on the chosen basis, and the small text shows the other one.
  const primary = (g: DemandGroup) => (basis === 'segment' ? fmtSegTotal(g.total, f.unit) : fmtTotal(g.total, f.unit))
  const other = (g: DemandGroup) => (basis === 'segment' ? `RouteWise ${fmtTotal(g.total, f.unit)}` : `SegmentWise ${fmtSegTotal(g.total, f.unit)}`)

  return (
    <div style={{ display: 'flex', gap: 10, flexDirection: 'column' }}>
    {data && <BasisStrip t={t} view={data} unit={f.unit}
      routeExtra={<AsvLine t={t} asv={data.overall.asv} est={data.overall.asv_est} thin={data.overall.asv_thin} unpricedGbps={data.overall.unpriced_gbps} style={{ display: 'block', fontSize: 15 }} />} />}
    <div style={{ display: 'flex', gap: 14, flexDirection: phone ? 'column' : 'row', alignItems: 'flex-start' }}>
      <div style={{ width: phone ? '100%' : 330, flexShrink: 0, border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
        <div style={{ padding: 8, borderBottom: `1px solid ${t.border}`, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {only
            ? <span style={{ flex: '1 1 100%', fontSize: 12.5, fontWeight: 700, color: t.text }}>{GROUP_LABEL[only]}</span>
            : (
              <select aria-label="Group demand by" value={groupBy} onChange={e => { setGroupBy(e.target.value as DemandGrouping); setPicked(null); setQIndex(null) }} style={{ ...inputStyle(t), flex: '1 1 100%' }}>
                {options.map(g => <option key={g} value={g}>By {GROUP_LABEL[g].toLowerCase()}</option>)}
              </select>
            )}
          <select aria-label="Rank and size by" value={basis} onChange={e => setBasis(e.target.value as Basis)} title={BASIS_EXAMPLE} style={{ ...inputStyle(t), flex: '1 1 auto', color: basisColor(t, basis), fontWeight: 700 }}>
            <option value="route">Rank by RouteWise</option><option value="segment">Rank by SegmentWise</option>
          </select>
          <span style={{ fontSize: 11, color: t.textFaint, whiteSpace: 'nowrap' }}>{data ? `${data.group_count} · ${data.deals} deals` : ''}</span>
        </div>
        <div style={{ maxHeight: phone ? 260 : 620, overflowY: 'auto' }}>
          {loading && !data && <Message t={t}>Loading…</Message>}
          {error && <Message t={t} tone={t.red}>⚠ {error}</Message>}
          {data && groups.length === 0 && <Message t={t}>No counted demand in this window. Verify deals, load simulated demand in Settings, or widen the filters.</Message>}
          {groups.map(g => (
            <RankBar key={g.key} t={t} label={g.label} selected={g.key === current?.key} onClick={() => { setPicked(g.key); setQIndex(null) }}
              value={primary(g)} sub={`${g.deals} deal${g.deals === 1 ? '' : 's'}${asvTail(g)} · ${other(g)}`}
              share={rankShare(g)}
              color={basisColor(t, basis)}
              badge={groupBy === 'segment' && (g.excess_gbps ?? []).some(x => x > 0) ? 'FULL' : undefined} />
          ))}
        </div>
      </div>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14, width: '100%' }}>
        {current && data && <GroupDetail t={t} g={current} view={data} f={f} groupBy={groupBy} qIndex={qIndex} onQ={setQIndex} projecting={projecting} onProjecting={setProjecting} onSegmentUse={onSegmentUse} />}
        {current && data && qIndex != null && <DrilldownPanel t={t} f={f} groupBy={groupBy} basis={basis} g={current} quarter={data.quarters[qIndex]} onOpenDeal={onOpenDeal} onClose={() => setQIndex(null)} />}
      </div>
    </div>
    </div>
  )
}

// The part of the demand we could not turn into the chosen unit (it has no design capacity per fibre
// pair). The chart footnote marks it with a *. In 'separate' mode nothing is converted, so nothing is left over.
function unconvertedOf(g: DemandGroup, unit: UnitMode): number {
  if (unit === 'gbps') return g.total.unconv_fp
  return unit === 'fp' ? g.total.unconv_gbps : 0
}

// The small "design 20 Tbps per fibre pair" note, or a warning when a cable has none set. We only warn
// for segments and systems.
function designNoteOf(g: DemandGroup, groupBy: DemandGrouping): string {
  if (g.design_t) return ' · design ' + g.design_t + ' Tbps per fibre pair'
  return groupBy === 'segment' || groupBy === 'system' ? ' · no design capacity per FP set' : ''
}

/** A segment's Free capacity as a reference line in the chart's unit. */
// Free capacity is stored in Gbps. For a fibre-pair chart we divide by the design capacity per pair
// (in Tbps, hence x1000 to get Gbps). With no design capacity there is no honest line, so no line.
// The fibre-pair-only chart in 'separate' mode (metric 'fp') gets no line either.
function freeLine(g: DemandGroup, metric: DemandMetric, kind: 'gbps' | 'fp'): { label: string; value: number } | null {
  if (g.free_gbps == null || metric === 'fp') return null
  if (kind === 'gbps') return { label: 'Free ' + fmtGbps(g.free_gbps), value: g.free_gbps }
  if (!g.design_t) return null
  const fp = g.free_gbps / (g.design_t * 1000)
  return { label: 'Free ' + fmtFp(fp), value: fp }
}

/** What the two numbers mean for the thing being looked at — a segment row is one segment, a system row its segments. */
const BASIS_NOTE: Record<DemandGrouping, string> = {
  system: 'RouteWise = circuits that use this system (once each). SegmentWise = the capacity on this system’s own segments.',
  segment: 'On a single segment RouteWise and SegmentWise are the same figure; the rows of this list add up to SegmentWise, never to RouteWise.',
  city_pair: 'RouteWise = the circuit between these cities. SegmentWise = every segment those circuits use, summed.',
  country_pair: 'RouteWise = the circuit between these countries. SegmentWise = every segment those circuits use, summed.',
  subregion_pair: 'RouteWise = the circuit between these sub-regions (TeleGeography’s 13, so it can be compared with the market). SegmentWise = every segment those circuits use, summed.',
  site: 'RouteWise = circuits ending here. SegmentWise = every segment those circuits use, summed.',
  pop: 'Handoff traffic. RouteWise = circuits that terminate at this node (first or last node of the route; a circuit counts at each of its two ends). SegmentWise = every segment those circuits use, summed.',
  pop_route: 'Transiting plus handoff traffic. RouteWise = circuits that end at or pass through this node, on the primary or the protect path, each counted once here (branching units excluded). SegmentWise = every segment those circuits use, summed.',
  reason: 'RouteWise = the circuits. SegmentWise = every segment they use, summed.',
  customer: 'RouteWise = what this customer buys. SegmentWise = the network capacity their circuits consume.',
  customer_segment: 'RouteWise = what these customers buy. SegmentWise = the network capacity their circuits consume.',
  vertical: 'RouteWise = what this vertical buys. SegmentWise = the network capacity its circuits consume.',
  owner: 'RouteWise = what this seller sells. SegmentWise = the network capacity those circuits consume.',
  architect: 'RouteWise = the circuits designed. SegmentWise = the network capacity they consume.',
  terrestrial_country: 'The terrestrial legs in this country: real terrestrial segments, assumed local loops and assumed (fuzzy) backhaul. RouteWise = the circuits that use terrestrial here (once each). SegmentWise = the capacity on those legs. Wet segments are not in this view.',
}

// The last number in a list, or nothing when there is no list (the projection has not run).
const lastOf = (xs?: number[]) => (xs && xs.length ? xs[xs.length - 1] : undefined)

// The right-hand side of the Demand tab for one group: its totals, the explanation of what RouteWise
// and SegmentWise mean here, the "Demand passes Free capacity" warning, and the stacked charts.
function GroupDetail({ t, g, view, f, groupBy, qIndex, onQ, projecting, onProjecting, onSegmentUse }: {
  t: T; g: DemandGroup; view: DemandView; f: Filters; groupBy: DemandGrouping; qIndex: number | null; onQ: (i: number) => void
  projecting: boolean; onProjecting: (v: boolean) => void; onSegmentUse: (key: string) => void
}) {
  // In 'separate' mode we drop a chart that would be all zeros (RouteWise and SegmentWise).
  const charts = metricsFor(f.unit).filter(c => f.unit !== 'separate' || g.total[c.metric] > 1e-9 || g.total[swMetric(c.metric)] > 1e-9)
  // Ask the projection endpoint only for the metrics we are about to draw, route and segment versions.
  const asvVisible = useAsvVisible()
  const wanted = charts.flatMap(c => [c.metric, swMetric(c.metric)]).concat(asvVisible ? ['asv'] : []).join(',')
  // The Monte Carlo band (P10, expected, P90) drawn over the bars. When the switch is off the loader
  // is null, so nothing is fetched. It is a separate request from the main one, so the bars can draw
  // without waiting for the projection.
  const proj = useFetch<DemandProjection>(projecting ? () => api.getProjection(query(f, { group_by: groupBy, key: g.key, metrics: wanted })) : null,
    [projecting, wanted, g.key, groupBy, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const shown = projecting ? proj.data : null
  // excess_gbps is, per quarter, how far cumulative demand is over the segment's Free capacity (0 when
  // it fits). The first quarter above zero is when the segment becomes "full" (the augmentation signal).
  const full = g.excess_gbps ?? []
  const firstFull = full.findIndex(x => x > 0)
  const unconverted = unconvertedOf(g, f.unit)
  const designNote = designNoteOf(g, groupBy)
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 800, color: t.text }}>{g.label}</div>
        <div style={{ fontSize: 11.5, color: t.textMuted }}>
          {GROUP_LABEL[groupBy]} · {g.deals} deal{g.deals === 1 ? '' : 's'} · by {shortQuarter(view.quarters[view.quarters.length - 1])}
          {designNote}
        </div>
        <BasisLine t={t} totals={g.total} split={g.segment_split} unit={f.unit} style={{ display: 'block', fontSize: 12.5, color: t.text, marginTop: 3 }} />
        <div style={{ marginTop: 2 }}><Hint text={BASIS_NOTE[groupBy]} /></div>
        {groupBy === 'segment' && <button type="button" onClick={() => onSegmentUse(g.key)} style={{ marginTop: 6, background: 'none', border: 'none', padding: 0, color: t.blue, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>How is this segment consumed, and what is it used with? →</button>}
        <AsvLine t={t} asv={g.total.asv} est={g.total.asv_est} thin={g.total.asv_thin} unpricedGbps={g.total.unpriced_gbps}
          low={lastOf(shown?.series.asv?.cumulative.low)} high={lastOf(shown?.series.asv?.cumulative.high)} style={{ display: 'block', marginTop: 2 }} />
        <ProjectionToggle t={t} on={projecting} onChange={onProjecting} p={proj.data} loading={proj.loading} />
        {projecting && proj.error && <div style={{ fontSize: 11.5, color: t.red, marginTop: 2 }}>⚠ {proj.error}</div>}
        {firstFull >= 0 && (
          <div style={{ fontSize: 12, color: t.red, fontWeight: 700, marginTop: 4 }}>
            ⚠ Demand passes Free capacity ({fmtGbps(g.free_gbps ?? 0)}) from {view.quarters[firstFull]} — over by {fmtGbps(Math.max(...full))} at the peak.
          </div>
        )}
        {unconverted > 1e-9 && <div style={{ fontSize: 11.5, color: t.orange, marginTop: 4 }}>* {f.unit === 'gbps' ? fmtFp(unconverted) : fmtGbps(unconverted)} cannot be converted: no design capacity per fibre pair on these cables (Reference Data → Systems).</div>}
      </div>
      {charts.length === 0 && <Message t={t}>No demand of this kind.</Message>}
      {charts.flatMap(c => (['route', 'segment'] as Basis[]).filter(b => !(groupBy === 'segment' && b === 'route')).map(b => {
        const metric = b === 'segment' ? swMetric(c.metric) : c.metric
        const title = groupBy === 'segment' ? `Capacity on this segment (SegmentWise) · ${c.title}` : `${BASIS_NAME[b]} · ${c.title}`
        return (
          <StackedBars key={`${b}-${c.metric}`} title={title} unitLabel={f.mode === 'cumulative' ? 'cumulative' : 'new each quarter'} info={b === 'segment' ? BASIS_HINT.segment : BASIS_HINT.route} quarters={view.quarters}
            series={bandSeries(t, g, metric, f.mode, f.includeWon, f.bands, f.includeWatchlist)} format={fmtKind(c.kind)}
            line={f.mode === 'cumulative' && b === 'segment' ? freeLine(g, c.metric, c.kind) : null}
            projection={overlayOf(shown, metric, f.mode)} selected={qIndex} onSelect={onQ} />
        )
      }))}
    </div>
  )
}

// The box that opens when you click a quarter: the top 10 deals behind that bar. `others` is the rest,
// including deals this viewer is not allowed to see, so the rows still add up to the bar.
// Redacted (NDA) deals are shown as text only, with no link (the id would open a deal we can't show).
function DrilldownPanel({ t, f, groupBy, basis, g, quarter, onOpenDeal, onClose }: {
  t: T; f: Filters; groupBy: DemandGrouping; basis: Basis; g: DemandGroup; quarter: string; onOpenDeal: (id: string) => void; onClose: () => void
}) {
  // Rank by the same measure the chart used: fibre pairs when the unit is fibre pairs, else capacity.
  // The SegmentWise basis uses the sw_ version of that metric.
  const route: DemandMetric = f.unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  const metric = basis === 'segment' ? swMetric(route) : route
  const { data, error } = useFetch<Drilldown>(() => api.getDrilldown(query(f, { group_by: groupBy, key: g.key, quarter, mode: f.mode, metric, limit: 10 })), [g.key, quarter, f.mode, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, groupBy, f.unit, basis, f.sliceKey])
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <div style={{ flex: 1, fontSize: 13, fontWeight: 800, color: t.text }}>Top deals · {g.label} · {f.mode === 'cumulative' ? 'by' : 'in'} {quarter}</div>
        <button type="button" onClick={onClose} style={iconBtn(t)}>Close</button>
      </div>
      {error && <Message t={t} tone={t.red}>⚠ {error}</Message>}
      {!data && !error && <Message t={t}>Loading…</Message>}
      {data && (
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 11.5, color: t.textMuted, marginBottom: 4 }}>{data.deals} deal{data.deals === 1 ? '' : 's'} · <BasisLine t={t} totals={data.total} unit={f.unit} /></div>
          {data.contributors.map((c, i) => (
            <div key={(c.id ?? '') + i} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '6px 0', borderTop: `1px solid ${t.border}`, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, color: t.textFaint, width: 18 }}>{i + 1}</span>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: t.text }}>
                  {c.nda ? '🔒 ' : ''}{c.id && !c.redacted ? (
                    <button type="button" onClick={() => onOpenDeal(c.id!)} style={{ background: 'none', border: 'none', padding: 0, color: t.blue, cursor: 'pointer', font: 'inherit', fontWeight: 600, textAlign: 'left' }}>{c.name}</button>
                  ) : c.name}
                </div>
                <div style={{ fontSize: 11, color: t.textFaint }}>{[c.customer, c.code, c.owner, c.status !== 'open' ? c.status : null].filter(Boolean).join(' · ')}</div>
                <div style={{ fontSize: 11, color: t.textMuted }}>{c.lines.join(' · ')}</div>
              </div>
              <span style={{ display: 'flex', gap: 3 }}>{c.bands.map(b => <span key={b} title={BAND_LABEL[b]} style={{ fontSize: 11, fontWeight: 800, color: bandColor(t, b), border: `1px solid ${bandColor(t, b)}88`, borderRadius: 3, padding: '0 4px' }}>{BAND_LABEL[b]}</span>)}</span>
              <BasisLine t={t} totals={c.values} unit={f.unit} style={{ fontSize: 12, color: t.text, fontVariantNumeric: 'tabular-nums' }} />
            </div>
          ))}
          {data.others.count > 0 && (
            <div style={{ display: 'flex', gap: 10, padding: '6px 0', borderTop: `1px solid ${t.border}`, fontSize: 12, color: t.textMuted }}>
              <span style={{ flex: 1 }}>{data.others.count} other deal{data.others.count === 1 ? '' : 's'} (not in the top 10, or not yours to see)</span>
              <BasisLine t={t} totals={data.others.values} unit={f.unit} style={{ color: t.text }} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Unmet demand ─────────────────────────────────────────────────────────────

// Build the stacked chart for the Unmet tab: one colour per reason, summed over the bands in use.
// `at` adds up the chosen bands for one reason in one quarter.
function reasonSeriesOf(t: T, data: UnmetView, mode: Mode, metric: DemandMetric, includeWon: boolean, includeWatchlist = false): Series[] {
  const bands = data.bands.filter(b => (b !== 'won' || includeWon) && (b !== 'watchlist' || includeWatchlist))
  const at = (r: string, i: number) => bands.reduce((sum, b) => sum + (data.by_reason[r].series[mode][metric][b]?.[i] ?? 0), 0)
  return REASON_ORDER.filter(r => data.by_reason[r]).map(r => ({
    key: r, label: REASON_LABEL[r], color: reasonColor(t, r), values: data.quarters.map((_, i) => at(r, i)),
  }))
}

// The small line under a Target Site: deal count and how far the nearest PoP of ours is.
function siteSub(s: { deals: number; nearest_on_net?: { distance_km: number; node_id: string } | null }): string {
  const near = s.nearest_on_net ? ' · ' + s.nearest_on_net.distance_km + ' km from ' + s.nearest_on_net.node_id : ''
  return plural(s.deals, 'deal') + near
}

// The Unmet demand tab: demand we can't serve, and why. The reasons are serviceable, no route yet, no
// presence (the end is a Target Site, a place with no PoP of ours), and not on our system (it needs a
// Prospective Cable). Ticking a Target Site or cable runs a what-if: the server re-computes as if we were
// there, and sends back `baseline_by_reason` so we can show "was X".
function UnmetPanel({ t, phone, f, set, sites, systems }: {
  t: T; phone: boolean; f: Filters; set: (p: Partial<Filters>) => void; sites: TargetSite[]; systems: CableSystem[]
}) {
  // Target Sites are cut to the top 5 until you ask for all of them.
  const [showAll, setShowAll] = useState(false)
  // `true` as the last argument to query() makes it include the what-if lists (assume_sites / cables).
  const { data, error, loading } = useFetch<UnmetView>(() => api.getUnmet(query(f, {}, true)),
    [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.assumeSites.join(), f.assumeCables.join(), f.sliceKey])
  const metric: DemandMetric = f.unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  const kind: 'gbps' | 'fp' = f.unit === 'fp' ? 'fp' : 'gbps'
  const fmtAmt = (v: Partial<Record<DemandMetric, number>>) => fmtTotal(v, f.unit === 'separate' ? 'separate' : f.unit)
  const siteName = Object.fromEntries(sites.map(s => [s.id, s.name]))
  const sysName = Object.fromEntries(systems.map(s => [s.id, s.name]))

  // useMemo so the chart gets the same array while nothing changed, and doesn't redraw for no reason.
  const reasonSeries = useMemo(() => (data ? reasonSeriesOf(t, data, f.mode, metric, f.includeWon, f.includeWatchlist) : []), [data, t, f.mode, metric, f.includeWon, f.includeWatchlist])

  if (error) return <Message t={t} tone={t.red}>⚠ {error}</Message>
  if (!data) return <Message t={t}>{loading ? 'Loading…' : 'No data.'}</Message>
  const totalOf = (r: string) => data.by_reason[r]?.total
  const sum = (m: DemandMetric) => Object.values(data.by_reason).reduce((s, x) => s + x.total[m], 0)
  // Unmet share = everything except 'serviceable', as a fraction of everything.
  const unmetShare = sum(metric) > 0 ? (sum(metric) - (totalOf('serviceable')?.[metric] ?? 0)) / sum(metric) : 0
  const topSites = showAll ? data.target_sites : data.target_sites.slice(0, 5)
  const maxSite = Math.max(...data.target_sites.map(s => s.values[metric]), 1e-9)
  const maxCable = Math.max(...data.target_cables.map(s => s.values[metric]), 1e-9)
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
  const whatIf = f.assumeSites.length > 0 || f.assumeCables.length > 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {whatIf && (
        <div role="status" style={{ padding: '8px 12px', borderRadius: 8, border: `1px solid ${t.orange}77`, background: t.orange + '14', fontSize: 12, color: t.text }}>
          What-if: assuming {[...f.assumeSites.map(s => siteName[s] ?? s), ...f.assumeCables.map(c => sysName[c] ?? c)].join(', ')} — {' '}
          {data.baseline_by_reason ? `unmet was ${fmtAmt(Object.fromEntries((['gbps', 'fp', 'eq_gbps', 'eq_fp', 'unconv_gbps', 'unconv_fp'] as DemandMetric[]).map(m => [m, Object.entries(data.baseline_by_reason!).filter(([k]) => k !== 'serviceable').reduce((s, [, v]) => s + v.total[m], 0)])))}` : ''}.
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
        {REASON_ORDER.map(r => {
          const base = data.baseline_by_reason?.[r]?.total
          return (
            <div key={r} style={{ padding: 10, borderRadius: 8, border: `1px solid ${reasonColor(t, r)}99`, background: t.bgCard }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{REASON_LABEL[r]}</div>
              <div style={{ fontSize: 18, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{totalOf(r) ? fmtAmt(totalOf(r)!) : '—'}</div>
              <div style={{ fontSize: 11, color: t.textFaint }}>RouteWise{totalOf(r) ? ` · SegmentWise ${fmtSegTotal(totalOf(r)!, f.unit)}` : ''}</div>
              {base && <div style={{ fontSize: 11, color: t.textFaint }}>was {fmtAmt(base)}</div>}
              <div style={{ fontSize: 11, color: t.textFaint }}>{data.by_reason[r]?.deals ?? 0} deal{(data.by_reason[r]?.deals ?? 0) === 1 ? '' : 's'}</div>
            </div>
          )
        })}
      </div>
      <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12 }}>
        <StackedBars title={`RouteWise demand by whether we can serve it · ${Math.round(unmetShare * 100)}% is unmet`} unitLabel={(f.mode === 'cumulative' ? 'cumulative' : 'new each quarter') + (f.unit === 'fp' ? ', as fibre pairs' : ', as capacity')}
          quarters={data.quarters} series={reasonSeries} format={fmtKind(kind)} />
      </div>
      <div style={{ display: 'flex', gap: 14, flexDirection: phone ? 'column' : 'row', alignItems: 'flex-start' }}>
        <Ranking t={t} title="Top Target Sites" hint="Places we are not present. Tick to ask: what if we popped out here?" empty="No demand is waiting on a Target Site.">
          {topSites.map(s => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 6, borderBottom: `1px solid ${t.border}` }}>
              <input type="checkbox" aria-label={`Assume we are present at ${s.label}`} checked={f.assumeSites.includes(s.id)} onChange={() => set({ assumeSites: toggle(f.assumeSites, s.id) })} style={{ marginLeft: 8 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <RankBar t={t} label={s.label} value={fmtAmt(s.values)} share={s.values[metric] / maxSite} color={reasonColor(t, 'no_presence')}
                  sub={`${siteSub(s)} · SegmentWise ${fmtSegTotal(s.values, f.unit)}`} />
              </div>
            </div>
          ))}
          {data.target_sites.length > 5 && (
            <button type="button" onClick={() => setShowAll(!showAll)} style={{ background: 'none', border: 'none', color: t.blue, fontSize: 12, padding: '6px 10px', cursor: 'pointer' }}>
              {showAll ? 'Show top 5' : `Show all ${data.target_sites.length}`}
            </button>
          )}
        </Ranking>
        <Ranking t={t} title="Prospective Cables wanted" hint="Cables we hold no rights on. Tick to ask: what if we leased it?" empty="No demand is waiting on a Prospective Cable.">
          {data.target_cables.map(c => (
            <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, borderBottom: `1px solid ${t.border}` }}>
              <input type="checkbox" aria-label={`Assume we lease ${c.label}`} checked={f.assumeCables.includes(c.id)} onChange={() => set({ assumeCables: toggle(f.assumeCables, c.id) })} style={{ marginLeft: 8 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <RankBar t={t} label={c.label} value={fmtAmt(c.values)} share={c.values[metric] / maxCable} color={reasonColor(t, 'not_on_system')}
                  sub={`${c.deals} deal${c.deals === 1 ? '' : 's'} · RouteWise; ${fmtSegTotal(c.values, f.unit)} SegmentWise on this cable`} />
              </div>
            </div>
          ))}
        </Ranking>
      </div>
      <Ranking t={t} title="Owned but full" hint="SegmentWise: segments where cumulative demand passes Free capacity — the augmentation list (what we build)." empty="No segment is over its Free capacity in this window.">
        {data.full_segments.slice(0, 15).map(s => (
          <div key={s.segment_id} style={{ display: 'flex', gap: 10, padding: '7px 10px', borderBottom: `1px solid ${t.border}`, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 180, fontSize: 12.5, fontWeight: 600, color: t.text }}>{s.label}</span>
            <span style={{ fontSize: 11.5, color: t.textMuted }}>Free {fmtGbps(s.free_gbps ?? 0)}</span>
            <span style={{ fontSize: 11.5, color: t.red, fontWeight: 700 }}>full from {s.first_full}</span>
            <b style={{ fontSize: 12.5, color: t.text }}>+{fmtGbps(s.max_excess_gbps)} needed</b>
          </div>
        ))}
      </Ranking>
    </div>
  )
}

// A titled box for a ranked list, with an empty message. `children` may be an array that is all
// false or empty, so `has` checks that something real is in there.
function Ranking({ t, title, hint, empty, children }: { t: T; title: string; hint: string; empty: string; children: React.ReactNode }) {
  const has = Array.isArray(children) ? children.some(Boolean) && (children as unknown[]).flat().length > 0 : !!children
  return (
    <section style={{ flex: 1, minWidth: 0, width: '100%', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
      <div style={{ padding: '8px 12px', borderBottom: `1px solid ${t.border}` }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 800, color: t.text }}>{title}<Hint text={hint} /></div>
      </div>
      {has ? children : <Message t={t}>{empty}</Message>}
    </section>
  )
}

// ── Map ──────────────────────────────────────────────────────────────────────

// The Map tab: segment thickness is demand, colour is headroom against Free capacity. It asks for two
// views at once, by segment (up to 2000, so effectively all) and by site, and hands both to DemandMap.
// Promise.all sends the two requests together and waits for both. useCallback keeps the loader the
// same function until `f` changes.
function MapPanel({ t, f, nodes, segments }: { t: T; f: Filters; nodes: CableNode[]; segments: CableSegment[] }) {
  const base = useCallback(() => Promise.all([
    api.getDemand(query(f, { group_by: 'segment', limit: 2000 })),
    api.getDemand(query(f, { group_by: 'site', limit: 500 })),
  ]), [f])
  const { data, error } = useFetch(base, [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  if (error) return <Message t={t} tone={t.red}>⚠ {error}</Message>
  if (!data) return <Message t={t}>Loading…</Message>
  if (data[0].groups.length === 0) return <Message t={t}>No routed demand to draw yet.</Message>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <DemandMap view={data[0]} sites={data[1]} nodes={nodes} segments={segments} unit={f.unit === 'fp' ? 'fp' : 'gbps'} />
    </div>
  )
}

// ── Price ────────────────────────────────────────────────────────────────────

// The Price tab: for one route, who would pay what, against the Free capacity there. Each deal with a
// target (or win) price is one block of the staircase, ordered highest price first. Where the Free line
// cuts the stairs is the price that clears our capacity. Quantities are RouteWise (the circuit we sell).
// The units here ('lit', 'fibre') are the price units, which differ from the demand unit choice above.
function PricePanel({ t, f, currency, seesAll }: { t: T; f: Filters; currency: string; seesAll: boolean }) {
  const [groupBy, setGroupBy] = useState<DemandGrouping>('city_pair')
  // `key` is the route you picked. Empty means "the richest one", worked out below.
  const [key, setKey] = useState('')
  const [unit, setUnit] = useState<'gbps' | 'fp' | 'lit' | 'fibre'>('gbps')
  // monthly = lease prices, one_off = IRU prices. Deals are only compared on the same price basis.
  const [basis, setBasis] = useState<'monthly' | 'one_off'>('monthly')
  const [quarter, setQuarter] = useState('')
  // First fetch: the list of routes to choose from. Second fetch (curve): the price curve for the chosen one.
  const routes = useFetch<DemandView>(() => api.getDemand(query(f, { group_by: groupBy, limit: 200 })), [groupBy, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const options = routes.data?.groups ?? []
  // Keep your pick if it is still in the list (the filters may have removed it), else fall back.
  const chosen = key && options.some(g => g.key === key) ? key : richestRoute(options, unit)
  const curve = useFetch<PriceCurve>(chosen ? () => api.getPriceCurve(query(f, { group_by: groupBy, key: chosen, unit, basis, quarter })) : null,
    [chosen, groupBy, unit, basis, quarter, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const unitIsFp = unit === 'fp' || unit === 'fibre'
  const fmtQty = (v: number) => (unitIsFp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v))
  // The price is per Gbps for capacity units and per fibre pair for fibre units.
  const per = unit === 'lit' || unit === 'gbps' ? 'per Gbps' : 'per fibre pair'
  const fmtP = (v: number) => fmtMoney(v, currency)
  // Colour each block by its confidence band, same colours as everywhere else.
  const points = (curve.data?.points ?? []).map(p => ({
    price: p.price, quantity: p.quantity, cumulative: p.cumulative, color: bandColor(t, p.band),
    label: p.label, detail: p.lines, bandLabel: BAND_LABEL[p.band],
  }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select aria-label="Route type" value={groupBy} onChange={e => { setGroupBy(e.target.value as DemandGrouping); setKey('') }} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          {(['city_pair', 'country_pair', 'subregion_pair', 'segment', 'system', 'pop', 'pop_route', ...(seesAll ? ['site' as const] : [])] as DemandGrouping[]).map(g => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}
        </select>
        <select aria-label="Route" value={chosen} onChange={e => setKey(e.target.value)} style={{ ...inputStyle(t), flex: '1 1 240px' }}>
          {options.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
        </select>
        <select aria-label="Price per" value={unit} onChange={e => setUnit(e.target.value as typeof unit)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          <option value="gbps">All, per Gbps</option><option value="fp">All, per fibre pair</option><option value="lit">Lit only, per Gbps</option><option value="fibre">Fibre / spectrum only, per FP</option>
        </select>
        <select aria-label="Price basis" value={basis} onChange={e => setBasis(e.target.value as typeof basis)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          <option value="monthly">Monthly prices (lease)</option><option value="one_off">One-off prices (IRU)</option>
        </select>
        <select aria-label="Up to quarter" value={quarter} onChange={e => setQuarter(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          <option value="">All quarters</option>{quarterOptions(16).map(q => <option key={q} value={q}>Up to {q}</option>)}
        </select>
        <Hint text="How much demand is willing to pay what on one route, against the Free capacity we have there. Prices and quantities are RouteWise — the circuit we sell — set against the Free capacity of the segment or route it rides. Each block is a deal: as wide as its weighted quantity, as tall as the target (or win) price the customer gave. Highest price first — where our Free capacity line cuts the stairs is the price that clears it." />
      </div>
      {curve.error && <Message t={t} tone={t.red}>⚠ {curve.error}</Message>}
      {!chosen && <Message t={t}>No demand on any route yet.</Message>}
      {curve.data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>{curve.data.label} <span style={{ fontWeight: 500, color: t.textFaint, fontSize: 12 }}>· price {per}, {basis === 'monthly' ? 'per month' : 'one-off'}, {currency}</span></div>
          {points.length === 0
            ? <Message t={t}>No deal on this route has a {basis === 'monthly' ? 'monthly' : 'one-off'} price in this unit. Add a customer target price on the solutions.</Message>
            : <PriceStaircase points={points} supply={curve.data.supply} formatQty={fmtQty} formatPrice={fmtP} />}
          <Legend t={t} items={(['firm', 'likely', 'speculative', 'won', 'watchlist'] as DemandBand[]).filter(b => points.some(p => p.bandLabel === BAND_LABEL[b])).map(b => ({ key: b, label: BAND_LABEL[b], color: bandColor(t, b) }))} />
          <PriceNotes t={t} unpriced={curve.data.unpriced.count} ndaHidden={curve.data.nda_hidden} />
          {points.length > 0 && <PriceTable t={t} points={points} per={per} fmtP={fmtP} fmtQty={fmtQty} />}
        </div>
      )}
    </div>
  )
}

/** The route with the most demand in the price unit — a sensible first pick. */
// An empty list gives ''.
function richestRoute(groups: DemandGroup[], unit: 'gbps' | 'fp' | 'lit' | 'fibre'): string {
  const fibre = unit === 'fp' || unit === 'fibre'
  let best = groups[0]
  for (const g of groups) {
    if ((fibre ? g.total.fp : g.total.gbps) > (fibre ? best.total.fp : best.total.gbps)) best = g
  }
  return best?.key ?? ''
}

// Two honest footnotes: deals on this route with no price (left off the staircase), and NDA deals
// whose price is deal detail and so hidden from this viewer.
function PriceNotes({ t, unpriced, ndaHidden }: { t: T; unpriced: number; ndaHidden: number }) {
  if (unpriced === 0 && ndaHidden === 0) return null
  return (
    <div style={{ fontSize: 11.5, color: t.textFaint }}>
      {unpriced > 0 && <>{plural(unpriced, 'deal')} on this route {unpriced === 1 ? 'has' : 'have'} no price in this unit. </>}
      {ndaHidden > 0 && <>{plural(ndaHidden, 'NDA deal')} not shown (price is deal detail).</>}
    </div>
  )
}

interface TablePoint { price: number; quantity: number; cumulative: number; label: string; detail: string; bandLabel: string }

// The same points as the staircase, as a table, for reading exact figures.
function PriceTable({ t, points, per, fmtP, fmtQty }: {
  t: T; points: TablePoint[]; per: string; fmtP: (v: number) => string; fmtQty: (v: number) => string
}) {
  const cell: React.CSSProperties = { padding: '3px 8px', borderBottom: '1px solid ' + t.border }
  const heads = ['Deal', 'Confidence', 'Price ' + per, 'Quantity', 'Cumulative']
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 11.5, color: t.text, minWidth: 420, width: '100%' }}>
        <thead><tr>{heads.map((h, i) => <th key={h} style={{ ...cell, textAlign: i > 1 ? 'right' : 'left', color: t.textFaint }}>{h}</th>)}</tr></thead>
        <tbody>{points.map((p, i) => (
          <tr key={i}>
            <td style={cell}>{p.label}<div style={{ color: t.textFaint }}>{p.detail}</div></td>
            <td style={cell}>{p.bandLabel}</td>
            <td style={{ ...cell, textAlign: 'right' }}>{fmtP(p.price)}</td>
            <td style={{ ...cell, textAlign: 'right' }}>{fmtQty(p.quantity)}</td>
            <td style={{ ...cell, textAlign: 'right' }}>{fmtQty(p.cumulative)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}
