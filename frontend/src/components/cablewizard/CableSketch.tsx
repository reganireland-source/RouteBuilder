/**
 * CableSketch — a rough picture of the cable being built: landings as dots, segments as lines, colour-coded so it is easy to see
 * that it makes sense. No map tiles; the point is shape and sanity, not geography.
 *
 *   line colour   rights: green contracted · yellow leasable · orange Prospective · pink InfraDev NDA
 *   line style    solid = wet (subsea) · dashed = terrestrial; dotted-faint for a landing order not yet joined by segments
 *   red           a landing no segment touches, or a segment whose length cannot be right for the distance between its ends
 *   dots          circle = landing station · diamond = branching unit · square = PoP; filled = already in the network, ringed = new
 */
import { useTheme } from '../../theme'
import type { WizardDoc, WizardNode } from '../../types'
import { greatCircleKm, layoutNodes, lengthVerdict, rightsKey } from '../../utils/cableSketch'
import type { Layout, RightsKey } from '../../utils/cableSketch'
import { CODE_FONT } from '../forecast/SegmentChain'

type T = ReturnType<typeof useTheme>

const RIGHTS_LABEL: Record<RightsKey, string> = { contracted: 'Contracted rights', leasable: 'Leasable', prospective: 'Prospective (no rights)', nda: 'InfraDev NDA' }

function rightsColor(t: T, k: RightsKey): string {
  if (k === 'contracted') return t.green
  if (k === 'leasable') return t.yellow
  return k === 'prospective' ? t.orange : t.pink
}

function Dot({ t, n, x, y, lonely }: { t: T; n: WizardNode; x: number; y: number; lonely: boolean }) {
  const stroke = lonely ? t.red : t.text
  const fill = n.existing ? t.blue : t.bgDeep
  const common = { fill, stroke, strokeWidth: n.existing ? 1.5 : 2.5 }
  let shape = <circle cx={x} cy={y} r={7} {...common} />
  if (n.type === 'branching_unit') shape = <rect x={x - 6} y={y - 6} width={12} height={12} transform={`rotate(45 ${x} ${y})`} {...common} />
  else if (n.type !== 'landing_station') shape = <rect x={x - 6} y={y - 6} width={12} height={12} {...common} />
  return (
    <g>
      <title>{[`${n.id} · ${n.name}`, n.city ? `, ${n.city}` : '', ` (${n.existing ? 'in the network' : 'new'})`, lonely ? ' — no segment touches it' : ''].join('')}</title>
      {shape}
      <text x={x} y={y - 12} textAnchor="middle" fontSize={11} fontFamily={CODE_FONT} fill={lonely ? t.red : t.text}>{n.id}</text>
    </g>
  )
}

function Lines({ t, doc, layout }: { t: T; doc: WizardDoc; layout: Layout }) {
  return (
    <>
      {doc.segments.map(s => {
        const a = layout.at[s.start], b = layout.at[s.end]
        const na = doc.nodes.find(n => n.ref === s.start), nb = doc.nodes.find(n => n.ref === s.end)
        if (!a || !b || !na || !nb) return null
        const check = lengthVerdict(s.length_km, greatCircleKm(na, nb))
        const bad = check.verdict !== 'ok'
        const color = bad ? t.red : rightsColor(t, rightsKey(doc, s))
        const note = check.verdict === 'short' ? ' — shorter than the straight line' : ' — more than 2.5× the straight line'
        return (
          <g key={s.id}>
            <title>{`${s.id}: ${na.id} → ${nb.id}, ${Math.round(s.length_km).toLocaleString()} km (${s.type})` + (bad ? note : '')}</title>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={s.type === 'wet' ? 3.5 : 2.5} strokeDasharray={s.type === 'wet' ? undefined : '8 5'} strokeLinecap="round" opacity={s.estimated && !bad ? 0.75 : 1} />
            <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 7} textAnchor="middle" fontSize={11} fill={bad ? t.red : t.textMuted} stroke={t.bgCard} strokeWidth={3} paintOrder="stroke">
              {Math.round(s.length_km).toLocaleString() + ' km' + (bad ? ' ⚠ ×' + check.ratio.toFixed(1) : '')}
            </text>
          </g>
        )
      })}
    </>
  )
}

/** Landings in cable order, drawn faintly where no segment joins them yet — so the order can be checked before the segments exist. */
function Order({ t, doc, layout }: { t: T; doc: WizardDoc; layout: Layout }) {
  const joined = new Set(doc.segments.flatMap(s => [`${s.start}|${s.end}`, `${s.end}|${s.start}`]))
  return (
    <>
      {doc.nodes.slice(1).map((n, i) => {
        const p = doc.nodes[i], a = layout.at[p.ref], b = layout.at[n.ref]
        if (!a || !b || joined.has(`${p.ref}|${n.ref}`)) return null
        return <line key={`${p.ref}>${n.ref}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={t.textFaint} strokeWidth={1.5} strokeDasharray="2 6" />
      })}
    </>
  )
}

function Legend({ t, doc }: { t: T; doc: WizardDoc }) {
  const keys = [...new Set(doc.segments.map(s => rightsKey(doc, s)))]
  const chip = (color: string, text: string, dashed?: boolean) => (
    <span key={text} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: t.textMuted }}>
      <svg width={22} height={8} aria-hidden><line x1={1} y1={4} x2={21} y2={4} stroke={color} strokeWidth={3} strokeDasharray={dashed ? '6 4' : undefined} strokeLinecap="round" /></svg>{text}
    </span>
  )
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
      {keys.map(k => chip(rightsColor(t, k), RIGHTS_LABEL[k]))}
      {chip(t.textMuted, 'wet')}
      {chip(t.textMuted, 'terrestrial', true)}
      {chip(t.red, 'check this')}
      <span style={{ fontSize: 11, color: t.textFaint }}>● landing · ◆ branching unit · ■ PoP · filled = in the network, ringed = new</span>
    </div>
  )
}

export function CableSketch({ doc }: { doc: WizardDoc }) {
  const t = useTheme()
  const placed = doc.nodes.filter(n => Number.isFinite(n.lat) && Number.isFinite(n.lng))
  if (placed.length === 0) return null
  const layout = layoutNodes(placed)
  const touched = new Set(doc.segments.flatMap(s => [s.start, s.end]))
  const flagged = doc.segments.filter(s => {
    const a = doc.nodes.find(n => n.ref === s.start), b = doc.nodes.find(n => n.ref === s.end)
    return a && b && lengthVerdict(s.length_km, greatCircleKm(a, b)).verdict !== 'ok'
  }).length
  const lonely = placed.filter(n => doc.segments.length > 0 && !touched.has(n.ref)).length
  const toCheck = flagged + lonely
  const summary = `Sketch of ${doc.system.name || doc.system.id || 'the cable'}: ${placed.length} landings, ${doc.segments.length} segments` + (toCheck ? `, ${toCheck} to check` : '')
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <svg role="img" aria-label={summary} viewBox={`0 0 ${layout.width} ${layout.height}`} style={{ width: '100%', height: 'auto', maxHeight: 340, borderRadius: 8, background: t.bgDeep, border: `1px solid ${t.border}` }}>
        <Order t={t} doc={doc} layout={layout} />
        <Lines t={t} doc={doc} layout={layout} />
        {placed.map(n => <Dot key={n.ref} t={t} n={n} x={layout.at[n.ref].x} y={layout.at[n.ref].y} lonely={doc.segments.length > 0 && !touched.has(n.ref)} />)}
      </svg>
      <Legend t={t} doc={doc} />
    </div>
  )
}
