/**
 * SitesTab — Target Sites: places we are not present but customers want service.
 * Demand there counts as unmet demand; promoting a site to a PoP moves its demand with it.
 */
// Where it sits: the "Target Sites" tab (DemandShell mounts it). The new-site form is
// TargetSiteForm. The server does the checks (duplicates, nearest on-net PoP).
// Idea: a Target Site is a place we are not present. Demand there counts as unmet demand. Once we
// get there it is promoted to a real PoP, and its demand moves to that PoP while the site stays on
// record (BR-12, BR-24).
import { useMemo, useState } from 'react'
import { api } from '../../api/client'
import type { CableNode, ForecastViewer, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { TargetSiteForm } from './TargetSiteForm'
import { errText } from './forecastUi'
import { Hint } from './Hint'
import { codeLabel } from '../../utils/nodeLabel'

type T = ReturnType<typeof useTheme>

export function SitesTab({ t, phone, sites, viewer, nodes, onChanged }: {
  t: T; phone: boolean; sites: TargetSite[]; viewer: ForecastViewer; nodes: CableNode[]; onChanged: (s: TargetSite[]) => void
}) {
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Forecasting and InfraDev NDA can promote and delete any site. Anyone else can only delete a
  // site they created. The server enforces this too, we just hide the buttons.
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')

  // Promoted sites can't be deleted (the button is hidden). A site that deals still use is refused
  // by the server.
  async function remove(id: string) {
    setError(null)
    try { await api.deleteTargetSite(id); onChanged(sites.filter(s => s.id !== id)) }
    catch (e) { setError(errText(e)) }
  }

  // Tell the server which PoP the site became. We only update the one row locally instead of
  // reloading the list.
  async function promote(id: string, nodeId: string) {
    setError(null)
    try {
      const updated = await api.promoteTargetSite(id, nodeId)
      onChanged(sites.map(s => (s.id === id ? { ...s, promoted_to_node_id: updated.promoted_to_node_id } : s)))
    } catch (e) { setError(errText(e)) }
  }

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 900 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!creating && <button type="button" onClick={() => setCreating(true)} style={iconBtn(t, t.green)}>+ New Target Site</button>}
          <Hint text="Places where we are not present but customers want service. Demand at a Target Site counts as unmet demand (no presence) and builds the case for popping out there. Once we are there, promote the site to its new PoP: its demand moves with it." />
        </div>
        {creating && (
          <TargetSiteForm onCancel={() => setCreating(false)}
            onCreated={s => { api.getTargetSites().then(onChanged).catch(() => onChanged([...sites, s])); setCreating(false) }} />
        )}
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {sites.length === 0 && !creating && <div style={{ fontSize: 12, color: t.textFaint }}>No Target Sites yet.</div>}
        {sites.map(s => (
          <div key={s.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '9px 11px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, flexWrap: 'wrap', opacity: s.promoted_to_node_id ? 0.75 : 1 }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>
                <code style={{ fontSize: 11.5, color: t.blue }}>{s.id}</code> · {s.name}
                {s.promoted_to_node_id && <span style={{ fontSize: 11, color: t.green, marginLeft: 8 }}>● now PoP {s.promoted_to_node_id}</span>}
              </div>
              <div style={{ fontSize: 11, color: t.textFaint }}>
                {[s.operator, s.city, s.country].filter(Boolean).join(' · ')} · {s.lat.toFixed(4)}, {s.lng.toFixed(4)}
                {s.nearest_on_net && <> · nearest on-net: {s.nearest_on_net.node_id} ({s.nearest_on_net.distance_km} km)</>}
              </div>
              {s.notes && <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>{s.notes}</div>}
            </div>
            {seesAll && !s.promoted_to_node_id && <PromoteSite t={t} nodes={nodes} site={s} onPromote={nodeId => void promote(s.id, nodeId)} />}
            {(seesAll || s.created_by === viewer.user) && !s.promoted_to_node_id && (
              <button type="button" onClick={() => void remove(s.id)} style={iconBtn(t, t.red)}>Delete</button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

// The "Promote to PoP" picker. The PoP has to exist already, so it is made in Reference Data first.
// We offer the 12 nearest nodes in the site's own country, nearest first. The distance is a rough
// straight-line one in degrees, good enough just for ordering.
function PromoteSite({ t, nodes, site, onPromote }: { t: T; nodes: CableNode[]; site: TargetSite; onPromote: (nodeId: string) => void }) {
  const [open, setOpen] = useState(false)
  const [nodeId, setNodeId] = useState('')
  const near = useMemo(() => nodes.filter(n => n.country === site.country)
    .sort((a, b) => Math.hypot(a.lat - site.lat, a.lng - site.lng) - Math.hypot(b.lat - site.lat, b.lng - site.lng)).slice(0, 12), [nodes, site])
  if (!open) return <button type="button" onClick={() => setOpen(true)} style={iconBtn(t, t.blue)} title="We are now present here">Promote to PoP…</button>
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <select value={nodeId} onChange={e => setNodeId(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto', maxWidth: 240 }} aria-label="PoP this site became">
        <option value="">PoP it became (create it in Reference Data first)…</option>
        {near.map(n => <option key={n.id} value={n.id}>{codeLabel(n.id, n.name)}</option>)}
      </select>
      <button type="button" disabled={!nodeId} onClick={() => onPromote(nodeId)} style={{ ...iconBtn(t, nodeId ? t.green : undefined), opacity: nodeId ? 1 : 0.5 }}>Promote</button>
      <button type="button" onClick={() => setOpen(false)} style={iconBtn(t)}>Cancel</button>
    </span>
  )
}
