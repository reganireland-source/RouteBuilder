/**
 * SegmentRow — one segment of the chain as a card: ids, medium, rights (default or override) and the four numbers,
 * with lifecycle, design capacity and waypoints folded under "More".
 */
import { useState } from 'react'
import type { EolStatus, Issue, Ownership, RfsStatus, SegmentType, WizardDoc, WizardSegment } from '../../types'
import { OWNERSHIP_LABEL, cleanId, effectiveOwnership, ID_MAX, parseWaypoints, waypointsText } from '../../utils/cableWizard'
import { CODE_FONT } from '../forecast/SegmentChain'
import { Field, FORM_GRID, More, NumField, SelectField, Segmented, Tag, useWizStyles, type Opt } from './wizardUi'

const TYPES: Opt<SegmentType>[] = [{ value: 'wet', label: 'Wet' }, { value: 'terrestrial', label: 'Terrestrial' }]
const RFS: Opt<RfsStatus>[] = [{ value: 'in_service', label: 'In service' }, { value: 'planned', label: 'Planned' }]
const EOL: Opt<EolStatus>[] = [{ value: 'active', label: 'Active' }, { value: 'eol', label: 'End of life' }]
const ALL_RIGHTS = Object.keys(OWNERSHIP_LABEL) as Ownership[]

function Waypoints({ value, onCommit }: { value: [number, number][] | null; onCommit: (p: [number, number][] | null) => void }) {
  const { t, input, label } = useWizStyles()
  const [text, setText] = useState(waypointsText(value))
  const [error, setError] = useState<string | null>(null)
  const commit = () => {
    const r = parseWaypoints(text)
    setError(r.error)
    if (!r.error) onCommit(r.points)
  }
  return (
    <label style={label}>
      Waypoints (one “lat, lng” per line, start to end)
      <textarea value={text} onChange={e => setText(e.target.value)} onBlur={commit} rows={4} spellCheck={false} placeholder={'-33.9, 151.3\n-34.5, 155.0'}
        aria-invalid={error ? true : undefined} style={{ ...input, fontFamily: CODE_FONT, resize: 'vertical' }} />
      {error && <span role="alert" style={{ fontSize: 11, color: t.red, textTransform: 'none', letterSpacing: 0, fontWeight: 400 }}>{error}</span>}
    </label>
  )
}

function Header({ seg, a, b, chain }: { seg: WizardSegment; a: string; b: string; chain: boolean }) {
  const { t } = useWizStyles()
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ fontFamily: CODE_FONT, fontSize: 12, fontWeight: 700, color: t.blue }}>{seg.id}</span>
      <span style={{ fontSize: 12.5, color: t.text }}>{a} → {b}</span>
      {!chain && <Tag color={t.textMuted} title="Not between two landings that are next to each other in the cable order">branch</Tag>}
      {seg.estimated && <Tag color={t.orange} title="Estimated from the distance: edit a number or confirm all estimates">estimated</Tag>}
    </div>
  )
}

export function SegmentRow({ seg, doc, chain, issues, onPatch, onRemove }: {
  seg: WizardSegment; doc: WizardDoc; chain: boolean; issues: Issue[]
  onPatch: (p: Partial<WizardSegment>) => void; onRemove: () => void
}) {
  const { t, btn } = useWizStyles()
  const name = (ref: string) => doc.nodes.find(n => n.ref === ref)?.id ?? '?'
  const refOpts: Opt<string>[] = doc.nodes.map(n => ({ value: n.ref, label: `${n.id} · ${n.name}` }))
  const rights: Opt<Ownership | ''>[] = [{ value: '', label: `Default (${OWNERSHIP_LABEL[doc.system.default_ownership]})` }, ...ALL_RIGHTS.map(o => ({ value: o, label: OWNERSHIP_LABEL[o] }))]
  const err = (f: string) => issues.find(i => i.field === f)?.message.replace(/^[^:]*: /, '') ?? null
  const own = effectiveOwnership(seg, doc.system)
  return (
    <li style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 8, border: `1px solid ${issues.length ? t.red + '99' : t.border}`, background: t.bgCard }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <Header seg={seg} a={name(seg.start)} b={name(seg.end)} chain={chain} />
        <button type="button" onClick={onRemove} style={btn(t.red)} aria-label={`Remove segment ${seg.id}`}>Remove</button>
      </div>
      <div style={FORM_GRID}>
        <Field label="Segment id" value={seg.id} onChange={v => onPatch({ id: cleanId(v, ID_MAX.segment) })} mono maxLength={ID_MAX.segment} error={err('id')} />
        <Field label="Name" value={seg.name} onChange={v => onPatch({ name: v })} />
        <Segmented label="Medium" value={seg.type} options={TYPES} onChange={v => onPatch({ type: v })} />
        <SelectField label="Rights" value={seg.ownership ?? ''} options={rights} onChange={v => onPatch({ ownership: v === '' ? null : v })}
          hint={seg.ownership ? undefined : `Same as the cable: ${OWNERSHIP_LABEL[own]}`} />
        {!chain && <SelectField label="Start" value={seg.start} options={refOpts} onChange={v => onPatch({ start: v })} />}
        {!chain && <SelectField label="End" value={seg.end} options={refOpts} onChange={v => onPatch({ end: v })} />}
      </div>
      <div style={FORM_GRID}>
        <NumField label="Length (km)" value={seg.length_km} onChange={v => onPatch({ length_km: v ?? 0 })} error={err('length_km')} />
        <NumField label="Latency (ms)" value={seg.latency} onChange={v => onPatch({ latency: v })} nullable />
        <NumField label="Cost weight" value={seg.cost_weight} onChange={v => onPatch({ cost_weight: v ?? 0 })} error={err('cost_weight')} />
        <NumField label="Reliability (0–1)" value={seg.reliability} onChange={v => onPatch({ reliability: v ?? 0 })} error={err('reliability')} />
      </div>
      {issues.filter(i => !i.field || ['start', 'end'].includes(i.field)).map(i => <div key={i.message} role="alert" style={{ fontSize: 12, color: t.red }}>{i.message}</div>)}
      <More title="More: lifecycle, design capacity, waypoints">
        <div style={FORM_GRID}>
          <SelectField label="Ready for service" value={seg.rfs_status} options={RFS} onChange={v => onPatch({ rfs_status: v, rfs_quarter: v === 'planned' ? seg.rfs_quarter : null })} />
          {seg.rfs_status === 'planned' && <Field label="RFS quarter *" value={seg.rfs_quarter ?? ''} onChange={v => onPatch({ rfs_quarter: v.toUpperCase() })} mono placeholder="2028-Q2" error={err('rfs_quarter')} />}
          <SelectField label="End of life" value={seg.eol_status} options={EOL} onChange={v => onPatch({ eol_status: v, eol_quarter: v === 'eol' ? seg.eol_quarter : null })} />
          {seg.eol_status === 'eol' && <Field label="EOL quarter *" value={seg.eol_quarter ?? ''} onChange={v => onPatch({ eol_quarter: v.toUpperCase() })} mono placeholder="2045-Q4" />}
          <NumField label="Design capacity / pair (Tbps)" value={seg.design_capacity_per_fp_t} onChange={v => onPatch({ design_capacity_per_fp_t: v })} nullable
            placeholder={doc.system.design_capacity_per_fp_t == null ? 'cable value' : `cable: ${doc.system.design_capacity_per_fp_t}`} hint="Blank uses the cable's." error={err('design_capacity_per_fp_t')} />
        </div>
        <Waypoints key={waypointsText(seg.waypoints)} value={seg.waypoints} onCommit={p => onPatch({ waypoints: p })} />
      </More>
    </li>
  )
}
