/**
 * The Demand Pyramid: the forecast cut finer, tier by tier —
 *   Total demand → Country pair → City pair → Wet segments + country backhaul.
 * Cable systems are not a tier (a legacy ring spans several country pairs, so it would not nest); segments do.
 *
 * RouteWise counts a circuit once, so the first three tiers each add up to the total; the bottom tier shows the full circuit under
 * every wet segment and every country's backhaul it uses, so it overlaps and says so. SegmentWise counts every segment a circuit
 * uses, so every tier adds up to the (larger) SegmentWise total. Click a block to drill: the tier below shows what is inside it.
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
const WIDTHS = [0.36, 0.56, 0.78, 1]
const PHONE_WIDTHS = [0.6, 0.8, 0.9, 1]
const fmtOf = (kind: Kind) => (kind === 'fp' ? fmtFp : fmtGbps)

function metricOf(basis: Basis, kind: Kind, unit: Filters['unit']): string {
  let base: string = unit === 'fp' ? 'eq_fp' : 'eq_gbps'
  if (unit === 'separate') base = kind
  return (basis === 'segment' ? 'sw_' : '') + base
}

interface Shown { key: string; label: string; value: number; kind?: string; selectable: boolean }

/** The largest few blocks, the rest folded into one "Other" block. */
function topBlocks(rows: PyramidBlock[], limit: number): Shown[] {
  const head: Shown[] = rows.slice(0, limit).map(r => ({ key: r.key, label: r.label, value: r.value, kind: r.kind, selectable: true }))
  const rest = rows.slice(limit)
  if (rest.length === 0) return head
  return [...head, { key: '~other', label: `Other (${rest.length})`, value: rest.reduce((s, r) => s + r.value, 0), selectable: false }]
}

function tierColor(t: T, basis: Basis, tier: number, kind?: string): string {
  if (kind === 'backhaul') return t.green
  return basisColor(t, basis) + ['ff', 'd9', 'b3', '8c'][tier]
}

function Block({ t, b, color, fmt, share, selected, onClick }: {
  t: T; b: Shown; color: string; fmt: (v: number) => string; share: number; selected: boolean; onClick: () => void
}) {
  return (
    <button type="button" disabled={!b.selectable} onClick={onClick} aria-pressed={selected} title={`${b.label} · ${fmt(b.value)} · ${Math.round(share * 100)}% of this tier`}
      style={{
        flex: `${Math.max(b.value, 1e-9)} 1 0`, minWidth: 34, padding: '6px 6px', textAlign: 'left', fontFamily: 'inherit', color: '#fff', background: color,
        border: `2px solid ${selected ? t.text : t.bgCard}`, borderRadius: 4, cursor: b.selectable ? 'pointer' : 'default', overflow: 'hidden',
        opacity: b.selectable ? 1 : 0.6,
      }}>
      <div style={{ fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.label}</div>
      <div style={{ fontSize: 11, opacity: 0.92, whiteSpace: 'nowrap' }}>{fmt(b.value)}</div>
    </button>
  )
}

function Tier({ t, basis, tier, title, note, rows, selected, onSelect, fmt, phone, overlaps = false }: {
  t: T; basis: Basis; tier: number; title: string; note: string; rows: PyramidBlock[]; selected: string | null
  onSelect: (key: string) => void; fmt: (v: number) => string; phone: boolean; overlaps?: boolean
}) {
  const shown = topBlocks(rows, phone ? SHOWN_PHONE : SHOWN)
  const sum = rows.reduce((s, r) => s + r.value, 0)
  const tierSum = overlaps ? 'overlapping' : fmt(sum)
  const width = phone ? PHONE_WIDTHS[tier] : WIDTHS[tier]
  return (
    <section style={{ width: `${Math.round(width * 100)}%`, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div style={{ fontSize: 11, color: t.textMuted, textAlign: 'center' }}><b style={{ color: t.text }}>{title}</b> · {note}{rows.length > 0 ? ` · ${tierSum}` : ''}</div>
      <div style={{ display: 'flex', gap: 2, minHeight: 46 }}>
        {shown.length === 0 && <div style={{ flex: 1, fontSize: 12, color: t.textFaint, textAlign: 'center', padding: 12 }}>Nothing here.</div>}
        {shown.map(b => <Block key={b.key} t={t} b={b} color={tierColor(t, basis, tier, b.kind)} fmt={fmt} share={sum > 0 ? b.value / sum : 0} selected={b.key === selected} onClick={() => onSelect(b.key)} />)}
      </div>
    </section>
  )
}

/** The block drilled into at a tier: the one clicked, else the largest. */
function pick(rows: PyramidBlock[], chosen: string | null): string | null {
  return rows.find(r => r.key === chosen)?.key ?? rows[0]?.key ?? null
}

export function PyramidPanel({ t, phone, f }: { t: T; phone: boolean; f: Filters }) {
  const [basis, setBasis] = useState<Basis>('route')
  const [kind, setKind] = useState<Kind>('gbps')
  const [country, setCountry] = useState<string | null>(null)
  const [city, setCity] = useState<string | null>(null)
  const metric = metricOf(basis, kind, f.unit)
  const { data, error, loading } = useFetch<DemandPyramid>(() => api.getPyramid(query(f, { metric })),
    [metric, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const fmt = fmtOf(metric.endsWith('fp') ? 'fp' : 'gbps')
  const countryKey = data ? pick(data.countries, country) : null
  const cities = (data?.cities ?? []).filter(c => c.parent === countryKey)
  const cityKey = pick(cities, city)
  const blocks = (data?.blocks ?? []).filter(b => b.parent === cityKey)
  const countryLabel = data?.countries.find(c => c.key === countryKey)?.label ?? ''
  const cityLabel = cities.find(c => c.key === cityKey)?.label ?? ''
  const total = data?.total.value ?? 0
  const overlap = basis === 'route'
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
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !data && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && data.countries.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>No counted demand in this window.</div>}
      {data && data.countries.length > 0 && (
        <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12, display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
          <div style={{ width: `${Math.round((phone ? PHONE_WIDTHS[0] : WIDTHS[0]) * 100)}%`, minWidth: 0 }}>
            <div style={{ fontSize: 11, color: t.textMuted, textAlign: 'center' }}><b style={{ color: t.text }}>Total demand</b> · {data.total.deals} deal{data.total.deals === 1 ? '' : 's'}</div>
            <div style={{ background: tierColor(t, basis, 0), color: '#fff', borderRadius: 4, padding: '8px 6px', textAlign: 'center', fontSize: 15, fontWeight: 800, minHeight: 46, boxSizing: 'border-box' }}>{fmt(total)}</div>
          </div>
          <Tier t={t} basis={basis} tier={1} title="Country pair" note="all" rows={data.countries} selected={countryKey} onSelect={k => { setCountry(k); setCity(null) }} fmt={fmt} phone={phone} />
          <Tier t={t} basis={basis} tier={2} title="City pair" note={`in ${countryLabel}`} rows={cities} selected={cityKey} onSelect={setCity} fmt={fmt} phone={phone} />
          <Tier t={t} basis={basis} tier={3} title="Wet segments + country backhaul" note={`for ${cityLabel}`} rows={blocks} selected={null} onSelect={() => undefined} fmt={fmt} phone={phone} overlaps={overlap} />
          <ul style={{ display: 'flex', gap: 14, flexWrap: 'wrap', margin: 0, padding: 0, listStyle: 'none', fontSize: 11, color: t.textMuted }}>
            <li><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: basisColor(t, basis), marginRight: 5 }} />Wet segment, country pair, city pair</li>
            <li><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: t.green, marginRight: 5 }} />Country backhaul total (all terrestrial in that country)</li>
          </ul>
          <div style={{ fontSize: 11.5, color: t.textFaint, alignSelf: 'stretch' }}>
            {overlap
              ? 'RouteWise: the first three tiers each add up to the total (every circuit counted once). The bottom tier overlaps: a circuit shows in full under every wet segment and every country’s backhaul it uses, so it reads “how much of what we sell rides this”, and does not add up.'
              : 'SegmentWise: every tier adds up to the SegmentWise total — each segment a circuit uses is counted (a protect path adds its own), wet segments one by one and terrestrial backhaul together per country.'}
            {' '}Cable systems are not a tier: a system (the legacy rings especially) can span several country pairs. Click a block to see what is inside it.
          </div>
        </div>
      )}
    </div>
  )
}
