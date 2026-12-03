/**
 * NlpChat ("TSABuddy") — a natural-language route request bar. No AI, no LLM, no network call.
 *
 * Type a request like "Singapore to Tokyo via Guam avoiding Hong Kong and Russia, wet diverse, lowest latency".
 * TSABuddy reads it ON EVERY KEYSTROKE with the same rule-based engine the CRM import and the Solution Parser use
 * (utils/solutionText.ts — a gazetteer of the network's own names, cue words and regular expressions) and shows what it
 * understands as it goes: from, to, via / avoid (PoPs, cities, cable systems, segments, countries), diversity, hop limits,
 * optimise-for and result sort. The route search form is FILLED LIVE from that reading, so the search is built while you
 * type; Enter (or "Find routes") runs it.
 *
 * What it asks of you: a city that has several nodes is resolved to the best one (landing station first) and says so —
 * name a node ("from SIN3") to choose another. A country is a constraint ("avoid Russia"), never an end point.
 *
 * Props: nodes / segments / systems (the network's own names), and the callbacks the old assistant used:
 * onSwitchMode + onPrefill + onSearch + onApplySort. Mounted from App.tsx and MobileLayout.tsx via lazy().
 * Default export (required by React.lazy).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import { useTheme } from '../theme'
import type { AliasRule, AppMode, CableNode, CableSegment, CableSystem, NlpSortMode, RouteRequest } from '../types'
import { Gazetteer } from '../utils/solutionText'
import { toRouteRequest, understand } from '../utils/tsaBuddy'
import type { EndNote, Understood } from '../utils/tsaBuddy'
import { RoutingChips } from './forecast/RoutingChips'

interface Props {
  nodes: CableNode[]
  segments: CableSegment[]
  systems: CableSystem[]
  onSearch: (req: RouteRequest) => void
  onSwitchMode: (mode: AppMode) => void
  onApplySort?: (mode: NlpSortMode) => void
  onPrefill?: (req: Partial<RouteRequest>) => void
}

/** Decorative robot-head avatar (hand-drawn SVG, no external asset). */
function TSABuddyAvatar({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
      <line x1="16" y1="5" x2="16" y2="9" stroke="#60a5fa" strokeWidth="1.5" strokeLinecap="round"/>
      <circle cx="16" cy="3.5" r="2" fill="#60a5fa"/>
      <rect x="4" y="9" width="24" height="17" rx="4" fill="#1e3a5f" stroke="#60a5fa" strokeWidth="1.5"/>
      <rect x="1.5" y="14" width="2.5" height="5" rx="1" fill="#1e3a5f" stroke="#60a5fa" strokeWidth="1"/>
      <rect x="28" y="14" width="2.5" height="5" rx="1" fill="#1e3a5f" stroke="#60a5fa" strokeWidth="1"/>
      <circle cx="11.5" cy="17" r="3.5" fill="#0ea5e9" opacity="0.9"/>
      <circle cx="20.5" cy="17" r="3.5" fill="#0ea5e9" opacity="0.9"/>
      <circle cx="12.5" cy="16" r="1.2" fill="white" opacity="0.85"/>
      <circle cx="21.5" cy="16" r="1.2" fill="white" opacity="0.85"/>
      <rect x="9" y="22.5" width="2.5" height="2" rx="0.5" fill="#60a5fa" opacity="0.7"/>
      <rect x="12.5" y="22.5" width="2.5" height="2" rx="0.5" fill="#60a5fa" opacity="0.9"/>
      <rect x="16" y="22.5" width="2.5" height="2" rx="0.5" fill="#60a5fa" opacity="0.7"/>
      <rect x="19.5" y="22.5" width="2.5" height="2" rx="0.5" fill="#60a5fa" opacity="0.5"/>
    </svg>
  )
}

const CERTAINTY_COLOR = { high: '#22c55e', medium: '#f59e0b', low: '#ef4444' } as const

/** Clickable examples, shown until something is typed. Clicking one fills the box. */
const EXAMPLES = [
  'Singapore to Hong Kong with wet diversity',
  'Sydney to Tokyo avoiding AAG, optimise for margin',
  'Perth to Los Angeles via Hawaii, avoid China and Russia',
  'Mumbai to London via Marseille, node diverse, lowest latency, max 3 wet hops',
]

const CONF_BADGE = { exact: '✓', alias: '✓', fuzzy: '≈ check', guessed: 'assumed', missing: '?' } as const

function EndPill({ which, end }: { which: string; end: EndNote | null }) {
  const t = useTheme()
  return (
    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ fontSize: 9, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{which}</span>
      {end?.node ? (
        <span style={{ fontSize: 12, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${end.node.name} (${end.node.id})`}>
          <b>{end.node.city ?? end.node.name}</b> <span style={{ color: t.textFaint, fontFamily: 'ui-monospace, monospace' }}>{end.node.id}</span>{' '}
          <span style={{ color: end.confidence === 'fuzzy' ? t.orange : t.green, fontSize: 10, fontWeight: 700 }}>{CONF_BADGE[end.confidence]}</span>
        </span>
      ) : (
        <span style={{ fontSize: 12, color: t.textFaint }}>{end ? end.label : 'not yet…'}</span>
      )}
    </div>
  )
}

/** What TSABuddy understands so far, drawn as the request builds up. */
function Understanding({ u, nodesById, systemsById, segmentNames }: {
  u: Understood; nodesById: Record<string, CableNode>; systemsById: Record<string, CableSystem>; segmentNames: Record<string, string>
}) {
  const t = useTheme()
  return (
    <div aria-live="polite" style={{ marginTop: 8, padding: '8px 9px', borderRadius: 7, background: t.bgBase, border: `1px solid ${t.border}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
      <div style={{ display: 'flex', gap: 10 }}>
        <EndPill which="From" end={u.start} />
        <span aria-hidden style={{ color: t.textFaint, alignSelf: 'center' }}>→</span>
        <EndPill which="To" end={u.end} />
      </div>
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
        <RoutingChips routing={{ ...u.routing, diversity: u.req.diversity && u.req.diversity !== 'none' ? u.routing.diversity ?? u.req.diversity : null, optimise_for: null, service_date: null }} lookups={{ nodesById, systemsById, segmentNames }} />
        {u.req.diversity && u.req.diversity !== 'none' && !u.routing.diversity && <Chip text={`${u.req.diversity} diversity`} />}
        {u.extras.map(c => <Chip key={c.id} text={c.label} />)}
        {u.routing.optimise_for && !u.extras.some(c => c.id === u.routing.optimise_for) && <Chip text={`optimise for ${u.routing.optimise_for}`} />}
      </div>
      {u.ambiguities.map(a => <div key={a} style={{ fontSize: 11, color: t.orange, lineHeight: 1.4 }}>⚠ {a}</div>)}
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        <span style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.45, flex: 1 }}>{u.explanation}</span>
        <span title="How sure the reading is" style={{ fontSize: 9, fontWeight: 800, color: CERTAINTY_COLOR[u.certainty], border: `1px solid ${CERTAINTY_COLOR[u.certainty]}`, borderRadius: 8, padding: '1px 6px', textTransform: 'uppercase' }}>{u.certainty}</span>
      </div>
    </div>
  )
}

function Chip({ text }: { text: string }) {
  const t = useTheme()
  return <span style={{ fontSize: 11.5, padding: '2px 8px', borderRadius: 11, background: t.blue + '1f', border: `1px solid ${t.blue}66`, color: t.text }}><span aria-hidden style={{ color: t.blue, fontWeight: 800 }}>◆ </span>{text}</span>
}

export default function NlpChat({ nodes, segments, systems, onSearch, onSwitchMode, onApplySort, onPrefill }: Props) {
  const t = useTheme()
  const [input, setInput] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [rules, setRules] = useState<AliasRule[]>([])
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { if (expanded) inputRef.current?.focus() }, [expanded])
  // Words people have taught the CRM wizard ("SG3" = this PoP) work here too, if this user may read them.
  useEffect(() => {
    if (!expanded) return
    let live = true
    api.getAliasRules().then(r => { if (live) setRules(r) }).catch(() => undefined)
    return () => { live = false }
  }, [expanded])

  const gaz = useMemo(() => new Gazetteer({ nodes, systems, segments, rules }), [nodes, systems, segments, rules])
  const nodesById = useMemo(() => Object.fromEntries(nodes.map(n => [n.id, n])), [nodes])
  const systemsById = useMemo(() => Object.fromEntries(systems.map(s => [s.id, s])), [systems])
  const segmentNames = useMemo(() => Object.fromEntries(segments.map(s => [s.id, s.name])), [segments])
  // Read on every keystroke: a few hundred microseconds of string matching, no request.
  const understood = useMemo(() => (input.trim() ? understand(input, gaz, nodesById) : null), [input, gaz, nodesById])

  // Build the search form while typing: whatever has been read is pushed into it (without searching).
  const prefill = useRef(onPrefill)
  useEffect(() => { prefill.current = onPrefill })
  const reqKey = understood ? JSON.stringify(understood.req) : ''
  useEffect(() => {
    if (!expanded || !understood || !understood.req.start_node_id && !understood.req.end_node_id) return
    const id = setTimeout(() => prefill.current?.({ ...understood.req }), 250)
    return () => clearTimeout(id)
    // understood is derived from reqKey's source text; the key is what says the reading changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqKey, expanded])

  function run() {
    const req = understood && toRouteRequest(understood)
    if (!understood || !req) return
    onSwitchMode('routebuilder')
    onPrefill?.({ ...req })
    onSearch(req)
    if (understood.sort && onApplySort) onApplySort(understood.sort)
  }

  const border = t.border
  return (
    <div style={{ borderTop: `1px solid ${border}`, background: t.bgCard, flexShrink: 0, minWidth: 0, overflow: 'hidden' }}>
      <button onClick={() => setExpanded(v => !v)} aria-expanded={expanded}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', background: 'none', border: 'none', cursor: 'pointer', color: t.text }}>
        <TSABuddyAvatar size={22} />
        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.03em', flex: 1, textAlign: 'left' }}>TSABuddy</span>
        <span style={{ fontSize: 10, color: t.textFaint }}>{expanded ? '▲' : '▼'}</span>
      </button>

      {expanded && (
        <div style={{ padding: '0 10px 10px' }}>
          {!input.trim() && (
            <div style={{ marginBottom: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {EXAMPLES.map(ex => (
                <button key={ex} onClick={() => { setInput(ex); inputRef.current?.focus() }}
                  style={{ fontSize: 10, padding: '2px 7px', borderRadius: 10, border: `1px solid ${border}`, background: 'none', color: t.textFaint, cursor: 'pointer', lineHeight: 1.4, textAlign: 'left' }}>{ex}</button>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 6 }}>
            <input ref={inputRef} value={input} onChange={e => setInput(e.target.value)} aria-label="Describe the route you want"
              onKeyDown={e => { if (e.key === 'Enter') run() }}
              placeholder="Say where from and to — I build it as you type…"
              style={{ flex: 1, minWidth: 0, fontSize: 12, padding: '6px 8px', borderRadius: 6, border: `1px solid ${border}`, background: t.bgBase, color: t.text }} />
            <button onClick={run} disabled={!understood?.complete} title="Run the search (Enter)"
              style={{ padding: '6px 10px', borderRadius: 6, fontSize: 12, fontWeight: 600, border: 'none', cursor: understood?.complete ? 'pointer' : 'default', background: t.blue, color: '#fff', opacity: understood?.complete ? 1 : 0.4 }}>
              Find routes
            </button>
          </div>
          {input.trim() && !understood && (
            <p style={{ fontSize: 11, color: t.textFaint, marginTop: 8, lineHeight: 1.4 }}>No place found yet — try “Singapore to Tokyo”, a PoP code, or a city.</p>
          )}
          {understood && <Understanding u={understood} nodesById={nodesById} systemsById={systemsById} segmentNames={segmentNames} />}
          {understood && (
            <p style={{ fontSize: 10.5, color: t.textFaint, marginTop: 6, lineHeight: 1.4 }}>
              {understood.complete ? 'The search form is filled in as you type — press Enter to search.' : 'Name a second place and the search is ready.'}
            </p>
          )}
          <p style={{ fontSize: 10, color: t.textFaint, marginTop: 6, lineHeight: 1.4 }}>
            Rule-based: no AI is used. Understands PoPs, cities, cable systems, segments and countries; “via” / “avoid”; diversity types; hop limits; optimise and sort.
          </p>
        </div>
      )}
    </div>
  )
}
