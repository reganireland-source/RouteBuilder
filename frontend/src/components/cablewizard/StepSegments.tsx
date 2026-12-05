/**
 * Step 3 — the segments: one row per consecutive pair of landings, numbers estimated from the distance until edited
 * or confirmed, rights defaulting to the cable's. Branches (a segment between any two landings) can be added.
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { WizardDoc } from '../../types'
import { addBranch, applyEstimate, confirmEstimates, isChainSegment, linkPairs, missingPairs, patchSegment, removeSegment, type NetIndex } from '../../utils/cableWizard'
import { CableSketch } from './CableSketch'
import { SegmentRow } from './SegmentRow'
import type { StepProps } from './StepCable'
import { Notice, Section, SelectField, useWizStyles, type Opt } from './wizardUi'

/** Ask the server for the numbers of every segment that is still only estimated (once per shape), so they match the server's. Failures are ignored: the local estimate stands. */
function useServerEstimates(doc: WizardDoc, update: StepProps['update']) {
  const asked = useRef(new Set<string>())
  useEffect(() => {
    for (const s of doc.segments.filter(x => x.estimated)) {
      const a = doc.nodes.find(n => n.ref === s.start), b = doc.nodes.find(n => n.ref === s.end)
      const key = `${s.start}|${s.end}|${a?.lat},${a?.lng}|${b?.lat},${b?.lng}|${s.type}`
      if (!a || !b || asked.current.has(key)) continue
      asked.current.add(key)
      api.cableWizardEstimate(a, b, s.type).then(e => update(d => applyEstimate(d, s.id, e))).catch(() => undefined)
    }
  }, [doc.segments, doc.nodes, update])
}

function BranchForm({ doc, onAdd, onClose }: { doc: WizardDoc; onAdd: (a: string, b: string) => void; onClose: () => void }) {
  const { t, btn } = useWizStyles()
  const opts: Opt<string>[] = doc.nodes.map(n => ({ value: n.ref, label: `${n.id} · ${n.name}` }))
  const [a, setA] = useState(doc.nodes[0]?.ref ?? '')
  const [b, setB] = useState(doc.nodes[doc.nodes.length - 1]?.ref ?? '')
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 10, alignItems: 'end' }}>
      <SelectField label="Branch from" value={a} options={opts} onChange={setA} />
      <SelectField label="Branch to" value={b} options={opts} onChange={setB} />
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" disabled={!a || !b || a === b} onClick={() => { onAdd(a, b); onClose() }} style={btn(t.green)}>Add segment</button>
        <button type="button" onClick={onClose} style={btn()}>Cancel</button>
      </div>
    </div>
  )
}

export function StepSegments({ doc, update, issues, net }: StepProps & { net: NetIndex }) {
  const { t, btn } = useWizStyles()
  const [branching, setBranching] = useState(false)
  useServerEstimates(doc, update)
  const estimated = doc.segments.filter(s => s.estimated).length
  const missing = missingPairs(doc)
  const strays = doc.segments.filter(s => !isChainSegment(doc, s)).length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 960 }}>
      <Section title={`Segments · ${doc.segments.length}`} aside={
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {estimated > 0 && <button type="button" data-autofocus onClick={() => update(confirmEstimates)} style={btn(t.orange)}>Confirm all estimates ({estimated})</button>}
          {missing.length > 0 && <button type="button" onClick={() => update(d => linkPairs(d, missingPairs(d), net))} style={btn(t.blue)}>Join missing landings ({missing.length})</button>}
          {!branching && doc.nodes.length > 1 && <button type="button" onClick={() => setBranching(true)} style={btn()}>+ Add a branch</button>}
        </div>
      }>
        <div style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.5 }}>
          One segment joins each pair of neighbouring landings. Lengths come from the distance (×1.2 wet, ×1.3 terrestrial) and are marked <b>estimated</b> until you edit them or confirm them.
        </div>
        {branching && <BranchForm doc={doc} onAdd={(a, b) => update(d => addBranch(d, a, b, net))} onClose={() => setBranching(false)} />}
        {strays > 0 && <Notice tone="info">{strays} segment{strays === 1 ? ' is' : 's are'} marked <b>branch</b>: not between neighbouring landings. Remove any that are left over from re-ordering the landings.</Notice>}
        {doc.segments.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No segments. Go back and add at least two landings.</div>}
        <CableSketch doc={doc} />
      </Section>
      <ul style={{ margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {doc.segments.map((s, i) => (
          <SegmentRow key={i} seg={s} doc={doc} chain={isChainSegment(doc, s)} issues={issues.filter(x => x.ref === s.id)}
            onPatch={p => update(d => patchSegment(d, s.id, p))} onRemove={() => update(d => removeSegment(d, s.id))} />
        ))}
      </ul>
    </div>
  )
}
