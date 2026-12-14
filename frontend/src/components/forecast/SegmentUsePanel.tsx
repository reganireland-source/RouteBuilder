/**
 * The Segment use tab of Analytics — how a segment is CONSUMED, and which segments are consumed TOGETHER (business-rules BR-93, BR-94).
 *
 * SegmentWise demand on a segment is everything that runs over it, but not all of it is demand FOR it. Of the demand on Singapore ↔ Philippines,
 * a Singapore ↔ Philippines circuit is END TO END (the customer wants that very pair), a Singapore ↔ Japan circuit is ONE END (it starts here and
 * goes on past the segment), and an Indonesia ↔ Japan circuit passing over it is THROUGH (transit). The same demand is then shown by the
 * circuits' end-to-end city, country and sub-region pair. Below it, AFFINITY: the segments the same circuits use together, the demand they
 * share and why — segments that share most of their demand have to be planned together, or capacity is stranded.
 *
 * It has two modes. INTERROGATE SEGMENT picks one segment and shows how it is used and which segments go with it. SEGMENT AFFINITY ranks every
 * pair of segments in the network, so the most closely related ones stand out without having to know where to look.
 */
// Where it sits: the "Segment use" view of Analytics (AnalyticsTab mounts it). It reads two server
// answers for one chosen segment: how its demand is consumed (BR-93) and which other segments are
// consumed with it (BR-94). The sums are in backend segment_use.py.
// The picked segment (`focus`) lives in AnalyticsTab, so another view can send you here with a
// segment already chosen.
// Everything here is SegmentWise, because it is about what a segment carries.
import { useMemo, useState } from 'react'
import { api } from '../../api/client'
import type { AffinityPair, CableNode, CableSegment, CableSystem, DemandView, SegmentUse, SegmentUseClass, SegmentUseRow, SegmentAffinity } from '../../types'
import { useTheme } from '../../theme'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtFp, fmtGbps } from './forecastUi'
import { Hint } from './Hint'
import { NavIcon } from './NavIcon'
import { useFetch } from './useFetch'
import { SegmentPicker } from './SegmentPicker'
import { segmentRows } from '../../utils/segmentSearch'

type T = ReturnType<typeof useTheme>
type Level = 'city_pair' | 'country_pair' | 'subregion_pair'

// The three ways to group the circuits that use the segment, by their own end points. "City pair"
// really means a market pair (BR-91).
const LEVEL_LABEL: Record<Level, string> = { city_pair: 'City pair (market)', country_pair: 'Country pair', subregion_pair: 'Sub-region pair' }
// The three classes of use (BR-93), from the point of view of the segment's two ends.
const CLASS_LABEL: Record<SegmentUseClass, string> = { end_to_end: 'End to end', one_end: 'One end (onward)', through: 'Through (transit)' }
const CLASS_HELP: Record<SegmentUseClass, string> = {
  end_to_end: 'both ends of the circuit are this segment’s two ends — demand FOR this segment',
  one_end: 'the circuit starts at one end of this segment and goes on past it — onward demand',
  through: 'neither end of the circuit is at this segment — it only passes over it',
}
const CLASSES: SegmentUseClass[] = ['end_to_end', 'one_end', 'through']

// The same colours the map uses for these three classes.
function classColor(t: T, c: SegmentUseClass): string {
  return { end_to_end: t.green, one_end: t.blue, through: t.textFaint }[c]
}

// Which demand figure to ask for. Fibre pairs, everything as capacity, or (for the "separate" unit)
// lit Gbps only, because a table cell holds one number.
function metricOf(unit: Filters['unit']): string {
  if (unit === 'fp') return 'eq_fp'
  return unit === 'separate' ? 'gbps' : 'eq_gbps'
}

// A share as a percentage. Anything above zero but under 1% shows as "<1%" so it does not read as
// nothing.
const pct = (v: number) => (v < 0.01 && v > 0 ? '<1%' : `${Math.round(v * 100)}%`)

// The bar showing how the segment's demand splits into end to end, one end and through. Each part
// is as wide as its share of the total (`|| 1` avoids dividing by zero).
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

// The circuits behind the demand, grouped by the chosen pair level. Only the first 40 rows are
// shown.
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

// The top half: the class bar and the pair table for one segment. It fetches again when the
// segment, the unit or any demand filter changes.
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

// How two segments relate. In series: next to each other on one path. Protect pair: one is a
// primary and the other its diverse path. Same routes: used by the same circuits but not adjacent.
function RelationChip({ t, r }: { t: T; r: AffinityPair['relation'] }) {
  const color = { 'in series': t.blue, 'protect pair': t.pink, 'same routes': t.orange }[r]
  const text = { 'in series': 'in series — adjacent on one path', 'protect pair': 'protect pair — primary and its diverse path', 'same routes': 'same routes — not adjacent' }[r]
  return <span style={{ color, fontWeight: 700, fontSize: 11.5 }}>{text}</span>
}

// Segments consumed together. `share_a` is the share of segment A's demand that also uses B, so it
// is also what would be stranded if B were not there. If either share is half or more we flag "plan
// together" (BR-94), so capacity is not stranded by planning them apart.
function AffinityTable({ t, rows, fmt, focus, onFocus }: { t: T; rows: AffinityPair[]; fmt: (v: number) => string; focus: string; onFocus: (id: string) => void }) {
  const th: React.CSSProperties = { textAlign: 'left', padding: '4px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontWeight: 700, whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { padding: '5px 8px', borderBottom: `1px solid ${t.border}`, color: t.text, verticalAlign: 'top' }
  const link: React.CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 700, fontSize: 12, textAlign: 'left' }
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 820, width: '100%' }}>
        <thead><tr><th style={th}>Segments used together</th><th style={{ ...th, textAlign: 'right' }}>Shared demand</th><th style={th}>Each one’s share <Hint text="That much of each segment’s demand is stranded if the other one is not there." /></th><th style={th}>Relation</th><th style={th}>Why — the circuits behind it</th></tr></thead>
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

// The bottom half. Wet segments only by default, because backhaul is mostly in series by
// construction and would drown out the interesting pairs. `min_share: 0.1` hides pairs that share
// less than 10% of their demand, and we ask for the 30 largest.
function Affinity({ t, f, segment, fmt, onFocus, onRank }: { t: T; f: Filters; segment: string; fmt: (v: number) => string; onFocus: (id: string) => void; onRank: () => void }) {
  const [wet, setWet] = useState(true)
  const metric = metricOf(f.unit)
  const { data, error, loading } = useFetch<SegmentAffinity>(() => api.getSegmentAffinity(query(f, { metric, wet_only: String(wet), segment_id: segment, limit: 30, min_share: 0.1 })),
    [segment, wet, metric, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5, color: t.textMuted }}>
        <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
          <input type="checkbox" checked={wet} onChange={e => setWet(e.target.checked)} /> Wet segments only
        </label>
        <Hint text="Backhaul is mostly in series by construction, so it would drown out the interesting pairs." />
        <button type="button" onClick={onRank} style={{ background: 'none', border: 'none', color: t.blue, cursor: 'pointer', fontFamily: 'inherit', fontSize: 11.5, padding: 0 }}>Rank every pair in the network →</button>
      </div>
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !data && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && data.pairs.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>No segment shares at least 10% of its demand with this one.</div>}
      {data && data.pairs.length > 0 && <AffinityTable t={t} rows={data.pairs} fmt={fmt} focus={segment} onFocus={onFocus} />}
      {data && data.count > data.pairs.length && <div style={{ fontSize: 11.5, color: t.textFaint }}>The {data.pairs.length} largest of {data.count} pairs.</div>}
    </div>
  )
}

// SEGMENT AFFINITY mode: every pair of segments in the network, stack-ranked, so the most closely related ones are at the top. Two ways to rank:
// by the demand the pair SHARES (the big ones to plan together first) or by how TIGHTLY TIED the two are (the Jaccard score: a small pair that
// always travels together outranks a big pair that overlaps by half). The bar is the measure being ranked. A relation filter picks out, say,
// only "same routes" pairs: segments that are NOT next to each other yet carry the same circuits, which are the surprises.
const RELATIONS: { id: AffinityPair['relation'] | 'all'; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'in series', label: 'In series' }, { id: 'same routes', label: 'Same routes' }, { id: 'protect pair', label: 'Protect pairs' },
]
const RANK_SHOWN = 25
function AffinityRank({ t, f, fmt, onInterrogate }: { t: T; f: Filters; fmt: (v: number) => string; onInterrogate: (id: string) => void }) {
  const [sort, setSort] = useState<'shared' | 'tied'>('shared')
  const [relation, setRelation] = useState<AffinityPair['relation'] | 'all'>('all')
  const [wet, setWet] = useState(true)
  const metric = metricOf(f.unit)
  const { data, error, loading } = useFetch<SegmentAffinity>(() => api.getSegmentAffinity(query(f, { metric, wet_only: String(wet), sort, limit: 200, min_share: 0.1 })),
    [sort, wet, metric, f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const chip = (on: boolean): React.CSSProperties => ({ padding: '3px 10px', borderRadius: 14, fontSize: 11.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted })
  const rows = (data?.pairs ?? []).filter(r => relation === 'all' || r.relation === relation).slice(0, RANK_SHOWN)
  // The bar is the measure being ranked, scaled to the top row.
  const score = (r: AffinityPair) => (sort === 'tied' ? r.jaccard : r.shared)
  const top = Math.max(...rows.map(score), 1e-9)
  const link: React.CSSProperties = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontWeight: 700, fontSize: 12.5, textAlign: 'left', color: t.blue }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 11.5, color: t.textMuted }}>
        Rank by
        <button type="button" aria-pressed={sort === 'shared'} onClick={() => setSort('shared')} style={chip(sort === 'shared')}>Shared demand</button>
        <button type="button" aria-pressed={sort === 'tied'} onClick={() => setSort('tied')} style={chip(sort === 'tied')}>How tightly tied</button>
        <Hint text="Shared demand puts the biggest overlaps first. How tightly tied scores how alike the two segments' demand is (shared demand over the demand of either), so a small pair that always travels together outranks a big pair that only half overlaps." />
        <span style={{ marginLeft: 10 }}>Relation</span>
        {RELATIONS.map(r => <button key={r.id} type="button" aria-pressed={relation === r.id} onClick={() => setRelation(r.id)} style={chip(relation === r.id)}>{r.label}</button>)}
        <Hint text="In series: next to each other on one path. Same routes: carry the same circuits but are not adjacent, the surprising ones. Protect pairs: a primary and its diverse path." />
        <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center', marginLeft: 10 }}>
          <input type="checkbox" checked={wet} onChange={e => setWet(e.target.checked)} /> Wet segments only
        </label>
      </div>
      {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
      {loading && !data && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && rows.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>No pair of segments shares at least 10% of its demand{relation === 'all' ? '' : ' with that relation'}.</div>}
      {rows.length > 0 && (
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
          {rows.map((r, i) => {
            const together = Math.max(r.share_a, r.share_b) >= 0.5
            return (
              <li key={`${r.a.id}|${r.b.id}`} style={{ display: 'grid', gridTemplateColumns: '28px minmax(220px, 3fr) minmax(140px, 2fr) 110px minmax(150px, 1.4fr)', gap: 12, alignItems: 'center', padding: '7px 12px', borderTop: i ? `1px solid ${t.border}` : 'none', fontSize: 12 }}>
                <span style={{ color: t.textFaint, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>
                <span>
                  {[r.a, r.b].map((sg, k) => (
                    <div key={sg.id}>{k === 1 && <span style={{ color: t.textFaint }}>+ </span>}
                      <button type="button" onClick={() => onInterrogate(sg.id)} style={link} title="Interrogate this segment: how it is consumed and what goes with it">{sg.name}</button>
                      <span style={{ color: t.textFaint }}> · {sg.system}</span></div>
                  ))}
                </span>
                <span title={sort === 'tied' ? 'How tightly tied' : 'Shared demand'} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <span aria-hidden style={{ display: 'block', height: 8, background: t.border, borderRadius: 4, overflow: 'hidden' }}>
                    <span style={{ display: 'block', height: '100%', width: `${(score(r) / top) * 100}%`, background: t.blue }} />
                  </span>
                  <span style={{ color: t.textMuted, fontSize: 11 }}>{pct(r.jaccard)} alike · {r.deals} deal{r.deals === 1 ? '' : 's'}</span>
                </span>
                <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}><b>{fmt(r.shared)}</b><div style={{ color: t.textFaint, fontSize: 11 }}>shared</div></span>
                <span>
                  <RelationChip t={t} r={r.relation} />
                  {together && <div style={{ color: t.orange, fontWeight: 700, fontSize: 11 }}>plan together · {pct(Math.max(r.share_a, r.share_b))} of one</div>}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {data && data.count > rows.length && <div style={{ fontSize: 11.5, color: t.textFaint }}>The top {rows.length} of {data.count} pairs. Click a segment to interrogate it.</div>}
    </div>
  )
}

// The first fetch is only there to feed the segment picker: every segment that carries demand, from
// the same demand view as the other tabs. If nothing is chosen yet we start on the first one in
// that list.
export function SegmentUsePanel({ t, f, focus, onFocus, nodes, segments, systems }: {
  t: T; phone: boolean; f: Filters; focus: string | null; onFocus: (id: string | null) => void; nodes: CableNode[]; segments: CableSegment[]; systems: CableSystem[]
}) {
  // The two modes. Interrogate is the default, and a segment sent here from another view (the map) opens it.
  const [mode, setMode] = useState<'interrogate' | 'rank'>('interrogate')
  const segs = useFetch<DemandView>(() => api.getDemand(query(f, { group_by: 'segment', limit: 300 })),
    [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  const rows = useMemo(() => segmentRows(segs.data?.groups ?? [], f.unit), [segs.data, f.unit])
  const segment = focus ?? segs.data?.groups[0]?.key ?? null
  const fp = metricOf(f.unit).endsWith('fp')
  const fmt = fp ? fmtFp : fmtGbps
  const head: React.CSSProperties = { margin: '8px 0 0', fontSize: 14, fontWeight: 800, color: t.text }
  const modeBtn = (id: 'interrogate' | 'rank', icon: string, label: string, hint: string): React.ReactNode => (
    <button type="button" aria-pressed={mode === id} onClick={() => setMode(id)} title={hint}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '6px 14px', borderRadius: 8, fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
        border: `1px solid ${mode === id ? t.blue : t.border}`, background: mode === id ? t.blue + '22' : 'transparent', color: mode === id ? t.blue : t.textMuted }}>
      <NavIcon id={icon} size={15} />{label}
    </button>
  )
  // Picking a segment in the ranking takes you to the interrogation of it.
  const interrogate = (id: string) => { onFocus(id); setMode('interrogate') }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div role="group" aria-label="Segment use mode" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {modeBtn('interrogate', 'segmentuse', 'Interrogate segment', 'Pick one segment: how its demand is consumed, and which segments go with it')}
        {modeBtn('rank', 'affinity', 'Segment affinity', 'Rank every pair of segments in the network by how closely related their demand is')}
      </div>
      {segs.error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {segs.error}</div>}
      {mode === 'rank' && (
        <>
          <h3 style={head}>Most closely related segments <Hint text="Every pair of segments in the network, ranked. Two segments are related when the same circuits use both, so the demand on one depends on the other being there. The pairs at the top have to be planned together: build, lease or retire one and the capacity on the other is stranded." /></h3>
          <AffinityRank t={t} f={f} fmt={fmt} onInterrogate={interrogate} />
        </>
      )}
      {mode === 'interrogate' && (
        <>
          <SegmentPicker t={t} nodes={nodes} segments={segments} systems={systems} rows={rows} selected={segment} fmt={fmt} onPick={id => onFocus(id)} />
          {segment ? (
            <>
              <h3 style={head}>How this segment is consumed <Hint text="SegmentWise demand on a segment is everything that runs over it — but not all of it is demand for it. See how much is the segment’s own end-to-end demand, how much starts here and goes on past it, and how much only passes through, then who the circuits are between." /></h3>
              <Consumption t={t} f={f} segment={segment} fmt={fmt} />
              <h3 style={head}>Segment affinity — consumed together</h3>
              <Affinity t={t} f={f} segment={segment} fmt={fmt} onFocus={id => onFocus(id)} onRank={() => setMode('rank')} />
            </>
          ) : <div style={{ fontSize: 12.5, color: t.textFaint }}>No segment carries demand yet.</div>}
        </>
      )}
    </div>
  )
}
