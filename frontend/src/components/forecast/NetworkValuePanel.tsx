/**
 * The Network value view of Analytics (business-rules BR-101): the best way to consume the capacity we hold, against the demand we actually have.
 *
 * Capacity lives on segments, but customers buy circuits between two countries, and a circuit uses a slice of every segment on its route. So capacity
 * used by one route cannot be used by another. The server solves it as a linear programme, twice:
 *   PERFECTLY OPTIMAL  the best the network could earn if demand were there, limited only by a share of the TeleGeography market per country pair;
 *   DEMAND PROFILE     the best it can earn from the probability-weighted pipeline we really have, choosing the routes itself;
 * and the GAP between the two, by country pair, says where to drive more demand. For each segment it also gives what is used, what is stranded (left
 * idle by the best allocation) and its shadow price, what one more Gbps there would earn. Capacity is Free now plus scheduled builds by the chosen
 * quarter; value is the TeleGeography price at a reference size, in USD a year; protected circuits take two routes and are worth a multiplier (Settings).
 */
// Where it sits: the "Network value" view of AnalyticsTab. It asks /forecast/network-value for the chosen quarter with the shared slice and bands. The
// map has its own Network value mode (DemandMapControls) that reads the same answer. Nothing is computed here: only sorted, filtered and drawn.
import { useState } from 'react'
import { api } from '../../api/client'
import type { NetworkValue, NvCase, NvPair, NvRoute, NvRouteSeg, NvSegment, NvStranding } from '../../types'
import { useTheme } from '../../theme'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtUsd } from './Asv'
import { fmtGbps, quarterOptions } from './forecastUi'
import { Hint } from './Hint'
import { useFetch } from './useFetch'
import { inputStyle } from '../fullViewChrome'

type T = ReturnType<typeof useTheme>
type Show = 'pairs' | 'segments' | 'stranding' | 'unpriced'
type CaseId = 'perfect' | 'demand'

const CASE_LABEL: Record<CaseId, string> = { perfect: 'Perfectly optimal', demand: 'Demand profile' }
const pctOf = (v: number, whole: number) => (whole > 0 ? `${Math.round((v / whole) * 100)}%` : '—')
const per = (v: number) => `${fmtUsd(v)} per Gbps a year`

function Card({ t, label, value, sub, tone, hint }: { t: T; label: string; value: string; sub?: string; tone: string; hint?: string }) {
  return (
    <div style={{ flex: '1 1 190px', minWidth: 170, border: `1px solid ${t.border}`, borderLeft: `3px solid ${tone}`, borderRadius: 8, background: t.bgCard, padding: '9px 12px' }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'flex', gap: 5, alignItems: 'center' }}>{label}{hint && <Hint text={hint} />}</div>
      <div style={{ fontSize: 21, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: t.textMuted }}>{sub}</div>}
    </div>
  )
}

// The four numbers that matter: what each case earns, the gap, and how much capacity is left idle by the best allocation.
function Headline({ t, d }: { t: T; d: NetworkValue }) {
  const p = d.stranding.perfect.max_value, m = d.stranding.demand.max_value
  return (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
      <Card t={t} label="Perfectly optimal" value={`${fmtUsd(p.value)} a year`} tone={t.green} sub={`${fmtGbps(p.carried_gbps)} carried on segments · ${p.stranded_segments} segments idle`}
        hint="The most the capacity could earn if demand were there, limited only by the market (a share of TeleGeography's used capacity per sub-region pair)." />
      <Card t={t} label="Demand profile" value={`${fmtUsd(m.value)} a year`} tone={t.blue} sub={`${pctOf(m.value, p.value)} of perfect · ${m.stranded_segments} segments idle`}
        hint="The most the capacity can earn from the probability-weighted pipeline we have, with the routes chosen to suit." />
      <Card t={t} label="Gap to drive" value={`${fmtUsd(Math.max(0, p.value - m.value))} a year`} tone={t.orange} sub="what demand we don't have is leaving on the table"
        hint="Perfect less Demand profile. The country pairs table shows where it sits." />
    </div>
  )
}

// A little bar, sized by `share` (0 to 1), for the gap and fill columns.
function Bar({ t, share, color }: { t: T; share: number; color: string }) {
  return <span aria-hidden style={{ display: 'block', height: 7, width: 80, background: t.border, borderRadius: 4, overflow: 'hidden' }}><span style={{ display: 'block', height: '100%', width: `${Math.min(1, Math.max(0, share)) * 100}%`, background: color }} /></span>
}

const head = (t: T): React.CSSProperties => ({ textAlign: 'right', padding: '5px 8px', fontSize: 11, fontWeight: 700, color: t.textFaint, borderBottom: `1px solid ${t.border}`, textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' })
const cell = (t: T): React.CSSProperties => ({ textAlign: 'right', padding: '5px 8px', fontSize: 12, color: t.text, borderBottom: `1px solid ${t.border}`, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' })

// A route's segments in order, wet ones in the text colour and terrestrial backhaul fainter, joined by arrows.
function SegmentChain({ t, segs }: { t: T; segs: NvRouteSeg[] }) {
  return (
    <span style={{ fontSize: 11.5, lineHeight: 1.6 }}>
      {segs.map((s, i) => (
        <span key={s.id + i}>
          {i > 0 && <span style={{ color: t.textFaint }}> › </span>}
          <span title={s.system} style={{ color: s.kind === 'wet' ? t.text : t.textFaint, fontWeight: s.kind === 'wet' ? 600 : 400 }}>{s.name}</span>
        </span>
      ))}
    </span>
  )
}

// One route: where it runs, how much it carries and what it is worth, the cables it is on, the segments in order (and the diverse protect route).
function RouteRow({ t, r }: { t: T; r: NvRoute }) {
  return (
    <div style={{ padding: '6px 0', borderTop: `1px solid ${t.border}` }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline', fontSize: 12.5 }}>
        <b style={{ color: t.text }}>{r.a_label} → {r.z_label}</b>
        <span style={{ fontWeight: 700 }}>{fmtGbps(r.gbps)}</span>
        <span style={{ color: t.textMuted }}>{fmtUsd(r.value)}/yr · {Math.round(r.km).toLocaleString()} km</span>
        {r.protect_segments && <span style={{ fontSize: 10.5, fontWeight: 700, color: t.pink, border: `1px solid ${t.pink}66`, borderRadius: 10, padding: '1px 7px' }}>PROTECTED</span>}
      </div>
      {r.systems.length > 0 && (
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', margin: '3px 0' }}>
          {r.systems.map(x => <span key={x} style={{ fontSize: 10.5, fontWeight: 700, color: t.blue, background: t.blue + '1f', border: `1px solid ${t.blue}55`, borderRadius: 10, padding: '1px 8px' }}>{x}</span>)}
        </div>
      )}
      <SegmentChain t={t} segs={r.segments} />
      {r.protect_segments && <div style={{ marginTop: 2 }}><span style={{ fontSize: 11, color: t.textFaint }}>protect path ({Math.round(r.protect_km ?? 0).toLocaleString()} km): </span><SegmentChain t={t} segs={r.protect_segments} /></div>}
    </div>
  )
}

// The routes one case would use for a country pair.
function CaseRoutes({ t, title, c, empty }: { t: T; title: string; c: NvCase; empty: string }) {
  return (
    <div style={{ flex: '1 1 420px', minWidth: 300 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 2 }}>{title}</div>
      {c.routes.length === 0 ? <div style={{ fontSize: 12, color: t.textFaint, padding: '4px 0' }}>{empty}</div> : c.routes.map((r, i) => <RouteRow key={i} t={t} r={r} />)}
      {c.routes.length > 0 && c.gbps - c.routes.reduce((n, r) => n + r.gbps, 0) > 0.5 && <div style={{ fontSize: 11, color: t.textFaint }}>…and smaller routes making up the rest.</div>}
    </div>
  )
}

// What a pair's price means in plain words: per Gbps a year, and the monthly circuit price it comes from and whether that is an estimate.
function priceTip(p: NvPair, refGbps: number): string {
  if (!p.price_monthly) return per(p.value_per_gbps)
  const basis = p.price_estimated ? ', estimated from the region-pair average or an older / scaled price.' : '.'
  return per(p.value_per_gbps) + '. The price file gives ' + Math.round(p.price_monthly).toLocaleString() + ' USD a month for one circuit of ' + refGbps + 'G' + basis
}

// Country pairs, biggest gap in money first: the top rows are where to drive more demand.
function PairsTable({ t, pairs, filter, refGbps }: { t: T; pairs: NvPair[]; filter: string; refGbps: number }) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const toggle = (k: string) => setOpen(prev => {
    const next = new Set(prev)
    if (next.has(k)) {
      next.delete(k)
    } else {
      next.add(k)
    }
    return next
  })
  const rows = pairs.filter(p => !filter || p.label.toLowerCase().includes(filter)).sort((a, b) => b.gap_value - a.gap_value)
  const top = Math.max(...rows.map(r => r.gap_value), 1e-9)
  const h = head(t), c = cell(t)
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 880 }}>
        <thead><tr>
          <th style={{ ...h, textAlign: 'left' }}>Country pair <Hint text="Click a pair to see the optimal routes it would use, with their cables and segments, for the perfect case and the demand profile." /></th><th style={h}>Worth / Gbps</th><th style={h}>Perfect</th><th style={h}>Demand profile</th><th style={h}>Pipeline (weighted)</th>
          <th style={h}>Gap</th><th style={{ ...h, textAlign: 'left' }}>Gap in money</th>
        </tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={7} style={{ ...c, textAlign: 'left', color: t.textFaint }}>No country pair matches.</td></tr>}
          {rows.map(p => {
            const isOpen = open.has(p.pair)
            const row = (
              <tr key={p.pair} onClick={() => toggle(p.pair)} style={{ cursor: 'pointer', background: isOpen ? t.bgDeep : 'transparent' }}>
                <td style={{ ...c, textAlign: 'left', fontWeight: 700 }}>
                  <button type="button" aria-expanded={isOpen} aria-label={`Routes for ${p.label}`} onClick={e => { e.stopPropagation(); toggle(p.pair) }}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: t.textFaint, fontSize: 11, padding: '0 6px 0 0', fontFamily: 'inherit' }}>{isOpen ? '▾' : '▸'}</button>{p.label}
                </td>
                <td style={c} title={priceTip(p, refGbps)}>{fmtUsd(p.value_per_gbps)}{p.price_estimated && <div title="No latest price for this exact pair, so the region-pair average (or an older / scaled price) is used." style={{ fontSize: 10.5, color: t.textFaint }}>regional est.</div>}</td>
                <td style={c}>{p.routes_available === 0 ? <span title="No on-net route joins these two countries within the longest-detour limit." style={{ color: t.textFaint }}>no route</span> : fmtGbps(p.perfect.gbps)}{p.perfect.protected_gbps > 0.5 && <span style={{ color: t.textFaint }}> ({fmtGbps(p.perfect.protected_gbps)} prot.)</span>}<div style={{ fontSize: 11, color: t.textFaint }}>{fmtUsd(p.perfect.value)}/yr</div></td>
                <td style={c}>{fmtGbps(p.demand.gbps)}<div style={{ fontSize: 11, color: t.textFaint }}>{fmtUsd(p.demand.value)}/yr</div></td>
                <td style={c}>{fmtGbps(p.pipeline_gbps)}</td>
                <td style={{ ...c, fontWeight: 700, color: p.gap_gbps > 0.5 ? t.orange : t.textMuted }}>{p.gap_gbps > 0.5 ? '+' : ''}{fmtGbps(p.gap_gbps)}</td>
                <td style={{ ...c, textAlign: 'left' }}><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Bar t={t} share={p.gap_value / top} color={t.orange} />{fmtUsd(p.gap_value)}</span></td>
              </tr>
            )
            if (!isOpen) return row
            return [row, (
              <tr key={p.pair + ':routes'}>
                <td colSpan={7} style={{ padding: '4px 16px 12px 28px', background: t.bgDeep, borderBottom: `1px solid ${t.border}` }}>
                  <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                    <CaseRoutes t={t} title="Perfectly optimal routes" c={p.perfect} empty="No capacity is allocated to this pair in the perfect case." />
                    <CaseRoutes t={t} title="Demand profile routes" c={p.demand} empty="No pipeline for this pair, so no routes are used." />
                  </div>
                </td>
              </tr>
            )]
          })}
        </tbody>
      </table>
    </div>
  )
}

// The colour of a segment's fill: green when it is full, blue when it is well used, orange when a lot is left idle.
function fillColor(t: T, share: number): string {
  if (share > 0.98) return t.green
  return share > 0.4 ? t.blue : t.orange
}

// The pipeline the allocation cannot use, pair by pair with the biggest first, so a large total can be traced to the pairs behind it.
function UnpricedTable({ t, rows, total, filter, suspects, refGbps }: { t: T; rows: NetworkValue['pipeline_unpriced']; total: number; filter: string; suspects: NonNullable<NetworkValue['suspect_prices']>; refGbps: number }) {
  const shown = rows.filter(r => !filter || `${r.label} ${r.reason}`.toLowerCase().includes(filter))
  const top = Math.max(...shown.map(r => r.gbps), 1e-9)
  const h = head(t), c = cell(t)
  return (
    <>
      {suspects.length > 0 && (
        <div style={{ border: `1px solid ${t.orange}66`, borderRadius: 8, background: t.bgCard, padding: '8px 12px', marginBottom: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: t.orange, marginBottom: 4 }}>⚠ Prices that look wrong, so they are not used <Hint text="A country pair whose price per Gbps is far out of line with every other pair is treated as a mistake in the price data (or a bad region-pair average) and left out, so it cannot soak up capacity. Check these pairs in the price file." /></div>
          {suspects.map(s => (
            <div key={s.pair} style={{ fontSize: 12.5, color: t.text, padding: '2px 0' }}>
              <b>{s.label}</b> · {Math.round(s.price_monthly).toLocaleString()} USD a month for one {refGbps}G circuit = {fmtUsd(s.value_per_gbps)} per Gbps a year{s.estimated ? ' (estimated from the region-pair average)' : ''}{s.pipeline_gbps > 0 ? ' · ' + fmtGbps(s.pipeline_gbps) + ' of pipeline' : ''}
            </div>
          ))}
        </div>
      )}
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 760 }}>
        <thead><tr>
          <th style={{ ...h, textAlign: 'left' }}>#</th><th style={{ ...h, textAlign: 'left' }}>Country pair</th><th style={h}>Pipeline (weighted)</th>
          <th style={{ ...h, textAlign: 'left' }}>Share of what is left out</th><th style={{ ...h, textAlign: 'left' }}>Why it is left out</th>
        </tr></thead>
        <tbody>
          {shown.length === 0 && <tr><td colSpan={5} style={{ ...c, textAlign: 'left', color: t.textFaint }}>{rows.length === 0 ? 'Nothing is left out: every pipeline pair has a price and on-net capacity reaching both countries.' : 'No country pair matches.'}</td></tr>}
          {shown.map((r, i) => (
            <tr key={r.pair}>
              <td style={{ ...c, textAlign: 'left', color: t.textFaint }}>{i + 1}</td>
              <td style={{ ...c, textAlign: 'left', fontWeight: 700 }}>{r.label}</td>
              <td style={c}>{fmtGbps(r.gbps)}</td>
              <td style={{ ...c, textAlign: 'left' }}><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Bar t={t} share={r.gbps / top} color={t.orange} />{total > 0 ? Math.round(r.gbps / total * 100) : 0}%</span></td>
              <td style={{ ...c, textAlign: 'left', color: t.textMuted }}>{r.reason}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  )
}

// Segments: what the chosen case uses, what it leaves stranded, and what one more Gbps there would earn.
function SegmentsTable({ t, segs, which, filter, onlyStranded }: { t: T; segs: NvSegment[]; which: CaseId; filter: string; onlyStranded: boolean }) {
  const rows = segs.filter(s => (!filter || `${s.name} ${s.system} ${s.id}`.toLowerCase().includes(filter)) && (!onlyStranded || s[which].stranded > 0.5))
    .sort((a, b) => b[which].shadow - a[which].shadow || b[which].stranded - a[which].stranded).slice(0, 200)
  const h = head(t), c = cell(t)
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 820 }}>
        <thead><tr>
          <th style={{ ...h, textAlign: 'left' }}>Segment</th><th style={h}>Capacity</th><th style={h}>Used</th><th style={{ ...h, textAlign: 'left' }}>Fill</th><th style={h}>Stranded</th>
          <th style={h} title="What one more Gbps on this segment would earn, USD a year">Shadow value</th>
        </tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={6} style={{ ...c, textAlign: 'left', color: t.textFaint }}>No segment matches.</td></tr>}
          {rows.map(s => {
            const k = s[which]
            const share = s.capacity_gbps > 0 ? k.used / s.capacity_gbps : 0
            return (
              <tr key={s.id}>
                <td style={{ ...c, textAlign: 'left' }}><b>{s.name}</b><div style={{ fontSize: 11, color: t.textFaint }}>{s.system} · {s.kind}</div></td>
                <td style={c}>{fmtGbps(s.capacity_gbps)}</td>
                <td style={c}>{fmtGbps(k.used)}</td>
                <td style={{ ...c, textAlign: 'left' }}><span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Bar t={t} share={share} color={fillColor(t, share)} />{Math.round(share * 100)}%</span></td>
                <td style={{ ...c, color: k.stranded > 0.5 ? t.orange : t.textFaint, fontWeight: k.stranded > 0.5 ? 700 : 400 }}>{fmtGbps(k.stranded)}</td>
                <td style={{ ...c, fontWeight: k.shadow > 0 ? 700 : 400, color: k.shadow > 0 ? t.text : t.textFaint }}>{k.shadow > 0 ? `${fmtUsd(k.shadow)} / Gbps` : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// "Is it better to leave some segments stranded?": the most valuable allocation against the one that strands least, for one case.
function StrandCompare({ t, name, s, d }: { t: T; name: string; s: NvStranding; d: NetworkValue }) {
  const cost = s.cost_of_avoiding_stranding
  const better = cost > 1
  const col = (title: string, x: NvStranding['max_value']) => (
    <div style={{ flex: 1, minWidth: 200 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</div>
      <div style={{ fontSize: 18, fontWeight: 800, color: t.text }}>{fmtUsd(x.value)} a year</div>
      <div style={{ fontSize: 12, color: t.textMuted }}>{x.stranded_segments} segments idle · {fmtGbps(x.stranded_gbps)} stranded</div>
    </div>
  )
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <b style={{ color: t.text }}>{name}</b>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>{col('Most valuable', s.max_value)}{col('Least stranded', s.min_stranded)}</div>
      <div style={{ fontSize: 12.5, color: better ? t.orange : t.green, fontWeight: 600 }}>
        {better ? `Leaving the idle segments idle is worth ${fmtUsd(cost)} a year more than filling every segment it can.` : 'Filling every segment it can costs nothing here: the best allocation strands as little as possible.'}
      </div>
      {d.params.protection_multiplier > 0 && <div style={{ fontSize: 11.5, color: t.textFaint }}>Protected circuits take two routes and are worth {d.params.protection_multiplier}× per Gbps (Settings), so unprotected ones usually win.</div>}
    </div>
  )
}

export function NetworkValuePanel({ f }: { f: Filters }) {
  const t = useTheme()
  const [quarter, setQuarter] = useState('')
  const [show, setShow] = useState<Show>('pairs')
  const [which, setWhich] = useState<CaseId>('demand')
  const [filter, setFilter] = useState('')
  const [onlyStranded, setOnlyStranded] = useState(false)
  const { data, error, loading } = useFetch<NetworkValue>(() => api.getNetworkValue(query(f, quarter ? { quarter } : {})),
    [quarter, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const chip = (on: boolean): React.CSSProperties => ({ padding: '4px 12px', borderRadius: 14, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted })
  const q = filter.trim().toLowerCase()
  const shown = data
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <select aria-label="Capacity and pipeline up to" value={quarter} onChange={e => setQuarter(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
          <option value="">Default horizon</option>{quarterOptions(12).map(x => <option key={x} value={x}>Up to {x}</option>)}
        </select>
        {(['pairs', 'segments', 'stranding', 'unpriced'] as Show[]).map(s => <button key={s} type="button" aria-pressed={show === s} onClick={() => setShow(s)} style={chip(show === s)}>{{ pairs: 'Country pairs', segments: 'Segments', stranding: 'Is stranding better?', unpriced: `Left out (${(shown?.pipeline_unpriced?.length ?? 0) + (shown?.suspect_prices?.length ?? 0)})` }[s]}</button>)}
        {show === 'segments' && (['perfect', 'demand'] as CaseId[]).map(c => <button key={c} type="button" aria-pressed={which === c} onClick={() => setWhich(c)} style={chip(which === c)}>{CASE_LABEL[c]}</button>)}
        {(show === 'pairs' || show === 'segments' || show === 'unpriced') && <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter…" style={{ ...inputStyle(t), flex: '1 1 160px', maxWidth: 260 }} />}
        {show === 'segments' && <label style={{ fontSize: 12, color: t.textMuted, display: 'inline-flex', gap: 5, alignItems: 'center' }}><input type="checkbox" checked={onlyStranded} onChange={e => setOnlyStranded(e.target.checked)} /> Stranded only</label>}
        <Hint text="The best way to consume the capacity we hold. Capacity is Free now plus scheduled builds by the chosen quarter (on-net segments: owned, consortium, IRU). Perfectly optimal is limited only by a share of the market per country pair; Demand profile by the probability-weighted pipeline. A circuit must run between two different countries along a simple route, no more than the longest detour times the shortest. All capacity is treated as costing the same. Levers are in Settings → Network value." />
      </div>
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !shown && <div style={{ fontSize: 12.5, color: t.textFaint }}>Working out the best allocation…</div>}
      {shown && !shown.ready && <div style={{ fontSize: 12.5, color: t.orange }}>{shown.message}</div>}
      {shown?.ready && (
        <>
          <Headline t={t} d={shown} />
          {shown.notes.map(n => <div key={n} style={{ fontSize: 11.5, color: t.orange }}>⚠ {n}{(n.includes('cannot price or carry') || n.includes('look wrong')) && <> <button type="button" onClick={() => setShow('unpriced')} style={{ background: 'none', border: 'none', color: t.orange, textDecoration: 'underline', cursor: 'pointer', fontSize: 11.5, fontFamily: 'inherit', padding: 0 }}>See which pairs</button></>}</div>)}
          {show === 'unpriced' && <UnpricedTable t={t} rows={shown.pipeline_unpriced ?? []} total={shown.pipeline_unpriced_gbps} filter={q} suspects={shown.suspect_prices ?? []} refGbps={shown.params.reference_gbps} />}
          {show === 'pairs' && <PairsTable t={t} pairs={shown.pairs} filter={q} refGbps={shown.params.reference_gbps} />}
          {show === 'segments' && <SegmentsTable t={t} segs={shown.segments} which={which} filter={q} onlyStranded={onlyStranded} />}
          {show === 'stranding' && (
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 380px' }}><StrandCompare t={t} name="Perfectly optimal" s={shown.stranding.perfect} d={shown} /></div>
              <div style={{ flex: '1 1 380px' }}><StrandCompare t={t} name="Demand profile" s={shown.stranding.demand} d={shown} /></div>
            </div>
          )}
          <div style={{ fontSize: 11, color: t.textFaint }}>{shown.routes_considered.toLocaleString()} routes and {shown.options_considered.toLocaleString()} options considered · {shown.params.reference_gbps}G reference · protected = {shown.params.protection_multiplier}× · market share {Math.round(shown.params.market_share * 100)}%</div>
        </>
      )}
    </div>
  )
}
