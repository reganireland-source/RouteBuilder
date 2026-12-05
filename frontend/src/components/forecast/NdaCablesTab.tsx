/**
 * NdaCablesTab — the InfraDev NDA cables: confidential projects known by a code name (spec §32).
 *
 * Like Target Sites, a place to see what we hold and to change it. Only InfraDev NDA gets here: nobody else is ever told these cables
 * exist (the server leaves them, their segments and their landings out of everything they read). A cable is never routed over in a
 * solution; it only gathers demand under its code name. For each one: its code name and real name, its lifecycle, what it is made of
 * (segments and landings), and the landings that must be flagged confidential too so they stay out of sight of everyone else.
 */
import { useState } from 'react'
import { api } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, EolStatus, ForecastViewer, RfsStatus } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { errText } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

interface Data { systems: CableSystem[]; segments: CableSegment[]; nodes: CableNode[] }

/** Everything an NDA viewer reads is fetched here, after the identity headers are set, so the confidential records are in it. */
const load = async (): Promise<Data> => {
  const [systems, segments, nodes] = await Promise.all([api.getSystems(), api.getSegments(), api.getNodes()])
  return { systems, segments, nodes }
}

const QUARTER = /^\d{4}-Q[1-4]$/

// ── The draft behind the create and edit forms ───────────────────────────────

interface Draft {
  id: string; name: string; code_name: string; description: string
  rfs_status: RfsStatus; rfs_quarter: string; eol_status: EolStatus; eol_quarter: string
  design: string; pairs: string; owners: string
}

const BLANK: Draft = {
  id: '', name: '', code_name: '', description: '', rfs_status: 'planned', rfs_quarter: '', eol_status: 'active', eol_quarter: '', design: '', pairs: '', owners: '',
}

const draftOf = (s: CableSystem): Draft => ({
  id: s.id, name: s.name, code_name: s.code_name ?? '', description: s.description ?? '',
  rfs_status: s.rfs_status ?? 'in_service', rfs_quarter: s.rfs_quarter ?? '', eol_status: s.eol_status ?? 'active', eol_quarter: s.eol_quarter ?? '',
  design: s.design_capacity_per_fp_t == null ? '' : String(s.design_capacity_per_fp_t),
  pairs: s.fiber_pair_count == null ? '' : String(s.fiber_pair_count),
  owners: (s.consortium_owners ?? []).join(', '),
})

/** Why a draft cannot be saved yet, or an empty string. */
function problem(d: Draft, creating: boolean): string {
  if (creating && !d.id.trim()) return 'Give it an id.'
  if (!d.name.trim()) return 'Give it a name.'
  if (!d.code_name.trim()) return 'Give it a code name — it is how everyone else will see the demand on it.'
  if (d.rfs_status === 'planned' && !QUARTER.test(d.rfs_quarter)) return 'A planned cable needs its ready-for-service quarter, like 2028-Q2.'
  if (d.eol_status === 'eol' && !QUARTER.test(d.eol_quarter)) return 'An end-of-life cable needs its quarter, like 2040-Q4.'
  if (d.design.trim() && Number(d.design) <= 0 || Number.isNaN(Number(d.design))) return 'Design capacity per fibre pair must be above zero (Tbps).'
  if (d.pairs.trim() && !(Number.isInteger(Number(d.pairs)) && Number(d.pairs) >= 0)) return 'Fibre pairs must be a whole number.'
  return ''
}

/** The fields the server takes; a blank clears an optional one. */
function bodyOf(d: Draft) {
  return {
    name: d.name.trim(), code_name: d.code_name.trim(), description: d.description.trim(), confidential: true,
    rfs_status: d.rfs_status, rfs_quarter: d.rfs_status === 'planned' ? d.rfs_quarter : null,
    eol_status: d.eol_status, eol_quarter: d.eol_status === 'eol' ? d.eol_quarter : null,
    design_capacity_per_fp_t: d.design.trim() ? Number(d.design) : null,
    fiber_pair_count: d.pairs.trim() ? Number(d.pairs) : null,
    consortium_owners: d.owners.split(',').map(x => x.trim()).filter(Boolean),
  }
}

// ── Small pieces ─────────────────────────────────────────────────────────────

function Field({ t, label, value, onChange, placeholder, wide }: { t: T; label: string; value: string; onChange: (v: string) => void; placeholder?: string; wide?: boolean }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em', gridColumn: wide ? '1 / -1' : undefined }}>
      {label}
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400, letterSpacing: 0 }} />
    </label>
  )
}

function Pick<V extends string>({ t, label, value, options, onChange }: { t: T; label: string; value: V; options: { value: V; label: string }[]; onChange: (v: V) => void }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}
      <select value={value} onChange={e => onChange(e.target.value as V)} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400, letterSpacing: 0 }}>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  )
}

const RFS_OPTIONS: { value: RfsStatus; label: string }[] = [{ value: 'in_service', label: 'In service' }, { value: 'planned', label: 'Planned' }]
const EOL_OPTIONS: { value: EolStatus; label: string }[] = [{ value: 'active', label: 'Active' }, { value: 'eol', label: 'End of life' }]

/** The create / edit form. */
function CableForm({ t, draft, creating, busy, error, onChange, onSave, onCancel }: {
  t: T; draft: Draft; creating: boolean; busy: boolean; error: string | null
  onChange: (d: Draft) => void; onSave: () => void; onCancel: () => void
}) {
  const set = (k: keyof Draft) => (v: string) => onChange({ ...draft, [k]: v })
  const why = problem(draft, creating)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, border: `1px solid ${t.pink}66`, background: t.bgCard }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: t.text }}>{creating ? 'New InfraDev NDA cable' : `Edit ${draft.id}`}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
        {creating && <Field t={t} label="Id *" value={draft.id} onChange={set('id')} placeholder="SPARTA" />}
        <Field t={t} label="Code name *" value={draft.code_name} onChange={set('code_name')} placeholder="Project Falcon" />
        <Field t={t} label="Real name *" value={draft.name} onChange={set('name')} placeholder="Trans-Tasman Express" />
        <Pick t={t} label="Ready for service" value={draft.rfs_status} options={RFS_OPTIONS} onChange={v => onChange({ ...draft, rfs_status: v })} />
        {draft.rfs_status === 'planned' && <Field t={t} label="RFS quarter *" value={draft.rfs_quarter} onChange={set('rfs_quarter')} placeholder="2028-Q2" />}
        <Pick t={t} label="Lifecycle" value={draft.eol_status} options={EOL_OPTIONS} onChange={v => onChange({ ...draft, eol_status: v })} />
        {draft.eol_status === 'eol' && <Field t={t} label="EOL quarter *" value={draft.eol_quarter} onChange={set('eol_quarter')} placeholder="2040-Q4" />}
        <Field t={t} label="Fibre pairs" value={draft.pairs} onChange={set('pairs')} placeholder="8" />
        <Field t={t} label="Design capacity / pair (Tbps)" value={draft.design} onChange={set('design')} placeholder="20" />
        <Field t={t} label="Consortium (comma-separated)" value={draft.owners} onChange={set('owners')} placeholder="Telco A, Telco B" wide />
        <Field t={t} label="Description" value={draft.description} onChange={set('description')} placeholder="What it is and why it is confidential" wide />
      </div>
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {!error && why && <div style={{ fontSize: 11, color: t.textFaint }}>{why}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={onSave} disabled={!!why || busy} style={{ ...iconBtn(t, why ? undefined : t.green), opacity: why ? 0.5 : 1 }}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
      </div>
    </div>
  )
}

/** The cable's make-up: its segments, and its landings with the flag that keeps each one out of sight of everyone else. */
function MakeUp({ t, system, data, onFlag }: { t: T; system: CableSystem; data: Data; onFlag: (node: CableNode, on: boolean) => void }) {
  const mine = data.segments.filter(s => s.system_id === system.id)
  const ends = [...new Set(mine.flatMap(s => [s.start_node_id, s.end_node_id]))]
  const nodes = ends.map(id => data.nodes.find(n => n.id === id)).filter((n): n is CableNode => !!n && n.type !== 'branching_unit')
  const sharedWith = (id: string) => new Set(data.segments.filter(s => s.system_id !== system.id && (s.start_node_id === id || s.end_node_id === id)).map(s => s.system_id)).size
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12, fontSize: 11.5, color: t.textMuted }}>
      <div>
        <div style={{ fontWeight: 800, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: t.textFaint }}>Segments · {mine.length}</div>
        {mine.length === 0 && <div style={{ color: t.textFaint }}>None yet — add them in Reference Data with this cable as their system.</div>}
        {mine.map(s => <div key={s.id}><code style={{ fontSize: 11, color: t.text }}>{s.id}</code> {s.start_node_id} → {s.end_node_id} · {Math.round(s.length_km).toLocaleString()} km</div>)}
      </div>
      <div>
        <div style={{ fontWeight: 800, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em', color: t.textFaint }}>Landings · {nodes.length}</div>
        {nodes.map(n => (
          <label key={n.id} style={{ display: 'flex', gap: 6, alignItems: 'center' }} title="Flag the landing confidential so it is hidden from everyone without InfraDev NDA">
            <input type="checkbox" checked={!!n.confidential} onChange={e => onFlag(n, e.target.checked)} />
            <code style={{ fontSize: 11, color: t.text }}>{n.id}</code> {n.name}{n.city ? ` · ${n.city}` : ''}
            {!n.confidential && <span style={{ color: t.yellow }}>visible to all</span>}
            {sharedWith(n.id) > 0 && <span style={{ color: t.orange }} title="Flagging hides this landing from everyone else, including for those cables">also serves {sharedWith(n.id)} other cable{sharedWith(n.id) === 1 ? '' : 's'}</span>}
          </label>
        ))}
      </div>
    </div>
  )
}

function Facts({ t, system, segments }: { t: T; system: CableSystem; segments: number }) {
  const rfs = system.rfs_status === 'planned' ? `RFS ${system.rfs_quarter ?? '?'}` : 'in service'
  const parts = [rfs, system.eol_status === 'eol' ? `EOL ${system.eol_quarter ?? '?'}` : null, `${segments} segment${segments === 1 ? '' : 's'}`,
    system.fiber_pair_count == null ? null : `${system.fiber_pair_count} fibre pairs`,
    system.design_capacity_per_fp_t == null ? null : `${system.design_capacity_per_fp_t} Tbps / pair`,
    system.consortium_owners?.length ? system.consortium_owners.join(' · ') : null].filter(Boolean)
  return <div style={{ fontSize: 11, color: t.textFaint }}>{parts.join(' · ')}</div>
}

function CableCard({ t, system, data, open, onToggle, onEdit, onDelete, onFlag }: {
  t: T; system: CableSystem; data: Data; open: boolean
  onToggle: () => void; onEdit: () => void; onDelete: () => void; onFlag: (node: CableNode, on: boolean) => void
}) {
  const count = data.segments.filter(s => s.system_id === system.id).length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '9px 11px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>
            <span style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.05em', color: t.pink, border: `1px solid ${t.pink}88`, borderRadius: 3, padding: '0 5px', marginRight: 8 }}>INFRADEV NDA</span>
            {system.code_name || <span style={{ color: t.red }}>no code name</span>} · {system.name}
            <code style={{ fontSize: 11, color: t.blue, marginLeft: 8 }}>{system.id}</code>
          </div>
          <Facts t={t} system={system} segments={count} />
          {system.description && <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>{system.description}</div>}
        </div>
        <button type="button" onClick={onToggle} style={iconBtn(t)} aria-expanded={open}>{open ? 'Hide' : 'Segments & landings'}</button>
        <button type="button" onClick={onEdit} style={iconBtn(t, t.blue)}>Edit</button>
        <button type="button" onClick={onDelete} style={iconBtn(t, t.red)}>Delete</button>
      </div>
      {open && <MakeUp t={t} system={system} data={data} onFlag={onFlag} />}
    </div>
  )
}

// ── The page ─────────────────────────────────────────────────────────────────

export function NdaCablesTab({ t, phone, viewer }: { t: T; phone: boolean; viewer: ForecastViewer }) {
  const [rev, setRev] = useState(0)
  const sees = viewer.roles.includes('infradev_nda')
  const { data, error: loadError } = useFetch<Data>(sees ? load : null, [rev])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [editing, setEditing] = useState<string | null>(null)          // the id being edited; null while creating
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (job: () => Promise<unknown>, done?: () => void) => {
    setBusy(true); setError(null)
    try { await job(); setRev(r => r + 1); done?.() }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }
  const save = () => {
    if (!draft) return
    const job = editing
      ? () => api.updateSystem(editing, bodyOf(draft))
      : () => api.createSystem({ id: draft.id.trim(), ...bodyOf(draft) } as unknown as CableSystem)
    void run(job, () => setDraft(null))
  }
  const remove = (s: CableSystem) => {
    if (window.confirm(`Delete ${s.code_name || s.name}? Its segments are not deleted — they are left without a system.`)) void run(() => api.deleteSystem(s.id))
  }
  const flag = (n: CableNode, on: boolean) => void run(() => api.updateNode(n.id, { confidential: on }))

  if (!sees) return <div style={scrollerStyle(phone)}><div style={{ fontSize: 12, color: t.textMuted }}>InfraDev NDA cables are only for people with InfraDev NDA.</div></div>
  const cables = (data?.systems ?? []).filter(s => s.confidential)
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 900 }}>
        <div style={{ fontSize: 12, color: t.textMuted }}>
          Confidential cable projects, known by a code name. Nobody without InfraDev NDA is told they exist: they are never routed over in a solution and only gather demand, under their code name. Flag each landing confidential too, so it is hidden with the cable.
        </div>
        {!draft && <button type="button" onClick={() => { setEditing(null); setDraft(BLANK) }} style={{ ...iconBtn(t, t.green), alignSelf: 'flex-start' }}>+ New InfraDev NDA cable</button>}
        {draft && <CableForm t={t} draft={draft} creating={!editing} busy={busy} error={error} onChange={setDraft} onSave={save} onCancel={() => setDraft(null)} />}
        {!draft && (error ?? loadError) && <div style={{ fontSize: 12, color: t.red }}>⚠ {error ?? loadError}</div>}
        {data && cables.length === 0 && !draft && <div style={{ fontSize: 12, color: t.textFaint }}>No InfraDev NDA cables yet.</div>}
        {data && cables.map(s => (
          <CableCard key={s.id} t={t} system={s} data={data} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)}
            onEdit={() => { setEditing(s.id); setDraft(draftOf(s)) }} onDelete={() => remove(s)} onFlag={flag} />
        ))}
      </div>
    </div>
  )
}
