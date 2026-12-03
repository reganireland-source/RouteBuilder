// Runs the browser's text reader (src/utils/solutionText.ts) over the cases shared with the server's engine
// (backend/tests/fixtures/solution_text_cases.json) and fails on any difference. Usage: npm run test:parser
import { build } from 'esbuild'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const backend = resolve(root, '..', 'backend')
const out = join(mkdtempSync(join(tmpdir(), 'solution-text-')), 'engine.mjs')
await build({ entryPoints: [join(root, 'src/utils/solutionText.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' })
const { Gazetteer, parseSolutionLines } = await import(pathToFileURL(out).href)
const tsaOut = out.replace('engine.mjs', 'tsa.mjs')
await build({ entryPoints: [join(root, 'src/utils/tsaBuddy.ts')], bundle: true, platform: 'node', format: 'esm', outfile: tsaOut, logLevel: 'error' })
const { understand, toRouteRequest } = await import(pathToFileURL(tsaOut).href)

const data = name => JSON.parse(readFileSync(join(backend, 'data', name), 'utf8'))
const gaz = new Gazetteer({ nodes: data('nodes.json'), systems: data('systems.json'), segments: data('segments.json') })
const cases = JSON.parse(readFileSync(join(backend, 'tests/fixtures/solution_text_cases.json'), 'utf8'))

const summarise = p => ({
  a: p.a_end.label, a_conf: p.a_end.confidence, z: p.z_end.label, z_conf: p.z_end.confidence, service_type: p.service_type,
  bandwidth_gbps: p.bandwidth_gbps, spectrum_fraction: p.spectrum_fraction == null ? null : Math.round(p.spectrum_fraction * 1e4) / 1e4,
  quantity: p.quantity, protected: p.protected, commercial: p.commercial, rfs_quarter: p.rfs_quarter, target_price: p.target_price,
  systems_hint: p.systems_hint,
  routing: Object.fromEntries(Object.entries(p.routing).filter(([, v]) => !(Array.isArray(v) ? v.length === 0 : v === null || v === false))),
  unresolved: p.unresolved, level: p.level, name: p.name,
})

let failed = 0
for (const c of cases) {
  const r = parseSolutionLines(c.text, gaz, c.default_quarter ?? null)
  const got = { proposals: r.proposals.map(summarise), unread: r.unread }
  const want = JSON.stringify(c.expect)
  const have = JSON.stringify(got)
  if (want !== have) {
    failed++
    console.error(`✗ ${JSON.stringify(c.text)}\n   want ${want}\n   have ${have}`)
  }
}
console.log(`${cases.length - failed}/${cases.length} cases read the same in the browser as on the server`)

// ── TSABuddy: what only a route search has (sort, optimise, outages) and how a reading becomes a request ──
const nodes = data('nodes.json')
const nodesById = Object.fromEntries(nodes.map(n => [n.id, n]))
const tsa = text => understand(text, gaz, nodesById)
const expect = (name, ok) => { if (!ok) { failed++; console.error(`✗ TSABuddy: ${name}`) } }
let u = tsa('Singapore to Tokyo sort by margin')
expect('both ends become landing stations', u?.complete && nodesById[u.req.start_node_id]?.city === 'Singapore' && nodesById[u.req.start_node_id]?.type === 'landing_station'
  && nodesById[u.req.end_node_id]?.country === 'JP' && nodesById[u.req.end_node_id]?.type === 'landing_station')
expect('a city with several landing stations says which it used', u?.ambiguities.some(a => a.includes('landing stations — using')) && u?.certainty === 'medium')
expect('sort by margin', u?.sort === 'margin')
u = tsa('Singapore to Tokyo optimise for margin')
expect('optimise for margin', u?.req.optimise_for === 'margin' && u?.sort === null)
u = tsa('Singapore to Tokyo avoid outages')
expect('avoid outages optimises for outages', u?.req.optimise_for === 'outages')
u = tsa('Singapore to Tokyo push outages down')
expect('push outages down sorts by outages', u?.sort === 'outages' && !u?.req.optimise_for)
u = tsa('Singapore to Tokyo most reliable')
expect('most reliable sorts by availability', u?.sort === 'availability')
u = tsa('Singapore to Tokyo via Guam avoiding Hong Kong and Russia, wet diverse, max 2 wet hops, lowest latency')
expect('constraints reach the request', u?.req.must_include_nodes?.includes('GUM1') && u?.req.must_avoid_nodes?.includes('HKCC') && u?.req.must_avoid_countries?.includes('RU')
  && u?.req.diversity === 'wet' && u?.req.max_wet_hops === 2 && u?.req.optimise_for === 'latency')
u = tsa('Singapore to Tokyo protected')
expect('protected means full diversity', u?.req.diversity === 'full')
u = tsa('Singapore to')
expect('a half-typed request fills what it can', u && !u.complete && !!u.req.start_node_id && !u.req.end_node_id && toRouteRequest(u) === null)
expect('nothing readable gives nothing', tsa('hello there') === null)
u = tsa('Singapore to Tokyo')
const req = u && toRouteRequest(u)
expect('a complete reading is a full route request', req && req.diversity === 'none' && Array.isArray(req.must_avoid_systems))
u = tsa('Singapore to Tokyo using APG avoid SMW3')
expect('systems', u?.req.must_include_systems?.includes('APG') && u?.req.must_avoid_systems?.includes('SMW3'))
u = tsa('Singapore to USA using BiFrost')
expect('a country with a named system ends at its landing station there', u?.complete && u.req.start_node_id === 'TUAS' && u.req.end_node_id === 'LAX1' && u.req.must_include_systems?.includes('BIFROST'))
expect('the landing is explained', u?.explanation.includes('LAX1') && u.extras !== undefined)
u = tsa('Singapore to Tokyo')
expect('a city with no landing station of its own ends at the nearest CLS, not a city PoP', u?.complete && nodesById[u.req.end_node_id]?.type === 'landing_station')
console.log(failed ? `${failed} failure(s)` : 'TSABuddy checks pass')
process.exit(failed ? 1 : 0)
