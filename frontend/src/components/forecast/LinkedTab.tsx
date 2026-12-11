/**
 * LinkedTab — linked deals (spec §5.5, Phase 4). A global RFP bid directly
 * and through partners is several deals but one need. Link them, mark one
 * direct and the rest indirect (with the partner), and the indirect deals'
 * solutions take 0% by default so the need counts once (100/0/0). Shares can
 * then be moved — 60/40 when it is unclear which channel wins — but the
 * server rejects more than 100% per need (ALG-04).
 */
// Where it sits: the "Linked" tab of the RouteForecaster shell (DemandShell mounts it). It talks to
// the linked-group endpoints (api.getLinkedGroups and friends). Its deal search is DealPicker.
// Idea: the channel share is a multiplier on a solution's weighted demand. For one underlying need,
// the direct share plus the indirect shares must not go over 100%, otherwise the same need would be
// counted twice (BR-08, ALG-04). The server checks this and refuses with a 422. We show its
// message.
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { DealRow, LinkedGroupInput, LinkedGroupView } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { ConfirmDialog } from '../ConfirmDialog'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { DealPicker } from './DealPicker'
import { errText, fmtDemand, parsePercent, pct } from './forecastUi'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

// The list of linked groups, plus the "+ Link deals" form. After any change we simply read the
// groups again from the server (`load`), because it is the server that works out the weighted
// demand and the defaults.
export function LinkedTab() {
  const t = useTheme()
  const phone = useNarrow()
  const [groups, setGroups] = useState<LinkedGroupView[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api.getLinkedGroups().then(setGroups).catch(e => setError(errText(e)))
  }, [])
  useEffect(() => { load() }, [load])

  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 1000 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!creating && <button type="button" onClick={() => setCreating(true)} style={iconBtn(t, t.green)}>+ Link deals</button>}
          <Hint text="Deals that are the same underlying need — typically one direct bid and partners bidding the same RFP. Linking makes the need count once." />
        </div>
        {creating && (
          <GroupForm t={t} onCancel={() => setCreating(false)}
            onSave={async body => { await api.createLinkedGroup(body); setCreating(false); load() }} />
        )}
        {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
        {groups && groups.length === 0 && !creating && <div style={{ fontSize: 12, color: t.textFaint }}>No linked deals yet.</div>}
        {groups?.map(g => <GroupCard key={g.id} t={t} g={g} onChanged={load} />)}
      </div>
    </div>
  )
}

// Makes a new group. You add deals through the picker. The first deal you add becomes the direct
// one and every later one starts as indirect, because a group has exactly one direct deal. The
// server then gives the indirect deals' solutions 0% so the need counts once (100 / 0 / 0).
function GroupForm({ t, onSave, onCancel }: {
  t: T; onSave: (b: LinkedGroupInput) => Promise<void>; onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [members, setMembers] = useState<LinkedGroupInput['members']>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const add = (d: DealRow) => {
    setNames(prev => ({ ...prev, [d.id]: d.customer ? d.name + ' (' + d.customer + ')' : d.name }))
    setMembers(prev => [...prev, { opportunity_id: d.id, role: prev.some(m => m.role === 'direct') ? 'indirect' : 'direct', partner: null }])
  }
  async function save() {
    setError(null)
    try { await onSave({ name: name.trim(), members }) } catch (e) { setError(errText(e)) }
  }
  // A group needs a name, at least two deals and exactly one direct deal. The same checks happen
  // again on the server.
  const valid = name.trim() && members.length >= 2 && members.filter(m => m.role === 'direct').length === 1
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
      <input value={name} onChange={e => setName(e.target.value)} placeholder="Name, e.g. Bank X global RFP" style={inputStyle(t)} />
      {members.map((m, i) => (
        <div key={m.opportunity_id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.text }}>
          <span style={{ flex: 1, minWidth: 180 }}>{names[m.opportunity_id]}</span>
          <select value={m.role} onChange={e => setMembers(members.map((x, j) => (j === i ? { ...x, role: e.target.value as 'direct' | 'indirect' } : x)))} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
            <option value="direct">Direct</option><option value="indirect">Indirect</option>
          </select>
          {m.role === 'indirect' && (
            <input value={m.partner ?? ''} placeholder="Partner" onChange={e => setMembers(members.map((x, j) => (j === i ? { ...x, partner: e.target.value || null } : x)))} style={{ ...inputStyle(t), flex: '0 1 160px' }} />
          )}
          <button type="button" aria-label="Remove" onClick={() => setMembers(members.filter((_, j) => j !== i))} style={iconBtn(t)}>✕</button>
        </div>
      ))}
      <DealPicker extra={{ linked: false }} exclude={members.map(m => m.opportunity_id)} onPick={add}
        placeholder="Find a deal to add — by name, customer, ID or seller…" />
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => void save()} disabled={!valid} style={{ ...iconBtn(t, valid ? t.green : undefined), opacity: valid ? 1 : 0.5 }}>Link</button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
        <Hint text="One deal is direct; indirect deals start at 0% so the need is counted once." style={{ alignSelf: 'center' }} />
      </div>
    </div>
  )
}

// Direct, or Indirect via the partner when we know who it is.
function roleLabel(role: 'direct' | 'indirect', partner?: string | null): string {
  if (role === 'direct') return 'Direct'
  return partner ? 'Indirect via ' + partner : 'Indirect'
}

// One linked group with a row per solution. `draft` holds channel percentages the person has typed
// but not saved, and `dups` holds changed "same need as" choices. Both are keyed by
// "dealId/solutionId". Nothing is sent until "Save shares".
function GroupCard({ t, g, onChanged }: { t: T; g: LinkedGroupView; onChanged: () => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [dups, setDups] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  // The direct deals' solutions: the things an indirect solution can say it is the same need as.
  const directSols = g.members.filter(m => m.role === 'direct').flatMap(m => m.solutions.filter(s => s.key).map(s => ({ key: s.key!, name: s.name })))
  // True while there is an unsaved edit. It shows the Save and Discard buttons.
  const dirty = Object.keys(draft).length > 0 || Object.keys(dups).length > 0

  async function save() {
    setError(null)
    // Send only the solutions that were actually edited. Percent is what the person types, the
    // server wants a fraction, and parsePercent does that. Something that does not read as a number
    // becomes 0%.
    const items = g.members.flatMap(m => m.solutions.filter(s => {
      const id = `${m.opportunity_id}/${s.solution_id}`
      return id in draft || id in dups
    }).map(s => {
      const id = `${m.opportunity_id}/${s.solution_id}`
      return {
        opportunity_id: m.opportunity_id, solution_id: s.solution_id,
        channel_share: id in draft ? (parsePercent(draft[id]) ?? 0) : s.channel_share,
        duplicates_solution: id in dups ? (dups[id] || null) : s.duplicates_solution,
      }
    }))
    try { await api.setLinkedShares(g.id, items); setDraft({}); setDups({}); onChanged() }
    catch (e) { setError(errText(e)) }
  }

  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: t.text }}>{g.name}</div>
          <div style={{ fontSize: 11, color: t.textFaint }}>{g.members.length} deals · counts as {fmtDemand(g.weighted_gbps, 0)} weighted</div>
        </div>
        <button type="button" onClick={() => setConfirm(true)} style={iconBtn(t, t.red)}>Unlink</button>
      </div>
      {g.errors.map((e, i) => <div key={i} style={{ fontSize: 12, color: t.red }}>⚠ {e}</div>)}
      {g.members.map(m => (
        <div key={m.opportunity_id} style={{ borderTop: `1px solid ${t.border}`, paddingTop: 6 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: t.text }}>
            {roleLabel(m.role, m.partner)} · {m.nda ? '🔒 ' : ''}{m.name}
            <span style={{ fontWeight: 400, color: t.textFaint }}> {m.code ?? ''}</span>
          </div>
          {m.solutions.map(s => {
            const id = `${m.opportunity_id}/${s.solution_id}`
            return (
              <div key={s.solution_id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.text, padding: '4px 0 4px 12px' }}>
                <span style={{ flex: 1, minWidth: 160 }}>{s.name}</span>
                {m.role === 'indirect' && !m.redacted && (
                  <select aria-label="Same need as" value={id in dups ? dups[id] : (s.duplicates_solution ?? '')}
                    onChange={e => setDups({ ...dups, [id]: e.target.value })} style={{ ...inputStyle(t), flex: '0 1 220px' }}>
                    <option value="">A separate need</option>
                    {directSols.map(d => <option key={d.key} value={d.key}>Same need as: {d.name}</option>)}
                  </select>
                )}
                <label style={{ display: 'flex', gap: 4, alignItems: 'center', color: t.textMuted }}>
                  channel
                  <input value={draft[id] ?? String(Math.round(s.channel_share * 100))} disabled={m.redacted} inputMode="numeric"
                    onChange={e => setDraft({ ...draft, [id]: e.target.value })} style={{ ...inputStyle(t), width: 52, flex: '0 0 auto', textAlign: 'right' }} />%
                </label>
                <span style={{ minWidth: 70, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtDemand(s.weighted_gbps, s.weighted_fp)}</span>
              </div>
            )
          })}
        </div>
      ))}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {dirty && (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={() => void save()} style={iconBtn(t, t.green)}>Save shares</button>
          <button type="button" onClick={() => { setDraft({}); setDups({}) }} style={iconBtn(t)}>Discard</button>
          <span style={{ fontSize: 11, color: t.textFaint, alignSelf: 'center' }}>Each need: direct + indirect shares ≤ {pct(1)}.</span>
        </div>
      )}
      {confirm && (
        <ConfirmDialog title="Unlink these deals?" body="Every deal goes back to counting on its own at 100%." confirmLabel="Unlink" danger
          onCancel={() => setConfirm(false)}
          onConfirm={() => { setConfirm(false); api.deleteLinkedGroup(g.id).then(onChanged).catch(e => setError(errText(e))) }} />
      )}
    </div>
  )
}
