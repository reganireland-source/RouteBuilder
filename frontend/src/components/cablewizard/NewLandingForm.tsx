/**
 * NewLandingForm — create a landing the network does not have yet (or edit one this cable is creating).
 * Warns when it looks like an existing node (within ~2 km, or a similar name) so that one can be used instead.
 */
import { useState } from 'react'
import type { CableNode, NodeType, OnNet, WizardDoc, WizardNode } from '../../types'
import { NEW_NODE_TYPES, blankNode, cleanId, ID_MAX, likelyDuplicates, newNodeRef, splitCoords, suggestNodeId, takenNodeIds, type NetIndex } from '../../utils/cableWizard'
import { CODE_FONT } from '../forecast/SegmentChain'
import { Check, Field, FORM_GRID, Notice, SelectField, useWizStyles, type Opt } from './wizardUi'

interface Form { name: string; type: NodeType; city: string; country: string; lat: string; lng: string; owner: string; on_net: OnNet | ''; confidential: boolean; id: string; idEdited: boolean }

const ON_NET: Opt<OnNet | ''>[] = [{ value: '', label: 'Not set' }, { value: 'on_net', label: 'On-net' }, { value: 'off_net', label: 'Off-net' }]
const fmt = (n: number): string => (Number.isFinite(n) ? String(n) : '')

function formOf(initial: WizardNode | null, doc: WizardDoc): Form {
  const n = initial ?? blankNode(doc)
  return {
    name: n.name, type: n.type, city: n.city ?? '', country: n.country, lat: fmt(n.lat), lng: fmt(n.lng), owner: n.owner, on_net: n.on_net ?? '',
    confidential: n.confidential, id: n.id, idEdited: !!initial,
  }
}

function problemOf(f: Form, id: string, taken: ReadonlySet<string>, lat: number, lng: number): string | null {
  if (!f.name.trim()) return 'Give the landing a name.'
  if (!id) return 'Give the landing an id.'
  if (taken.has(id)) return `The id ${id} is already taken.`
  if (f.country.trim().length !== 2) return 'Give a 2-letter country code.'
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return 'Give a latitude and longitude (you can paste "lat, lng").'
  return null
}

export function NewLandingForm({ doc, nodes, net, initial, onSave, onUseExisting, onCancel }: {
  doc: WizardDoc; nodes: CableNode[]; net: NetIndex; initial: WizardNode | null
  onSave: (n: WizardNode) => void; onUseExisting: (n: CableNode) => void; onCancel: () => void
}) {
  const { t, btn } = useWizStyles()
  const [f, setF] = useState<Form>(() => formOf(initial, doc))
  const nda = doc.system.cable_type === 'nda'
  const others = takenNodeIds({ ...doc, nodes: doc.nodes.filter(n => n.ref !== initial?.ref) }, net)
  const id = f.idEdited ? cleanId(f.id, ID_MAX.node) : suggestNodeId({ name: f.name, city: f.city || null, type: f.type }, doc.system.id, others)
  const lat = f.lat.trim() === '' ? Number.NaN : Number(f.lat)
  const lng = f.lng.trim() === '' ? Number.NaN : Number(f.lng)
  const problem = problemOf(f, id, others, lat, lng)
  const dups = f.name.trim() ? likelyDuplicates({ name: f.name, city: f.city || null, country: f.country, lat, lng }, nodes) : []
  const set = (p: Partial<Form>) => setF(prev => ({ ...prev, ...p }))
  const setCoord = (key: 'lat' | 'lng') => (v: string) => {
    const pair = splitCoords(v)
    set(pair ? { lat: pair[0], lng: pair[1] } : { [key]: v })
  }
  const save = () => onSave({
    ref: initial?.ref ?? newNodeRef(doc), existing: false, id, name: f.name.trim(), type: f.type, country: f.country.trim().toUpperCase(), city: f.city.trim() || null,
    lat, lng, owner: f.owner.trim(), on_net: f.on_net || null, confidential: nda || f.confidential, description: initial?.description ?? null,
  })
  return (
    <form onSubmit={e => { e.preventDefault(); if (!problem) save() }} aria-label={initial ? 'Edit landing' : 'Create a new landing'}
      style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 8, border: `1px solid ${t.green}88`, background: t.bgCard }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>{initial ? `Edit ${initial.id}` : 'Create a new landing'}</div>
      <div style={FORM_GRID}>
        <Field label="Name *" value={f.name} onChange={v => set({ name: v })} placeholder="Sydney Landing Station" autoFocus />
        <SelectField label="Type" value={f.type} options={NEW_NODE_TYPES} onChange={v => set({ type: v })} />
        <Field label="City" value={f.city} onChange={v => set({ city: v })} placeholder="Sydney" />
        <Field label="Country code *" value={f.country} onChange={v => set({ country: v.toUpperCase() })} placeholder="AU" maxLength={2} />
        <Field label="Latitude *" value={f.lat} onChange={setCoord('lat')} placeholder="-33.8688 (or paste lat, lng)" inputMode="decimal" />
        <Field label="Longitude *" value={f.lng} onChange={setCoord('lng')} placeholder="151.2093" inputMode="decimal" />
        <Field label="Id *" value={id} onChange={v => set({ id: v, idEdited: true })} mono maxLength={ID_MAX.node} hint="Suggested from the city; change it if you know the station code." />
        <Field label="Owner" value={f.owner} onChange={v => set({ owner: v })} placeholder="Telstra" />
        <SelectField label="On-net" value={f.on_net} options={ON_NET} onChange={v => set({ on_net: v })} />
        <Check label="Confidential (InfraDev NDA)" checked={nda || f.confidential} disabled={nda} onChange={v => set({ confidential: v })}
          hint={nda ? 'Locked on: this is an NDA cable, so its new landings are hidden too.' : 'Hide this landing from everyone without InfraDev NDA.'} />
      </div>
      {dups.length > 0 && (
        <Notice tone="warn">
          <div style={{ fontWeight: 700 }}>This looks like a landing the network already has.</div>
          {dups.map(d => (
            <div key={d.node.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 4 }}>
              <span><span style={{ fontFamily: CODE_FONT }}>{d.node.id}</span> · {d.node.name} ({d.reason})</span>
              <button type="button" onClick={() => onUseExisting(d.node)} style={btn(t.blue)}>Use this one</button>
            </div>
          ))}
        </Notice>
      )}
      {problem && f.name && <div role="status" style={{ fontSize: 12, color: t.textFaint }}>{problem}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="submit" disabled={!!problem} style={{ ...btn(problem ? undefined : t.green), opacity: problem ? 0.5 : 1 }}>{initial ? 'Save landing' : 'Add landing'}</button>
        <button type="button" onClick={onCancel} style={btn()}>Cancel</button>
      </div>
    </form>
  )
}
