/**
 * DraftList — where the wizard starts: the viewer's stored drafts to continue or delete, a new cable, or a review of an
 * existing cable picked from a searchable list.
 */
import { useState } from 'react'
import { api } from '../../api/client'
import type { CableSystem, DraftSummary } from '../../types'
import { CABLE_TYPE_LABEL, type WizardStart } from '../../utils/cableWizard'
import { errText } from '../forecast/forecastUi'
import { CODE_FONT } from '../forecast/SegmentChain'
import { useFetch } from '../forecast/useFetch'
import { Notice, Section, Tag, useWizStyles } from './wizardUi'

const when = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

function DraftRow({ d, onOpen, onDelete }: { d: DraftSummary; onOpen: () => void; onDelete: () => void }) {
  const { t, btn } = useWizStyles()
  return (
    <li style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>
          {d.title || d.system_id || 'Untitled cable'}
          {d.system_id && <span style={{ fontFamily: CODE_FONT, fontSize: 11, color: t.blue, marginLeft: 8 }}>{d.system_id}</span>}
        </div>
        <div style={{ fontSize: 11.5, color: t.textFaint }}>
          {d.mode === 'review' ? 'Cable Review' : 'New cable'} · {CABLE_TYPE_LABEL[d.cable_type] ?? d.cable_type} · step: {d.step}
          {d.author ? ` · ${d.author}` : ''}{when(d.updated_at) ? ` · ${when(d.updated_at)}` : ''}
        </div>
      </div>
      {d.errors > 0 && <Tag color={t.red}>{d.errors} error{d.errors === 1 ? '' : 's'}</Tag>}
      {d.warnings > 0 && <Tag color={t.orange}>{d.warnings} warning{d.warnings === 1 ? '' : 's'}</Tag>}
      <button type="button" onClick={onOpen} style={btn(t.blue)}>Continue</button>
      <button type="button" onClick={onDelete} style={btn(t.red)} aria-label={`Delete the draft ${d.title || d.system_id || ''}`}>Delete</button>
    </li>
  )
}

function ReviewPicker({ systems, onPick }: { systems: CableSystem[]; onPick: (id: string) => void }) {
  const { t, btn, input } = useWizStyles()
  const [q, setQ] = useState('')
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = words.length === 0 ? [] : systems.filter(s => words.every(w => `${s.id} ${s.name} ${s.code_name ?? ''}`.toLowerCase().includes(w))).slice(0, 8)
  return (
    <Section title="Review an existing cable">
      <div style={{ fontSize: 12, color: t.textMuted }}>The same steps, filled in from the network, with a checklist of gaps and a final “mark verified”.</div>
      <label style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }} htmlFor="cw-review-search">Search cables to review</label>
      <input id="cw-review-search" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search cables by id or name" autoComplete="off" style={input} />
      {q.trim() !== '' && hits.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No cable matches.</div>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {hits.map(s => (
          <li key={s.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', borderRadius: 6, background: t.bgInput, border: `1px solid ${t.border}` }}>
            <span style={{ fontFamily: CODE_FONT, fontSize: 12, color: t.blue }}>{s.id}</span>
            <span style={{ flex: 1, fontSize: 12.5, color: t.text }}>{s.confidential && s.code_name ? s.code_name : s.name}</span>
            <button type="button" onClick={() => onPick(s.id)} style={btn(t.green)} aria-label={`Review ${s.name}`}>Review</button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function DraftList({ systems, onStart }: { systems: CableSystem[]; onStart: (s: WizardStart) => void }) {
  const { t, btn } = useWizStyles()
  const [rev, setRev] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const { data, error: loadError, loading } = useFetch(api.cableWizardDrafts, [rev])
  const remove = async (d: DraftSummary) => {
    if (!window.confirm(`Delete the draft “${d.title || d.system_id || 'Untitled cable'}”? This cannot be undone.`)) return
    try { await api.deleteCableDraft(d.id); setRev(r => r + 1) } catch (e) { setError(errText(e)) }
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 960 }}>
      <Section title="Start">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" data-autofocus onClick={() => onStart({ kind: 'blank' })} style={btn(t.green)}>+ New cable</button>
          <span style={{ fontSize: 12, color: t.textMuted }}>A cable, its landings and its segments, kept as a draft until you publish it.</span>
        </div>
      </Section>
      <ReviewPicker systems={systems} onPick={id => onStart({ kind: 'review', systemId: id })} />
      <Section title={data ? `Your drafts · ${data.length}` : 'Your drafts'}>
        {(error ?? loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
        {loading && !data && <div style={{ fontSize: 12, color: t.textFaint }}>Loading…</div>}
        {data && data.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No drafts. A cable you start is saved here as you go.</div>}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {(data ?? []).map(d => <DraftRow key={d.id} d={d} onOpen={() => onStart({ kind: 'draft', id: d.id })} onDelete={() => void remove(d)} />)}
        </ul>
      </Section>
    </div>
  )
}
