/**
 * OutageInputStage — the first screen of the Outage Parser: pick Outages / Planned Events, paste a table or drop
 * CSV / XLSX files, and read it. (OutageParserModal owns the state and the read itself.)
 */
import { useRef } from 'react'
import { useTheme } from '../theme'
import type { OutageEventType } from '../types'

const ACCEPT = '.csv,.tsv,.txt,.xlsx,.xlsm,text/csv,text/plain'

export function OutageInputStage({ mode, onMode, text, onText, files, onFiles, reading, onRead }: {
  mode: OutageEventType
  onMode: (m: OutageEventType) => void
  text: string
  onText: (v: string) => void
  files: File[]
  onFiles: (update: (fs: File[]) => File[]) => void
  reading: boolean
  onRead: () => void
}) {
  const t = useTheme()
  const fileRef = useRef<HTMLInputElement>(null)
  const inp: React.CSSProperties = {
    width: '100%', padding: '5px 7px', fontSize: 12, borderRadius: 4,
    border: `1px solid ${t.border}`, background: t.bgInput, color: t.text, fontFamily: 'inherit',
  }
  const ghost: React.CSSProperties = { fontSize: 11, color: t.textMuted, background: 'transparent', border: `1px solid ${t.border}`, borderRadius: 4, padding: '3px 10px', cursor: 'pointer' }
  function removeFile(i: number) {
    onFiles(fs => fs.filter((_, idx) => idx !== i))
  }
  function addFiles(list: FileList | null) {
    if (list && list.length) onFiles(fs => [...fs, ...Array.from(list)])
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 0, alignSelf: 'flex-start', border: `1px solid ${t.border}`, borderRadius: 7, overflow: 'hidden' }}>
        {([
          { id: 'outage' as const, label: 'Outages', color: t.red },
          { id: 'planned_event' as const, label: 'Planned Events', color: t.orange },
        ]).map(m => (
          <button
            key={m.id}
            onClick={() => onMode(m.id)}
            style={{
              padding: '7px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer', border: 'none',
              borderRight: m.id === 'outage' ? `1px solid ${t.border}` : 'none',
              background: mode === m.id ? m.color + '22' : 'transparent', color: mode === m.id ? m.color : t.textFaint,
            }}
          >
            {m.label}
          </button>
        ))}
      </div>
      <div style={{ fontSize: 12, color: t.textMuted }}>
        Paste a table (copied from a spreadsheet, an email or a report) {mode === 'planned_event' ? 'of upcoming planned works' : 'of current faults'}.
        Columns can be in any order and named anything — you can check and correct the mapping before anything is saved.
      </div>
      <textarea
        value={text}
        onChange={e => onText(e.target.value)}
        placeholder="Cable   Segment   Fault Ref   Date Raised   ETR   Status ..."
        aria-label="Pasted table"
        style={{ ...inp, minHeight: 150, fontFamily: 'ui-monospace, monospace', resize: 'vertical' }}
      />
      <div
        role="button"
        tabIndex={0}
        onClick={() => fileRef.current?.click()}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click() } }}
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); addFiles(e.dataTransfer.files) }}
        style={{ border: `1.5px dashed ${t.border}`, borderRadius: 8, padding: '14px', textAlign: 'center', cursor: 'pointer', background: t.bgDeep }}
      >
        <div style={{ fontSize: 12, fontWeight: 600, color: t.textMuted }}>…or drop / choose a CSV or XLSX file</div>
        <div style={{ fontSize: 11, color: t.textFaint, marginTop: 3 }}>
          Every sheet of a workbook is read. Screenshots can&apos;t be read without AI — copy the cells from the spreadsheet instead.
        </div>
        <input ref={fileRef} type="file" multiple accept={ACCEPT} aria-label="Choose files"
          onChange={e => { addFiles(e.target.files); if (fileRef.current) fileRef.current.value = '' }} style={{ display: 'none' }} />
      </div>
      {files.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: `1px solid ${t.border}`, borderRadius: 5, padding: '3px 8px', fontSize: 11, color: t.textMuted, background: t.bgCard }}>
              📄 {f.name}
              <button onClick={() => removeFile(i)} aria-label={`Remove ${f.name}`} style={{ background: 'transparent', border: 'none', color: t.textFaint, cursor: 'pointer', fontSize: 14, lineHeight: 1 }}>×</button>
            </span>
          ))}
          <button onClick={() => onFiles(() => [])} style={ghost}>Clear all</button>
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          onClick={() => onRead()}
          disabled={reading}
          style={{ padding: '9px 20px', borderRadius: 6, fontSize: 13, fontWeight: 700, cursor: reading ? 'default' : 'pointer', border: 'none', background: t.blue, color: '#04121f', opacity: reading ? 0.6 : 1 }}
        >
          {reading ? 'Reading…' : 'Read table'}
        </button>
      </div>
    </div>
  )
}
