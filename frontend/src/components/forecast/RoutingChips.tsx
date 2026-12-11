/**
 * RoutingChips — a solution's technical routing constraints, as words (spec §28.21).
 *
 *   via Guam · avoid Hong Kong · avoid Russia · via Asia Pacific Gateway · wet diversity · at most 2 wet hops
 *
 * Built from the stored ids (nodes, segments, systems, countries) so a chip reads the same on the solution card, in the
 * form that edits it, in the parser that read it, and in the circuit finder that applies it. With `onChange` each chip has
 * a × that removes that one constraint; without it they are a quiet read-only line.
 */
// Used by: the solution card, the circuit finder, the enrichment wizard and the text parser panels.
// routingChips() is the one place that turns constraints into words, and the component only draws them.
import type { CableNode, CableSystem, RouteConstraints } from '../../types'
import { NO_ROUTING } from '../../types'
import { useTheme } from '../../theme'
import { codeLabel } from '../../utils/nodeLabel'

// Lookups that turn stored ids into names. The chips only hold ids, so whoever draws them must
// pass these in. segmentNames is optional, and an id with no name is shown as the id.
export interface ChipLookups {
  nodesById: Record<string, CableNode>
  systemsById: Record<string, CableSystem>
  segmentNames?: Record<string, string>
}

// One chip. polarity says how to read it: include (via), avoid, or info (a limit or a preference).
// remove() takes the current constraints and returns them without this one, so the caller never
// has to know how each kind of chip is stored.
export interface RoutingChip { key: string; polarity: 'include' | 'avoid' | 'info'; text: string; remove: (r: RouteConstraints) => RouteConstraints }

// Country codes to English names. If the browser can't do that, fall back to the code.
const countryNames = (() => {
  try { return new Intl.DisplayNames(['en'], { type: 'region' }) } catch { return null }
})()
// Some names come with a long note in brackets, which we cut off to keep the chip short.
const countryLabel = (code: string): string => (countryNames?.of(code) ?? code).replace(/ \(.*$/, '')

const without = (list: string[], gone: string[]) => list.filter(x => !gone.includes(x))

/** The nodes named in a list, folded so a whole avoided city is one chip rather than a dozen PoP codes. */
// Nodes become chips here. An avoided city usually has many PoPs, and a chip for each would be a
// wall of codes, so PoPs of one avoided city are folded into one chip ('avoid Tokyo (3 PoPs)').
// A city with only one avoided PoP, and every 'via' node, stays as its own chip by PoP code.
function nodeChips(ids: string[], lk: ChipLookups, polarity: 'include' | 'avoid'): RoutingChip[] {
  const key = polarity === 'include' ? 'must_include_nodes' : 'must_avoid_nodes'
  const byCity = new Map<string, string[]>()
  const single: string[] = []
  for (const id of ids) {
    const city = lk.nodesById[id]?.city
    if (polarity === 'avoid' && city) byCity.set(city, [...(byCity.get(city) ?? []), id])
    else single.push(id)
  }
  const verb = polarity === 'include' ? 'via' : 'avoid'
  const out: RoutingChip[] = []
  for (const [city, group] of byCity) {
    if (group.length > 1) out.push({ key: `${key}:${city}`, polarity, text: `${verb} ${city} (${group.length} PoPs)`, remove: r => ({ ...r, [key]: without(r[key], group) }) })
    else single.push(group[0])
  }
  for (const id of single) {
    const n = lk.nodesById[id]
    const where = n ? codeLabel(id, n.city ?? n.name) : id
    out.push({ key: `${key}:${id}`, polarity, text: `${verb} ${where}`, remove: r => ({ ...r, [key]: without(r[key], [id]) }) })
  }
  return out
}

// The small mark in front of a chip: plus for via, minus for avoid, a diamond for limits.
const GLYPH = { include: '＋', avoid: '−', info: '◆' } as const

// What the 'optimise for' choice is called in words.
const OBJECTIVE: Record<string, string> = { latency: 'lowest latency', distance: 'shortest', hops: 'fewest hops', ownership: 'most on-net', capacity: 'most capacity' }

// Turns the stored constraints into a flat list of chips. NO_ROUTING fills in anything missing,
// so an old solution that has no routing at all gives an empty list and not an error.
export function routingChips(r: RouteConstraints | undefined, lk: ChipLookups): RoutingChip[] {
  const c = { ...NO_ROUTING, ...r }
  const chips: RoutingChip[] = [
    ...nodeChips(c.must_include_nodes, lk, 'include'),
    ...nodeChips(c.must_avoid_nodes, lk, 'avoid'),
  ]
  // The simple id lists (systems, segments, countries), one wording each way.
  const lists: [keyof RouteConstraints, 'include' | 'avoid', (id: string) => string][] = [
    ['must_include_systems', 'include', id => `via ${lk.systemsById[id]?.name ?? id}`],
    ['must_avoid_systems', 'avoid', id => `avoid ${lk.systemsById[id]?.name ?? id}`],
    ['must_include_segments', 'include', id => `via segment ${lk.segmentNames?.[id] ?? id}`],
    ['must_avoid_segments', 'avoid', id => `avoid segment ${lk.segmentNames?.[id] ?? id}`],
    ['must_include_countries', 'include', id => `via ${countryLabel(id)}`],
    ['must_avoid_countries', 'avoid', id => `avoid ${countryLabel(id)}`],
  ]
  for (const [key, polarity, text] of lists) {
    for (const id of c[key] as string[]) chips.push({ key: `${key}:${id}`, polarity, text: text(id), remove: x => ({ ...x, [key]: without(x[key] as string[], [id]) }) })
  }
  if (c.diversity && c.diversity !== 'none') chips.push({ key: 'diversity', polarity: 'info', text: `${c.diversity.replace(/_/g, ' ')} diversity`, remove: x => ({ ...x, diversity: null }) })
  if (c.max_wet_hops) chips.push({ key: 'wet', polarity: 'info', text: `at most ${c.max_wet_hops} wet hop${c.max_wet_hops === 1 ? '' : 's'}`, remove: x => ({ ...x, max_wet_hops: null }) })
  if (c.max_terrestrial_hops) chips.push({ key: 'land', polarity: 'info', text: `at most ${c.max_terrestrial_hops} terrestrial hop${c.max_terrestrial_hops === 1 ? '' : 's'}`, remove: x => ({ ...x, max_terrestrial_hops: null }) })
  if (c.optimise_for) chips.push({ key: 'objective', polarity: 'info', text: OBJECTIVE[c.optimise_for] ?? c.optimise_for, remove: x => ({ ...x, optimise_for: null }) })
  if (c.service_date) chips.push({ key: 'date', polarity: 'info', text: `in service by ${c.service_date}`, remove: x => ({ ...x, service_date: null }) })
  if (c.include_target_cables) chips.push({ key: 'target', polarity: 'info', text: 'Prospective Cables allowed', remove: x => ({ ...x, include_target_cables: false }) })
  return chips
}

export const hasRouting = (r: RouteConstraints | undefined, lk: ChipLookups): boolean => routingChips(r, lk).length > 0

// Draws the chips. With onChange the chips can be removed one at a time (the editing form). Without
// it they are plain text (the solution card). Green is via, red is avoid, blue is a limit.
export function RoutingChips({ routing, lookups, onChange, empty }: {
  routing: RouteConstraints | undefined
  lookups: ChipLookups
  onChange?: (r: RouteConstraints) => void
  /** Text to show when there are none (omit to render nothing). */
  empty?: string
}) {
  const t = useTheme()
  const chips = routingChips(routing, lookups)
  if (chips.length === 0) return empty ? <span style={{ fontSize: 11.5, color: t.textFaint }}>{empty}</span> : null
  const tint = { include: t.green, avoid: t.red, info: t.blue }
  return (
    <span role="list" aria-label="Routing constraints" style={{ display: 'inline-flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
      {chips.map(c => (
        <span key={c.key} role="listitem" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, padding: '2px 8px', borderRadius: 11, background: tint[c.polarity] + '1f', border: `1px solid ${tint[c.polarity]}66`, color: t.text }}>
          <span aria-hidden style={{ color: tint[c.polarity], fontWeight: 800 }}>{GLYPH[c.polarity]}</span>
          {c.text}
          {onChange && routing && (
            <button type="button" aria-label={`Remove: ${c.text}`} onClick={() => onChange(c.remove({ ...NO_ROUTING, ...routing }))}
              style={{ background: 'none', border: 'none', color: t.textMuted, cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: '0 2px' }}>×</button>
          )}
        </span>
      ))}
    </span>
  )
}
