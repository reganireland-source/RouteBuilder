/**
 * OptionFinder — add a circuit option to a forecast solution by running the
 * normal route search between the solution's two end points.
 *
 * End points resolve to graph nodes (forecastUi.candidateNodes): a PoP is
 * itself; a city offers its cable landing stations first; a Target Site
 * offers its nearest on-net PoP first (the gap beyond it is unmet demand).
 * A protected solution searches with diversity, so each result is a matched
 * primary + protect pair and the option gets both paths (spec BR-07).
 * "Include Target Cables" lets the architect path demand over cables we hold
 * no rights on (spec BR-11) — off by default, like every other search.
 */
import { useMemo, useState } from 'react'
import { api } from '../../api/client'
import type {
  CableNode, CableSystem, DiversityType, ForecastOptionInput, ForecastSolution, Route, RouteRequest, TargetSite,
} from '../../types'
import { useTheme } from '../../theme'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { candidateNodes, errText, routeSystems, routeUsesTargetCable } from './forecastUi'

type T = ReturnType<typeof useTheme>

interface Candidate { primary: Route; protect: Route | null }

const DIVERSITY: { id: DiversityType; label: string }[] = [
  { id: 'full', label: 'Fully diverse (no shared segments or nodes)' },
  { id: 'wet', label: 'Diverse subsea (no shared wet segments)' },
]

function request(start: string, end: string, diversity: DiversityType, includeTarget: boolean): RouteRequest {
  return {
    start_node_id: start, end_node_id: end,
    must_include_nodes: [], must_avoid_nodes: [], must_avoid_segments: [], must_include_segments: [],
    must_include_systems: [], must_avoid_systems: [], diversity, include_target_cables: includeTarget,
  }
}

export function OptionFinder({ solution, nodes, connected, sites, systemsById, onAdd, onCancel }: {
  solution: ForecastSolution
  nodes: CableNode[]
  /** Node ids with at least one cable — route search can only start there. */
  connected: Set<string>
  sites: TargetSite[]
  systemsById: Record<string, CableSystem>
  onAdd: (option: ForecastOptionInput) => Promise<void>
  onCancel: () => void
}) {
  const t = useTheme()
  const sitesById = useMemo(() => Object.fromEntries(sites.map(s => [s.id, s])), [sites])
  const fromNodes = useMemo(() => candidateNodes(solution.a_end, nodes, sitesById, connected), [solution.a_end, nodes, sitesById, connected])
  const toNodes = useMemo(() => candidateNodes(solution.z_end, nodes, sitesById, connected), [solution.z_end, nodes, sitesById, connected])
  const [from, setFrom] = useState(fromNodes[0]?.id ?? '')
  const [to, setTo] = useState(toNodes[0]?.id ?? '')
  const [diversity, setDiversity] = useState<DiversityType>('full')
  const [includeTarget, setIncludeTarget] = useState(false)
  const [results, setResults] = useState<Candidate[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!solution.a_end || !solution.z_end) {
    return <Note t={t}>Set both end points before adding options.</Note>
  }

  async function search() {
    setBusy(true); setError(null); setResults(null)
    try {
      const res = await api.searchRoutes(request(from, to, solution.protected ? diversity : 'none', includeTarget))
      const found: Candidate[] = solution.protected
        ? res.primary_routes.map((p, i) => ({ primary: p, protect: res.diverse_routes[i] ?? null })).filter(c => c.protect)
        : res.routes.map(r => ({ primary: r, protect: null }))
      setResults(found.slice(0, 6))
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  async function add(c: Candidate) {
    setBusy(true); setError(null)
    try {
      const label = routeSystems(c.primary, systemsById) + (c.protect ? ` / protect ${routeSystems(c.protect, systemsById)}` : '')
      await onAdd({ label, search_label: `${from} → ${to}`, route_snapshot: c.primary, protect_route_snapshot: c.protect, share_overridden: false })
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, border: `1px dashed ${t.border}` }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
        <NodeSelect t={t} label="From" value={from} options={fromNodes} onChange={setFrom} />
        <NodeSelect t={t} label="To" value={to} options={toNodes} onChange={setTo} />
        {solution.protected && (
          <label style={labelStyle(t)}>Protection
            <select value={diversity} onChange={e => setDiversity(e.target.value as DiversityType)} style={inputStyle(t)}>
              {DIVERSITY.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </label>
        )}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: t.textMuted }}>
        <input type="checkbox" checked={includeTarget} onChange={e => setIncludeTarget(e.target.checked)} />
        Include Target Cables (cables we hold no rights on)
      </label>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={() => void search()} disabled={busy || !from || !to} style={iconBtn(t, t.blue)}>
          {busy ? 'Searching…' : 'Find routes'}
        </button>
        <button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button>
      </div>
      {error && <div style={{ fontSize: 11, color: t.red }}>⚠ {error}</div>}
      {results && results.length === 0 && <Note t={t}>No route found between these nodes.</Note>}
      {results?.map((c, i) => (
        <ResultRow key={c.primary.id + (c.protect?.id ?? '')} t={t} n={i + 1} c={c} systemsById={systemsById} busy={busy} onAdd={() => void add(c)} />
      ))}
    </div>
  )
}

function labelStyle(t: T) {
  return { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' } as const
}

function NodeSelect({ t, label, value, options, onChange }: {
  t: T; label: string; value: string; options: CableNode[]; onChange: (v: string) => void
}) {
  return (
    <label style={labelStyle(t)}>{label}
      <select value={value} onChange={e => onChange(e.target.value)} style={inputStyle(t)}>
        {options.length === 0 && <option value="">No node for this end point</option>}
        {options.map(n => <option key={n.id} value={n.id}>{n.id} · {n.name}{n.type === 'landing_station' ? ' (CLS)' : ''}</option>)}
      </select>
    </label>
  )
}

function ResultRow({ t, n, c, systemsById, busy, onAdd }: {
  t: T; n: number; c: Candidate; systemsById: Record<string, CableSystem>; busy: boolean; onAdd: () => void
}) {
  const target = routeUsesTargetCable(c.primary) || routeUsesTargetCable(c.protect)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 9px', borderRadius: 6, background: t.bgDeep, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 11, color: t.textFaint, fontVariantNumeric: 'tabular-nums' }}>{n}</span>
      <div style={{ flex: 1, minWidth: 0, fontSize: 12 }}>
        <div style={{ color: t.text }}>{routeSystems(c.primary, systemsById)}</div>
        <div style={{ color: t.textFaint, fontSize: 11 }}>
          {Math.round(c.primary.total_length_km).toLocaleString()} km · {c.primary.total_latency.toFixed(1)} ms
          {c.protect && <> · protect: {routeSystems(c.protect, systemsById)} ({Math.round(c.protect.total_length_km).toLocaleString()} km)</>}
        </div>
      </div>
      {target && <span style={{ fontSize: 10, fontWeight: 700, color: t.orange, border: `1px solid ${t.orange}88`, borderRadius: 3, padding: '0 5px' }}>TARGET CABLE</span>}
      <button type="button" onClick={onAdd} disabled={busy} style={{ ...iconBtn(t, t.green), padding: '4px 10px' }}>Add option</button>
    </div>
  )
}

function Note({ t, children }: { t: T; children: React.ReactNode }) {
  return <div style={{ fontSize: 12, color: t.textFaint, padding: '4px 0' }}>{children}</div>
}
