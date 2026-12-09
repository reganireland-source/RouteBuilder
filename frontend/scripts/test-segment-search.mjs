// Ranking and hidden-text search of the Segment use picker (src/utils/segmentSearch.ts). Usage: npm run test:segsearch
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const out = join(mkdtempSync(join(tmpdir(), 'seg-search-')), 's.mjs')
await build({ entryPoints: [join(root, 'src/utils/segmentSearch.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error' })
const { buildSegmentOptions, searchSegments } = await import(pathToFileURL(out).href)

const node = (id, name, city, country, market) => ({ id, name, city, country, market, lat: 0, lng: 0, type: 'cls' })
const nodes = [node('SIN1', 'Equinix SG1', 'Singapore', 'SG'), node('PER1', 'Perth CLS', 'Perth', 'AU'), node('TOK1', 'Chikura', 'Chiba', 'JP', 'Greater Tokyo'), node('MNL1', 'Nasugbu', 'Nasugbu', 'PH')]
const systems = [{ id: 'IWPS', name: 'Indigo West' }, { id: 'APCN', name: 'APCN-2' }]
const seg = (id, name, system_id, a, b, type = 'wet') => ({ id, name, system_id, start_node_id: a, end_node_id: b, type })
const segments = [seg('S1', 'Indigo West Perth–Singapore', 'IWPS', 'PER1', 'SIN1'), seg('S2', 'APCN-2 Segment 3', 'APCN', 'SIN1', 'TOK1'), seg('S3', 'Terrestrial Tuas CLS–Equinix SG1', 'TERRESTRIAL', 'SIN1', 'SIN1', 'terrestrial'), seg('S4', 'APCN-2 Segment 5', 'APCN', 'TOK1', 'MNL1')]
const rows = [{ key: 'S1', label: 'Indigo West Perth–Singapore', demand: 40 }, { key: 'S2', label: 'APCN-2 Segment 3', demand: 90 }, { key: 'S3', label: 'Terrestrial Tuas CLS–Equinix SG1', demand: 10 }, { key: 'X9', label: 'Redacted seg', demand: 5 }]
const options = buildSegmentOptions(segments, nodes, systems, rows, { SG: 'Singapore', AU: 'Australia', JP: 'Japan', PH: 'Philippines' })
const ids = q => searchSegments(options, q).map(o => o.id).join(',')

const cases = [
  ['', 'S2,S1,S3,X9'],            // nothing typed: busiest segments with demand
  ['S1', 'S1'],                   // exact id first
  ['indigo', 'S1'],               // name word
  ['apcn', 'S2,S4'],              // system; busiest first on a tie
  ['perth', 'S1'],                // end node city (not in every name)
  ['nasugbu', 'S4'],              // end node name
  ['PER1', 'S1'],                 // node id, hidden
  ['greater tokyo', 'S2,S4'],     // market of an end node
  ['philippines', 'S4'],          // country NAME of an end node
  ['australia singapore', 'S1'],  // words from two different ends
  ['redacted', 'X9'],             // segment known only from the demand rows
  ['zzz', ''],
]
let bad = 0
for (const [q, want] of cases) {
  const got = ids(q)
  if (got !== want) { bad++; console.error(`FAIL "${q}": got [${got}] want [${want}]`) }
}
if (bad) process.exit(1)
console.log(`${cases.length} segment-search cases pass`)
