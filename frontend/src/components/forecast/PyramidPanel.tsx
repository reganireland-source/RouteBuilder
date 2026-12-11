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
 * In SegmentWise every tier is SegmentWise and the bottom tier lines up under what it covers again.
 * The bottom tier covers what is picked (a city pair, a country pair or a sub-region pair); with nothing picked it covers all demand —
 * the same segment under several city pairs is one block — so it is never quietly narrowed to one pair.
 */
// ASV (BR-96): when the viewer may see money, the RouteWise tiers also show a small ASV figure beside each capacity label and in the
// header summary. It is one more fetch of the same pyramid with metric 'asv', joined to the rows by key. Never for the SegmentWise
// bottom tier, and nothing at all (no request either) when ASV is not visible.
// Where this sits: the Demand Pyramid panel (BR-89), shown on the Analytics page. The parent passes
// in the shared demand view `f`. The server returns the tiers as flat lists
// (/forecast/demand/pyramid). The layout maths (block widths, what fades, zoom) is in
// pyramidLayout.ts and has no React in it. This file only fetches, holds the click state, and
// draws.
// Two bases in one picture is the thing to keep straight. Tiers 1 to 3 follow the basis the user
// picked. The bottom tier (wet segments and backhaul) is always SegmentWise, so in RouteWise there
// is a visible line where the basis changes. State owned here: basis, unit kind, the picked block
// per tier (`pick`), the wanted zoom, and the backhaul toggle.
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { DemandPyramid, PyramidBlock } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'
import { AsvLine, fmtUsd, useAsvVisible } from './Asv'
import { BASIS_HINT, BASIS_NAME, basisColor } from './basis'
import type { Basis } from './basis'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtFp, fmtGbps } from './forecastUi'
import { tiersOf } from './pyramidLayout'
import type { Laid, Pick, Scope, Zoom } from './pyramidLayout'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>
type Kind = 'gbps' | 'fp'

// Height of one tier row in pixels.
const ROW_H = 46
// Fibre-pair metrics are written in FP, everything else in Gbps.
// ASV per block key, for one tier. Empty when there is no ASV to show.
type AsvByKey = Map<string, number>
const asvByKey = (rows: PyramidBlock[] | undefined): AsvByKey => new Map((rows ?? []).map(r => [r.key, r.value]))
const fmtOf = (metric: string) => (metric.endsWith('fp') ? fmtFp : fmtGbps)

// Which server metric to ask for. The unit is either one converted number (eq_fp or eq_gbps) or
// 'separate', where lit capacity and dark fibre/spectrum are shown on their own and `kind` says
// which. SegmentWise metrics are the same names with an `sw_` prefix.
function metricOf(basis: Basis, kind: Kind, unit: Filters['unit']): string {
  let base: string = unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  if (unit === 'separate') base = kind
  return (basis === 'segment' ? 'sw_' : '') + base
}

// Each tier is a shade of the basis colour (the hex suffix is the alpha, strongest at the top).
// Backhaul blocks are green so they stand out from the wet segments.
function tierColor(t: T, basis: Basis, tier: number, kind?: string): string {
  if (kind === 'backhaul') return t.green
  return basisColor(t, basis) + ['ff', 'ee', 'dd', 'cc', 'bb'][tier]
}

// Zoom-in cursor on a block that a second click will zoom into, pointer if it can be picked, plain
// if it can't (the folded 'Other' block).
function cursorOf(b: Laid, zoomable: boolean): string {
  if (zoomable) return 'zoom-in'
  return b.selectable ? 'pointer' : 'default'
}

// One block. Its left and width are shares of the whole row, already worked out by the layout.
// `strength` fades it when something else is picked. A block that can't be selected (the folded
// 'Other') is drawn fainter still.
// `asv` is this block's ASV, shown small and muted after the capacity. It adds text inside the same line, never width.
function Block({ t, b, color, fmt, asv, selected, zoomable, onClick }: { t: T; b: Laid; color: string; fmt: (v: number) => string; asv?: number; selected: boolean; zoomable: boolean; onClick: () => void }) {
  const showAsv = asv != null && asv > 0
  const asvTip = showAsv ? ' · ≈ ' + fmtUsd(asv) + ' ASV' : ''
  return (
    <button type="button" disabled={!b.selectable} onClick={onClick} aria-pressed={selected}
      title={`${b.label} · ${fmt(b.value)}${asvTip}${zoomable ? ' · click again to zoom in' : ''}`}
      style={{
        position: 'absolute', top: 0, bottom: 0, left: `${b.left * 100}%`, width: `${b.width * 100}%`, boxSizing: 'border-box', padding: '5px 5px',
        textAlign: 'left', fontFamily: 'inherit', color: '#fff', background: color, border: `1px solid ${t.bgCard}`, borderRadius: 3,
        boxShadow: selected ? `inset 0 0 0 2px ${t.text}` : 'none', cursor: cursorOf(b, zoomable), overflow: 'hidden',
        opacity: b.selectable ? b.strength : b.strength * 0.6,
      }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.label}</div>
      <div style={{ fontSize: 11, opacity: 0.92, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fmt(b.value)}{showAsv && <span style={{ fontSize: 10, opacity: 0.7, marginLeft: 6 }}>≈ {fmtUsd(asv)}</span>}</div>
    </button>
  )
}

/** One tier: its blocks, already laid out to scale. */
function Tier({ t, basis, tier, title, note, blocks, selected, canZoom, onSelect, fmt, asv, action }: {
  t: T; basis: Basis; tier: number; title: string; note: string; blocks: Laid[]; selected: (string | null)[]; canZoom: boolean
  onSelect: (b: Laid) => void; fmt: (v: number) => string; asv?: AsvByKey; action?: React.ReactNode
}) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ fontSize: 11, color: t.textMuted, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span><b style={{ color: t.text }}>{title}</b> · {note}</span>
        {action && <span style={{ marginLeft: 'auto' }}>{action}</span>}
      </div>
      <div style={{ position: 'relative', height: ROW_H }}>
        {blocks.length === 0 && <div style={{ fontSize: 12, color: t.textFaint, padding: 12 }}>Nothing here.</div>}
        {blocks.map(b => <Block key={b.key} t={t} b={b} color={tierColor(t, basis, tier, b.kind)} fmt={fmt} asv={asv?.get(b.key)} selected={selected.includes(b.key)} zoomable={canZoom && selected.includes(b.key)} onClick={() => onSelect(b)} />)}
      </div>
    </section>
  )
}

// The small text after a tier's title: the basis name, plus 'zoomed in' when this tier fills the
// width.
const zoomNote = (basis: Basis, zoomedIn: boolean) => BASIS_NAME[basis] + (zoomedIn ? ' · zoomed in' : '')
// Find a block's label from its key, for the breadcrumb trail.
const labelOf = (rows: PyramidBlock[] | undefined, key: string | null) => rows?.find(r => r.key === key)?.label ?? ''

/** The first three tiers' own total for what the bottom tier covers (all demand, or the picked block), and its name. */
// The bottom tier is 'for' something: all demand, or the sub-region pair, country pair or city pair
// that is picked. This returns that thing's RouteWise total and name, so the note can say "(its
// RouteWise is ...)" next to the SegmentWise figure.
function scopeInfo(d: DemandPyramid | null | undefined, scope: Scope): { value: number; label: string } {
  if (!d || scope.kind === 'all') return { value: d?.total.value ?? 0, label: 'all demand' }
  const rows = { sub: d.subregions, country: d.countries, city: d.cities }[scope.kind]
  const row = rows.find(r => r.key === scope.key)
  return { value: row?.value ?? 0, label: row?.label ?? '' }
}

/** Everything the chart draws: the two fetches, then the layout. */
// Does the two fetches and the layout. In RouteWise two requests are made: the chosen metric for
// the top three tiers, and the matching sw_ metric for the bottom tier. In SegmentWise the one
// request serves both. `deps` lists the filter fields one by one so the fetch only reruns when a
// real value changes. `loading` is only true for a first load, so the old picture stays up while a
// refresh runs. When ASV is visible and the basis is RouteWise, a third request asks for metric 'asv' (it does not depend on the
// unit or measure pickers); otherwise it is not made.
function usePyramid(f: Filters, basis: Basis, kind: Kind, phone: boolean, pick: Pick, zoomWanted: Zoom, showBackhaul: boolean) {
  const metric = metricOf(basis, kind, f.unit)
  const segMetric = metricOf('segment', kind, f.unit)
  const route = basis === 'route'
  const deps = [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey]
  const top = useFetch<DemandPyramid>(() => api.getPyramid(query(f, { metric })), [metric, ...deps])
  const seg = useFetch<DemandPyramid>(route ? () => api.getPyramid(query(f, { metric: segMetric })) : null, [segMetric, route, ...deps])
  const asvOn = useAsvVisible() && route
  const asvData = useFetch<DemandPyramid>(asvOn ? () => api.getPyramid(query(f, { metric: 'asv' })) : null, ['asv', asvOn, ...deps])
  const data = top.data
  // Only read the ASV answer while it is wanted; the hook keeps its last answer after the fetch is switched off.
  const asvRows = asvOn ? asvData.data : null
  const asv = { total: asvRows?.total.value ?? 0, subs: asvByKey(asvRows?.subregions), countries: asvByKey(asvRows?.countries), cities: asvByKey(asvRows?.cities) }
  // The segment tier is always SegmentWise, so in RouteWise it comes from the second fetch.
  const bottom = route ? seg.data : data      // the segment tier is always SegmentWise
  const tiers = tiersOf({ subregions: data?.subregions ?? [], countries: data?.countries ?? [], cities: data?.cities ?? [], blocks: bottom?.blocks ?? [], total: data?.total.value ?? 0 },
    { phone, route, pick, zoomWanted, showBackhaul })
  return {
    ...tiers, metric, segMetric, route, data, asv, total: data?.total.value ?? 0,
    scopeRoute: scopeInfo(data, tiers.scope).value, scopeLabel: scopeInfo(data, tiers.scope).label,
    error: top.error ?? (route ? seg.error : null),
    loading: (top.loading && !data) || (route && seg.loading && !seg.data),
  }
}

function Swatch({ color, children }: { color: string; children: React.ReactNode }) {
  return <li><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: color, marginRight: 5 }} />{children}</li>
}

// The plain-words explanation under the chart. Two wordings, because the bottom tier is a different
// basis from the rest in RouteWise but not in SegmentWise.
function Explanation({ t, route }: { t: T; route: boolean }) {
  const text = route
    ? 'Drawn to scale: a block’s width is its share of the total, and each tier sits under the block it breaks down. The bottom tier is SegmentWise — every segment a circuit uses, summed (a protect path adds its own) — because a share of a segment would mean nothing. Its total is larger than the city pair above, so it uses the full width.'
    : 'Drawn to scale: a block’s width is its share of the SegmentWise total, and each tier sits under the block it breaks down: every segment a circuit uses is counted (a protect path adds its own).'
  return (
    <div style={{ fontSize: 11.5, color: t.textFaint }}>
      {text} Backhaul counts only circuits of what it sits under — all demand, or the pair you picked. Cable systems are not a tier: a system (the legacy rings especially) can span several country pairs. Click a block to highlight it (the rest fades), click it again to zoom in, and Back to return.
    </div>
  )
}

const linkBtn = (t: T, on = true): React.CSSProperties => ({
  background: 'none', border: 'none', padding: '2px 4px', fontFamily: 'inherit', fontSize: 12, fontWeight: 700, cursor: on ? 'pointer' : 'default', color: on ? t.blue : t.text,
})

/** Show or hide the backhaul blocks: SegmentWise backhaul can dwarf the subsea, so hiding it lets the wet segments fill the row. */
// Backhaul (the terrestrial part inside a country) can be much bigger than the subsea segments in
// SegmentWise. Hiding it rescales the row so the wet segments fill it.
function BackhaulToggle({ t, on, onChange }: { t: T; on: boolean; onChange: (v: boolean) => void }) {
  const btn = (active: boolean): React.CSSProperties => ({
    padding: '2px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: 'none',
    background: active ? t.green + '33' : 'transparent', color: active ? t.green : t.textMuted,
  })
  return (
    <span role="group" aria-label="Backhaul" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span style={{ fontSize: 11, color: t.textFaint }}>Backhaul</span>
      <span style={{ display: 'inline-flex', border: `1px solid ${t.border}`, borderRadius: 12, overflow: 'hidden' }}>
        <button type="button" aria-pressed={on} onClick={() => onChange(true)} style={btn(on)}>Show</button>
        <button type="button" aria-pressed={!on} onClick={() => onChange(false)} style={btn(!on)}>Hide</button>
      </span>
    </span>
  )
}

/** What the next click does, in words — the whole interaction is: click to highlight, click again to zoom, Back to undo. */
// The hint beside the trail. It says what the next click will do.
function hintOf(pick: Pick, zoom: Zoom): string {
  if (zoom > 0) return 'Zoomed in. Back returns to the wider view.'
  if (pick.sub || pick.country || pick.city) return 'Highlighted. Click it again to zoom in, or click another block.'
  return 'Click a block to highlight it, click it again to zoom in.'
}

/** The way back: one step out each time (zoom out, then un-highlight), with the trail of where you are. */
// The breadcrumb and Back button. Back moves out one step at a time, first zooming out, then un-
// highlighting. Esc does the same (the key handler is in PyramidPanel). Each crumb jumps straight
// to that zoom level.
function Trail({ t, pick, labels, zoom, onBack, onCrumb }: {
  t: T; pick: Pick; labels: { sub: string; country: string; city: string }; zoom: Zoom; onBack: () => void; onCrumb: (z: Zoom | 'all') => void
}) {
  const active = zoom > 0 || pick.sub !== null
  const backTo = backLabel(pick, zoom, labels)
  const crumb = (z: Zoom, text: string, here: boolean) => (
    <><span aria-hidden>›</span>
      {here ? <span style={{ fontWeight: 700, color: t.text, padding: '2px 4px' }}>{text}</span>
        : <button type="button" style={linkBtn(t)} onClick={() => onCrumb(z)}>{text}</button>}</>
  )
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12, color: t.textMuted, minHeight: 30 }}>
      {active && (
        <button type="button" onClick={onBack} title="Back (Esc)"
          style={{ ...linkBtn(t), border: `1px solid ${t.blue}`, borderRadius: 16, padding: '4px 12px 4px 9px', background: t.blue + '1f', fontSize: 12.5 }}>
          ← Back{backTo ? ` to ${backTo}` : ''}
        </button>
      )}
      <button type="button" style={linkBtn(t, active)} disabled={!active} onClick={() => onCrumb('all')}>All demand</button>
      {pick.sub && crumb(1, labels.sub, zoom === 1 || (zoom === 0 && !pick.country))}
      {pick.country && crumb(2, labels.country, zoom === 2 || (zoom < 2 && !pick.city))}
      {pick.city && crumb(3, labels.city, true)}
      <span style={{ flex: 1 }} />
      <span style={{ fontSize: 11.5, color: t.textFaint }}>{hintOf(pick, zoom)}</span>
    </div>
  )
}

/** Where Back goes next: out one zoom level, else off the deepest pick. */
// The words on the Back button: where it will land. Empty means there is nothing to go back to.
function backLabel(pick: Pick, zoom: Zoom, labels: { sub: string; country: string; city: string }): string {
  if (zoom === 3) return labels.country
  if (zoom === 2) return labels.sub
  if (zoom === 1) return 'all demand'
  if (pick.city) return labels.country
  if (pick.country) return labels.sub
  return ''
}

// The panel. The click loop for every tier is the same: first click picks (highlights) a block, a
// second click on the same block zooms into it, Back undoes one step. Picking a deeper block also
// fills in the parents above it, which is why clickCity looks up its sub-region through its
// country.
export function PyramidPanel({ t, phone, f }: { t: T; phone: boolean; f: Filters }) {
  const [basis, setBasis] = useState<Basis>('route')
  const [kind, setKind] = useState<Kind>('gbps')
  const [pick, setPick] = useState<Pick>({ sub: null, country: null, city: null })
  const [zoomWanted, setZoom] = useState<Zoom>(0)
  const [showBackhaul, setShowBackhaul] = useState(true)
  const v = usePyramid(f, basis, kind, phone, pick, zoomWanted, showBackhaul)
  const fmt = fmtOf(v.metric)
  const segFmt = fmtOf(v.segMetric)
  const segColor = basisColor(t, 'segment')
  const routeExtra = v.route ? ` (its RouteWise is ${fmt(v.scopeRoute)})` : ''
  const wetOnly = showBackhaul ? '' : ' · wet segments only, rescaled'
  // The note for the bottom tier. It always says SegmentWise and what it covers, and in RouteWise
  // it adds the RouteWise figure for the same thing so the two bases can be compared without being
  // mixed.
  const bottomNote = `SegmentWise · for ${v.scopeLabel} · ${segFmt(v.blockTotal)}${wetOnly}${routeExtra}`
  // The click loop: click a block to highlight it; click it again to zoom in; Back undoes the last step.
  const subOfCountry = (key: string | null) => v.data?.countries.find(c => c.key === key)?.parent ?? null
  // Choosing a different block resets everything below it. Clicking the block that is already
  // picked zooms in one level. The checks on `v.zoom` stop a click from zooming further than the
  // tier allows.
  const clickSub = (b: Laid) => {
    if (pick.sub !== b.key) { setPick({ sub: b.key, country: null, city: null }); setZoom(0) } else if (v.zoom === 0) setZoom(1)
  }
  const clickCountry = (b: Laid) => {
    if (pick.country !== b.key) { setPick({ sub: b.parent, country: b.key, city: null }); if (v.zoom >= 2) setZoom(1) } else if (v.zoom < 2) setZoom(2)
  }
  const clickCity = (b: Laid) => {
    if (pick.city !== b.key) { setPick({ sub: subOfCountry(b.parent), country: b.parent, city: b.key }); if (v.zoom >= 3) setZoom(2) } else if (v.zoom < 3) setZoom(3)
  }
  // One step out: zoom out first, then drop the deepest pick, and from a lone sub-region pick go
  // back to nothing picked.
  const back = () => {
    if (v.zoom > 0) setZoom((v.zoom - 1) as Zoom)
    else if (pick.city) setPick({ ...pick, city: null })
    else if (pick.country) setPick({ ...pick, country: null })
    else setPick({ sub: null, country: null, city: null })
  }
  const crumb = (z: Zoom | 'all') => {
    if (z === 'all') { setPick({ sub: null, country: null, city: null }); setZoom(0) } else setZoom(z)
  }
  const active = v.zoom > 0 || pick.sub !== null
  // Esc goes Back, but only while something is picked or zoomed. There is no dependency list on
  // purpose, so the listener is re-attached on each render and always calls the latest `back` (it
  // reads the current pick and zoom).
  useEffect(() => {
    if (!active) return undefined
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') back() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const trail = { sub: labelOf(v.data?.subregions, pick.sub), country: labelOf(v.data?.countries, pick.country), city: labelOf(v.data?.cities, pick.city) }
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
          <Trail t={t} pick={pick} labels={trail} zoom={v.zoom} onBack={back} onCrumb={crumb} />
          {v.zoom === 0 && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              <div style={{ fontSize: 11, color: t.textMuted }}><b style={{ color: t.text }}>Total demand</b> · {BASIS_NAME[basis]} · {v.data.total.deals} deal{v.data.total.deals === 1 ? '' : 's'}{v.asv.total > 0 && <> · <AsvLine t={t} asv={v.asv.total} /></>}</div>
              <div style={{ background: tierColor(t, basis, 0), color: '#fff', borderRadius: 3, padding: '0 8px', display: 'flex', alignItems: 'center', fontSize: 15, fontWeight: 800, height: ROW_H }}>{fmt(v.total)}</div>
            </section>
          )}
          {v.zoom < 2 && <Tier t={t} basis={basis} tier={1} title="Sub-region pair" note={zoomNote(basis, v.zoom === 1)} blocks={v.subs} selected={[pick.sub]} canZoom={v.zoom === 0} onSelect={clickSub} fmt={fmt} asv={v.asv.subs} />}
          {v.zoom < 3 && <Tier t={t} basis={basis} tier={2} title="Country pair" note={zoomNote(basis, v.zoom === 2)} blocks={v.countries} selected={[pick.country]} canZoom={v.zoom < 2} onSelect={clickCountry} fmt={fmt} asv={v.asv.countries} />}
          <Tier t={t} basis={basis} tier={3} title="City pair" note={zoomNote(basis, v.zoom === 3)} blocks={v.cities} selected={[pick.city]} canZoom={v.zoom < 3} onSelect={clickCity} fmt={fmt} asv={v.asv.cities} />
          {v.route && (
            <div role="separator" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 700, color: segColor }}>
              <span style={{ flex: 1, borderTop: `1px dashed ${segColor}` }} />
              Basis changes here: RouteWise above, SegmentWise below
              <span style={{ flex: 1, borderTop: `1px dashed ${segColor}` }} />
            </div>
          )}
          <Tier t={t} basis="segment" tier={4} title={showBackhaul ? 'Wet segments + country backhaul' : 'Wet segments'} note={bottomNote} blocks={v.blocks} selected={[]} canZoom={false} onSelect={() => undefined} fmt={segFmt}
            action={<BackhaulToggle t={t} on={showBackhaul} onChange={setShowBackhaul} />} />
          <ul style={{ display: 'flex', gap: 14, flexWrap: 'wrap', margin: 0, padding: 0, listStyle: 'none', fontSize: 11, color: t.textMuted }}>
            <Swatch color={basisColor(t, basis)}>{BASIS_NAME[basis]}: total, sub-region pair, country pair, city pair</Swatch>
            <Swatch color={segColor}>SegmentWise: wet segment</Swatch>
            {showBackhaul && <Swatch color={t.green}>SegmentWise: country backhaul total (all terrestrial in that country, for the circuits this row covers)</Swatch>}
          </ul>
          <Explanation t={t} route={v.route} />
        </div>
      )}
    </div>
  )
}
