/**
 * DemandMapControls — the little control card that sits on the core map in
 * RouteForecaster mode: which quarter, which unit, which bands, what the colours mean,
 * and — when you click a cable on the map — the deals behind it.
 *
 * It is rendered into the map area through a portal (the workspace in the left panel
 * owns the state; the card just has to appear over the map).
 */
// Where it sits: DemandShell holds the state and MapPage passes it down. This file is only the card.
// It calls the server once, in Picked, for the deals behind a clicked cable. The one idea to hold:
// the card has no say over the data, it only shows the filters and calls the setters.
import { createPortal } from 'react-dom'
import { api } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, DealFilters, DemandBand, Drilldown } from '../../types'
import { useTheme } from '../../theme'
import { BAND_LABEL, bandColor, shortQuarter } from './charts'
import { demandQuery } from './demandView'
import type { DemandViewFilters } from './demandView'
import type { MapLayerState } from './useDemandMapLayer'
import { DEAL_COLOR } from './useDemandMapLayer'
import { cableLabels, fmtGbps, plural, titleCase } from './forecastUi'
import { useFetch } from './useFetch'
import { Hint } from './Hint'
import { SegmentPicker } from './SegmentPicker'
import { useState } from 'react'
import { GRAIN_LABEL, GRAIN_NOTE, MODE_NOTE, MODE_TITLE, legendOf } from './mapModes'
import type { MapGrain, MapMode, MarketOverlay, NvMapOptions, SegView, ServiceAs } from './mapModes'

// The three states of the market overlay, as the buttons show them. Only used on the sub-region map.
const OVERLAY_LABEL: Record<MarketOverlay, string> = { off: 'Off', used: 'Used', growth: 'Growth' }

// Legend swatch widths. The demand ramp is a long gradient so you can read the colours along it,
// round dots are small, everything else is a short bar.
/** A gradient swatch (the demand ramp) is wider, so the colours can be read along it. */
const swatchWidth = (color: string, round: boolean): number => {
  if (round) return 9
  return color.startsWith('linear-gradient') ? 48 : 14
}

// The explanation of what the card is drawing right now. It sits behind a hint beside the title. The mode's
// note is shown for Serviceability and for a segment grain, the grain's own note for the pair grains of Demand.
function mapNote(mode: MapMode, grain: MapGrain): string {
  if (mode === 'serviceability' || grain === 'segment') return MODE_NOTE[mode]
  return mode === 'demand' ? GRAIN_NOTE[grain] : ''
}

/** What a picked cable can be carried across to: where, and the cable it belongs to. */
// Carry-over means taking a cable picked on the map to another page as a filter. 'deals' opens
// the Deals page, 'slice' narrows the Dashboard and Analytics (and this map) to it.
export interface CarryInfo { label: string; systemId: string | null; systemLabel: string | null }
export type CarryKind = 'deals' | 'slice'

// Everything on this card is driven from outside. The workspace in the left panel holds the
// demand filters (dv), the mode, the grain and so on, and passes them in with their setters.
// Three modes: Demand (how much is wanted), Serviceability (can the network carry it) and
// Segment use (what makes up the demand on one segment). The card is drawn into the map's
// own element with a portal, because it has to sit on top of the map while its state lives
// somewhere else in the tree.
export function DemandMapControls({ host, dv, setDv, state, setQi, picked, mode, setMode, serviceAs, setServiceAs, grain, setGrain, marketAvailable, marketOverlay, setMarketOverlay, segView, setSegView, nvAvailable, nvOptions, setNvOptions, nodes, segments, systems, onPickSegment, onClearPick, onOpenDeal, dealName, describe, onCarry }: {
  host: HTMLElement | null
  dv: DemandViewFilters
  setDv: React.Dispatch<React.SetStateAction<DemandViewFilters>>
  state: MapLayerState
  setQi: (n: number) => void
  picked: string | null
  mode: MapMode
  setMode: (m: MapMode) => void
  serviceAs: ServiceAs
  setServiceAs: (a: ServiceAs) => void
  grain: MapGrain
  setGrain: (g: MapGrain) => void
  /** TeleGeography data is loaded and this viewer may see it (Forecasting / InfraDev NDA). */
  marketAvailable: boolean
  marketOverlay: MarketOverlay
  setMarketOverlay: (m: MarketOverlay) => void
  segView: SegView
  setSegView: (v: SegView) => void
  /** Network value mode (Forecasting / InfraDev NDA only): shown as a fourth mode, with its options. */
  nvAvailable: boolean
  nvOptions: NvMapOptions
  setNvOptions: (o: NvMapOptions) => void
  /** The network, for the segment search of Segment use mode. */
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
  onPickSegment: (id: string) => void
  onClearPick: () => void
  onOpenDeal: (id: string) => void
  dealName: string | null
  /** The picked cable's name and cable system (for the carry-over actions). */
  describe: (segmentKey: string) => CarryInfo
  /** Carry the picked cable across as a filter: open the deals, or slice the dashboard and analytics. */
  onCarry: (kind: CarryKind, filter: Partial<DealFilters>) => void
}) {
  const t = useTheme()
  // The map element may not be there yet on the first render. Nothing to draw into, so draw nothing.
  if (!host) return null
  // fp means fibre pairs. The other unit is capacity in Gbps. Same demand, counted two ways.
  const fp = dv.unit === 'fp'
  // Click a band to add it to the list, click it again to take it out.
  const toggleBand = (b: DemandBand) => setDv(prev => ({ ...prev, bands: prev.bands.includes(b) ? prev.bands.filter(x => x !== b) : [...prev.bands, b] }))
  // One look for every small toggle on the card. Blue means it is on.
  const chip = (on: boolean): React.CSSProperties => ({
    padding: '2px 9px', borderRadius: 12, fontSize: 11, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
    border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted,
  })
  // q is the quarter the slider is on. The map shows demand added up to the end of that quarter.
  const q = state.quarters[state.qi]
  // Only so the count in the title reads right: segments are cables, the other grains are pairs.
  const lineWord = state.grain === 'segment' ? 'cables' : 'pairs'
  const note = mapNote(mode, grain)
  // One legend entry: a small coloured mark and its label.
  const swatch = (color: string, label: string, round = false) => (
    <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: t.textMuted }}>
      <span aria-hidden style={{ width: swatchWidth(color, round), height: round ? 9 : 5, borderRadius: round ? 5 : 2, background: color, display: 'inline-block' }} />{label}
    </span>
  )
  // The card, top to bottom (we can't put comments inside the JSX itself):
  // 1. Title and a count of what is drawn.
  // 2. Mode switch. Only one mode is on at a time, and each mode shows its own extra controls.
  // 3. Demand mode: "Lines show" (the grain). A segment is a real cable. The pair grains draw one
  //    straight line per pair of cities, countries or sub-regions. That is a total, not a route.
  // 4. Sub-region grain only: the market overlay. It needs the licensed market data. If it isn't
  //    loaded, or this viewer isn't allowed to see it, we say how to load it and show no dead buttons.
  // 5. Serviceability mode: headroom, or the percentage of Free that is used.
  // 6. Segment use mode: pick a segment here or by clicking it. "Consumed by" = the end-to-end pairs
  //    whose circuits run over it. "Used with" = the other segments those circuits also run over.
  // 7. Quarter slider. It is cumulative, so moving right adds demand, it never swaps it.
  // 8. Unit, bands and watchlist. These write into the shared demand filters (dv), so the Dashboard
  //    and Analytics see the same choice.
  // 9. The legend. It depends on the mode (see mapModes.ts). The green dot is demand we can't
  //    serve (a Target Site we aren't at yet), and the pink line is the deal the user has open (DEAL_COLOR).
  // 10. When a cable is clicked, the deals behind it (the Picked card below).
  return createPortal(
    <div style={{
      position: 'absolute', right: 12, top: 64, zIndex: 700, pointerEvents: 'auto', width: 'min(380px, calc(100% - 24px))', display: 'flex', flexDirection: 'column', gap: 8,
      padding: '10px 12px', borderRadius: 10, background: t.bgPanel + 'f2', border: `1px solid ${t.border}`, boxShadow: '0 4px 18px rgba(0,0,0,0.35)', color: t.text,
    }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
        <b style={{ fontSize: 13 }}>{MODE_TITLE[mode]}</b>
        {note && <Hint text={note} style={{ alignSelf: 'center' }} />}
        <span style={{ fontSize: 11, color: t.textFaint }}>{state.loading ? 'updating…' : `${state.segmentCount} ${lineWord} · ${state.siteCount} sites`}</span>
      </div>
      <div role="group" aria-label="What the map shows" style={{ display: 'flex', border: `1px solid ${t.border}`, borderRadius: 16, overflow: 'hidden', alignSelf: 'flex-start' }}>
        {([['demand', 'Demand'], ['serviceability', 'Serviceability'], ['segmentuse', 'Segment use'], ...(nvAvailable ? [['networkvalue', 'Network value']] : [])] as [MapMode, string][]).map(([m, label]) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
            style={{ padding: '4px 11px', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: 'none', background: mode === m ? t.blue + '30' : 'transparent', color: mode === m ? t.blue : t.textMuted }}>{label}</button>
        ))}
      </div>
      {mode === 'demand' && (
        <div role="group" aria-label="Group demand by" style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap', fontSize: 11, color: t.textMuted }}>
          Lines show
          {(['segment', 'city_pair', 'country_pair', 'subregion_pair'] as MapGrain[]).map(g => (
            <button key={g} type="button" aria-pressed={grain === g} onClick={() => setGrain(g)} style={chip(grain === g)}>{GRAIN_LABEL[g]}</button>
          ))}
        </div>
      )}
      {mode === 'demand' && grain === 'subregion_pair' && (
        <div role="group" aria-label="Market overlay" style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap', fontSize: 11, color: t.textMuted }}>
          TeleGeography market
          {marketAvailable
            ? (['off', 'used', 'growth'] as MarketOverlay[]).map(m => (
              <button key={m} type="button" aria-pressed={marketOverlay === m} onClick={() => setMarketOverlay(m)} style={chip(marketOverlay === m)}>{OVERLAY_LABEL[m]}</button>
            ))
            : <span style={{ color: t.textFaint }}>— load the data on Analytics → Market to overlay it</span>}
        </div>
      )}
      {mode === 'networkvalue' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11, color: t.textMuted }}>
          <div role="group" aria-label="Allocation" style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
            Allocation
            <button type="button" aria-pressed={nvOptions.which === 'demand'} onClick={() => setNvOptions({ ...nvOptions, which: 'demand' })} style={chip(nvOptions.which === 'demand')}>Demand profile</button>
            <button type="button" aria-pressed={nvOptions.which === 'perfect'} onClick={() => setNvOptions({ ...nvOptions, which: 'perfect' })} style={chip(nvOptions.which === 'perfect')}>Perfectly optimal</button>
          </div>
          <div role="group" aria-label="Segments show" style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
            Segments show
            {([['fill', 'Fill'], ['stranded', 'Stranded'], ['value', 'Shadow value']] as [NvMapOptions['show'], string][]).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={nvOptions.show === k} onClick={() => setNvOptions({ ...nvOptions, show: k })} style={chip(nvOptions.show === k)}>{label}</button>
            ))}
          </div>
          <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}><input type="checkbox" checked={nvOptions.arcs} onChange={e => setNvOptions({ ...nvOptions, arcs: e.target.checked })} /> Gap arcs between country pairs</label>
        </div>
      )}
      {mode === 'serviceability' && (
        <div role="group" aria-label="Show serviceability as" style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 11, color: t.textMuted }}>
          Show as
          <button type="button" aria-pressed={serviceAs === 'abs'} onClick={() => setServiceAs('abs')} style={chip(serviceAs === 'abs')}>Headroom</button>
          <button type="button" aria-pressed={serviceAs === 'pct'} onClick={() => setServiceAs('pct')} style={chip(serviceAs === 'pct')}>% of Free used</button>
        </div>
      )}
      {mode === 'segmentuse' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <SegmentPicker t={t} nodes={nodes} segments={segments} systems={systems} rows={state.segmentRows} selected={state.focus?.key ?? null}
            fmt={v => (fp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v))} onPick={onPickSegment} />
          <div style={{ fontSize: 11.5, color: t.text }}>Looking at <b>{state.focus?.label ?? '…'}</b> <span style={{ color: t.textFaint }}>— or click a segment on the map</span></div>
          <div role="group" aria-label="What to draw for the segment" style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 11, color: t.textMuted }}>
            Draw
            <button type="button" aria-pressed={segView === 'by'} onClick={() => setSegView('by')} style={chip(segView === 'by')}>Consumed by</button>
            <button type="button" aria-pressed={segView === 'with'} onClick={() => setSegView('with')} style={chip(segView === 'with')}>Used with</button>
          </div>
        </div>
      )}
      {state.error && <div style={{ fontSize: 11.5, color: t.red }}>⚠ {state.error}</div>}
      {state.quarters.length > 0 && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
          <span style={{ whiteSpace: 'nowrap' }}>Cumulative to <b style={{ display: 'inline-block', minWidth: 46 }}>{q ? shortQuarter(q) : ''}</b></span>
          <input type="range" min={0} max={state.quarters.length - 1} value={state.qi} onChange={e => setQi(Number(e.target.value))} aria-label="Quarter" style={{ flex: 1 }} />
        </label>
      )}
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" aria-pressed={!fp} onClick={() => setDv(p => ({ ...p, unit: 'gbps' }))} style={chip(!fp)}>Capacity</button>
        <button type="button" aria-pressed={fp} onClick={() => setDv(p => ({ ...p, unit: 'fp' }))} style={chip(fp)}>Fibre pairs</button>
        <span style={{ width: 6 }} />
        {(['firm', 'likely', 'speculative'] as DemandBand[]).map(b => (
          <button key={b} type="button" aria-pressed={dv.bands.includes(b)} onClick={() => toggleBand(b)} style={chip(dv.bands.includes(b))}>
            <span aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: bandColor(t, b), marginRight: 4 }} />{BAND_LABEL[b]}
          </button>
        ))}
        <button type="button" aria-pressed={dv.includeWatchlist} onClick={() => setDv(p => ({ ...p, includeWatchlist: !p.includeWatchlist }))} style={chip(dv.includeWatchlist)}
          title="Guesses and rumours kept off the firm forecast">+ Watchlist</button>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {legendOf(t, mode, segView, nvOptions.show).map(i => swatch(i.color, i.label))}
        {mode === 'demand' && grain === 'subregion_pair' && marketOverlay !== 'off' && swatch(t.textFaint, 'market (wide, faint) under ours')}
        {mode !== 'segmentuse' && mode !== 'networkvalue' && swatch(t.green, 'unmet at a site', true)}{dealName && swatch(DEAL_COLOR, 'open deal')}
      </div>
      {picked && <Picked t={t} dv={dv} segmentKey={picked} quarter={q} fp={fp} onClear={onClearPick} onOpenDeal={onOpenDeal} info={describe(picked)} onCarry={onCarry} />}
    </div>,
    host,
  )
}

// The deals behind the picked segment. It asks the server for a drilldown of the same demand
// the map is showing (same filters, same quarter, same unit), top 6 contributors and a total
// for the rest. A deal that is NDA-redacted for this viewer has no id the viewer can open,
// so its button is disabled. Careful: the dependency list below spells out every filter that
// changes the answer. If you add a demand filter, add it there too, or the list goes stale.
function Picked({ t, dv, segmentKey, quarter, fp, onClear, onOpenDeal, info, onCarry }: {
  t: ReturnType<typeof useTheme>; dv: DemandViewFilters; segmentKey: string; quarter: string | undefined; fp: boolean; onClear: () => void; onOpenDeal: (id: string) => void
  info: CarryInfo; onCarry: (kind: CarryKind, filter: Partial<DealFilters>) => void
}) {
  // Whether the carry-over below applies to the whole cable system instead of this one segment.
  const [whole, setWhole] = useState(false)
  const metric = fp ? 'eq_fp' : 'eq_gbps'
  const { data, error } = useFetch<Drilldown>(quarter ? () => api.getDrilldown(demandQuery(dv, { group_by: 'segment', key: segmentKey, quarter, mode: 'cumulative', metric, limit: 6 })) : null,
    [segmentKey, quarter, metric, dv.bands.join(), dv.includeWatchlist, dv.serviceType, dv.commercial, dv.sliceKey])
  const fmt = (v: number) => (fp ? `${Math.round(v * 100) / 100} FP` : fmtGbps(v))
  return (
    <div style={{ borderTop: `1px solid ${t.border}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <b style={{ fontSize: 12 }}>{data?.label ?? segmentKey}</b>
        <span style={{ fontSize: 11, color: t.textFaint }}>{data ? `${fmt(data.total[metric])} · ${plural(data.deals, 'deal')}` : ''}</span>
        <button type="button" onClick={onClear} aria-label="Close" style={{ marginLeft: 'auto', background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 14 }}>×</button>
      </div>
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {data?.contributors.map(c => (
        <button key={c.id ?? c.name} type="button" disabled={!c.id || c.redacted} onClick={() => c.id && onOpenDeal(c.id)}
          style={{ display: 'flex', gap: 8, textAlign: 'left', background: 'none', border: 'none', padding: '2px 0', cursor: c.id && !c.redacted ? 'pointer' : 'default', fontFamily: 'inherit', color: t.text }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: c.id && !c.redacted ? t.blue : t.textMuted }}>
            {c.nda ? '🔒 ' : ''}{c.name ?? 'Deal'}{c.customer ? ` · ${c.customer}` : ''}{c.owner ? ` · ${titleCase(c.owner)}` : ''}
          </span>
          <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>{fmt(c.values[metric])}</span>
        </button>
      ))}
      {data && data.others.count > 0 && <div style={{ fontSize: 11, color: t.textFaint }}>+ {data.others.count} more · {fmt(data.others.values[metric])}</div>}
      <CarryActions t={t} segmentKey={segmentKey} info={info} whole={whole} setWhole={setWhole} onCarry={onCarry} />
    </div>
  )
}

/** Carry the picked cable across the other pages as a filter. The filter is the same one the Deals
 *  list, Analytics and the Dashboard all share, so it shows there as a removable chip. */
function CarryActions({ t, segmentKey, info, whole, setWhole, onCarry }: {
  t: ReturnType<typeof useTheme>; segmentKey: string; info: CarryInfo; whole: boolean; setWhole: (b: boolean) => void
  onCarry: (kind: CarryKind, filter: Partial<DealFilters>) => void
}) {
  // Some segments have no cable system on record. Then there is no 'whole cable' option.
  const canWhole = !!info.systemId
  const useWhole = whole && canWhole
  // Build the filter to hand over. cableLabels is a small shared name table, so the filter chip on the
  // other pages can show a cable name and not a raw id. It has to be filled before we hand the filter over.
  const filter = (): Partial<DealFilters> => {
    if (useWhole) { cableLabels.set(info.systemId!, info.systemLabel ?? info.systemId!); return { onSegment: [], onSystem: [info.systemId!] } }
    cableLabels.set(segmentKey, info.label)
    return { onSegment: [segmentKey], onSystem: [] }
  }
  const btn: React.CSSProperties = { padding: '3px 9px', borderRadius: 6, fontSize: 11.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${t.blue}88`, background: t.blue + '1f', color: t.blue }
  return (
    <div style={{ borderTop: `1px dashed ${t.border}`, paddingTop: 6, display: 'flex', flexDirection: 'column', gap: 5 }}>
      {canWhole && (
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11.5, color: t.textMuted }}>
          <input type="checkbox" checked={whole} onChange={e => setWhole(e.target.checked)} /> The whole cable: <b style={{ color: t.text }}>{info.systemLabel}</b>
        </label>
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" onClick={() => onCarry('deals', filter())} style={btn} title="Open the Deals page filtered to deals that run over this">Open these deals →</button>
        <button type="button" onClick={() => onCarry('slice', filter())} style={btn} title="Slice the Dashboard and Analytics (and this map) to deals that run over this">Slice dashboard →</button>
      </div>
    </div>
  )
}
