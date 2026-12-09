/**
 * The Segment use tab of Analytics — how a segment is CONSUMED, and which segments are consumed TOGETHER (business-rules BR-93, BR-94).
 *
 * SegmentWise demand on a segment is everything that runs over it, but not all of it is demand FOR it. Of the demand on Singapore ↔ Philippines,
 * a Singapore ↔ Philippines circuit is END TO END (the customer wants that very pair), a Singapore ↔ Japan circuit is ONE END (it starts here and
 * goes on past the segment), and an Indonesia ↔ Japan circuit passing over it is THROUGH (transit). The same demand is then shown by the
 * circuits' end-to-end city, country and sub-region pair. Below it, AFFINITY: the segments the same circuits use together, the demand they
 * share and why — segments that share most of their demand have to be planned together, or capacity is stranded.
 */
import { useState } from 'react'
import { api } from '../../api/client'
import type { AffinityPair, DemandView, SegmentUse, SegmentUseClass, SegmentUseRow, SegmentAffinity } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle } from '../fullViewChrome'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtFp, fmtGbps } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>
type Level = 'city_pair' | 'country_pair' | 'subregion_pair'

const LEVEL_LABEL: Record<Level, string> = { city_pair: 'City pair (market)', country_pair: 'Country pair', subregion_pair: 'Sub-region pair' }
const CLASS_LABEL: Record<SegmentUseClass, string> = { end_to_end: 'End to end', one_end: 'One end (onward)', through: 'Through (transit)' }
const CLASS_HELP: Record<SegmentUseClass, string> = {
  end_to_end: 'both ends of the circuit are this segment’s two ends — demand FOR this segment',
  one_end: 'the circuit starts at one end of this segment and goes on past it — onward demand',
  through: 'neither end of the circuit is at this segment — it only passes over it',
}
const CLASSES: SegmentUseClass[] = ['end_to_end', 'one_end', 'through']

function classColor(t: T, c: SegmentUseClass): string {
  return { end_to_end: t.green, one_end: t.blue, through: t.textFaint }[c]
}

function metricOf(unit: Filters['unit']): string {
  if (unit === 'fp') return 'eq_fp'
  return unit === 'separate' ? 'gbps' : 'eq_gbps'
}

const pct = (v: number) => (v < 0.01 && v > 0 ? '<1%' : `${Math.round(v * 100)}%`)

function ClassBar({ t, use, fmt }: { t: T; use: SegmentUse; fmt: (v: number) => string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div role="img" aria-label="Share of the demand on this segment by how it is consumed" style={{ display: 'flex', height: 26, borderRadius: 6, overflow: 'hidden', border: `1px solid ${t.border}` }}>
        {CLASSES.map(c => use.classes[c] > 0 && (
          <div key={c} title={`${CLASS_LABEL[c]}: ${fmt(use.classes[c])} — ${CLASS_HELP[c]}`}
            style={{ width: `${(use.classes[c] / (use.total || 1)) * 100}%`, background: classColor(t, c), display: 'flex', alignItems: 'center', paddingLeft: 6, color: '#fff', fontSize: 11, fontWeight: 700, overflow: 'hidden', whiteSpace: 'nowrap' }}>
            {pct(use.classes[c] / (use.total || 1))}
          </div>
        ))}
      </div>
      <ul style={{ display: 'flex', gap: 14, flexWrap: 'wrap', margin: 0, padding: 0, listStyle: 'none', fontSize: 11.5, color: t.textMuted }}>
        {CLASSES.map(c => (
          <li key={c} title={CLASS_HELP[c]}><span aria-hidden style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: classColor(t, c), marginRight: 5 }} />
            <b style={{ color: t.text }}>{CLASS_LABEL[c]}</b> {fmt(use.classes[c])}</li>
        ))}
      </ul>
    </div>
  )
}

function PairTable({ t, rows, fmt }: { t: T; rows: SegmentUseRow[]; fmt: (v: number) => string }) {
  const th: React.CSSProperties = { textAlign: 'left', padding: '4px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontWeight: 700, whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { padding: '4px 8px', borderBottom: `1px solid ${t.border}`, color: t.text }
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 560, width: '100%' }}>
        <thead><tr><th style={th}>Circuits between</th><th style={th}>How it uses this segment</th><th style={th}>Share</th><th style={{ ...th, textAlign: 'right' }}>Demand</th><th style={{ ...th, textAlign: 'right' }}>Deals</th></tr></thead>
        <tbody>
          {rows.slice(0, 40).map(r => (
            <tr key={r.label}>
              <td style={td}><b>{r.label}</b></td>
              <td style={td}><span style={{ color: classColor(t, r.class), fontWeight: 700 }}>{CLASS_LABEL[r.class]}</span></td>
              <td style={td}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span aria-hidden style={{ display: 'inline-block', height: 8, width: 90, background: t.border, borderRadius: 4, overflow: 'hidden' }}>
                    <span style={{ display: 'block', height: '100%', width: `${r.share * 100}%`, background: classColor(t, r.class) }} />
                  </span>
                  <span style={{ minWidth: 34, fontVariantNumeric: 'tabular-nums' }}>{pct(r.share)}</span>
                </span>
              </td>
              <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(r.value)}</td>
              <td style={{ ...td, textAlign: 'right' }}>{r.deals}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Consumption({ t, f, segment, fmt }: { t: T; f: Filters; segment: string; fmt: (v: number) => string }) {
  const [level, setLevel] = useState<Level>('city_pair')
  const metric = metricOf(f.unit)
  const { data, error, loading } = useFetch<SegmentUse>(() => api.getSegmentUse(query(f, { segment_id: segment, metric })),
    [segment, metric, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const chip = (on: boolean): React.CSSProperties => ({ padding: '3px 10px', borderRadius: 14, fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !data && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && (
        <>
          <div style={{ fontSize: 12.5, color: t.textMuted }}>
            <b style={{ color: t.text }}>{data.segment.name}</b> · {data.segment.system} · {data.segment.kind === 'wet' ? 'wet' : 'terrestrial'} · {data.segment.start.place} ↔ {data.segment.end.place} ·{' '}
            <b style={{ color: t.text }}>{fmt(data.total)}</b> consumed by {data.deals} deal{data.deals === 1 ? '' : 's'}
          </div>
          {data.total > 0 ? <ClassBar t={t} use={data} fmt={fmt} /> : <div style={{ fontSize: 12.5, color: t.textFaint }}>Nothing uses this segment in this window.</div>}
          <div role="group" aria-label="Consumed by pair level" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5, color: t.textMuted }}>
            Consumed by the circuits’ end-to-end
            {(Object.keys(LEVEL_LABEL) as Level[]).map(l => <button key={l} type="button" aria-pressed={level === l} onClick={() => setLevel(l)} style={chip(level === l)}>{LEVEL_LABEL[l]}</button>)}
          </div>
          <PairTable t={t} rows={data.levels[level]} fmt={fmt} />
        </>
      )}
    </div>
  )
}

function RelationChip({ t, r }: { t: T; r: AffinityPair['relation'] }) {
  const color = { 'in series': t.blue, 'protect pair': t.pink, 'same routes': t.orange }[r]
  const text = { 'in series': 'in series — adjacent on one path', 'protect pair': 'protect pair — primary and its diverse path', 'same routes': 'same routes — not adjacent' }[r]
  return <span style={{ color, fontWeight: 700, fontSize: 11.5 }}>{text}</span>
}

function AffinityTable({ t, rows, fmt, focus, onFocus }: { t: T; rows: AffinityPair[]; fmt: (v: number) => string; focus: string; onFocus: (id: string) => void }) {
  const th: React.CSSProperties = { textAlign: 'left', padding: '4px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontWeight: 700, whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { padding: '5px 8px', borderBottom: `1px solid ${t.border}`, color: t.text, verticalAlign: 'top' }
  const link: React.CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 700, fontSize: 12, textAlign: 'left' }
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 820, width: '100%' }}>
        <thead><tr><th style={th}>Segments used together</th><th style={{ ...th, textAlign: 'right' }}>Shared demand</th><th style={th}>Each one’s share</th><th style={th}>Relation</th><th style={th}>Why — the circuits behind it</th></tr></thead>
        <tbody>
          {rows.map(r => {
            const together = Math.max(r.share_a, r.share_b) >= 0.5
            return (
              <tr key={`${r.a.id}|${r.b.id}`}>
                <td style={td}>
                  {[r.a, r.b].map((sg, i) => (
                    <div key={sg.id}>{i === 1 && <span style={{ color: t.textFaint }}>+ </span>}
                      <button type="button" onClick={() => onFocus(sg.id)} style={{ ...link, color: sg.id === focus ? t.text : t.blue }} title="Show how this segment is consumed">{sg.name}</button>
                      <span style={{ color: t.textFaint }}> · {sg.system}</span></div>
                  ))}
                  {together && <div style={{ color: t.orange, fontWeight: 700, fontSize: 11 }}>plan together</div>}
                </td>
                <td style={{ ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}><b>{fmt(r.shared)}</b><div style={{ color: t.textFaint, fontSize: 11 }}>{r.deals} deal{r.deals === 1 ? '' : 's'}</div></td>
                <td style={td}>
                  <div>{pct(r.share_a)} of {r.a.name}</div><div>{pct(r.share_b)} of {r.b.name}</div>
                  <div style={{ color: t.textFaint, fontSize: 11 }}>that much is stranded if the other is not there</div>
                </td>
                <td style={td}><RelationChip t={t} r={r.relation} /></td>
                <td style={td}>{r.why.map(w => <div key={w.label}>{w.label} <span style={{ color: t.textFaint }}>{fmt(w.value)}</span></div>)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Affinity({ t, f, segment, fmt, onFocus }: { t: T; f: Filters; segment: string; fmt: (v: number) => string; onFocus: (id: string) => void }) {
  const [wet, setWet] = useState(true)
  const [scope, setScope] = useState<'this' | 'all'>('this')
  const metric = metricOf(f.unit)
  const { data, error, loading } = useFetch<SegmentAffinity>(() => api.getSegmentAffinity(query(f, { metric, wet_only: String(wet), segment_id: scope === 'this' ? segment : '', limit: 30, min_share: 0.1 })),
    [segment, scope, wet, metric, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const chip = (on: boolean): React.CSSProperties => ({ padding: '3px 10px', borderRadius: 14, fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5, color: t.textMuted }}>
        Show
        <button type="button" aria-pressed={scope === 'this'} onClick={() => setScope('this')} style={chip(scope === 'this')}>This segment’s partners</button>
        <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')} style={chip(scope === 'all')}>Every pair</button>
        <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center', marginLeft: 8 }}>
          <input type="checkbox" checked={wet} onChange={e => setWet(e.target.checked)} /> Wet segments only (backhaul is mostly in series by construction)
        </label>
      </div>
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !data && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && data.pairs.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>No segment shares at least 10% of its demand with another{scope === 'this' ? ' (try Every pair)' : ''}.</div>}
      {data && data.pairs.length > 0 && <AffinityTable t={t} rows={data.pairs} fmt={fmt} focus={segment} onFocus={onFocus} />}
      {data && data.count > data.pairs.length && <div style={{ fontSize: 11.5, color: t.textFaint }}>The {data.pairs.length} largest of {data.count} pairs.</div>}
    </div>
  )
}

export function SegmentUsePanel({ t, f, focus, onFocus }: { t: T; phone: boolean; f: Filters; focus: string | null; onFocus: (id: string | null) => void }) {
  const [filter, setFilter] = useState('')
  const segs = useFetch<DemandView>(() => api.getDemand(query(f, { group_by: 'segment', limit: 300 })),
    [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const groups = (segs.data?.groups ?? []).filter(g => !filter.trim() || g.label.toLowerCase().includes(filter.trim().toLowerCase()))
  const segment = focus ?? segs.data?.groups[0]?.key ?? null
  const fp = metricOf(f.unit).endsWith('fp')
  const fmt = fp ? fmtFp : fmtGbps
  const head: React.CSSProperties = { margin: '8px 0 0', fontSize: 14, fontWeight: 800, color: t.text }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ fontSize: 12, color: t.textMuted, maxWidth: 900 }}>
        SegmentWise demand on a segment is everything that runs over it — but not all of it is demand <i>for</i> it. See how much is the segment’s own end-to-end demand, how much is
        onward demand that starts at one of its ends, and how much only passes through; and which segments the same circuits use together, so they are planned together.
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input aria-label="Find a segment" placeholder="Find a segment…" value={filter} onChange={e => setFilter(e.target.value)} style={{ ...inputStyle(t), flex: '0 1 200px' }} />
        <select aria-label="Segment" value={segment ?? ''} onChange={e => onFocus(e.target.value || null)} style={{ ...inputStyle(t), flex: '1 1 320px' }}>
          {groups.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
          {segment && !groups.some(g => g.key === segment) && <option value={segment}>{segment}</option>}
        </select>
      </div>
      {segs.error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {segs.error}</div>}
      {segment ? (
        <>
          <h3 style={head}>How this segment is consumed</h3>
          <Consumption t={t} f={f} segment={segment} fmt={fmt} />
          <h3 style={head}>Segment affinity — consumed together</h3>
          <Affinity t={t} f={f} segment={segment} fmt={fmt} onFocus={id => onFocus(id)} />
        </>
      ) : <div style={{ fontSize: 12.5, color: t.textFaint }}>No segment carries demand yet.</div>}
    </div>
  )
}
