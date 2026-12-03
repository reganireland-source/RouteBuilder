/**
 * OutageMappingPanel — shows how the Outage Parser read each table and lets the person correct it.
 *
 * Tables never agree on column names or order, so the reader maps each column to a field (fault ID, cable,
 * segment, dates, description, service impact…) — first by its header, then by what is in the column. This panel
 * lays the table's columns out with the field each one was taken to be and HOW that was decided (from its header,
 * from its content, or by the person), and a dropdown on every column to change it. Any change is sent back to
 * the reader, which re-reads the same input with the choice applied (OutageParserModal owns that round trip).
 */
import { useTheme } from '../theme'
import type { OutageColumn, OutageMapping, OutageSource } from '../types'

const FORMAT_LABEL: Record<string, string> = {
  tab: 'tab-separated', comma: 'comma-separated', semicolon: 'semicolon-separated', pipe: 'table with | bars',
  spaces: 'aligned columns', lines: 'one fault per line', xlsx: 'spreadsheet',
}

const HOW_LABEL: Record<string, string> = {
  header: 'from header', content: 'from content', you: 'your choice', note: 'kept as a note',
}

function headerChoices(source: OutageSource, chosen: boolean): { value: number; label: string }[] {
  let found = 'none found'
  if (source.header_row >= 0) found = `row ${source.header_row + 1}`
  const out = [{ value: -2, label: chosen ? 'Detect automatically' : `Automatic (${found})` }, { value: -1, label: 'No header row' }]
  const upTo = Math.min(source.preview.length, 6)
  for (let i = 0; i < upTo; i++) out.push({ value: i, label: `Row ${i + 1}: ${(source.preview[i].find(c => c) ?? '').slice(0, 28)}` })
  return out
}

export function OutageMappingPanel({ sources, fields, mappings, busy, onChange }: {
  sources: OutageSource[]
  fields: Record<string, string>
  mappings: Record<string, OutageMapping>
  busy: boolean
  onChange: (next: Record<string, OutageMapping>) => void
}) {
  const t = useTheme()
  const select: React.CSSProperties = {
    width: '100%', padding: '4px 5px', fontSize: 11, borderRadius: 4, border: `1px solid ${t.border}`,
    background: t.bgInput, color: t.text, fontFamily: 'inherit',
  }
  const howColor = (how: string) => {
    if (how === 'you') return t.blue
    if (how === 'content') return t.orange
    return t.textFaint
  }

  function patch(src: number, change: Partial<OutageMapping>) {
    const key = String(src)
    onChange({ ...mappings, [key]: { ...mappings[key], ...change } })
  }
  function setColumn(src: number, col: OutageColumn, field: string) {
    const key = String(src)
    onChange({ ...mappings, [key]: { ...mappings[key], columns: { ...mappings[key]?.columns, [String(col.index)]: field } } })
  }
  function setHeader(src: number, value: number) {
    const key = String(src)
    if (value === -2) {
      const rest: OutageMapping = { ...mappings[key] }
      delete rest.header_row
      onChange({ ...mappings, [key]: rest })
    } else {
      patch(src, { header_row: value })
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, opacity: busy ? 0.6 : 1 }}>
      {sources.map((source, si) => (
        <div key={si} style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgDeep, padding: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
            <strong style={{ fontSize: 12, color: t.text }}>{source.name}</strong>
            <span style={{ fontSize: 11, color: t.textFaint }}>{FORMAT_LABEL[source.format] ?? source.format} · {source.rows} row{source.rows === 1 ? '' : 's'} read</span>
            <span style={{ flex: 1 }} />
            {source.columns.length > 0 && (
              <>
                <label style={{ fontSize: 11, color: t.textMuted, display: 'flex', alignItems: 'center', gap: 5 }}>
                  Header
                  <select
                    value={mappings[String(si)]?.header_row ?? -2}
                    onChange={e => setHeader(si, Number(e.target.value))}
                    disabled={busy}
                    style={{ ...select, width: 190 }}
                  >
                    {headerChoices(source, mappings[String(si)]?.header_row !== undefined).map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                  </select>
                </label>
                <label style={{ fontSize: 11, color: t.textMuted, display: 'flex', alignItems: 'center', gap: 5 }}>
                  12/10/2025 means
                  <select
                    value={source.day_first ? 'day' : 'month'}
                    onChange={e => patch(si, { day_first: e.target.value === 'day' })}
                    disabled={busy}
                    style={{ ...select, width: 140, borderColor: source.day_first_certain ? t.border : t.orange }}
                  >
                    <option value="day">12 October (day first)</option>
                    <option value="month">10 December (month first)</option>
                  </select>
                </label>
              </>
            )}
          </div>
          {source.columns.length === 0 && (
            <div style={{ fontSize: 11, color: t.textFaint }}>
              There are no columns to map — each line is read for its reference, dates and the cable it names.
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4 }}>
            {source.columns.map(col => (
              <div key={col.index} style={{ minWidth: 150, maxWidth: 190, flex: '0 0 auto', border: `1px solid ${t.border}`, borderRadius: 6, background: t.bgPanel, padding: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: t.text, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={col.header}>
                  {col.header || `Column ${col.index + 1}`}
                </div>
                <div style={{ fontSize: 10, color: t.textFaint, height: 26, overflow: 'hidden', lineHeight: 1.3, margin: '2px 0 5px' }} title={col.sample.join(' | ')}>
                  {col.sample.slice(0, 2).join(' · ') || '(empty)'}
                </div>
                <select
                  value={col.field ?? ''}
                  onChange={e => setColumn(si, col, e.target.value)}
                  disabled={busy}
                  style={{ ...select, borderColor: col.field ? t.border : t.textFaint, color: col.field ? t.text : t.textFaint }}
                >
                  <option value="">— ignore —</option>
                  {Object.entries(fields).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
                {col.field && col.how && (
                  <div style={{ fontSize: 9, marginTop: 3, color: howColor(col.how), textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700 }}>
                    {HOW_LABEL[col.how] ?? col.how}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
