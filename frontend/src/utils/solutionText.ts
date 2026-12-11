/**
 * solutionText — the rule-based text reader, in the browser.
 *
 * A port of the engine the CRM import and the Enrichment Wizard use (backend/app/forecast/wizard.py), so what a person
 * types can be understood ON EVERY KEYSTROKE with no round trip: TSABuddy builds a route search as you type, the
 * Solution Parser builds a solution as you type. No AI or LLM is involved — a gazetteer of the network's own names,
 * cue words and regular expressions.
 *
 * It reads: places (PoP ids and names, cities, abbreviations, user-taught aliases, Target Sites), cable systems and
 * segments, countries; "via" / "avoid" cues that turn any of those into routing constraints; size, quantity, service
 * (lit, dark fibre, spectrum), protection and diversity types, hop limits, an objective, RFS quarter, price,
 * IRU / lease, term.
 *
 * The vocabulary (textLexicon.ts) is GENERATED from the server's; backend/tests/test_forecast_text_engines.py runs the
 * same cases through both engines, so they cannot drift apart unnoticed. The server stays the home of the CRM import.
 */
// Where it sits: the Solution Parser (components/forecast/SolutionParser.tsx) and TSABuddy
// (utils/tsaBuddy.ts, used by NlpChat.tsx) call `parseSolutionLines` with a `Gazetteer` built from
// the network. The server has the same engine in backend/app/forecast/wizard.py, and most functions
// here have a twin there with a similar name (`proposeText` is `propose_text`, `readUnits` is
// `read_units`, `landEnds` is `_land_ends`, and so on). Read the Python file for the longer
// explanations.
//
// The one idea: a Gazetteer is a table of every phrase we know. A Reader walks the words, finds the
// longest known phrase at each spot, and decides what it is from the cue word in front of it ("via"
// or "avoid" or none). Places with no cue are end points, everything with a cue is a routing
// constraint.
//
// The two copies must give identical answers. Regexes are copied by hand, word lists are generated
// into textLexicon.ts, and both engines are run against
// backend/tests/fixtures/solution_text_cases.json (`npm run test:parser`). So if you change a
// pattern, a cue list or a rule here, change wizard.py and the fixture too.
/* eslint-disable sonarjs/regex-complexity, sonarjs/super-linear-regex --
   the keyword patterns below are the server engine's (wizard.py) character for character; splitting them would only make
   the two harder to keep identical. They run on short typed text, never on untrusted bulk input. */
import {
  ABBREVIATIONS, AVOID_CUES, COUNTRY_DISPLAY, COUNTRY_PHRASES, FILLERS, INCLUDE_CUES, NEGATORS, SCOPE_END, STOPWORDS,
} from './textLexicon'
import type {
  AliasRule, CableNode, CableSegment, CableSystem, ForecastEndpoint, ParsedSolution, ReadChip, RouteConstraints, TargetSite, WizardConfidence,
} from '../types'
import { NO_ROUTING } from '../types'
import { codeLabel, labelName } from './nodeLabel'

// The word lists from textLexicon.ts as Sets, so lookups are quick. Shorter names are used below.
const STOP = new Set<string>(STOPWORDS)
const INCLUDE = new Set<string>(INCLUDE_CUES)
const AVOID = new Set<string>(AVOID_CUES)
const NEGATE = new Set<string>(NEGATORS)
const FILL = new Set<string>(FILLERS)
const ENDS_SCOPE = new Set<string>(SCOPE_END)

// ── Normalising ──────────────────────────────────────────────────────────────

// Lower case and strip accents (the same job as fold() in wizard.py). Everything is read through
// this first.
export function fold(text: string): string {
  return (text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

// The words of a text: letters and digits only. This is the unit the gazetteer is keyed on.
export const tokens = (text: string): string[] => fold(text).match(/[a-z0-9]+/g) ?? []

/** Words in reading order, with "|" where one thought ends (; · newline, or a full stop). */
export function stream(text: string): string[] {
  const t = fold(text).replace(/[;·|\n]+|\.(?=\s|$)/g, ' | ')
  return t.match(/\||[a-z0-9]+/g) ?? []
}

/** Python difflib's SequenceMatcher.ratio() for short strings — used to forgive a misspelt city. */
export function ratio(a: string, b: string): number {
  if (!a.length && !b.length) return 1
  // Finds the longest run of characters the two strings share, then does the same on the left and
  // right of it. The score is twice the matched characters over the total length, which is what
  // difflib gives. The server uses difflib, and this copy exists so a fuzzy city match scores the
  // same in both.
  const blocks = (alo: number, ahi: number, blo: number, bhi: number): number => {
    let best = { i: alo, j: blo, k: 0 }
    for (let i = alo; i < ahi; i++) {
      for (let j = blo; j < bhi; j++) {
        let k = 0
        while (i + k < ahi && j + k < bhi && a[i + k] === b[j + k]) k++
        if (k > best.k) best = { i, j, k }
      }
    }
    if (best.k === 0) return 0
    return best.k + blocks(alo, best.i, blo, best.j) + blocks(best.i + best.k, ahi, best.j + best.k, bhi)
  }
  return (2 * blocks(0, a.length, 0, b.length)) / (a.length + b.length)
}

// ── Gazetteer ────────────────────────────────────────────────────────────────

// One thing we know a phrase for. `priority`: the lower number wins a tie (0 taught alias, 1 node
// id, 2 Target Site, 3 city, 4 node name, 5 city abbreviation). `short` is how a solution name
// shows the end when the label is not what we want (a landing station shows its city).
interface Place { endpoint: ForecastEndpoint; label: string; confidence: 'alias' | 'exact' | 'fuzzy'; priority: number; short?: string }
// A place found in the text. start and end are word positions, not characters, so places can be
// kept in reading order.
export interface Mention { start: number; end: number; place: Place; text: string }

// Small builders for the three kinds of end point.
const popEnd = (id: string): ForecastEndpoint => ({ level: 'pop', node_id: id })
const cityEnd = (city: string, country: string): ForecastEndpoint => ({ level: 'city', city, country })
const siteEnd = (id: string): ForecastEndpoint => ({ level: 'target_site', target_site_id: id })

// What matching a phrase gives: what kind of thing it was, how many words it took, and the value (a
// Place, or the id of a system, segment or country).
type Hit = { kind: 'ignore' | 'place' | 'segment' | 'system' | 'country'; n: number; value: Place | string | null }

// What a Gazetteer is built from. Segments, sites and rules are optional so a caller with only
// nodes and systems still works (but without segments nothing counts as connected, so cities have
// no landing stations).
export interface GazetteerData {
  nodes: CableNode[]
  systems: CableSystem[]
  segments?: CableSegment[]
  sites?: TargetSite[]
  rules?: AliasRule[]
}

// What reading one piece of text found, before it becomes proposals. `places` are the plain
// mentions, so the end points. `routing` is the include / avoid lists plus the technical options.
// `chips` and `unresolved` are for the person: what we understood, and what we saw but could not
// use.
export interface Reading {
  places: Mention[]
  softSystems: string[]
  routing: RouteConstraints
  chips: ReadChip[]
  unresolved: string[]
  /** Country names read with no via / avoid cue: an end point only when a cable system is named (its landing station there). */
  countries: CountryMention[]
}

export interface CountryMention { start: number; end: number; code: string; text: string }

// The lookup table. Built once from the network (and re-built when the nodes, systems, segments or
// taught rules change) and then used for every keystroke.
export class Gazetteer {
  // The tables. Keys are the words of a phrase joined with a space. `phrases` is places (end
  // points). Systems, segments and countries are separate because they are only constraints or soft
  // hints.
  phrases = new Map<string, Place>()
  ignore = new Set<string>()
  systemPhrases = new Map<string, string>()
  segmentPhrases = new Map<string, string>()
  countryKeys = new Map<string, string>()
  cities = new Map<string, Place>()
  cityNodes = new Map<string, CableNode[]>()
  connected = new Set<string>()
  degree = new Map<string, number>()
  /** Which cable systems land at (touch) each node, and the nodes of each country. */
  nodeSystems = new Map<string, Set<string>>()
  countryNodes = new Map<string, CableNode[]>()
  systemLabel = new Map<string, string>()
  segmentLabel = new Map<string, string>()
  maxLen = 1

  constructor(d: GazetteerData) {
    // Work out which nodes touch a segment, how many (`degree`, a city's best node is its hub), and
    // which systems land where.
    this.connected = new Set((d.segments ?? []).flatMap(s => [s.start_node_id, s.end_node_id]))
    for (const s of d.segments ?? []) for (const x of [s.start_node_id, s.end_node_id]) this.degree.set(x, (this.degree.get(x) ?? 0) + 1)
    for (const s of d.segments ?? []) for (const x of [s.start_node_id, s.end_node_id]) this.nodeSystems.set(x, (this.nodeSystems.get(x) ?? new Set()).add(s.system_id))
    for (const n of d.nodes) if (n.country) this.countryNodes.set(n.country, [...(this.countryNodes.get(n.country) ?? []), n])
    d.systems.forEach(s => this.systemLabel.set(s.id, s.name))
    ;(d.segments ?? []).forEach(s => this.segmentLabel.set(s.id, s.name))
    const liveSites = (d.sites ?? []).filter(s => !(s as { deleted?: boolean }).deleted)
    // Fill the phrase table in a fixed order. Taught aliases first (priority 0). The abbreviations
    // step has to come after the cities step because it points at the city entries. This is the
    // same order as Gazetteer.__init__ in wizard.py.
    this.addAliasRules(d.rules ?? [], d.nodes, liveSites)
    this.addNodes(d.nodes)
    this.addSites(liveSites)
    this.addCities(d.nodes)
    this.addAbbreviations()
    this.addSystems(d.systems)
    this.addSegments(d.segments ?? [])
    for (const [phrase, code] of Object.entries(COUNTRY_PHRASES)) this.countryKeys.set(tokens(phrase).join(' '), code)
    this.indexCityNodes(d.nodes)
    // The longest phrase in words. match() never looks further ahead than this.
    const lens = [...this.phrases.keys(), ...this.systemPhrases.keys(), ...this.segmentPhrases.keys(), ...this.countryKeys.keys(), ...this.ignore].map(k => (k ? k.split(' ').length : 0))
    this.maxLen = Math.max(1, ...lens)
  }

  /** A phrase that means this place; the lower the priority number, the more it wins a tie. */
  private add(phrase: string, place: Place): void {
    const toks = tokens(phrase)
    if (!toks.length || (toks.length === 1 && (STOP.has(toks[0]) || /^\d+$/.test(toks[0])))) return
    const key = toks.join(' ')
    const cur = this.phrases.get(key)
    if (!cur || place.priority < cur.priority) this.phrases.set(key, place)
  }

  // Taught words. An `ignore` rule makes a word mean nothing, a `system` rule points it at a cable
  // system, an `endpoint` rule makes it a place.
  private addAliasRules(rules: AliasRule[], nodes: CableNode[], sites: TargetSite[]): void {
    for (const r of rules) {
      const key = tokens(r.pattern).join(' ')
      if (r.kind === 'ignore') this.ignore.add(key)
      else if (r.kind === 'system' && r.system_id) this.systemPhrases.set(key, r.system_id)
      else if (r.kind === 'endpoint' && r.endpoint) this.add(r.pattern, { endpoint: r.endpoint, label: this.labelOf(r.endpoint, nodes, sites), confidence: 'alias', priority: 0 })
    }
  }

  // Every node by id and by name. A node is a PoP.
  private addNodes(nodes: CableNode[]): void {
    for (const n of nodes) {
      const label = codeLabel(n.id, n.name)
      this.add(n.id, { endpoint: popEnd(n.id), label, confidence: 'exact', priority: 1 })
      this.add(n.name, { endpoint: popEnd(n.id), label, confidence: 'exact', priority: 4 })
    }
  }

  // Target Sites by id, name and facility. A site that has been promoted to a node is skipped, the
  // node covers it.
  private addSites(sites: TargetSite[]): void {
    for (const s of sites) {
      if (s.promoted_to_node_id) continue
      const label = codeLabel(s.id, s.name)
      for (const phrase of [s.id, s.name, ...(s.facility ? [s.facility] : [])]) this.add(phrase, { endpoint: siteEnd(s.id), label, confidence: 'exact', priority: 2 })
    }
  }

  // Cities. The first node of a city makes the entry, and it needs a country too, so a waypoint
  // with a city but no country is not a place.
  private addCities(nodes: CableNode[]): void {
    for (const n of nodes) {
      if (!n.city || !n.country || this.cities.has(n.city.toLowerCase())) continue
      const place: Place = { endpoint: cityEnd(n.city, n.country), label: `${n.city} (city)`, confidence: 'exact', priority: 3 }
      this.cities.set(n.city.toLowerCase(), place)
      this.add(n.city, place)
    }
  }

  // City shorthands (SG, TYO ...), only for cities that have nodes.
  private addAbbreviations(): void {
    for (const [abbr, city] of Object.entries(ABBREVIATIONS)) {
      const place = this.cities.get(city.toLowerCase())
      if (place) this.add(abbr, { endpoint: place.endpoint, label: place.label, confidence: 'exact', priority: 5 })
    }
  }

  // Cable systems by id and name. A taught system alias from earlier is never overwritten.
  private addSystems(systems: CableSystem[]): void {
    for (const sy of systems) {
      for (const phrase of new Set([sy.id, sy.name])) {
        const toks = tokens(phrase)
        const key = toks.join(' ')
        if (toks.length && !(toks.length === 1 && STOP.has(toks[0])) && !this.systemPhrases.has(key)) this.systemPhrases.set(key, sy.id)
      }
    }
  }

  // Cable segments by id and name.
  private addSegments(segments: CableSegment[]): void {
    for (const sg of segments) {
      for (const phrase of new Set([sg.id, sg.name])) {
        const key = tokens(phrase).join(' ')
        if (key && !this.segmentPhrases.has(key)) this.segmentPhrases.set(key, sg.id)
      }
    }
  }

  /** The nodes of each city, best first: landing stations, then ones the network connects. */
  private indexCityNodes(nodes: CableNode[]): void {
    for (const n of nodes) {
      if (n.city && n.country) this.cityNodes.set(n.city.toLowerCase(), [...(this.cityNodes.get(n.city.toLowerCase()) ?? []), n])
    }
    for (const list of this.cityNodes.values()) {
      list.sort((a, b) => Number(a.type !== 'landing_station') - Number(b.type !== 'landing_station')
        || Number(!this.connected.has(a.id)) - Number(!this.connected.has(b.id))
        || (this.degree.get(b.id) ?? 0) - (this.degree.get(a.id) ?? 0) || a.id.localeCompare(b.id))
    }
  }

  // The text shown for a taught alias: "id - name" for a PoP or a Target Site, "City (city)" for a
  // city.
  private labelOf(ep: ForecastEndpoint, nodes: CableNode[], sites: TargetSite[]): string {
    if (ep.level === 'pop') {
      const n = nodes.find(x => x.id === ep.node_id)
      return n ? codeLabel(ep.node_id, n.name) : String(ep.node_id)
    }
    if (ep.level === 'target_site') {
      const s = sites.find(x => x.id === ep.target_site_id)
      return s ? codeLabel(ep.target_site_id, s.name) : String(ep.target_site_id)
    }
    return `${ep.city} (city)`
  }

  // The longest known phrase starting at word i. At each length it tries ignore rules, places,
  // segments, systems, countries in that order, so a place beats a segment with the same words.
  private match(toks: string[], i: number): Hit | null {
    for (let n = Math.min(this.maxLen, toks.length - i); n > 0; n--) {
      const key = toks.slice(i, i + n).join(' ')
      if (this.ignore.has(key)) return { kind: 'ignore', n, value: null }
      const place = this.phrases.get(key)
      if (place) return { kind: 'place', n, value: place }
      const seg = this.segmentPhrases.get(key)
      if (seg) return { kind: 'segment', n, value: seg }
      const sys = this.systemPhrases.get(key)
      if (sys) return { kind: 'system', n, value: sys }
      const country = this.countryKeys.get(key)
      if (country) return { kind: 'country', n, value: country }
    }
    return null
  }

  /** A misspelt city ("sngapore") read as the nearest real one, if close enough. */
  private fuzzy(toks: string[], i: number): { n: number; place: Place } | null {
    for (const n of [2, 1]) {
      if (i + n > toks.length) continue
      const parts = toks.slice(i, i + n)
      const phrase = parts.join(' ')
      if (phrase.replace(/ /g, '').length < 5 || parts.some(t => /^\d+$/.test(t) || STOP.has(t))) continue
      let best: Place | null = null
      let score = 0
      for (const [city, place] of this.cities) {
        const sc = ratio(phrase, tokens(city).join(' '))
        if (sc > score) { best = place; score = sc }
      }
      if (best && score >= 0.85) return { n, place: { ...best, confidence: 'fuzzy' } }
    }
    return null
  }

  /** A place with a via / avoid cue is a routing constraint, not an end point. */
  private placeConstraint(polarity: 'include' | 'avoid', place: Place, matched: string, constrain: Constrain, unresolved: string[]): void {
    const ep = place.endpoint
    if (ep.level === 'pop' && ep.node_id) { constrain(polarity, 'node', ep.node_id, place.label, matched); return }
    if (ep.level === 'city') {
      const nodes = this.cityNodes.get((ep.city ?? '').toLowerCase()) ?? []
      const usable = nodes.filter(n => this.connected.has(n.id))
      const pick = usable.length ? usable : nodes
      if (!pick.length) unresolved.push(`${ep.city} has no nodes to route ${polarity === 'include' ? 'via' : 'around'}`)
      else if (polarity === 'include') constrain('include', 'city', pick[0].id, `${ep.city} (${pick[0].id})`, matched)
      else constrain('avoid', 'city', pick.map(n => n.id), ep.city ?? pick[0].id, matched)
      return
    }
    unresolved.push(`${place.label} is a Target Site — routes cannot go ${polarity === 'include' ? 'via' : 'around'} one`)
  }

  /** Read one piece of text: end-point places, cable systems named plainly, and every via / avoid constraint. */
  read(text: string): Reading {
    const r = new Reader(this, stream(withoutTechnical(text.replace(US_RE, 'USA'))))
    r.run()
    r.checkConflicts()
    return { places: r.places, softSystems: r.soft, routing: { ...NO_ROUTING, ...r.cons, ...technical(text) }, chips: r.chips, unresolved: r.unresolved, countries: r.countries }
  }

  /** Where a city with no PoP named ends, best first: its own connected landing stations, else the nearest ones in its country. */
  cityLanding(city: string, country: string | null): CableNode[] {
    const inCity = this.cityNodes.get(city.toLowerCase()) ?? []
    const own = inCity.filter(n => n.type === 'landing_station' && this.connected.has(n.id))
    if (own.length || !inCity.length) return own
    const lat = inCity.reduce((s, n) => s + n.lat, 0) / inCity.length
    const lng = inCity.reduce((s, n) => s + n.lng, 0) / inCity.length
    const near = (this.countryNodes.get(country ?? inCity[0].country) ?? []).filter(n => n.type === 'landing_station' && this.connected.has(n.id))
    const d = (n: CableNode) => (n.lat - lat) ** 2 + (n.lng - lng) ** 2
    return near.sort((a, b) => d(a) - d(b) || a.id.localeCompare(b.id))
  }

  /**
   * The cable landing station (CLS) where a named cable system comes ashore in a city — or in a country, when no city is given
   * — and how many such stations there were. A city with no PoP named is always assumed to end at a CLS; naming a system says
   * which one. With no system there is no answer for a country (which of its stations?) and no change for a city.
   */
  landing(city: string | null, country: string | null, systems: Set<string>): { node: CableNode; count: number } | null {
    if (!systems.size) return null
    const pool = city ? (this.cityNodes.get(city.toLowerCase()) ?? []) : (this.countryNodes.get(country ?? '') ?? [])
    const on = (n: CableNode) => [...(this.nodeSystems.get(n.id) ?? [])].filter(x => systems.has(x)).length
    const cls = pool.filter(n => n.type === 'landing_station' && this.connected.has(n.id) && on(n) > 0)
    if (!cls.length) return null
    const best = [...cls].sort((a, b) => on(b) - on(a) || (this.degree.get(b.id) ?? 0) - (this.degree.get(a.id) ?? 0) || a.id.localeCompare(b.id))[0]
    return { node: best, count: cls.length }
  }

  /** Used by the Reader: the same matching the rest of the gazetteer uses. */
  lookup(toks: string[], i: number): Hit | null { return this.match(toks, i) }
  fuzzyAt(toks: string[], i: number): { n: number; place: Place } | null { return this.fuzzy(toks, i) }
  constrainPlace(polarity: 'include' | 'avoid', place: Place, matched: string, constrain: Constrain, unresolved: string[]): void {
    this.placeConstraint(polarity, place, matched, constrain, unresolved)
  }
}

// The proper name of a country code, or the code itself if we have no name.
const countryName = (code: string): string => COUNTRY_DISPLAY[code as keyof typeof COUNTRY_DISPLAY] ?? code
const countryMessage = (code: string): string => `${countryName(code)} is a country — pick a city or PoP for the end point (or say “via / avoid ${countryName(code)}”)`

// Which list in the routing constraints each kind of thing goes into (a city is turned into its
// nodes).
const KIND = { node: 'nodes', city: 'nodes', segment: 'segments', system: 'systems', country: 'countries' } as const

/** The capitals "US" are the United States where a place is expected ("SG to US"); the pronoun "us" is lower case, and a cable name such
 *  as "SEA-US" or an amount like "US$5k" is left alone. */
const US_RE = /(?<![-\w$])US(?![-\w$])/g

/** One pass over the words of a piece of text, tracking whether a "via" / "avoid" cue is in force. */
class Reader {
  places: Mention[] = []
  soft: string[] = []
  chips: ReadChip[] = []
  unresolved: string[] = []
  countries: CountryMention[] = []
  // The constraints being collected, one list per RouteConstraints field.
  cons: Record<ListKey, string[]> = {
    must_include_nodes: [], must_avoid_nodes: [], must_include_segments: [], must_avoid_segments: [], must_include_systems: [],
    must_avoid_systems: [], must_include_countries: [], must_avoid_countries: [],
  }
  // The cue in force: null (none, so a place is an end point), 'include' or 'avoid'. A cue sets it,
  // and it stays until a thought ends, a scope-ending word (to, from, but ...) or an unknown word
  // that is not filler.
  private scope: 'include' | 'avoid' | null = null
  private i = 0

  constructor(private gaz: Gazetteer, private toks: string[]) {}

  // Record one constraint, once. `ident` can be a list because avoiding a city means avoiding every
  // node in it. The chip is what the person sees.
  private constrain: Constrain = (polarity, what, ident, label, matched) => {
    const ids = Array.isArray(ident) ? ident : [ident]
    const key = `must_${polarity}_${KIND[what]}` as ListKey
    const fresh = ids.filter(x => !this.cons[key].includes(x))
    if (!fresh.length) return
    this.cons[key].push(...fresh)
    this.chips.push({ polarity, what, id: ids[0], ids, label, matched })
  }

  run(): void {
    while (this.i < this.toks.length) this.step()
  }

  // One word at a time: a thought break, a cue, "no X", or a phrase from the gazetteer.
  private step(): void {
    const t = this.toks[this.i]
    // End of a thought: any cue stops applying.
    if (t === '|') { this.scope = null; this.i++; return }
    // A cue word sets the scope. A negator just before it flips it, so "not via X" avoids X.
    if (INCLUDE.has(t) || AVOID.has(t)) {
      this.scope = AVOID.has(t) || (this.i > 0 && NEGATE.has(this.toks[this.i - 1])) ? 'avoid' : 'include'
      this.i++
      return
    }
    if (t === 'no' && this.i + 1 < this.toks.length && this.gaz.lookup(this.toks, this.i + 1)) {
      this.scope = 'avoid'                           // "no Russia" avoids it; "no protection" says nothing about routing
      this.i++
      return
    }
    // Try the longest known phrase starting here.
    const hit = this.gaz.lookup(this.toks, this.i)
    if (hit) this.onHit(hit)
    else this.onMiss(t)
  }

  /** A word that is no known name: it may end a list, be a filler inside one, or be a misspelt city. */
  private onMiss(t: string): void {
    if (ENDS_SCOPE.has(t)) this.scope = null
    else if (!FILL.has(t) && !STOP.has(t)) {
      const f = this.gaz.fuzzyAt(this.toks, this.i)
      if (f) {
        this.placeMention(f.place, this.toks.slice(this.i, this.i + f.n).join(' '), f.n)
        return
      }
      this.scope = null
    }
    this.i++
  }

  // A place with no cue is an end point. With a cue it is a constraint on the route.
  private placeMention(place: Place, matched: string, n: number): void {
    if (this.scope === null) this.places.push({ start: this.i, end: this.i + n, place, text: matched })
    else this.gaz.constrainPlace(this.scope, place, matched, this.constrain, this.unresolved)
    this.i += n
  }

  // A system with no cue is only a preference (softer, `systems_hint`). With a cue it is a hard
  // rule. A segment is always a constraint, an include if no cue. A country with no cue is not an
  // end point, see onCountry.
  private onHit(hit: Hit): void {
    const matched = this.toks.slice(this.i, this.i + hit.n).join(' ')
    if (hit.kind === 'ignore') { this.i += hit.n; return }
    if (hit.kind === 'place') { this.placeMention(hit.value as Place, matched, hit.n); return }
    this.i += hit.n
    const id = hit.value as string
    if (hit.kind === 'system') this.onSystem(id, matched)
    else if (hit.kind === 'segment') this.constrain(this.scope ?? 'include', 'segment', id, this.gaz.segmentLabel.get(id) ?? id, matched)
    else this.onCountry(id, matched)
  }

  private onSystem(id: string, matched: string): void {
    if (this.scope === null) { if (!this.soft.includes(id)) this.soft.push(id) }
    else this.constrain(this.scope, 'system', id, this.gaz.systemLabel.get(id) ?? id, matched)
  }

  // A country with no cue is not an end point, so say so. But remember where it was: landEnds can
  // still use it if a cable system is named (BR-62).
  private onCountry(code: string, matched: string): void {
    const name = countryName(code)
    if (this.scope === null) {
      this.unresolved.push(countryMessage(code))
      this.countries.push({ start: this.i - matched.split(' ').length, end: this.i, code, text: matched })
    } else this.constrain(this.scope, 'country', code, name, matched)
  }

  /** The same thing both included and avoided can never be satisfied. */
  checkConflicts(): void {
    const pairs: [ListKey, ListKey][] = [['must_include_nodes', 'must_avoid_nodes'], ['must_include_segments', 'must_avoid_segments'],
      ['must_include_systems', 'must_avoid_systems'], ['must_include_countries', 'must_avoid_countries']]
    for (const [inc, av] of pairs) {
      const both = this.cons[inc].filter(x => this.cons[av].includes(x)).sort()
      if (both.length) this.unresolved.push(`${both.join(', ')} is both included and avoided — nothing can satisfy that`)
    }
  }
}

type ListKey = 'must_include_nodes' | 'must_avoid_nodes' | 'must_include_segments' | 'must_avoid_segments' | 'must_include_systems' | 'must_avoid_systems' | 'must_include_countries' | 'must_avoid_countries'
type Constrain = (polarity: 'include' | 'avoid', what: 'node' | 'city' | 'segment' | 'system' | 'country', ident: string | string[], label: string, matched: string) => void

// ── Technical phrases: diversity, hop limits, objective, Prospective Cables ───────

// The technical phrases are routing options rather than places or cables: diversity, hop limits,
// what to optimise for, and "allow Prospective Cables". They are matched on their own, then cut out
// of the text (withoutTechnical) so their words are not read again as cues or cable names. The
// patterns are the same as in wizard.py. Careful: HOPS_RE has the g flag, so only use it with
// matchAll / replace, a .test() on it would remember where it stopped.
const DIVERSITY_RES: [RegExp, NonNullable<RouteConstraints['diversity']>][] = [
  [/\b(?:wet|submarine|subsea|undersea)[ -]?(?:diverse|diversity|protected|protection|disjoint)\b/, 'wet'],
  [/\bnode[ -]?(?:diverse|diversity|disjoint)\b|\bfull[ -]?node\b/, 'full_nodes'],
]
const TERRESTRIAL_DIVERSITY_RE = /\b(?:terrestrial|backhaul|land|tail)[ -]?(?:diverse|diversity|protected|protection)(?:\s+(?:at\s+)?(?:the\s+)?(origin|a[ -]?end|destination|z[ -]?end|both))?/
const HOPS_RE = /\b(?:max(?:imum)?|up to|at most|no more than|limit(?:ed)? to)\s+(\d+)\s+(wet|submarine|subsea|undersea|terrestrial|land|backhaul)\s*(?:hops?|segments?|legs?|cables?)?\b/g
// What to optimise for. The first pattern that matches wins, so the order is the priority.
const OBJECTIVE_RES: [RegExp, NonNullable<RouteConstraints['optimise_for']>][] = [
  [/\b(?:lowest|low|minimum|minimal|min)[ -]?latency\b|\bfastest\b|\bquickest\b/, 'latency'],
  [/\bshortest\b|\bleast distance\b|\bminimum distance\b/, 'distance'],
  [/\bfewest\s+(?:hops|segments|cables|systems)\b|\bleast hops\b/, 'hops'],
  [/\b(?:most|max(?:imum)?|highest|largest)\s+(?:available\s+)?capacity\b/, 'capacity'],
  [/\b(?:most|max(?:imum)?)\s+(?:on[- ]?net|owned)\b|\bon[- ]?net\s+(?:first|preferred)\b/, 'ownership'],
]
const TARGET_CABLES_RE = /\b(?:incl(?:ude|uding)?|allow(?:ing)?|with|using|via|plus)\s+(?:target|prospective)\s+cables?\b/

// Read the routing options out of the text. Returns only the keys that were found. For diversity
// and objective the first match wins. No end given on a terrestrial diversity means both ends.
function technical(text: string): Partial<RouteConstraints> {
  const t = fold(text)
  const out: Partial<RouteConstraints> = {}
  const wet = DIVERSITY_RES.find(([rx]) => rx.test(t))
  if (wet) out.diversity = wet[1]
  else {
    const m = TERRESTRIAL_DIVERSITY_RE.exec(t)
    if (m) {
      const end = (m[1] ?? 'both').replace(/[ -]/g, '')
      out.diversity = ({ origin: 'terrestrial_origin', aend: 'terrestrial_origin', destination: 'terrestrial_destination', zend: 'terrestrial_destination' } as Record<string, NonNullable<RouteConstraints['diversity']>>)[end] ?? 'terrestrial_both'
    }
  }
  for (const m of t.matchAll(HOPS_RE)) {
    const key = ['wet', 'submarine', 'subsea', 'undersea'].includes(m[2]) ? 'max_wet_hops' : 'max_terrestrial_hops'
    out[key] = Math.max(1, Number(m[1]))
  }
  const obj = OBJECTIVE_RES.find(([rx]) => rx.test(t))
  if (obj) out.optimise_for = obj[1]
  if (TARGET_CABLES_RE.test(t)) out.include_target_cables = true
  return out
}

/** The text with those phrases cut out, so "terrestrial" or "via prospective cables" are not read as a cable system or a cue. */
function withoutTechnical(text: string): string {
  let t = fold(text)
  const all = [...DIVERSITY_RES.map(([r]) => r), TERRESTRIAL_DIVERSITY_RE, new RegExp(HOPS_RE.source, 'g'), ...OBJECTIVE_RES.map(([r]) => r), TARGET_CABLES_RE]
  for (const rx of all) t = t.replace(new RegExp(rx.source, 'g'), ' ; ')
  return t
}

// ── Units, terms, price, quarter ─────────────────────────────────────────────

// The size and terms patterns, the same as in wizard.py. They run on folded text. NOT_PROTECTED_RE
// is removed first so "no protection" does not read as protected.
const PROTECT_RE = /\b(protected|protection|diverse|diversity|1\s*\+\s*1|dual\s+path|resilient|redundant|ring)\b/
const NOT_PROTECTED_RE = /\b(?:no\s+protection|not\s+protected|without\s+protection|non[- ]protected|unprotected)\b/g
const IRU_RE = /\biru\b/
const LEASE_RE = /\b(lease|leased|leasing|mrc|monthly|rental)\b/
const FIBRE_RE = /\b(dark\s+fib(?:re|er)|fib(?:re|er)\s+pairs?|\d+\s*fps?\b|fps?\s*x\s*\d+|df)\b|\biru\s+fps?\b|\bfps?\s*(?::|between\b)/
const FP_COUNT_RE = /\b(\d+)\s*(?:x\s*)?(?:fps?|fib(?:re|er)\s+pairs?|pairs?)\b|\b(?:fps?|pairs?)\s*x\s*(\d+)\b/
const SPECTRUM_RE = /\b(spectrum|oss|open\s+spectrum|managed\s+spectrum|ghz)\b/
const GHZ_RE = /\b(\d+(?:\.\d+)?)\s*ghz\b/
// Spoken fractions of a fibre pair's spectrum. The first match wins, so "three quarters" has to
// come before "quarter".
const FRACTIONS: [RegExp, number][] = [
  [/\b(three\s+quarters?|3\s*\/\s*4|75\s*%)\b/, 0.75], [/\b(half|1\s*\/\s*2|50\s*%)\b/, 0.5], [/\b(third|1\s*\/\s*3)\b/, 1 / 3],
  [/\b(quarter|1\s*\/\s*4|25\s*%)\b/, 0.25], [/\b(eighth|1\s*\/\s*8|12\.5\s*%)\b/, 0.125], [/\b(full\s+spectrum|whole\s+spectrum|100\s*%)\b/, 1],
]
// What a whole fibre pair is worth in GHz (the usable C-band), so "1200 GHz" is a quarter.
const C_BAND_GHZ = 4800
// A lit size like "100G", "2 x 100G", "100GE x 4", "1T". Group 1 is a count in front, 2 the number,
// 3 the unit, 4 a count behind. The count is the quantity.
const BW_RE = /(?:\b(\d+)\s*[x×*]\s*)?\b(\d+(?:\.\d+)?)\s*(tbps|tb|t|gbps|gbe|ge|gb|g|gig|mbps|mb|m)\b(?:\s*[x×*]\s*(\d+)\b)?/
const TERM_RE = /\b(\d+)\s*(?:-\s*)?(years?|yrs?|y|months?|mths?|mo)\b/
// A price has to follow a price word (target, price, budget, MRC, NRC), a currency symbol or a
// currency code, with an optional k. A bare number is not a price.
const PRICE_RE = /(?:\b(?:target|price|budget|mrc|nrc)\b(?:\s+price)?\s*(?:of|is|at|:|=)?\s*[$£€]?\s*|[$£€]\s*|\b(?:usd|aud|sgd|eur|gbp)\b\s*)(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/i
// A quarter in either order: "2027-Q3" or "Q3 2027" / "Q3 FY27" (two-digit years are 20xx).
const Q_RE = /(?:(\d{4})\s*[- ]?\s*Q([1-4]))|(?:Q([1-4])\s*[- ]?\s*(?:FY)?\s*(\d{2,4}))/i

// Size and kind of service. `conf` says how sure each part is: exact (the text said it), guessed (a
// default) or missing. That decides auto_high vs auto_low later.
interface Units {
  service_type: 'lit' | 'fibre' | 'spectrum'; bandwidth_gbps: number | null; spectrum_fraction: number | null; quantity: number | null
  conf: Record<string, WizardConfidence>
}

// "N GHz" is a share of a whole fibre pair, otherwise a spoken fraction. Said spectrum but no
// amount: assume a quarter and mark the size guessed.
function readSpectrum(t: string, out: Units): void {
  out.service_type = 'spectrum'
  out.conf.service_type = 'exact'
  const ghz = GHZ_RE.exec(t)
  const fraction = FRACTIONS.find(([rx]) => rx.test(t))
  if (ghz) { out.spectrum_fraction = Math.round(Math.min(1, Number(ghz[1]) / C_BAND_GHZ) * 10000) / 10000; out.conf.size = 'exact' }
  else if (fraction) { out.spectrum_fraction = fraction[1]; out.conf.size = 'exact' }
  else { out.spectrum_fraction = 0.25; out.conf.size = 'guessed' }
}

// Dark fibre. The size is the fibre itself so it is exact, and the number of pairs is the quantity.
function readFibre(t: string, out: Units): void {
  out.service_type = 'fibre'
  out.conf.service_type = 'exact'
  out.conf.size = 'exact'
  const m = FP_COUNT_RE.exec(t)
  if (m) { out.quantity = Number(m[1] ?? m[2]); out.conf.quantity = 'exact' }
}

// A unit starting with t is terabit (x1000), starting with m is megabit (/1000), anything else is
// already Gbps.
const toGbps = (value: number, unit: string): number => {
  if (unit.startsWith('t')) return value * 1000
  return unit.startsWith('m') ? value / 1000 : value
}

// A lit bandwidth. The count can be in front ("2 x 100G") or behind ("100G x 2").
function readLit(t: string, out: Units): void {
  const m = BW_RE.exec(t)
  if (!m) return
  const gbps = toGbps(Number(m[2]), m[3])
  if (gbps <= 0) return
  out.bandwidth_gbps = gbps
  out.conf.size = 'exact'
  out.conf.service_type = 'exact'
  const qty = m[1] ?? m[4]
  if (qty) { out.quantity = Number(qty); out.conf.quantity = 'exact' }
}

// Checked in this order, first match wins: spectrum, then dark fibre, then lit bandwidth. Starts
// from lit with the service type guessed and the size missing.
export function readUnits(text: string): Units {
  const t = fold(text)
  const out: Units = { service_type: 'lit', bandwidth_gbps: null, spectrum_fraction: null, quantity: null, conf: { service_type: 'guessed', size: 'missing', quantity: 'guessed' } }
  if (SPECTRUM_RE.test(t)) readSpectrum(t, out)
  else if (FIBRE_RE.test(t)) readFibre(t, out)
  else readLit(t, out)
  return out
}

// Protection, IRU or lease, and the contract term as text. "unknown" means the text said nothing,
// it is a reading and not a stored value.
function readTerms(text: string): { protected: boolean; commercial: 'lease' | 'iru' | 'unknown'; term: string | null } {
  const t = fold(text)
  const term = TERM_RE.exec(t)
  let commercial: 'lease' | 'iru' | 'unknown' = 'unknown'
  if (IRU_RE.test(t)) commercial = 'iru'
  else if (LEASE_RE.test(t)) commercial = 'lease'
  return { protected: PROTECT_RE.test(t.replace(NOT_PROTECTED_RE, ' ')), commercial, term: term ? `${term[1]} ${term[2]}` : null }
}

// The first price in the text as a number ("target $14,000" gives 14000, "14k" gives 14000).
export function readPrice(text: string): number | null {
  const m = PRICE_RE.exec(text ?? '')
  if (!m) return null
  const v = Number(m[1].replace(/,/g, ''))
  return m[2] ? v * 1000 : v
}

/** "Q3 2027", "2027-Q3", "Q3 FY27" → "2027-Q3". */
export function readQuarter(text: string): string | null {
  const m = Q_RE.exec(text ?? '')
  if (!m) return null
  const [year, q] = m[1] ? [m[1], m[2]] : [m[4], m[3]]
  return `${Number(year) + (year.length === 2 ? 2000 : 0)}-Q${q}`
}

// The last day of a quarter. A typed RFS quarter becomes the service date the route search uses.
export function quarterEnd(q: string): string {
  const [y, n] = q.split('-Q')
  return `${Number(y)}-${['03', '06', '09', '12'][Number(n) - 1]}-${['31', '30', '30', '31'][Number(n) - 1]}`
}

// ── Proposals ────────────────────────────────────────────────────────────────

// Number to text with at most 6 significant digits, so 1.2 does not become 1.2000000000000002.
const g = (x: number): string => String(Number(x.toPrecision(6)))
// 1000 Gbps and up shows as T ("1.2T"), the rest as G ("100G").
const fmtGbps = (x: number): string => (x >= 1000 ? `${g(x / 1000)}T` : `${g(x)}G`)
// A spectrum fraction as it is written in a solution name.
const FRACTION_LABEL: Record<number, string> = { 0.25: '¼', 0.5: '½', 0.75: '¾', 1: 'Full', 0.125: '⅛' }
const fractionLabel = (f: number | null): string => FRACTION_LABEL[f ?? 0] ?? `${Math.round((f ?? 0) * 100)}%`
// "SYEQ - Singapore" gives "Singapore", "Tokyo (city)" gives "Tokyo". Used for solution names.
const shortLabel = (label: string | null): string => (label ? labelName(label).replace(' (city)', '') : '?')

// One end of a proposal in the shape the API uses. A missing end has no endpoint and confidence
// 'missing'.
function endOf(m: Mention | null): ParsedSolution['a_end'] {
  if (!m) return { endpoint: null, label: null, confidence: 'missing', matched: null }
  return { endpoint: m.place.endpoint, label: m.place.label, confidence: m.place.confidence, matched: m.text }
}

// Chips for the routing options that are not an include or avoid. They only report what was
// understood.
function infoChips(r: RouteConstraints): ReadChip[] {
  const out: ReadChip[] = []
  const info = (what: ReadChip['what'], id: string, label: string) => out.push({ polarity: 'info', what, id, label, matched: '' })
  if (r.diversity) info('diversity', r.diversity, `${r.diversity.replace(/_/g, ' ')} diversity`)
  if (r.max_wet_hops) info('limit', 'max_wet_hops', `at most ${r.max_wet_hops} wet hop(s)`)
  if (r.max_terrestrial_hops) info('limit', 'max_terrestrial_hops', `at most ${r.max_terrestrial_hops} terrestrial hop(s)`)
  if (r.optimise_for) info('objective', r.optimise_for, `optimise for ${r.optimise_for}`)
  if (r.service_date) info('date', r.service_date, `in service by ${r.service_date}`)
  if (r.include_target_cables) info('target', 'include_target_cables', 'Prospective Cables allowed')
  return out
}

/** Whether both ends and the size were read with an exact match — what the CRM import calls "high confidence". */
export function classify(p: Pick<ParsedSolution, 'a_end' | 'z_end' | 'confidence'>): 'auto_high' | 'auto_low' {
  const high = (c: WizardConfidence) => c === 'exact' || c === 'alias'
  return high(p.a_end.confidence) && high(p.z_end.confidence) && p.confidence.size === 'exact' && p.confidence.service_type === 'exact' ? 'auto_high' : 'auto_low'
}

// The size part of a solution name: "100G", "Dark Fibre" or "¼ Spectrum".
function sizeName(u: Units): string {
  if (u.service_type === 'lit' && u.bandwidth_gbps) return fmtGbps(u.bandwidth_gbps)
  if (u.service_type === 'fibre') return 'Dark Fibre'
  return u.service_type === 'spectrum' ? `${fractionLabel(u.spectrum_fraction)} Spectrum` : ''
}

/** The explanatory chip for a landing station, e.g. "Singapore ends at TUAS (BiFrost landing station)". */
function landingChip(gaz: Gazetteer, where: string, node: CableNode, count: number, systems: Set<string>): ReadChip {
  const names = [...systems].filter(x => gaz.nodeSystems.get(node.id)?.has(x)).sort().map(x => gaz.systemLabel.get(x) ?? x).join(' / ')
  const more = count > 1 ? ` — ${count} of its landing stations are there, name one to choose` : ''
  return { polarity: 'info', what: 'landing', id: node.id, label: `${where} ends at ${node.id} (${names} landing station)${more}`, matched: '' }
}

/**
 * The end-point places of a reading, with a named cable system taken to its landing station. "Singapore to USA using BiFrost" ends at
 * BiFrost's CLS in Singapore and in the USA: a city becomes that CLS, and a country — otherwise not an end point — becomes the system's
 * CLS there. With no system named a city stays a city (it will end at a CLS when it is routed).
 */
function landEnds(gaz: Gazetteer, reading: Reading): Mention[] {
  const named = new Set([...(reading.routing.must_include_systems ?? []), ...reading.softSystems])
  const out: { start: number; m: Mention }[] = reading.places.map(m => ({ start: m.start, m }))
  const chips: { start: number; chip: ReadChip }[] = []
  for (const c of reading.countries) {
    const hit = gaz.landing(null, c.code, named)
    if (!hit) continue
    const msg = countryMessage(c.code)
    reading.unresolved = reading.unresolved.filter(u => u !== msg)
    out.push({ start: c.start, m: { start: c.start, end: c.end, place: { endpoint: popEnd(hit.node.id), label: codeLabel(hit.node.id, hit.node.name), confidence: 'exact', priority: 1, short: hit.node.city ?? countryName(c.code) }, text: c.text } })
    chips.push({ start: c.start, chip: landingChip(gaz, countryName(c.code), hit.node, hit.count, named) })
  }
  const landed = out.map(({ start, m }) => {
    const ep = m.place.endpoint
    const hit = ep.level === 'city' ? gaz.landing(ep.city ?? null, ep.country ?? null, named) : null
    if (!hit) return { start, m }
    chips.push({ start, chip: landingChip(gaz, ep.city ?? '', hit.node, hit.count, named) })
    return { start, m: { ...m, place: { endpoint: popEnd(hit.node.id), label: codeLabel(hit.node.id, hit.node.name), confidence: m.place.confidence, priority: 1, short: ep.city ?? undefined } } }
  })
  reading.chips.push(...chips.sort((a, b) => a.start - b.start).map(c => c.chip))
  return landed.sort((a, b) => a.start - b.start).map(x => x.m)
}

// Pair places in reading order: 1st with 2nd, 3rd with 4th. The same corridor named twice, either
// way round, is one pair. A single place is a half-read pair (the Z end is missing).
function pairUp(places: Mention[]): [Mention, Mention | null][] {
  const pairs: [Mention, Mention | null][] = []
  const seen = new Set<string>()
  for (let i = 0; i + 1 < places.length; i += 2) {
    const key = [JSON.stringify(places[i].place.endpoint), JSON.stringify(places[i + 1].place.endpoint)].sort().join('#')
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push([places[i], places[i + 1]])
  }
  if (!pairs.length && places.length) pairs.push([places[0], null])
  return pairs
}

/**
 * Solution proposals read from one piece of typed text: places paired in reading order, then units, protection,
 * commercial terms, RFS quarter, price, and the routing constraints. `defaultQuarter` fills in an RFS the text does not give.
 */
export function proposeText(text: string, gaz: Gazetteer, defaultQuarter: string | null = null): ParsedSolution[] {
  const split = eachSplit(text, gaz)
  if (split) return split.systems.flatMap(sid => proposeOne(text, gaz, defaultQuarter, sid, split.gbps))
  return proposeOne(text, gaz, defaultQuarter)
}

const EACH_RE = /(\d+(?:\.\d+)?)\s*(tbps|tb|t|gbps|gb|g)\s+each\b/

/** "New 1.2T each on BiFrost, Echo and SEA-US" → 1200 and [BIFROST, ECHO, SEAUS]: a size said to be EACH, and the two or more cable systems it is
 *  on. Each system is a solution of its own, of that size; a total named elsewhere (a title that says 3.6T) is only the sum. */
function eachSplit(text: string, gaz: Gazetteer): { gbps: number; systems: string[] } | null {
  const t = fold(text)
  const m = EACH_RE.exec(t)
  if (!m) return null
  const tail = gaz.read(t.slice(m.index + m[0].length))
  const systems = [...new Set([...tail.softSystems, ...(tail.routing.must_include_systems ?? [])])]
  if (systems.length < 2) return null
  return { gbps: Number(m[1]) * (m[2].startsWith('t') ? 1000 : 1), systems }
}

/** The reading as it stands for ONE of several cable systems: only that system is named, so only its landing stations are used. */
function forSystem(reading: Reading, system: string): Reading {
  const include = reading.routing.must_include_systems ?? []
  return {
    ...reading, softSystems: [system], routing: { ...reading.routing, must_include_systems: include.includes(system) ? [system] : [] },
    chips: reading.chips.filter(c => c.what !== 'system' || (c.ids ?? [c.id]).includes(system)), places: [...reading.places],
    unresolved: [...reading.unresolved], countries: [...reading.countries],
  }
}

function proposeOne(text: string, gaz: Gazetteer, defaultQuarter: string | null, system?: string, eachGbps?: number): ParsedSolution[] {
  // Step 1: read the text and take any named cable to its landing station.
  let reading = gaz.read(text)
  if (system) reading = forSystem(reading, system)
  const places: Mention[] = []
  for (const m of landEnds(gaz, reading)) {
    if (places.length && JSON.stringify(places[places.length - 1].place.endpoint) === JSON.stringify(m.place.endpoint)) continue
    places.push(m)
  }
  // Step 2: size, terms, RFS quarter and price. Unlike the server's CRM text, typed text can state
  // its own RFS and price.
  const units = readUnits(text)
  if (eachGbps) Object.assign(units, { bandwidth_gbps: eachGbps, quantity: null, service_type: 'lit', conf: { ...units.conf, size: 'exact', service_type: 'exact' } })
  const terms = readTerms(text)
  const diversity = reading.routing.diversity
  if (diversity && diversity !== 'none') terms.protected = true       // asking for a diversity type implies a protect path
  const typedRfs = readQuarter(text)
  const price = readPrice(text)
  // Step 3: one proposal per pair of places.
  const pairs = pairUp(places)
  const routing: RouteConstraints = { ...reading.routing, service_date: typedRfs ? quarterEnd(typedRfs) : null }
  // An RFS read from the text is exact. Using the deal's close quarter instead is a guess. With
  // neither it is missing.
  let rfsConf: WizardConfidence = 'missing'
  if (typedRfs) rfsConf = 'exact'
  else if (defaultQuarter) rfsConf = 'guessed'
  return pairs.map(([a, z]) => {
    const name = `${a?.place.short ?? shortLabel(endOf(a).label)}–${z?.place.short ?? shortLabel(endOf(z).label)}${terms.protected ? ' Protected' : ''} ${sizeName(units)}`.trim()
    // One size in the text but several corridors, so it is no longer certain the size is for each.
    // It drops from exact to guessed.
    const sizeConf = pairs.length > 1 && units.conf.size === 'exact' ? 'guessed' : units.conf.size
    const confidence: Record<string, WizardConfidence> = {
      ...units.conf, size: sizeConf, protected: terms.protected ? 'exact' : 'guessed',
      commercial: terms.commercial === 'unknown' ? 'guessed' : 'exact', rfs_quarter: rfsConf,
    }
    const prop: ParsedSolution = {
      name, source_text: text.slice(0, 400), pairing: pairs.length === 1 ? 'typed text' : 'typed text, paired in reading order', source_line: text,
      a_end: endOf(a), z_end: endOf(z), service_type: units.service_type, bandwidth_gbps: units.bandwidth_gbps, spectrum_fraction: units.spectrum_fraction,
      quantity: units.quantity ?? 1, protected: terms.protected, commercial: terms.commercial, term: terms.term, rfs_quarter: typedRfs ?? defaultQuarter,
      systems_hint: reading.softSystems, target_price: price, level: 'auto_low', confidence, options: [], routing,
      routing_read: [...reading.chips, ...infoChips(routing)], unresolved: reading.unresolved,
    }
    // The level is worked out last, because it depends on the confidences just filled in.
    prop.level = classify(prop)
    return prop
  })
}

/** Each non-empty line (or ; part) is read on its own. `unread` lists the ones that gave no place. */
export function parseSolutionLines(text: string, gaz: Gazetteer, defaultQuarter: string | null = null): { proposals: ParsedSolution[]; unread: string[] } {
  const proposals: ParsedSolution[] = []
  const unread: string[] = []
  for (const raw of text.split(/[\n;]+/)) {
    const line = raw.trim()
    if (!line) continue
    const found = proposeText(line, gaz, defaultQuarter).map(p => ({ ...p, source_line: line }))
    proposals.push(...found)
    if (!found.length) unread.push(line)
  }
  return { proposals: proposals.slice(0, 10), unread }
}
