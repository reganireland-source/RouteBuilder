/**
 * AdminBar — the admin lock / unlock control, shared by RouteBuilder (foot of the left panel) and RouteForecaster
 * (foot of the navigation rail), so both look and behave the same. See the doc comments on each bar below.
 */
import { useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { useTheme } from '../theme'

/**
 * Footer of the left panel: the admin lock/unlock control. Reads AuthContext.
 * If no passphrase is configured (authRequired === false) it renders nothing.
 * Otherwise it shows "Read-only" until the user enters the admin passphrase,
 * after which editing (in RefDataModal etc.) is enabled and it shows "Admin mode".
 */
export function AdminBar() {
  const { authRequired, mode } = useAuth()
  if (!authRequired) return null
  // Split into separate components rather than one branching on `mode`
  // internally: each mode's UI is only ever relevant on its own, and
  // keeping them apart means none adds to the others' own cognitive-
  // complexity budget. okta/entra share ONE component (SsoAdminBar) rather
  // than each getting their own near-identical copy — the two only ever
  // differ in the provider name and the admin noun (group vs role) shown
  // in the read-only hint text.
  if (mode === 'okta') return <SsoAdminBar provider="Okta" adminNoun="group" />
  if (mode === 'entra') return <SsoAdminBar provider="Entra ID" adminNoun="role" />
  return <AdminKeyBar />
}

/** okta/entra modes' shared AdminBar: authRequired is always true (the
 *  gate already required a session before App ever mounted), so this
 *  always shows — who is signed in and whether their SSO group/role grants
 *  admin, with a Sign out button. There is no "Unlock" flow: isAdmin is
 *  decided entirely by the SSO provider, not by anything typed into this
 *  app. */
function SsoAdminBar({ provider, adminNoun }: { provider: string; adminNoun: string }) {
  const { isAdmin, userLabel, lock } = useAuth()
  const t = useTheme()
  return (
    <div style={{ padding: '6px 12px', borderTop: `1px solid ${t.border}`, background: isAdmin ? `${t.green}11` : `${t.orange}11`, flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 13 }}>{isAdmin ? '🔓' : '🔒'}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: isAdmin ? t.green : t.orange, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            {isAdmin ? 'Admin mode' : 'Read-only'}
          </div>
          {userLabel && (
            <div style={{ fontSize: 10, color: t.textFaint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{userLabel}</div>
          )}
        </div>
        <button onClick={lock} style={{ fontSize: 10, padding: '3px 8px', borderRadius: 4, border: `1px solid ${t.border}`, background: 'transparent', color: t.textFaint, cursor: 'pointer' }}>Sign out</button>
      </div>
      {!isAdmin && (
        <div style={{ fontSize: 10, color: t.textFaint, marginTop: 3 }}>Ask your {provider} administrator to add you to the admin {adminNoun} for editing access.</div>
      )}
    </div>
  )
}

type Theme = ReturnType<typeof useTheme>

/** The passphrase field with its Unlock / cancel buttons. */
function UnlockForm({ t, onDone }: { t: Theme; onDone: () => void }) {
  const { unlock } = useAuth()
  const [key, setKey] = useState('')
  const [err, setErr] = useState(false)
  const [busy, setBusy] = useState(false)

  async function attempt() {
    setBusy(true); setErr(false)
    const ok = await unlock(key)
    setBusy(false)
    if (ok) { setKey(''); onDone() } else setErr(true)
  }
  const cancel = () => { setKey(''); onDone() }

  return (
    <>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          type="password" autoFocus value={key}
          onChange={e => { setKey(e.target.value); setErr(false) }}
          onKeyDown={e => {
            if (e.key === 'Enter') { attempt() }
            if (e.key === 'Escape') cancel()
          }}
          placeholder="Admin passphrase"
          style={{ flex: 1, minWidth: 0, padding: '5px 8px', borderRadius: 5, border: `1px solid ${err ? t.red : t.border}`, background: t.bgDeep, color: t.text, fontSize: 11, outline: 'none', fontFamily: 'inherit' }}
        />
        <button onClick={attempt} disabled={busy || !key} style={{ padding: '5px 10px', borderRadius: 5, border: 'none', background: t.blue, color: '#fff', fontSize: 11, fontWeight: 700, cursor: busy ? 'wait' : 'pointer', opacity: !key ? 0.5 : 1 }}>{busy ? '…' : 'Unlock'}</button>
        <button onClick={cancel} style={{ padding: '5px 8px', borderRadius: 5, border: `1px solid ${t.border}`, background: 'transparent', color: t.textFaint, fontSize: 11, cursor: 'pointer' }}>✕</button>
      </div>
      {err && <div style={{ fontSize: 10, color: t.red, marginTop: 3 }}>Incorrect passphrase</div>}
    </>
  )
}

/** admin_key mode's AdminBar — unchanged behaviour from before AUTH_MODE
 *  existed: shows "Read-only" until the user enters the admin passphrase. */
function AdminKeyBar() {
  const { isAdmin, lock } = useAuth()
  const t = useTheme()
  const [showUnlock, setShowUnlock] = useState(false)

  return (
    <div style={{ padding: '6px 12px', borderTop: `1px solid ${t.border}`, background: isAdmin ? `${t.green}11` : `${t.orange}11`, flexShrink: 0 }}>
      {showUnlock ? <UnlockForm t={t} onDone={() => setShowUnlock(false)} /> : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 13 }}>{isAdmin ? '🔓' : '🔒'}</span>
          <span style={{ fontSize: 10, fontWeight: 700, color: isAdmin ? t.green : t.orange, textTransform: 'uppercase', letterSpacing: '0.08em', flex: 1 }}>
            {isAdmin ? 'Admin mode' : 'Read-only'}
          </span>
          {isAdmin
            ? <button onClick={lock} style={{ fontSize: 10, padding: '3px 8px', borderRadius: 4, border: `1px solid ${t.border}`, background: 'transparent', color: t.textFaint, cursor: 'pointer' }}>Lock</button>
            : <button onClick={() => setShowUnlock(true)} style={{ fontSize: 10, padding: '3px 8px', borderRadius: 4, border: `1px solid ${t.orange}`, background: `${t.orange}15`, color: t.orange, cursor: 'pointer', fontWeight: 700 }}>Unlock</button>
          }
        </div>
      )}
    </div>
  )
}
