/**
 * NdaCablesTab — the InfraDev NDA cables: confidential projects known by a code name (spec §32).
 *
 * Like Target Sites, a place to see what we hold and to change it. Only InfraDev NDA gets here: nobody else is ever told these cables
 * exist (the server leaves them, their segments and their landings out of everything they read). A cable is never routed over in a
 * solution; it only gathers demand under its code name. For each one: its code name and real name, its lifecycle, what it is made of
 * (segments and landings), and the landings that must be flagged confidential too so they stay out of sight of everyone else.
 */
import { Suspense, lazy, useState } from 'react'
import { api } from '../../api/client'
import type { CableNode, CableSegment, CableSystem, ForecastViewer } from '../../types'
import type { WizardStart } from '../../utils/cableWizard'
import { useTheme } from '../../theme'
import { iconBtn, scrollerStyle } from '../fullViewChrome'
import { errText } from './forecastUi'
import { useFetch } from './useFetch'

const CableWizard = lazy(() => import('../cablewizard/CableWizard').then(m => ({ default: m.CableWizard })))

type T = ReturnType<typeof useTheme>

interface Data { systems: CableSystem[]; segments: CableSegment[]; nodes: CableNode[] }

/** Everything an NDA viewer reads is fetched here, after the identity headers are set, so the confidential records are in it. */
const load = async (): Promise<Data> => {
  const [systems, segments, nodes] = await Promise.all([api.getSystems(), api.getSegments(), api.getNodes()])
  return { systems, segments, nodes }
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
            <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', color: t.pink, border: `1px solid ${t.pink}88`, borderRadius: 3, padding: '0 5px', marginRight: 8 }}>INFRADEV NDA</span>
            {system.code_name || <span style={{ color: t.red }}>no code name</span>} · {system.name}
            <code style={{ fontSize: 11, color: t.blue, marginLeft: 8 }}>{system.id}</code>
          </div>
          <Facts t={t} system={system} segments={count} />
          {system.description && <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>{system.description}</div>}
        </div>
        <button type="button" onClick={onToggle} style={iconBtn(t)} aria-expanded={open}>{open ? 'Hide' : 'Segments & landings'}</button>
        <button type="button" onClick={onEdit} style={iconBtn(t, t.blue)} title="Open this cable in the Cable Wizard">Edit</button>
        <button type="button" onClick={onDelete} style={iconBtn(t, t.red)}>Delete</button>
      </div>
      {open && <MakeUp t={t} system={system} data={data} onFlag={onFlag} />}
    </div>
  )
}

// ── The page ─────────────────────────────────────────────────────────────────

export function NdaCablesTab({ t, phone, viewer, onNetworkChanged }: { t: T; phone: boolean; viewer: ForecastViewer; onNetworkChanged?: () => void }) {
  const [rev, setRev] = useState(0)
  const sees = viewer.roles.includes('infradev_nda')
  const { data, error: loadError } = useFetch<Data>(sees ? load : null, [rev])
  const [wizard, setWizard] = useState<WizardStart | null>(null)       // the Cable Wizard, open on a blank cable or a review of one
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (job: () => Promise<unknown>) => {
    setBusy(true); setError(null)
    try { await job(); setRev(r => r + 1) }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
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
          Confidential cable projects, known by a code name. Nobody without InfraDev NDA is told they exist: they are never routed over in a solution and only gather demand, under their code name. Flag each landing confidential too, so it is hidden with the cable. Build a new one, or edit one, in the Cable Wizard.
        </div>
        <button type="button" onClick={() => setWizard({ kind: 'blank' })} style={{ ...iconBtn(t, t.green), alignSelf: 'flex-start' }}>+ New InfraDev NDA cable</button>
        {(error ?? loadError) && <div style={{ fontSize: 12, color: t.red }}>⚠ {error ?? loadError}</div>}
        {data && cables.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No InfraDev NDA cables yet.</div>}
        {data && cables.map(s => (
          <CableCard key={s.id} t={t} system={s} data={data} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)}
            onEdit={() => setWizard({ kind: 'review', systemId: s.id })} onDelete={() => remove(s)} onFlag={flag} />
        ))}
        {busy && <div style={{ fontSize: 11, color: t.textFaint }}>Saving…</div>}
      </div>
      {wizard && (
        <Suspense fallback={null}>
          <CableWizard variant="modal" initial={wizard} onClose={() => setWizard(null)} onPublished={() => { setRev(r => r + 1); onNetworkChanged?.() }} />
        </Suspense>
      )}
    </div>
  )
}
