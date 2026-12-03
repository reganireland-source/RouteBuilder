/**
 * AddToSolutionBar — "Full select": RouteBuilder in service of a RouteForecaster solution.
 *
 * RouteForecaster handed over a solution (the deal, the solution and its two ends — the search form is
 * prefilled). Search as usual; the routes ticked on the map are the ones this adds, as circuit options,
 * to that solution. Then it takes you back to RouteForecaster, where you left off.
 */
import { useState } from 'react'
import { api, setForecastIdentity } from '../api/client'
import type { CableSystem, Route, RouteResponse } from '../types'
import type { Theme } from '../theme'
import { ADD_TO_SOLUTION_KEY, clearAddToSolution } from '../utils/demandHandoff'
import type { AddToSolutionNote } from '../utils/demandHandoff'

/** The cable systems a route runs over, in order — the option's label in RouteForecaster. */
function routeLabel(route: Route, systems: CableSystem[]): string {
  const names = route.segments.map(s => systems.find(x => x.id === s.system_id)?.name ?? s.system_id)
  return names.filter((n, i) => names[i - 1] !== n).join(' → ')
}

export function AddToSolutionBar({ theme, target, ticked, response, systems, onCancel }: {
  theme: Theme
  target: AddToSolutionNote
  /** The routes ticked on the map / in the results. */
  ticked: Route[]
  response: RouteResponse | null
  systems: CableSystem[]
  onCancel: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A protected solution takes a matched primary + protect pair: only primaries of a diverse search qualify.
  const primaries = response?.primary_routes ?? []
  const usable = target.protected ? ticked.filter(r => primaries.some(p => p.id === r.id)) : ticked

  async function add() {
    setBusy(true); setError(null)
    try {
      setForecastIdentity(localStorage.getItem('rb.forecastUser') ?? '', '')
      for (const r of usable) {
        let protect: Route | null = null
        if (target.protected) {
          const i = primaries.findIndex(p => p.id === r.id)
          protect = (i >= 0 ? response?.diverse_routes[i] : null) ?? null
          if (!protect) throw new Error('This solution is protected: search with diversity (Diversity → Full) and tick a route that has a protect path.')
        }
        await api.addForecastOption(target.oppId, target.solutionId, {
          label: routeLabel(r, systems) + (protect ? ` / protect ${routeLabel(protect, systems)}` : ''),
          search_label: `${target.from} → ${target.to}`, route_snapshot: r, protect_route_snapshot: protect, share_overridden: false,
        })
      }
      clearAddToSolution()
      window.location.href = target.back
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  const none = usable.length === 0
  let hint: string
  if (error) hint = error
  else if (none) hint = `Searching ${target.fromLabel} → ${target.toLabel}: tick routes in the results to select them.` + (target.protected ? ' (Protected solution: use Diversity → Full so each result has a protect path.)' : '')
  else hint = `${usable.length} route${usable.length === 1 ? '' : 's'} ticked.`
  const back = () => { clearAddToSolution(); onCancel(); window.location.href = target.back }
  return (
    <div role="region" aria-label="Add routes to a RouteForecaster solution" style={{
      position: 'fixed', bottom: 40, left: '50%', transform: 'translateX(-50%)', zIndex: 9000, display: 'flex', flexDirection: 'column', gap: 6,
      maxWidth: 'min(760px, calc(100vw - 24px))', padding: '9px 12px 9px 16px', borderRadius: 16, background: theme.bgPanel, color: theme.text,
      border: `1.5px solid ${theme.green}`, boxShadow: '0 6px 22px rgba(0,0,0,0.45)', fontSize: 12.5,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ minWidth: 0 }}>
          Adding circuits to <b>{target.solutionName}</b> <span style={{ color: theme.textMuted }}>({target.dealName})</span> — search, tick the routes you want, then add.
        </span>
        <button type="button" disabled={busy || none} onClick={() => void add()} aria-describedby="add-sol-hint"
          style={{ fontFamily: 'inherit', fontWeight: 700, padding: '5px 12px', borderRadius: 14, border: 'none', cursor: none ? 'default' : 'pointer', background: theme.green, color: '#08140d', opacity: none ? 0.5 : 1, whiteSpace: 'nowrap' }}>
          {busy ? 'Adding…' : `Add ${usable.length || ''} selected to solution`.replace('  ', ' ')}
        </button>
        <button type="button" onClick={back} style={{ fontFamily: 'inherit', padding: '5px 12px', borderRadius: 14, border: `1px solid ${theme.border}`, background: 'transparent', color: theme.text, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          ← Back to RouteForecaster
        </button>
      </div>
      <span id="add-sol-hint" style={{ fontSize: 11.5, color: error ? theme.red : theme.textMuted }}>{hint}</span>
    </div>
  )
}

export { ADD_TO_SOLUTION_KEY }
