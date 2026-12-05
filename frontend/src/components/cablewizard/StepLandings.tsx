/**
 * Step 2 — the landings, in cable order: search the network's existing nodes and add them, or create the ones that are missing.
 * Consecutive landings are joined by segments as they are added (step 3 shows and edits them).
 */
import { useState } from 'react'
import type { CableNode, WizardNode } from '../../types'
import { NODE_TYPE_LABEL } from '../../mapGeometry'
import { addLanding, moveLanding, nodeFromExisting, removeLanding, replaceNode, searchNodes, type NetIndex } from '../../utils/cableWizard'
import { CODE_FONT } from '../forecast/SegmentChain'
import { CableSketch } from './CableSketch'
import { NewLandingForm } from './NewLandingForm'
import type { StepProps } from './StepCable'
import { Notice, Section, Tag, useWizStyles } from './wizardUi'

type Props = StepProps & { nodes: CableNode[]; net: NetIndex }

function Result({ node, onAdd }: { node: CableNode; onAdd: () => void }) {
  const { t, btn } = useWizStyles()
  return (
    <li style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '6px 8px', borderRadius: 6, background: t.bgInput, border: `1px solid ${t.border}` }}>
      <span style={{ fontFamily: CODE_FONT, fontSize: 12, color: t.blue }}>{node.id}</span>
      <span style={{ flex: 1, minWidth: 140, fontSize: 12.5, color: t.text }}>
        {node.name}
        <span style={{ color: t.textFaint }}> · {NODE_TYPE_LABEL[node.type] ?? node.type}{node.city ? ` · ${node.city}` : ''} · {node.country}{node.owner ? ` · ${node.owner}` : ''}</span>
      </span>
      {node.confidential && <Tag color={t.pink} title="Hidden from anyone without InfraDev NDA">NDA</Tag>}
      <button type="button" onClick={onAdd} style={btn(t.green)} aria-label={`Add ${node.name} (${node.id})`}>Add</button>
    </li>
  )
}

function Landing({ node, index, last, onMove, onEdit, onRemove }: {
  node: WizardNode; index: number; last: boolean; onMove: (dir: -1 | 1) => void; onEdit: () => void; onRemove: () => void
}) {
  const { t, phone, btn } = useWizStyles()
  const small: React.CSSProperties = phone ? { minWidth: 44 } : { minWidth: 30, padding: '4px 8px' }
  return (
    <li style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}` }}>
      <span aria-hidden style={{ width: 22, fontSize: 12, fontWeight: 700, color: t.textFaint, textAlign: 'right' }}>{index + 1}</span>
      <span style={{ fontFamily: CODE_FONT, fontSize: 12, color: t.blue }}>{node.id}</span>
      <span style={{ flex: 1, minWidth: 150, fontSize: 13, color: t.text }}>
        {node.name}
        <span style={{ color: t.textFaint, fontSize: 12 }}> · {NODE_TYPE_LABEL[node.type] ?? node.type}{node.city ? ` · ${node.city}` : ''} · {node.country}</span>
      </span>
      {!node.existing && <Tag color={t.green} title="Created when the cable is published">new</Tag>}
      {node.confidential && <Tag color={t.pink} title="Hidden from anyone without InfraDev NDA">NDA</Tag>}
      <span style={{ display: 'flex', gap: 4 }}>
        <button type="button" disabled={index === 0} onClick={() => onMove(-1)} style={{ ...btn(), ...small, opacity: index === 0 ? 0.4 : 1 }} aria-label={`Move ${node.id} up`}>↑</button>
        <button type="button" disabled={last} onClick={() => onMove(1)} style={{ ...btn(), ...small, opacity: last ? 0.4 : 1 }} aria-label={`Move ${node.id} down`}>↓</button>
        {!node.existing && <button type="button" onClick={onEdit} style={btn(t.blue)} aria-label={`Edit ${node.id}`}>Edit</button>}
        <button type="button" onClick={onRemove} style={btn(t.red)} aria-label={`Remove ${node.id}`}>Remove</button>
      </span>
    </li>
  )
}

export function StepLandings({ doc, update, nodes, net }: Props) {
  const { t, input } = useWizStyles()
  const [q, setQ] = useState('')
  const [form, setForm] = useState<{ edit: WizardNode | null } | null>(null)
  const [note, setNote] = useState('')
  const picked = new Set(doc.nodes.map(n => n.id))
  const results = searchNodes(nodes, q, picked)
  const addExisting = (n: CableNode) => {
    update(d => addLanding(d, nodeFromExisting(n), net))
    setNote(`Added ${n.name} as landing ${doc.nodes.length + 1}.`)
    setQ('')
    setForm(null)
  }
  const move = (i: number, dir: -1 | 1) => {
    update(d => moveLanding(d, i, dir, net))
    setNote(`Moved ${doc.nodes[i].name} to position ${i + dir + 1}.`)
  }
  const save = (n: WizardNode) => {
    update(d => (d.nodes.some(x => x.ref === n.ref) ? replaceNode(d, n) : addLanding(d, n, net)))
    setForm(null)
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 960 }}>
      <Section title="Find a node">
        <div style={{ position: 'relative' }}>
          <label htmlFor="cw-landing-search" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Search existing nodes by id, name or city</label>
          <input id="cw-landing-search" data-autofocus type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search nodes by id, name or city — e.g. SYD, Auckland" autoComplete="off" style={input} />
        </div>
        {q.trim() !== '' && results.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No node matches “{q.trim()}”. Create it below.</div>}
        {results.length > 0 && <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>{results.map(n => <Result key={n.id} node={n} onAdd={() => addExisting(n)} />)}</ul>}
        {!form && <NewLandingButton onClick={() => setForm({ edit: null })} />}
      </Section>
      {form && <NewLandingForm key={form.edit?.ref ?? 'new'} doc={doc} nodes={nodes} net={net} initial={form.edit} onSave={save} onUseExisting={addExisting} onCancel={() => setForm(null)} />}
      <Section title={`Nodes in cable order · ${doc.nodes.length}`}>
        {doc.system.cable_type === 'nda' && <Notice tone="info">New nodes on an InfraDev NDA cable are confidential. Existing nodes you pick keep their own visibility: a visible one is flagged when you review.</Notice>}
        {doc.nodes.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>None yet. Search above, or add a new landing or branch node. List them in the order the cable runs; each pair is joined by a segment.</div>}
        <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {doc.nodes.map((n, i) => (
            <Landing key={n.ref} node={n} index={i} last={i === doc.nodes.length - 1} onMove={d => move(i, d)} onEdit={() => setForm({ edit: n })}
              onRemove={() => { update(d => removeLanding(d, n.ref, net)); setNote(`Removed ${n.name}.`) }} />
          ))}
        </ol>
        <div role="status" aria-live="polite" style={{ fontSize: 11, color: t.textFaint, minHeight: 14 }}>{note}</div>
        <CableSketch doc={doc} />
      </Section>
    </div>
  )
}

function NewLandingButton({ onClick }: { onClick: () => void }) {
  const { t, btn } = useWizStyles()
  return <button type="button" onClick={onClick} style={{ ...btn(t.green), alignSelf: 'flex-start' }}>+ New landing or branch node</button>
}
