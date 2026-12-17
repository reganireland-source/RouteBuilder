/**
 * "Fill country codes" for the Nodes tab of Reference Data.
 *
 * Demand, prices and Network Value all know a country by its two-letter code (AU, US, SG). A node with a blank country, a country typed as a name
 * or a lower-case code can never be matched, so the cable landing there seems not to count. This button asks the server for a PREVIEW of the codes
 * it can work out by rule (backend app/node_countries.py), shows them with the reason for each, lists the nodes it cannot work out, and only saves
 * when the person presses Apply. Nothing is guessed by a model.
 */
import { useState } from 'react'
import { api } from '../api/client'
import type { NodeCountryFill } from '../types'
import { useTheme } from '../theme'

const why = (e: unknown) => (e instanceof Error ? e.message.replace(/^\d{3}:\s*/, '') : String(e))

export function FillCountriesButton({ onChanged }: { onChanged: () => void }) {
  const t = useTheme()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<NodeCountryFill | null>(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const preview = async () => {
    setOpen(true); setBusy(true); setError(''); setDone(''); setData(null)
    try { setData(await api.fillNodeCountries(false)) } catch (e) { setError(why(e)) } finally { setBusy(false) }
  }
  const apply = async () => {
    setBusy(true); setError('')
    try {
      const r = await api.fillNodeCountries(true)
      setDone(`Filled ${r.fixes.length} node${r.fixes.length === 1 ? '' : 's'}.`)
      setData({ ...r, fixes: [] })
      onChanged()
    } catch (e) { setError(why(e)) } finally { setBusy(false) }
  }
  const btn = { padding: '5px 12px', borderRadius: 4, border: `1px solid ${t.blue}`, background: 'transparent', color: t.blue, cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' } as const
  const th = { textAlign: 'left', padding: '4px 8px', fontSize: 11, color: t.textFaint, borderBottom: `1px solid ${t.border}`, textTransform: 'uppercase' } as const
  const td = { padding: '4px 8px', fontSize: 12, color: t.text, borderBottom: `1px solid ${t.border}` } as const

  return (
    <>
      <button type="button" onClick={preview} style={{ ...btn, flexShrink: 0 }} title="Find nodes whose country is blank, written as a name or in lower case, and fill the two-letter code. You see the changes first.">Fill country codes</button>
      {open && (
        <div role="dialog" aria-label="Fill country codes" onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, background: '#0008', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 8, width: 'min(860px, 100%)', maxHeight: '85vh', overflow: 'auto', padding: 16, color: t.text }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <b style={{ fontSize: 15, flex: 1 }}>Fill country codes</b>
              <button type="button" onClick={() => setOpen(false)} style={btn}>Close</button>
            </div>
            {busy && <div style={{ fontSize: 12.5, color: t.textFaint }}>Working…</div>}
            {error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {error}</div>}
            {done && <div style={{ fontSize: 12.5, color: t.green }}>✓ {done}</div>}
            {data && data.fixes.length === 0 && !done && !busy && <div style={{ fontSize: 12.5, color: t.textMuted }}>Every node already has a clean two-letter country code{data.unresolved.length ? ', apart from those listed below that the rules cannot work out' : ''}.</div>}
            {data && data.fixes.length > 0 && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '4px 0 8px' }}>
                  <span style={{ fontSize: 12.5, flex: 1 }}>{data.fixes.length} node{data.fixes.length === 1 ? '' : 's'} can be filled. Check them, then apply.</span>
                  <button type="button" disabled={busy} onClick={apply} style={{ ...btn, background: t.blue, color: '#fff' }}>Apply {data.fixes.length}</button>
                </div>
                <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr><th style={th}>Node</th><th style={th}>City</th><th style={th}>Now</th><th style={th}>Becomes</th><th style={th}>Why</th></tr></thead>
                  <tbody>{data.fixes.map(f => (
                    <tr key={f.id}><td style={td}><b>{f.name}</b> <span style={{ color: t.textFaint }}>{f.id}</span></td><td style={td}>{f.city || '—'}</td><td style={td}>{f.current || '(blank)'}</td><td style={{ ...td, fontWeight: 700 }}>{f.proposed}</td><td style={{ ...td, color: t.textMuted }}>{f.how}</td></tr>
                  ))}</tbody>
                </table>
              </>
            )}
            {data && data.unresolved.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div style={{ fontSize: 12.5, color: t.orange, marginBottom: 4 }}>⚠ {data.unresolved.length} node{data.unresolved.length === 1 ? '' : 's'} the rules cannot work out. Type the code on the node itself:</div>
                <div style={{ fontSize: 12, color: t.textMuted }}>{data.unresolved.map(u => (u.current ? u.name + ' (' + u.id + ', "' + u.current + '")' : u.name + ' (' + u.id + ')')).join(' · ')}</div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
