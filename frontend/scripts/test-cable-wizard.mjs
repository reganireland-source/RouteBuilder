// Runs the Cable Wizard's pure helpers (src/utils/cableWizard.ts) through a few checks. Usage: npm run test:wizard
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '..')
const out = join(mkdtempSync(join(tmpdir(), 'cable-wizard-')), 'wizard.mjs')
await build({ entryPoints: [join(root, 'src/utils/cableWizard.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' })
const w = await import(pathToFileURL(out).href)

let failed = 0
const test = (name, fn) => { try { fn(); console.log('ok   ', name) } catch (e) { failed += 1; console.log('FAIL ', name, '\n', e.message) } }
const near = (a, b, eps = 0.06) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`)

const node = (id, lat, lng, type = 'landing_station') => ({ id, name: id, lat, lng, type, country: 'AU' })
const net = w.netIndex([], [], [])
const SYD = w.nodeFromExisting(node('SYD1', -33.8688, 151.2093))
const AKL = w.nodeFromExisting(node('AKL1', -36.8485, 174.7633))
const GUM = w.nodeFromExisting(node('GUM1', 13.4443, 144.7937))

test('estimate: wet is x1.2, terrestrial x1.3, latency 0.005/km', () => {
  const wet = w.estimateSegment(SYD, AKL, 'wet'), land = w.estimateSegment(SYD, AKL, 'terrestrial')
  near(wet.length_km, 2155 * 1.2, 40)
  near(land.length_km / wet.length_km, 1.3 / 1.2, 0.01)
  near(wet.latency, wet.length_km * 0.005, 0.001)
  assert.equal(wet.reliability, 0.9999); assert.equal(land.reliability, 0.999); assert.equal(wet.cost_weight, 1)
})

test('default ownership follows the cable type', () => {
  assert.equal(w.defaultOwnership('leasable'), 'leasable')
  assert.equal(w.defaultOwnership('prospective'), 'target')
  assert.equal(w.defaultOwnership('nda'), 'target')
  assert.equal(w.defaultOwnership('contracted', 'consortium'), 'consortium')
  assert.equal(w.defaultOwnership('contracted', 'target'), 'iru')
})

test('chain: landings added in order are joined, ids are <SYSTEM>-<A>-<B>, existing ones are skipped', () => {
  let doc = w.patchSystem(w.blankDoc('new'), { id: 'TGX', name: 'Trans Tasman X' })
  for (const n of [SYD, AKL, GUM]) doc = w.addLanding(doc, n, net)
  assert.deepEqual(doc.segments.map(s => s.id), ['TGX-SYD1-AKL1', 'TGX-AKL1-GUM1'])
  assert.equal(w.missingPairs(doc).length, 0)
  assert.equal(w.linkPairs(doc, [0, 1], net).segments.length, 2)
  const clash = w.netIndex([], [{ id: 'TGX-SYD1-AKL1', system_id: 'OTHER' }], [])
  assert.equal(w.segmentId('TGX', 'SYD1', 'AKL1', new Set(clash.segments.keys())), 'TGX-SYD1-AKL1-2')
})

test('reorder and remove keep the chain joined', () => {
  let doc = w.patchSystem(w.blankDoc('new'), { id: 'TGX', name: 'T' })
  for (const n of [SYD, AKL, GUM]) doc = w.addLanding(doc, n, net)
  doc = w.moveLanding(doc, 2, -1, net)                       // SYD, GUM, AKL
  assert.deepEqual(doc.nodes.map(n => n.id), ['SYD1', 'GUM1', 'AKL1'])
  assert.equal(w.missingPairs(doc).length, 0)
  doc = w.removeLanding(doc, 'GUM1', net)
  assert.deepEqual(doc.nodes.map(n => n.id), ['SYD1', 'AKL1'])
  assert.ok(doc.segments.every(s => s.start !== 'GUM1' && s.end !== 'GUM1'))
  assert.equal(w.missingPairs(doc).length, 0)
})

test('numbers: editing confirms, re-shaping an estimated segment re-estimates, length drags latency', () => {
  let doc = w.patchSystem(w.blankDoc('new'), { id: 'TGX', name: 'T' })
  for (const n of [SYD, AKL]) doc = w.addLanding(doc, n, net)
  const id = doc.segments[0].id
  assert.equal(doc.segments[0].estimated, true)
  doc = w.patchSegment(doc, id, { type: 'terrestrial' })
  assert.equal(doc.segments[0].estimated, true); assert.equal(doc.segments[0].reliability, 0.999)
  doc = w.patchSegment(doc, id, { length_km: 3000 })
  assert.equal(doc.segments[0].estimated, false); assert.equal(doc.segments[0].latency, 15)
  doc = w.patchSegment(doc, id, { type: 'wet' })
  assert.equal(doc.segments[0].length_km, 3000)             // confirmed numbers are not re-estimated
})

test('cable changes carry through: type, NDA, id rename, lifecycle', () => {
  let doc = w.patchSystem(w.blankDoc('new'), { id: 'OLD', name: 'Old' })
  for (const n of [SYD, AKL]) doc = w.addLanding(doc, n, net)
  doc = w.patchSystem(doc, { id: 'NEW' })
  assert.equal(doc.segments[0].id, 'NEW-SYD1-AKL1')
  doc = w.patchSystem(doc, { rfs_status: 'planned', rfs_quarter: '2028-Q2' })
  assert.equal(doc.segments[0].rfs_quarter, '2028-Q2')
  doc = w.patchSystem(doc, { cable_type: 'contracted' })
  assert.equal(doc.system.default_ownership, 'iru')
  doc = w.patchSystem(doc, { cable_type: 'nda' })
  assert.equal(doc.system.code_name, ''); assert.equal(doc.system.default_ownership, 'target')
  doc = w.patchSystem(doc, { cable_type: 'leasable' })
  assert.equal(doc.system.code_name, null)
})

test('node ids: suggestion in the dataset style, never taken', () => {
  assert.equal(w.suggestNodeId({ name: 'Sydney', city: 'Sydney', type: 'landing_station' }, 'TGX', new Set()), 'SYD1')
  assert.equal(w.suggestNodeId({ name: 'Sydney', city: 'Sydney', type: 'landing_station' }, 'TGX', new Set(['SYD1'])), 'SYD2')
  assert.equal(w.suggestNodeId({ name: 'Sydney', city: null, type: 'primary_pop' }, 'TGX', new Set()), 'SYD2')
  assert.equal(w.suggestNodeId({ name: 'Jct', city: null, type: 'branching_unit' }, 'TGX', new Set()), 'TGXBU1')
})

test('precheck: blocking rules', () => {
  const ctx = { net: w.netIndex([], [], [{ id: 'EXIST' }]), canNda: false }
  let doc = w.blankDoc('new')
  const steps = i => [...new Set(i.map(x => x.step))]
  assert.deepEqual(steps(w.precheck(doc, ctx)), ['cable', 'landings', 'segments'])
  doc = w.patchSystem(doc, { id: 'exist', name: 'X', rfs_status: 'planned', rfs_quarter: '2028-Q1' })
  assert.ok(w.precheck(doc, ctx).some(i => /already exists/.test(i.message)))
  doc = w.patchSystem(doc, { id: 'FRESH' })
  assert.equal(w.stepProblem(doc, 'cable', ctx), null)
  doc = w.patchSystem(doc, { rfs_quarter: '2028' })
  assert.match(w.stepProblem(doc, 'cable', ctx), /RFS quarter/)
  doc = w.patchSystem(doc, { cable_type: 'nda' })
  const msgs = w.precheck(doc, ctx).filter(i => i.step === 'cable').map(i => i.message).join('|')
  assert.match(msgs, /code name/); assert.match(msgs, /InfraDev NDA/)
})

test('precheck: disconnected chain and clashing ids', () => {
  const ctx = { net: w.netIndex([], [{ id: 'TGX-SYD1-AKL1', system_id: 'OTHER' }], []), canNda: true }
  let doc = w.patchSystem(w.blankDoc('new'), { id: 'TGX', name: 'T', rfs_status: 'in_service' })
  for (const n of [SYD, AKL, GUM]) doc = w.addLanding(doc, n, ctx.net)
  assert.equal(w.componentCount(doc), 1)
  assert.ok(w.precheck(doc, ctx).every(i => i.step !== 'segments'), 'the clashing id is suffixed, so no clash')
  doc = w.removeSegment(doc, doc.segments[1].id)
  assert.equal(w.componentCount(doc), 2)
  assert.ok(w.precheck(doc, ctx).some(i => /not all joined/.test(i.message)))
  assert.deepEqual(w.missingPairs(doc), [1])
})

test('search and duplicates', () => {
  const nodes = [node('SYD1', -33.87, 151.21), node('SYD2', -33.88, 151.2, 'primary_pop'), node('AKL1', -36.85, 174.76)]
  assert.deepEqual(w.searchNodes(nodes, 'syd', new Set()).map(n => n.id), ['SYD1', 'SYD2'])
  assert.deepEqual(w.searchNodes(nodes, 'syd', new Set(['SYD1'])).map(n => n.id), ['SYD2'])
  assert.equal(w.searchNodes(nodes, '', new Set()).length, 0)
  const dups = w.likelyDuplicates({ name: 'Sydney landing', city: null, country: 'AU', lat: -33.871, lng: 151.211 }, nodes)
  assert.equal(dups[0].node.id, 'SYD1')
  assert.equal(w.likelyDuplicates({ name: 'Perth', city: null, country: 'AU', lat: -31.9, lng: 115.8 }, nodes).length, 0)
})

test('coordinates and waypoints', () => {
  assert.deepEqual(w.splitCoords('1.3294, 103.6927'), ['1.3294', '103.6927'])
  assert.equal(w.splitCoords('1.3294'), null)
  assert.deepEqual(w.parseWaypoints('1, 2\n3 4\n').points, [[1, 2], [3, 4]])
  assert.match(w.parseWaypoints('1, 2\nx').error, /Line 2/)
  assert.equal(w.parseWaypoints('').points, null)
})

test('drafts: a partial document opens with every field present', () => {
  const s = w.sessionFromDraft({ id: 'd1', step: 'bogus', doc: { system: { id: 'A', name: 'A' } } })
  assert.equal(s.step, 'cable'); assert.deepEqual(s.doc.nodes, []); assert.equal(s.doc.system.consortium_owners.length, 0); assert.equal(s.draftId, 'd1')
})

if (failed) { console.log(`\n${failed} failed`); process.exit(1) }
console.log('\nall passed')
