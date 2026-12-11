/**
 * ImportTable — what an upload did with the file, shown as a table (used by the price and the capacity uploads on the Market tab).
 *
 * It lists the steps the server took (read the workbook, matched the countries, combined the lines ...), the counts (read, used, skipped
 * and why), and a table of the first lines of the file with the verdict on each, so you can see the rows being read and parsed and spot a
 * wrong column or an unknown country straight away. The server builds the report while it parses (`import_report`); this only draws it.
 */
// Where it sits: PricePanel and MarketPanel's Upload card draw one under their status line. It opens by itself right after an upload and
// stays folded away otherwise. The rows fade in one after another so you can watch the file go through.
import { useTheme } from '../../theme'
import type { ImportReport } from '../../types'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

// How long each row waits before it appears, and the longest any row waits, so a long table is not slow.
const STAGGER_MS = 28
const MAX_DELAY_MS = 1400

// A number with thousands separators, anything else as it is. An empty cell is empty.
function cell(v: string | number | null): string {
  if (v == null) return ''
  return typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 2 }) : v
}

export function ImportTable({ t, report, open }: { t: T; report: ImportReport | null | undefined; open: boolean }) {
  if (!report) return null
  const skipped = Object.entries(report.skipped)
  const skippedTotal = skipped.reduce((s, [, n]) => s + n, 0)
  // The verdict is the last column. Anything that is not a plain "used" or "read" is shown in orange.
  const verdictColor = (isVerdict: boolean, v: string | number | null) => {
    if (!isVerdict) return t.text
    return v === 'used' || v === 'read' ? t.green : t.orange
  }
  return (
    <details open={open} style={{ flexBasis: '100%', fontSize: 12, color: t.textMuted }}>
      <summary style={{ cursor: 'pointer', fontWeight: 700, color: t.text }}>
        Import details · {report.read.toLocaleString()} lines read · {report.used.toLocaleString()} used
        {skippedTotal > 0 && <span style={{ color: t.orange }}> · {skippedTotal.toLocaleString()} skipped ({skipped.map(([k, n]) => `${n.toLocaleString()} ${k}`).join(', ')})</span>}
        {report.read > report.rows.length && <> <Hint text={`The table shows the first lines of the file, plus a few skipped ones from further down. ${report.read.toLocaleString()} lines were read in all.`} /></>}
      </summary>
      <ol style={{ margin: '6px 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {report.stages.map((s, i) => <li key={s} style={{ animation: 'rb-fade-in 0.3s both', animationDelay: `${i * 120}ms` }}><span style={{ color: t.green }}>✓</span> {s}</li>)}
      </ol>
      <div style={{ maxHeight: 280, overflow: 'auto', border: `1px solid ${t.border}`, borderRadius: 6 }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>{report.columns.map(c => <th key={c} style={{ position: 'sticky', top: 0, background: t.bgCard, textAlign: 'left', padding: '4px 8px', borderBottom: `1px solid ${t.border}`, color: t.textFaint, whiteSpace: 'nowrap' }}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {report.rows.map((row, i) => (
              <tr key={i} style={{ animation: 'rb-fade-in 0.25s both', animationDelay: `${Math.min(MAX_DELAY_MS, i * STAGGER_MS)}ms` }}>
                {row.map((v, j) => (
                  <td key={j} style={{ padding: '3px 8px', borderBottom: `1px solid ${t.border}`, whiteSpace: 'nowrap', color: verdictColor(j === row.length - 1, v) }}>{cell(v)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
