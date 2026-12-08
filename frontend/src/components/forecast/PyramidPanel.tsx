/**
 * The Demand Pyramid: the forecast cut finer, tier by tier —
 *   Total demand → Country pair → City pair → Wet segments + country backhaul.
 * Cable systems are not a tier (a legacy ring spans several country pairs, so it would not nest); segments do.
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
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>
type Kind = 'gbps' | 'fp'

const SHOWN = 7
const SHOWN_PHONE = 4
const ROW_H = 46
const fmtOf = (metric: string) => (metric.endsWith('fp') ? fmtFp : fmtGbps)

function metricOf(basis: Basis, kind: Kind, unit: Filters['unit']): string {
  let base: string = unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  if (unit === 'separate') base = kind
  return (basis === 'segment' ? 'sw_' : '') + base
}

interface Shown { key: string; label: string; value: number; kind?: string; selectable: boolean }

/** The largest few blocks, the rest folded into one "Other" block (kept in proportion, last). */
function topBlocks(rows: PyramidBlock[], limit: number): Shown[] {
  const head: Shown[] = rows.slice(0, limit).map(r => ({ key: r.key, label: r.label, value: r.value, kind: r.kind, selectable: true }))
  const rest = rows.slice(limit)
  if (rest.length === 0) return head
  return [...head, { key: '~other', label: `Other (${rest.length})`, value: rest.reduce((s, r) => s + r.value, 0), selectable: false }]
}

const sumOf = (rows: PyramidBlock[]) => rows.reduce((s, r) => s + r.value, 0)

/** Where a block starts, as a share of the whole width: the span's start plus the blocks before it. */
function startOf(shown: Shown[], key: string, denom: number, span: number, start: number): number {
  let before = 0
  for (const b of shown) {
    if (b.key === key) break
    before += b.value
  }
  return denom > 0 ? start + (before / denom) * span : start
}

function tierColor(t: T, basis: Basis, tier: number, kind?: string): string {
  if (kind === 'backhaul') return t.green
  return basisColor(t, basis) + ['ff', 'e6', 'cc', 'b3'][tier]
}

function Block({ t, b, color, fmt, share, left, width, selected, onClick }: {
  t: T; b: Shown; color: string; fmt: (v: number) => string; share: number; left: number; width: number; selected: boolean; onClick: () => void
}) {
  return (
    <button type="button" disabled={!b.selectable} onClick={onClick} aria-pressed={selected} title={`${b.label} · ${fmt(b.value)} · ${Math.round(share * 100)}% of its parent`}
      style={{
        position: 'absolute', top: 0, bottom: 0, left: `${left * 100}%`, width: `${width * 100}%`, boxSizing: 'border-box', padding: '5px 5px',
        textAlign: 'left', fontFamily: 'inherit', color: '#fff', background: color, border: `1px solid ${t.bgCard}`, borderRadius: 3,
        boxShadow: selected ? `inset 0 0 0 2px ${t.text}` : 'none', cursor: b.selectable ? 'pointer' : 'default', overflow: 'hidden',
        opacity: b.selectable ? 1 : 0.6,
      }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.label}</div>
      <div style={{ fontSize: 11, opacity: 0.92, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{fmt(b.value)}</div>
    </button>
  )
}

/** One tier: its blocks laid out to scale inside `span` (a share of the full width) starting at `start`. */
function Tier({ t, basis, tier, title, note, rows, selected, onSelect, fmt, phone, start, span, denom }: {
  t: T; basis: Basis; tier: number; title: string; note: string; rows: PyramidBlock[]; selected: string | null
  onSelect: (key: string) => void; fmt: (v: number) => string; phone: boolean; start: number; span: number; denom: number
}) {
  const shown = topBlocks(rows, phone ? SHOWN_PHONE : SHOWN)
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ fontSize: 11, color: t.textMuted }}><b style={{ color: t.text }}>{title}</b> · {note}</div>
      <div style={{ position: 'relative', height: ROW_H }}>
        {shown.length === 0 && <div style={{ fontSize: 12, color: t.textFaint, padding: 12 }}>Nothing here.</div>}
        {shown.map(b => (
          <Block key={b.key} t={t} b={b} color={tierColor(t, basis, tier, b.kind)} fmt={fmt} share={denom > 0 ? b.value / denom : 0}
            left={startOf(shown, b.key, denom, span, start)} width={denom > 0 ? (b.value / denom) * span : 0} selected={b.key === selected} onClick={() => onSelect(b.key)} />
        ))}
      </div>
    </section>
  )
}

/** The block drilled into at a tier: the one clicked, else the largest. */
function pick(rows: PyramidBlock[], chosen: string | null): string | null {
  return rows.find(r => r.key === chosen)?.key ?? rows[0]?.key ?? null
}

/** Where the drilled-into block of a tier sits: its start and its share of the whole width. */
function spanOf(rows: PyramidBlock[], key: string | null, denom: number, span: number, start: number, limit: number): { start: number; span: number } {
  const row = rows.find(r => r.key === key)
  if (!row || denom <= 0) return { start, span: 0 }
  return { start: startOf(topBlocks(rows, limit), row.key, denom, span, start), span: (row.value / denom) * span }
}

/** Everything the chart draws, worked out from the two fetches and the drill-down choices. */
function usePyramid(f: Filters, basis: Basis, kind: Kind, phone: boolean, chosen: { country: string | null; city: string | null }) {
  const metric = metricOf(basis, kind, f.unit)
  const segMetric = metricOf('segment', kind, f.unit)
  const route = basis === 'route'
  const deps = [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey]
  const top = useFetch<DemandPyramid>(() => api.getPyramid(query(f, { metric })), [metric, ...deps])
  const seg = useFetch<DemandPyramid>(route ? () => api.getPyramid(query(f, { metric: segMetric })) : null, [segMetric, route, ...deps])
  const data = top.data
  const bottom = route ? seg.data : data      // the segment tier is always SegmentWise
  const limit = phone ? SHOWN_PHONE : SHOWN
  const total = data?.total.value ?? 0
  const countryKey = data ? pick(data.countries, chosen.country) : null
  const cities = (data?.cities ?? []).filter(c => c.parent === countryKey)
  const cityKey = pick(cities, chosen.city)
  const countryAt = data ? spanOf(data.countries, countryKey, total, 1, 0, limit) : { start: 0, span: 0 }
  const cityAt = spanOf(cities, cityKey, sumOf(cities), countryAt.span, countryAt.start, limit)
  const blocks = (bottom?.blocks ?? []).filter(b => b.parent === cityKey)
  return {
    metric, segMetric, route, data, total, countryKey, cities, cityKey, countryAt, blocks, blockTotal: sumOf(blocks),
    cityRoute: cities.find(c => c.key === cityKey)?.value ?? 0,
    bottomAt: route ? { start: 0, span: 1 } : cityAt,
    error: top.error ?? (route ? seg.error : null),
    loading: (top.loading && !data) || (route && seg.loading && !seg.data),
  }
}

const labelOf = (rows: PyramidBlock[] | undefined, key: string | null) => rows?.find(r => r.key === key)?.label ?? ''

function Swatch({ color, children }: { color: string; children: React.ReactNode }) {
  return <li><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: color, marginRight: 5 }} />{children}</li>
}

function Explanation({ t, route }: { t: T; route: boolean }) {
  const text = route
    ? 'Drawn to scale: a block’s width is its share of the total, and each tier sits under the block it breaks down. The bottom tier is SegmentWise — every segment a circuit uses, summed (a protect path adds its own) — because a share of a segment would mean nothing. Its total is larger than the city pair above, so it uses the full width.'
    : 'Drawn to scale: a block’s width is its share of the SegmentWise total, and each tier sits under the block it breaks down: every segment a circuit uses is counted (a protect path adds its own).'
  return (
    <div style={{ fontSize: 11.5, color: t.textFaint }}>
      {text} Backhaul counts only circuits of the city pair above it. Cable systems are not a tier: a system (the legacy rings especially) can span several country pairs. Click a country pair or a city pair to drill in.
    </div>
  )
}

export function PyramidPanel({ t, phone, f }: { t: T; phone: boolean; f: Filters }) {
  const [basis, setBasis] = useState<Basis>('route')
  const [kind, setKind] = useState<Kind>('gbps')
  const [chosen, setChosen] = useState<{ country: string | null; city: string | null }>({ country: null, city: null })
  const v = usePyramid(f, basis, kind, phone, chosen)
  const fmt = fmtOf(v.metric)
  const segFmt = fmtOf(v.segMetric)
  const segColor = basisColor(t, 'segment')
  const bottomNote = `SegmentWise · for ${labelOf(v.cities, v.cityKey)} · ${segFmt(v.blockTotal)}`
  const bottomExtra = v.route ? ` (its RouteWise is ${fmt(v.cityRoute)})` : ''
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
          <section style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <div style={{ fontSize: 11, color: t.textMuted }}><b style={{ color: t.text }}>Total demand</b> · {BASIS_NAME[basis]} · {v.data.total.deals} deal{v.data.total.deals === 1 ? '' : 's'}</div>
            <div style={{ background: tierColor(t, basis, 0), color: '#fff', borderRadius: 3, padding: '0 8px', display: 'flex', alignItems: 'center', fontSize: 15, fontWeight: 800, height: ROW_H }}>{fmt(v.total)}</div>
          </section>
          <Tier t={t} basis={basis} tier={1} title="Country pair" note={`${BASIS_NAME[basis]} · all`} rows={v.data.countries} selected={v.countryKey}
            onSelect={k => setChosen({ country: k, city: null })} fmt={fmt} phone={phone} start={0} span={1} denom={v.total} />
          <Tier t={t} basis={basis} tier={2} title="City pair" note={`${BASIS_NAME[basis]} · in ${labelOf(v.data.countries, v.countryKey)}`} rows={v.cities} selected={v.cityKey}
            onSelect={k => setChosen(c => ({ ...c, city: k }))} fmt={fmt} phone={phone} start={v.countryAt.start} span={v.countryAt.span} denom={sumOf(v.cities)} />
          {v.route && (
            <div role="separator" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, fontWeight: 700, color: segColor }}>
              <span style={{ flex: 1, borderTop: `1px dashed ${segColor}` }} />
              Basis changes here: RouteWise above, SegmentWise below
              <span style={{ flex: 1, borderTop: `1px dashed ${segColor}` }} />
            </div>
          )}
          <Tier t={t} basis="segment" tier={3} title="Wet segments + country backhaul" note={bottomNote + bottomExtra} rows={v.blocks} selected={null}
            onSelect={() => undefined} fmt={segFmt} phone={phone} start={v.bottomAt.start} span={v.bottomAt.span} denom={v.blockTotal} />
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
