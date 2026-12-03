/**
 * ReturnToDemand — the way back from RouteBuilder to RouteForecaster.
 *
 * RouteForecaster hands a circuit to RouteBuilder to be looked at (demand/DemandApp.tsx). While that
 * circuit is on screen this banner says where you came from and takes you straight back to where
 * you left off: RouteForecaster restores the page, the open deal and its filters (forecast/DemandShell.tsx
 * saves them before the jump). It stays until you go back or dismiss it, and survives a reload.
 */
import type { Theme } from '../theme'

/** sessionStorage key holding { label, back } while a circuit from RouteForecaster is on screen. */
export const DEMAND_RETURN_KEY = 'rb.demandReturn'

export interface DemandReturn { label: string; back: string }

export function readDemandReturn(): DemandReturn | null {
  try {
    const raw = sessionStorage.getItem(DEMAND_RETURN_KEY)
    return raw ? (JSON.parse(raw) as DemandReturn) : null
  } catch { return null }
}

export function ReturnToDemand({ theme, from, onDismiss }: { theme: Theme; from: DemandReturn; onDismiss: () => void }) {
  return (
    <div role="region" aria-label="Back to RouteForecaster" style={{
      position: 'fixed', bottom: 40, left: '50%', transform: 'translateX(-50%)', zIndex: 9000, display: 'flex', alignItems: 'center', gap: 10,
      maxWidth: 'min(640px, calc(100vw - 24px))', padding: '7px 8px 7px 14px', borderRadius: 24, background: theme.bgPanel, color: theme.text,
      border: `1.5px solid ${theme.blue}`, boxShadow: '0 6px 22px rgba(0,0,0,0.45)', fontSize: 12.5,
    }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
        Viewing a circuit from <b>RouteForecaster</b>{from.label ? <> — <span style={{ color: theme.textMuted }}>{from.label}</span></> : null}
      </span>
      <a href={from.back} onClick={() => { try { sessionStorage.removeItem(DEMAND_RETURN_KEY) } catch { /* private mode */ } }}
        style={{ flexShrink: 0, textDecoration: 'none', fontWeight: 700, padding: '5px 12px', borderRadius: 16, background: theme.blue, color: '#0b1220', whiteSpace: 'nowrap' }}>
        ← Back to RouteForecaster
      </a>
      <button type="button" onClick={onDismiss} aria-label="Dismiss" title="Stay in RouteBuilder"
        style={{ flexShrink: 0, background: 'none', border: 'none', color: theme.textMuted, cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: '0 6px' }}>×</button>
    </div>
  )
}
