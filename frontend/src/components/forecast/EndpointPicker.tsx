/**
 * EndpointPicker — choose one end of a forecast solution at its precision
 * level (spec §8.4 / BR-13), all of them valid, complete end points:
 *
 *   PoP          one of our nodes (on-net or off-net)
 *   Target Site  a place we are not present yet — pick one, or create it here
 *   City         just a city, when the customer hasn't chosen a site yet;
 *                its routes terminate at that city's cable landing station
 */
// Used by: the solution card, the enrichment wizard and the settings tab. It calls nothing on the
// server itself, it searches the lists it is given. Creating a Target Site is done by TargetSiteForm.
// The one idea: an end point is stored at the level the customer actually knows (BR-13), and a
// PoP, a Target Site and a bare city are all complete answers.
import { useMemo, useRef, useState } from 'react'
import type { CableNode, ForecastEndpoint, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import { inputStyle, iconBtn } from '../fullViewChrome'
import { cityList, endpointLabel } from './forecastUi'
import { TargetSiteForm } from './TargetSiteForm'
import { codeLabel } from '../../utils/nodeLabel'

type T = ReturnType<typeof useTheme>
type Level = ForecastEndpoint['level']

// The three precision levels for one end of a solution. A customer may know the exact PoP, or only
// the building we want to reach (Target Site), or just the city. All three are valid ends.
const LEVELS: { id: Level; label: string }[] = [
  { id: 'pop', label: 'PoP' }, { id: 'target_site', label: 'Target Site' }, { id: 'city', label: 'City' },
]
// Cap on suggestions shown in the dropdown. Long lists are not useful in a dropdown, you type to narrow.
const MAX_HITS = 8

// One line in the dropdown: what to show, what to store if it is clicked.
interface Hit { key: string; label: string; sub: string; value: ForecastEndpoint }

// Works out the dropdown lines for the chosen level and the text typed so far. It searches the
// lists we already hold in the browser, there is no server call. An empty box matches everything,
// so opening the dropdown straight away shows the first few.
function hitsFor(level: Level, q: string, nodes: CableNode[], sites: TargetSite[]): Hit[] {
  const query = q.trim().toLowerCase()
  // True if any of the fields contains the typed text (case does not matter).
  const has = (...parts: (string | null | undefined)[]) => !query || parts.some(p => (p ?? '').toLowerCase().includes(query))
  if (level === 'pop') {
    const pops: Hit[] = nodes.filter(n => has(n.id, n.name, n.city)).slice(0, MAX_HITS)
      .map(n => ({ key: n.id, label: codeLabel(n.id, n.name), sub: [n.city, n.country].filter(Boolean).join(', '),
        value: { level: 'pop', node_id: n.id, city: n.city ?? null, country: n.country } }))
    // A search that names a city with several PoPs also offers the city as a whole ("any of them").
    const cities = query ? cityList(nodes).filter(c => c.city.toLowerCase().includes(query) && popCount(nodes, c) > 1).slice(0, 2) : []
    return [...cities.map(c => ({ key: `city:${c.city}|${c.country}`, label: `${c.city} (city) — any of its ${popCount(nodes, c)} PoPs`, sub: c.country,
      value: { level: 'city' as const, city: c.city, country: c.country } })), ...pops]
  }
  if (level === 'target_site') {
    return sites.filter(s => has(s.id, s.name, s.facility, s.city, s.operator)).slice(0, MAX_HITS)
      .map(s => ({ key: s.id, label: codeLabel(s.id, s.name), sub: [s.operator, s.city, s.country].filter(Boolean).join(', '),
        value: { level: 'target_site', target_site_id: s.id, city: s.city, country: s.country } }))
  }
  return cityList(nodes).filter(c => has(c.city, c.country)).slice(0, MAX_HITS)
    .map(c => ({ key: `${c.city}|${c.country}`, label: c.city, sub: `${c.country} · ${popCount(nodes, c)} PoP${popCount(nodes, c) === 1 ? '' : 's'}`,
      value: { level: 'city', city: c.city, country: c.country } }))
}

// How many PoPs we have in a city. Matched on city and country together, because city names repeat.
function popCount(nodes: CableNode[], c: { city: string; country: string }): number {
  return nodes.filter(n => n.city?.toLowerCase() === c.city.toLowerCase() && n.country === c.country).length
}

// One end of a forecast solution (A end or Z end, the caller passes the label). It owns only
// the UI state: which level tab is open, the search text, whether the dropdown is open and
// whether the 'create Target Site' form is showing. The chosen end point itself belongs to the
// parent (value / onChange). Picking an end closes everything and clears the search.
export function EndpointPicker({ label, value, onChange, nodes, sites, onSiteCreated }: {
  label: string
  value: ForecastEndpoint | null
  onChange: (ep: ForecastEndpoint | null) => void
  nodes: CableNode[]
  sites: TargetSite[]
  onSiteCreated: (site: TargetSite) => void
}) {
  const t = useTheme()
  const [level, setLevel] = useState<Level>(value?.level ?? 'pop')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // Lookups so the line under the title can name the chosen end (a stored end only holds ids).
  const nodesById = useMemo(() => Object.fromEntries(nodes.map(n => [n.id, n])), [nodes])
  const sitesById = useMemo(() => Object.fromEntries(sites.map(s => [s.id, s])), [sites])
  // Only work out suggestions while the dropdown is open.
  const hits = open ? hitsFor(level, q, nodes, sites) : []

  // The search box closes itself 150 ms after it loses focus, not at once. A click on a suggestion
  // lands after the blur, so closing straight away would remove the list before the click. (The
  // suggestions use onMouseDown for the same reason.) Picking an end hands it to the parent, then
  // closes the list, clears the search and hides the create form.
  const pick = (ep: ForecastEndpoint) => { onChange(ep); setOpen(false); setQ(''); setCreating(false) }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</span>
        <LevelSwitch t={t} level={level} onChange={l => { setLevel(l); setOpen(true); setCreating(false); inputRef.current?.focus() }} />
      </div>
      <div style={{ fontSize: 12, color: value ? t.text : t.textFaint }}>
        {endpointLabel(value, nodesById, sitesById)}
        {value && <button type="button" onClick={() => onChange(null)} style={{ marginLeft: 8, background: 'none', border: 'none', color: t.textFaint, cursor: 'pointer', fontSize: 11 }}>clear</button>}
      </div>
      <div style={{ position: 'relative' }}>
        <input ref={inputRef} value={q} placeholder={`Search ${LEVELS.find(l => l.id === level)!.label.toLowerCase()}s…`}
          onChange={e => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)} style={{ ...inputStyle(t), width: '100%' }} />
        {open && (hits.length > 0 || level === 'target_site') && (
          <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20, marginTop: 2, background: t.bgDeep, border: `1px solid ${t.border}`, borderRadius: 6, maxHeight: 240, overflowY: 'auto', boxShadow: '0 8px 20px rgba(0,0,0,0.4)' }}>
            {hits.map(h => (
              <button key={h.key} type="button" onMouseDown={() => pick(h.value)}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', background: 'none', border: 'none', borderBottom: `1px solid ${t.border}`, cursor: 'pointer', fontFamily: 'inherit' }}>
                <div style={{ fontSize: 12, color: t.text }}>{h.label}</div>
                <div style={{ fontSize: 11, color: t.textFaint }}>{h.sub}</div>
              </button>
            ))}
            {level === 'target_site' && (
              <button type="button" onMouseDown={() => { setCreating(true); setOpen(false) }}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', background: 'none', border: 'none', cursor: 'pointer', color: t.blue, fontSize: 12, fontWeight: 700, fontFamily: 'inherit' }}>
                + Create Target Site{q.trim() ? ` "${q.trim()}"` : ''}
              </button>
            )}
          </div>
        )}
      </div>
      {creating && (
        <TargetSiteForm
          onCreated={site => { onSiteCreated(site); pick({ level: 'target_site', target_site_id: site.id, city: site.city, country: site.country }) }}
          onPickExisting={site => pick({ level: 'target_site', target_site_id: site.id, city: site.city, country: site.country })}
          onCancel={() => setCreating(false)}
        />
      )}
    </div>
  )
}

// The small PoP / Target Site / City switch. Changing level reopens the list and refocuses the box.
function LevelSwitch({ t, level, onChange }: { t: T; level: Level; onChange: (l: Level) => void }) {
  return (
    <div role="group" aria-label="End point level" style={{ display: 'inline-flex', border: `1px solid ${t.border}`, borderRadius: 6, overflow: 'hidden' }}>
      {LEVELS.map(l => {
        const on = l.id === level
        return (
          <button key={l.id} type="button" aria-pressed={on} onClick={() => onChange(l.id)}
            style={{ ...iconBtn(t), border: 'none', borderRadius: 0, padding: '3px 9px', fontSize: 11, background: on ? t.blue + '22' : 'transparent', color: on ? t.blue : t.textMuted }}>
            {l.label}
          </button>
        )
      })}
    </div>
  )
}
