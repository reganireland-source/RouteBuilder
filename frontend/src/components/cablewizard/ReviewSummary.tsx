/**
 * ReviewSummary — the cable, its landings and its segments as the Review step lays them out for a last read.
 */
import type { WizardDoc } from '../../types'
import { CABLE_TYPE_LABEL, OWNERSHIP_LABEL, effectiveOwnership } from '../../utils/cableWizard'
import { lifecycleSummary } from '../../utils/refData'
import { NODE_TYPE_LABEL } from '../../mapGeometry'
import { CODE_FONT } from '../forecast/SegmentChain'
import { Section, Tag, useWizStyles } from './wizardUi'

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  const { t } = useWizStyles()
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: t.textFaint }}>{label}</div>
      <div style={{ fontSize: 13, color: t.text, wordBreak: 'break-word' }}>{children}</div>
    </div>
  )
}

const dash = (v: React.ReactNode): React.ReactNode => (v === null || v === undefined || v === '' ? '—' : v)

export function CableFacts({ doc }: { doc: WizardDoc }) {
  const { t } = useWizStyles()
  const s = doc.system
  const typeColor = { contracted: t.green, leasable: t.yellow, prospective: t.orange, nda: t.pink }[s.cable_type]
  return (
    <Section title="Cable" aside={<Tag color={typeColor}>{CABLE_TYPE_LABEL[s.cable_type]}</Tag>}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: 10 }}>
        <Fact label="Id"><span style={{ fontFamily: CODE_FONT }}>{dash(s.id.toUpperCase())}</span></Fact>
        <Fact label="Name">{dash(s.name)}</Fact>
        {s.cable_type === 'nda' && <Fact label="Code name">{dash(s.code_name)}</Fact>}
        <Fact label="Default rights">{OWNERSHIP_LABEL[s.default_ownership]}</Fact>
        <Fact label="Lifecycle">{lifecycleSummary(s)}</Fact>
        <Fact label="Fibre pairs">{dash(s.fiber_pair_count)}</Fact>
        <Fact label="Design Tbps / pair">{dash(s.design_capacity_per_fp_t)}</Fact>
        <Fact label="Consortium">{dash(s.consortium_owners.join(', '))}</Fact>
      </div>
    </Section>
  )
}

export function LandingList({ doc }: { doc: WizardDoc }) {
  const { t } = useWizStyles()
  return (
    <Section title={`Landings · ${doc.nodes.length}`}>
      <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {doc.nodes.map((n, i) => (
          <li key={n.ref} style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 12.5, color: t.text }}>
            <span style={{ width: 20, textAlign: 'right', color: t.textFaint }}>{i + 1}</span>
            <span style={{ fontFamily: CODE_FONT, color: t.blue }}>{n.id}</span>
            <span>{n.name}</span>
            <span style={{ color: t.textFaint }}>{NODE_TYPE_LABEL[n.type] ?? n.type} · {n.country}</span>
            {!n.existing && <Tag color={t.green}>new</Tag>}
            {n.confidential && <Tag color={t.pink}>NDA</Tag>}
          </li>
        ))}
      </ol>
    </Section>
  )
}

export function SegmentList({ doc }: { doc: WizardDoc }) {
  const { t } = useWizStyles()
  const id = (ref: string) => doc.nodes.find(n => n.ref === ref)?.id ?? '?'
  return (
    <Section title={`Segments · ${doc.segments.length}`}>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {doc.segments.map(s => (
          <li key={s.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 12.5, color: t.text }}>
            <span style={{ fontFamily: CODE_FONT, color: t.blue }}>{s.id}</span>
            <span>{id(s.start)} → {id(s.end)}</span>
            <span style={{ color: t.textFaint }}>{s.type} · {Math.round(s.length_km).toLocaleString()} km · {OWNERSHIP_LABEL[effectiveOwnership(s, doc.system)]}</span>
            {s.estimated && <Tag color={t.orange} title="Not confirmed">estimated</Tag>}
          </li>
        ))}
      </ul>
    </Section>
  )
}
