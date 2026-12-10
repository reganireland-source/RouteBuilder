/**
 * NodeCodeChangeDialog — give a node a new code (its 4-alpha PoP / CLS id) without breaking any link.
 * Preview first: it says how many cable segments, saved routes, forecast circuits, alias rules, Target Sites and notes name the node and
 * will move with it, then one confirm makes the change (POST /api/nodes/{id}/rename; see backend/app/node_rename.py for what is touched).
 * Free text that merely mentions the old code, and the audit history, are not rewritten. The old code can be kept as an alias so text that
 * still says it (a CRM file, a feasibility path) keeps resolving to the node.
 *
 * Where it sits: RefDataModal opens it for one node. It owns only the form state. The server does all the real work, and this
 * dialog never touches a document itself.
 * The flow is two steps with one button. First press runs a dry run (nothing is saved) and shows what would move. The same button
 * then turns into "Change code to X", and pressing it runs the real change. Editing the code or the alias tick throws the preview
 * away, so you can never confirm a change you have not looked at.
 */
import { useState } from 'react'
import { api } from '../api/client'
import type { CableNode, NodeCodeChangeResult } from '../types'
import { useTheme } from '../theme'
import { iconBtn, inputStyle } from './fullViewChrome'

// What we let through in the box. The server has the final say, but checking here gives the message
// before a round trip.
const CODE_OK = /^[A-Za-z0-9_&-]{1,15}$/

// The first thing wrong with the new code, as text for the person, or null if it is fine. An empty
// box is not a problem (no red text while they have not typed yet). The Actions button is
// disabled instead.
function problemWith(code: string, node: CableNode, nodes: CableNode[]): string | null {
  if (!code) return null
  if (!CODE_OK.test(code)) return 'Letters, digits, hyphens, underscores and & only (up to 15)'
  if (code === node.id) return 'That is the current code'
  if (nodes.some(n => n.id === code)) return `A node ${code} already exists`
  return null
}

// The dry run's answer: what will move to the new code. Each line is a kind of record and how many
// records of that kind name the node. The number of places is added only when it is higher, which
// happens when one record mentions the node in several places.
function Preview({ result }: { result: NodeCodeChangeResult }) {
  const t = useTheme()
  return (
    <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, padding: '8px 12px', background: t.bgCard }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 4 }}>What will move to <code>{result.new_id}</code></div>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none', fontSize: 12.5, color: t.textMuted, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {result.changes.map(c => (
          <li key={c.label}><b style={{ color: t.text }}>{c.documents}</b> {c.label.toLowerCase()}{c.references > c.documents && ` (${c.references} places)`}</li>
        ))}
      </ul>
      <div style={{ fontSize: 11.5, color: t.textFaint, marginTop: 6 }}>Names, descriptions and notes that only mention the old code in words are not rewritten, and the audit history stays as written.</div>
    </div>
  )
}

// The Cancel button and the one main button. The main button changes meaning: before a preview it
// is "Preview" (a dry run), after one it is "Change code to X" (the real thing, in orange). It is
// off while busy, and before the preview if the code is not usable.
function Actions({ busy, blocked, previewed, newId, onClose, onRun }: { busy: boolean; blocked: boolean; previewed: boolean; newId: string; onClose: () => void; onRun: (dryRun: boolean) => void }) {
  const t = useTheme()
  const off = busy || (!previewed && blocked)
  const style = { ...iconBtn(t, previewed ? t.orange : t.blue), opacity: off ? 0.5 : 1 }
  let text = 'Preview'
  if (busy) text = previewed ? 'Changing…' : 'Checking…'
  else if (previewed) text = `Change code to ${newId}`
  return (
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
      <button type="button" onClick={onClose} style={iconBtn(t)}>Cancel</button>
      <button type="button" disabled={off} onClick={() => onRun(!previewed)} style={style}>{text}</button>
    </div>
  )
}

// Shown after the real change has gone through.
function Done({ result, onClose }: { result: NodeCodeChangeResult; onClose: () => void }) {
  const t = useTheme()
  return (
    <>
      <div role="status" style={{ fontSize: 13, color: t.green }}>
        Done: <code>{result.old_id}</code> is now <code>{result.new_id}</code> — {result.documents} record{result.documents === 1 ? '' : 's'} updated.
        {result.alias_added && <> The old code is kept as an alias, so text that still says <code>{result.old_id}</code> resolves to it.</>}
      </div>
      <div style={{ fontSize: 11.5, color: t.textFaint }}>Anyone with the app already open needs to refresh to see the new code.</div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button type="button" onClick={onClose} style={iconBtn(t, t.blue)}>Close</button></div>
    </>
  )
}

// `nodes` is the full node list, only used to catch a code that is already taken. onDone tells the
// parent to reload its data after a real change, and onClose closes the dialog.
export function NodeCodeChangeDialog({ node, nodes, onClose, onDone }: { node: CableNode; nodes: CableNode[]; onClose: () => void; onDone: () => void }) {
  const t = useTheme()
  const [code, setCode] = useState('')
  const [alias, setAlias] = useState(true)
  const [preview, setPreview] = useState<NodeCodeChangeResult | null>(null)
  const [done, setDone] = useState<NodeCodeChangeResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The code is trimmed and upper-cased before it is checked or sent. The box also shows capitals
  // (a CSS transform), but what is held in `code` is exactly what was typed.
  const newId = code.trim().toUpperCase()
  const problem = problemWith(newId, node, nodes)
  // A preview only counts if it was made for the code that is in the box now. The onChange handlers
  // below clear it when the code or the alias tick changes, so the check here is the second guard.
  const previewed = preview !== null && preview.new_id === newId

  // dryRun true: ask the server what would change and keep the answer as the preview. dryRun false:
  // make the change, show Done and tell the parent. Both send the alias choice with the request.
  const run = async (dryRun: boolean) => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.renameNode(node.id, { new_id: newId, dry_run: dryRun, keep_old_as_alias: alias })
      if (dryRun) setPreview(r)
      else { setDone(r); onDone() }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const label: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }
  // The dark backdrop closes the dialog when you press on it. target === currentTarget makes sure a
  // press that began inside the panel does not count.
  // The body has two states. Once the change has gone through, the form is replaced by the Done
  // message. Before that, the form shows the Preview box only while the preview matches the code in
  // the box (see previewed), and the main button stays off while nothing is typed or the code has a
  // problem, until a preview exists.
  return (
    <div role="dialog" aria-modal="true" aria-label={`Change the code of ${node.id}`} onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, zIndex: 3000, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: 'min(560px, 100%)', maxHeight: '90vh', overflowY: 'auto', background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 10, padding: 18, display: 'flex', flexDirection: 'column', gap: 12, color: t.text }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 800 }}>Change node code</div>
          <div style={{ fontSize: 12.5, color: t.textMuted, marginTop: 2 }}>
            <code>{node.id}</code> · {node.name}. The same node gets a new code; every cable, saved route, forecast circuit and rule that names it moves with it.
          </div>
        </div>

        {done ? <Done result={done} onClose={onClose} /> : (
          <>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={label}>New code</span>
              <input autoFocus value={code} onChange={e => { setCode(e.target.value); setPreview(null); setError(null) }} placeholder="4-alpha code, e.g. SYDQ" aria-label="New code" maxLength={15}
                style={{ ...inputStyle(t, true), textTransform: 'uppercase', fontFamily: 'ui-monospace, monospace' }} />
              {problem && <span role="alert" style={{ fontSize: 12, color: t.red }}>{problem}</span>}
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 12.5, color: t.textMuted }}>
              <input type="checkbox" checked={alias} onChange={e => { setAlias(e.target.checked); setPreview(null) }} style={{ marginTop: 2 }} />
              <span>Keep <code>{node.id}</code> as an alias for the new code, so a CRM file or feasibility path that still says it keeps matching this node.</span>
            </label>

            {previewed && preview && <Preview result={preview} />}
            {error && <div role="alert" style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}

            <Actions busy={busy} blocked={!newId || !!problem} previewed={previewed} newId={newId} onClose={onClose} onRun={run} />
          </>
        )}
      </div>
    </div>
  )
}
