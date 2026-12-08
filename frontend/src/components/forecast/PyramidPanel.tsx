/**
 * The Demand Pyramid: the forecast cut finer, tier by tier —
 *   Total demand → Country pair → City pair → Wet segments + country backhaul.
 * Cable systems are not a tier (a legacy ring spans several country pairs, so it would not nest); segments do.
 *
 * Click a block to pick it: what it breaks down stays at full strength and everything else fades. "Zoom in" then stretches the
 * picked country pair or city pair across the full width.
 *
 * Drawn to scale: every block's width is its share of the total, and a tier sits directly under the block it breaks down, so where
 * the breakdowns line up the picture is a square, not a taper. Click a country pair or a city pair to drill into it.
 *
 * RouteWise counts a circuit once, so total → country pair → city pair add up and line up. The bottom tier changes basis: it is
 * always SegmentWise (every segment a circuit uses, summed — a RouteWise share of a segment would mean nothing), so in RouteWise
 * it is marked as such and uses the full width, because its total is larger than the city pair above and cannot line up with it.
 * In SegmentWise every tier is SegmentWise and the bottom tier lines up under its city pair again.
 */
import { useState } from 'react'
import { api } from '../../api/client'
import type { DemandPyramid, PyramidBlock } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'
import { BASIS_HINT, BASIS_NAME, basisColor } from './basis'
import type { Basis } from './basis'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtFp, fmtGbps } from './forecastUi'
import { tiersOf } from './pyramidLayout'
import type { Laid, Pick, Zoom } from './pyramidLayout'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>
type Kind = 'gbps' | 'fp'

const ROW_H = 46
const fmtOf = (metric: string) => (metric.endsWith('fp') ? fmtFp : fmtGbps)

function metricOf(basis: Basis, kind: Kind, unit: Filters['unit']): string {
  let base: string = unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  if (unit === 'separate') base = kind
  return (basis === 'segment' ? 'sw_' : '') + base
}

function tierColor(t: T, basis: Basis, tier: number, kind?: string): string {
  if (kind === 'backhaul') return t.green
  return basisColor(t, basis) + ['ff', 'e6', 'cc', 'b3'][tier]
}

function Block({ t, b, color, fmt, selected, onClick }: { t: T; b: Laid; color: string; fmt: (v: number) => string; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={!b.selectable} onClick={onClick} aria-pressed={selected} title={`${b.label} · ${fmt(b.value)}`}
      style={{
        position: 'absolute', top: 0, bottom: 0, left: `${b.left * 100}%`, width: `${b.width * 100}%`, boxSizing: 'border-box', padding: '5px 5px',
        textAlign: 'left', fontFamily: 'inherit', color: '#fff', background: color, border: `1px solid ${t.bgCard}`, borderRadius: 3,
        boxShadow: selected ? `inset 0 0 0 2px ${t.text}` : 'none', cursor: b.selectable ? 'pointer' : 'default', overflow: 'hidden',
        opacity: b.selectable ? b.strength : b.strength * 0.6,
      }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.label}</div>
      <div style={{ fontSize: 11, opacity: 0.92, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fmt(b.value)}</div>
    </button>
  )
}

/** One tier: its blocks, already laid out to scale. */
function Tier({ t, basis, tier, title, note, blocks, selected, onSelect, fmt }: {
  t: T; basis: Basis; tier: number; title: string; note: string; blocks: Laid[]; selected: (string | null)[]
  onSelect: (b: Laid) => void; fmt: (v: number) => string
}) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ fontSize: 11, color: t.textMuted }}><b style={{ color: t.text }}>{title}</b> · {note}</div>
      <div style={{ position: 'relative', height: ROW_H }}>
        {blocks.length === 0 && <div style={{ fontSize: 12, color: t.textFaint, padding: 12 }}>Nothing here.</div>}
        {blocks.map(b => <Block key={b.key} t={t} b={b} color={tierColor(t, basis, tier, b.kind)} fmt={fmt} selected={selected.includes(b.key)} onClick={() => onSelect(b)} />)}
      </div>
    </section>
  )
}

const zoomNote = (basis: Basis, zoomedIn: boolean) => BASIS_NAME[basis] + (zoomedIn ? ' · zoomed in' : '')
const labelOf = (rows: PyramidBlock[] | undefined, key: string | null) => rows?.find(r => r.key === key)?.label ?? ''

/** Everything the chart draws: the two fetches, then the layout. */
function usePyramid(f: Filters, basis: Basis, kind: Kind, phone: boolean, pick: Pick, zoomWanted: Zoom) {
  const metric = metricOf(basis, kind, f.unit)
  const segMetric = metricOf('segment', kind, f.unit)
  const route = basis === 'route'
  const deps = [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey]
  const top = useFetch<DemandPyramid>(() => api.getPyramid(query(f, { metric })), [metric, ...deps])
  const seg = useFetch<DemandPyramid>(route ? () => api.getPyramid(query(f, { metric: segMetric })) : null, [segMetric, route, ...deps])
  const data = top.data
  const bottom = route ? seg.data : data      // the segment tier is always SegmentWise
  const tiers = tiersOf({ countries: data?.countries ?? [], cities: data?.cities ?? [], blocks: bottom?.blocks ?? [], total: data?.total.value ?? 0 },
    { phone, route, pick, zoomWanted })
  return {
    ...tiers, metric, segMetric, route, data, total: data?.total.value ?? 0,
    cityRoute: data?.cities.find(c => c.key === tiers.cityKey)?.value ?? 0,
    error: top.error ?? (route ? seg.error : null),
    loading: (top.loading && !data) || (route && seg.loading && !seg.data),
  }
}

function Swatch({ color, children }: { color: string; children: React.ReactNode }) {
  return <li><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: color, marginRight: 5 }} />{children}</li>
}

function Explanation({ t, route }: { t: T; route: boolean }) {
  const text = route
    ? 'Drawn to scale: a block’s width is its share of the total, and each tier sits under the block it breaks down. The bottom tier is SegmentWise — every segment a circuit uses, summed (a protect path adds its own) — because a share of a segment would mean nothing. Its total is larger than the city pair above, so it uses the full width.'
    : 'Drawn to scale: a block’s width is its share of the SegmentWise total, and each tier sits under the block it breaks down: every segment a circuit uses is counted (a protect path adds its own).'
  return (
    <div style={{ fontSize: 11.5, color: t.textFaint }}>
      {text} Backhaul counts only circuits of the city pair above it. Cable systems are not a tier: a system (the legacy rings especially) can span several country pairs. Click a block to pick it (the rest fades); Zoom in stretches it across the width.
    </div>
  )
}

const linkBtn = (t: T, on = true): React.CSSProperties => ({
  background: 'none', border: 'none', padding: '2px 4px', fontFamily: 'inherit', fontSize: 12, fontWeight: 700, cursor: on ? 'pointer' : 'default', color: on ? t.blue : t.text,
})

/** Where you are (All demand › country pair › city pair), with the zoom and clear controls. */
function Trail({ t, pick, labels, zoom, onZoom, onClear }: {
  t: T; pick: Pick; labels: { country: string; city: string }; zoom: Zoom; onZoom: (z: Zoom) => void; onClear: () => void
}) {
  let next: Zoom | null = null
  if (zoom === 0 && pick.country) next = 1
  if (zoom === 1 && pick.city) next = 2
  const target = next === 2 ? labels.city : labels.country
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', fontSize: 12, color: t.textMuted }}>
      <button type="button" style={linkBtn(t, zoom > 0)} disabled={zoom === 0} onClick={() => onZoom(0)}>All demand</button>
      {pick.country && <><span aria-hidden>›</span><button type="button" style={linkBtn(t, zoom === 2)} disabled={zoom < 2} onClick={() => onZoom(1)}>{labels.country}</button></>}
      {pick.city && <><span aria-hidden>›</span><span style={{ fontWeight: 700, color: t.text, padding: '2px 4px' }}>{labels.city}</span></>}
      <span style={{ flex: 1 }} />
      {next !== null && <button type="button" onClick={() => onZoom(next)} style={{ ...linkBtn(t), border: `1px solid ${t.blue}`, borderRadius: 14, padding: '3px 10px' }}>Zoom in to {target}</button>}
      {zoom > 0 && <button type="button" onClick={() => onZoom((zoom - 1) as Zoom)} style={{ ...linkBtn(t), border: `1px solid ${t.border}`, borderRadius: 14, padding: '3px 10px' }}>Zoom out</button>}
      {pick.country && <button type="button" onClick={onClear} style={{ ...linkBtn(t), color: t.textMuted, fontWeight: 600 }}>Clear</button>}
    </div>
  )
}

export function PyramidPanel({ t, phone, f }: { t: T; phone: boolean; f: Filters }) {
  const [basis, setBasis] = useState<Basis>('route')
  const [kind, setKind] = useState<Kind>('gbps')
  const [pick, setPick] = useState<Pick>({ country: null, city: null })
  const [zoomWanted, setZoom] = useState<Zoom>(0)
  const v = usePyramid(f, basis, kind, phone, pick, zoomWanted)
  const fmt = fmtOf(v.metric)
  const segFmt = fmtOf(v.segMetric)
  const segColor = basisColor(t, 'segment')
  const cityLabel = labelOf(v.data?.cities, v.cityKey)
  const routeExtra = v.route ? ` (its RouteWise is ${fmt(v.cityRoute)})` : ''
  const bottomNote = `SegmentWise · for ${cityLabel} · ${segFmt(v.blockTotal)}${routeExtra}`
  const clickCountry = (b: Laid) => { setPick(p => (p.country === b.key ? { country: null, city: null } : { country: b.key, city: null })); setZoom(0) }
  const clickCity = (b: Laid) => setPick(p => (p.city === b.key ? { country: b.parent, city: null } : { country: b.parent, city: b.key }))
  const clear = () => { setPick({ country: null, city: null }); setZoom(0) }
  const trail = { country: labelOf(v.data?.countries, pick.country), city: labelOf(v.data?.cities, pick.city) }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select aria-label="Pyramid basis" value={basis} onChange={e => setBasis(e.target.value as Basis)} style={{ ...inputStyle(t), flex: '0 1 150px', color: basisColor(t, basis), fontWeight: 700 }}>
          <option value="route">{BASIS_NAME.route}</option><option value="segment">{BASIS_NAME.segment}</option>
        </select>
        {f.unit === 'separate' && (
          <select aria-label="Pyramid measure" value={kind} onChange={e => setKind(e.target.value as Kind)} style={{ ...inputStyle(t), flex: '0 1 190px' }}>
            <option value="gbps">Lit capacity</option><option value="fp">Dark fibre and spectrum</option>
          </select>
        )}
        <span style={{ fontSize: 12, color: t.textMuted, flex: '1 1 260px' }}>{BASIS_HINT[basis]}</span>
      </div>
      {v.error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {v.error}</div>}
      {v.loading && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {v.data && v.data.countries.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>No counted demand in this window.</div>}
      {v.data && v.data.countries.length > 0 && (
        <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Trail t={t} pick={pick} labels={trail} zoom={v.zoom} onZoom={setZoom} onClear={clear} />
          {v.zoom === 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ fontSize: 11, color: t.textMuted }}><b style={{ color: t.text }}>Total demand</b> · {BASIS_NAME[basis]} · {v.data.total.deals} deal{v.data.total.deals === 1 ? '' : 's'}</div>
              <div style={{ background: tierColor(t, basis, 0), color: '#fff', borderRadius: 3, padding: '0 8px', display: 'flex', alignItems: 'center', fontSize: 15, fontWeight: 800, height: ROW_H }}>{fmt(v.total)}</div>
            </section>
          )}
          {v.zoom < 2 && <Tier t={t} basis={basis} tier={1} title="Country pair" note={zoomNote(basis, v.zoom === 1)} blocks={v.t1} selected={[pick.country]} onSelect={clickCountry} fmt={fmt} />}
          <Tier t={t} basis={basis} tier={2} title="City pair" note={zoomNote(basis, v.zoom === 2)} blocks={v.t2} selected={[pick.city]} onSelect={clickCity} fmt={fmt} />
          {v.route && (
            <div role="separator" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 700, color: segColor }}>
              <span style={{ flex: 1, borderTop: `1px dashed ${segColor}` }} />
              Basis changes here: RouteWise above, SegmentWise below
              <span style={{ flex: 1, borderTop: `1px dashed ${segColor}` }} />
            </div>
          )}
          <Tier t={t} basis="segment" tier={3} title="Wet segments + country backhaul" note={bottomNote} blocks={v.t3} selected={[]} onSelect={() => undefined} fmt={segFmt} />
          <ul style={{ display: 'flex', gap: 14, flexWrap: 'wrap', margin: 0, padding: 0, listStyle: 'none', fontSize: 11, color: t.textMuted }}>
            <Swatch color={basisColor(t, basis)}>{BASIS_NAME[basis]}: total, country pair, city pair</Swatch>
            <Swatch color={segColor}>SegmentWise: wet segment</Swatch>
            <Swatch color={t.green}>SegmentWise: country backhaul total (all terrestrial in that country, for this city pair’s circuits only)</Swatch>
          </ul>
          <Explanation t={t} route={v.route} />
        </div>
      )}
    </div>
  )
}
