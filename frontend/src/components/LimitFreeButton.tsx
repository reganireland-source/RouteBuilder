/**
 * "Limit free capacity" for the Capacity tab of Reference Data.
 *
 * Pick a cable and a ceiling (in Gbps, 100 by default); every segment of that cable whose Free capacity is above the ceiling is brought down to it, so
 * Free ends up between 0 and the ceiling. Free capacity that is already lower is left alone, and Total and Reserved are never touched. The server
 * gives a PREVIEW first (backend POST /api/capacity/limit-free); nothing is saved until the person presses Apply.
 */
import { useState } from 'react'
import { api } from '../api/client'
import type { CableSystem, LimitFreeResult } from '../types'
import { useTheme } from '../theme'
import { NumberInput } from './NumberInput'
import { inputStyle } from './fullViewChrome'

const why = (e: unknown) => (e instanceof Error ? e.message.replace(/^\d{3}:\s*/, '') : String(e))
const tbps = (v: number) => String(Math.round(v * 1000) / 1000) + ' T'

export function LimitFreeButton({ systems, onChanged }: { systems: CableSystem[]; onChanged: () => void }) {
  const t = useTheme()
  const [open, setOpen] = useState(false)
  const [system, setSystem] = useState('')
  const [gbps, setGbps] = useState<number>(100)
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<LimitFreeResult | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const run = async (apply: boolean) => {
    if (!system) { setError('Pick a cable first.'); return }
    setBusy(true); setError(''); setDone('')
    try {
      const r = await api.limitFreeCapacity(system, gbps / 1000, apply)
      setData(r)
      if (apply) { setDone('Capped ' + r.changes.length + ' segment' + (r.changes.length === 1 ? '' : 's') + '.'); onChanged() }
    } catch (e) { setError(why(e)) } finally { setBusy(false) }
  }
  const btn = { padding: '5px 12px', borderRadius: 4, border: `1px solid ${t.blue}`, background: 'transparent', color: t.blue, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' } as const
  const th = { textAlign: 'left', padding: '4px 8px', fontSize: 11, color: t.textFaint, borderBottom: `1px solid ${t.border}`, textTransform: 'uppercase' } as const
  const td = { padding: '4px 8px', fontSize: 12, color: t.text, borderBottom: `1px solid ${t.border}` } as const

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} style={{ ...btn, flexShrink: 0 }} title="Bring the Free capacity of every segment of one cable down to a ceiling (for example 100G). You see the changes first.">Limit free capacity</button>
      {open && (
        <div role="dialog" aria-label="Limit free capacity" onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, background: '#0008', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 8, width: 'min(760px, 100%)', maxHeight: '85vh', overflow: 'auto', padding: 16, color: t.text }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <b style={{ fontSize: 15, flex: 1 }}>Limit free capacity</b>
              <button type="button" onClick={() => setOpen(false)} style={btn}>Close</button>
            </div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 10 }}>
              <label style={{ fontSize: 12, color: t.textMuted }}>Cable<br />
                <select value={system} onChange={e => { setSystem(e.target.value); setData(null); setDone('') }} style={{ ...inputStyle(t), minWidth: 220 }}>
                  <option value="">Pick a cable…</option>
                  {systems.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label style={{ fontSize: 12, color: t.textMuted }}>Free at most (Gbps)<br />
                <NumberInput value={gbps} min={0} decimals={0} onChange={n => { setGbps(n ?? gbps); setData(null); setDone('') }} style={{ ...inputStyle(t), width: 120 }} />
              </label>
              <button type="button" disabled={busy || !system} onClick={() => run(false)} style={btn}>Preview</button>
              {data && !data.applied && data.changes.length > 0 && <button type="button" disabled={busy} onClick={() => run(true)} style={{ ...btn, background: t.blue, color: '#fff' }}>Apply {data.changes.length}</button>}
            </div>
            {busy && <div style={{ fontSize: 12.5, color: t.textFaint }}>Working…</div>}
            {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
            {done && <div style={{ fontSize: 12.5, color: t.green }}>✓ {done}</div>}
            {data && !done && data.changes.length === 0 && <div style={{ fontSize: 12.5, color: t.textMuted }}>Nothing to change: every segment of this cable already has {gbps} Gbps or less free ({data.unchanged} checked).</div>}
            {data && data.changes.length > 0 && (
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <thead><tr><th style={th}>Segment</th><th style={th}>Free now</th><th style={th}>Becomes</th></tr></thead>
                <tbody>{data.changes.map(c => <tr key={c.segment_id}><td style={td}><b>{c.name}</b> <span style={{ color: t.textFaint }}>{c.segment_id}</span></td><td style={td}>{tbps(c.free_t)}</td><td style={{ ...td, fontWeight: 700 }}>{tbps(c.new_free_t)}</td></tr>)}</tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </>
  )
}
