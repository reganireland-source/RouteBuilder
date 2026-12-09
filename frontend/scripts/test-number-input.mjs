// The validation rules of the shared NumberInput (src/components/NumberInput.tsx). Usage: npm run test:numbers
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '..')
const out = join(mkdtempSync(join(tmpdir(), 'number-input-')), 'n.mjs')
await build({ entryPoints: [join(root, 'src/components/NumberInput.tsx')], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'error',
  jsx: 'automatic' })
const { numberProblem } = await import(pathToFileURL(out).href)

const cases = [
  // text, options, expected problem (null = valid)
  ['25', { min: 1, integer: true }, null],
  ['', { min: 1, integer: true }, 'Enter a number'],
  ['', { min: 1, integer: true, allowEmpty: true }, null],
  ['-', { }, 'Enter a number'],
  ['2.', { }, null],
  ['.5', { }, null],
  ['1e3', { }, 'Enter a number'],
  ['abc', { }, 'Enter a number'],
  ['0', { min: 1, integer: true }, 'At least 1'],
  ['101', { max: 100, integer: true }, 'At most 100'],
  ['2.5', { integer: true }, 'Whole numbers only'],
  ['2.55', { decimals: 1 }, 'At most 1 decimal place'],
  ['2.5', { decimals: 1 }, null],
  ['1,250.50', { decimals: 2, min: 0 }, null],
  ['-3', { min: 0 }, 'At least 0'],
]
let bad = 0
for (const [text, opts, want] of cases) {
  const got = numberProblem(text, opts)
  if (got !== want) { bad++; console.log('FAIL', JSON.stringify(text), JSON.stringify(opts), 'wanted', want, 'got', got) }
}
if (bad) { console.log(`${bad} of ${cases.length} failed`); process.exit(1) }
console.log(`${cases.length} number-input cases pass`)
