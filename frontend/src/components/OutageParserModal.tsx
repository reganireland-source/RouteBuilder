/**
 * OutageParserModal — the Outage Parser flow, opened from the Outages tab in RefDataModal (admin-only).
 *
 * WHAT IT DOES
 * A network engineer pastes (or uploads as CSV / XLSX) their current outage table or their planned-works table.
 * The backend (POST /api/outages/parse) reads it BY RULE — no AI: it finds the header row, maps each column to a
 * field (by its header, else by what is in it), reads the dates, reference numbers and service impact, and
 * matches each cable / segment description to a real segment_id with a confidence. Tables never agree on column
 * names or order, so the modal shows HOW the table was read (OutageMappingPanel) and lets the person change any
 * column's field, the header row or the date order — the same input is then read again with that choice applied.
 *
 * The proposals appear in a fully editable review table with a traffic light per row:
 *   green  — a single clear segment match
 *   amber  — a best guess / several plausible candidates
 *   red    — no valid segment yet (excluded from saving until fixed or removed)
 * "Accept All & Replace" then performs the destructive, TYPE-SCOPED PUT /api/outages?event_type=... that wipes
 * only the CURRENT MODE's existing records and inserts the reviewed rows.
 *
 * SERVICE IMPACT (outage mode only)
 * Every matched outage row carries a service_impact — Impacting / Partial Impacting / Non-Impacting (see
 * utils/outageImpact.ts). The reader sets it only from explicit wording in the table ("SERVICE IMPACTING",
 * "no customer impact", a Yes/No impact column…) and leaves it null otherwise rather than guess. A matched row
 * with none set is a HARD BLOCK on "Accept All & Replace" (needsImpact / unresolvedImpactCount): a person must
 * decide. A bulk "set all unset rows to…" shortcut covers the common case of a table that never says.
 *
 * MODE (Outages vs Planned Events)
 * A segmented toggle picks `mode` ('outage' | 'planned_event'); it is sent as `eventType` so the right date
 * fields are read (repair window vs planned window), and the review table, the destructive confirm text and the
 * api.replaceAllOutages call all key off the CURRENT mode.
 *
 * State lives here; on a successful replace it calls onReplaced() so the parent can refresh, then closes.
 *
 * MAIN EXPORT
 *   OutageParserModal(props) — the modal component described above.
 */
import { useMemo, useState } from 'react'
import { api } from '../api/client'
import { useTheme } from '../theme'
import type { CableSegment, OutageEventType, OutageMapping, OutageParseResponse, SegmentOutage, ServiceImpact } from '../types'
import { SERVICE_IMPACT_LABEL, SERVICE_IMPACT_VALUES, impactColor } from '../utils/outageImpact'
import { OutageInputStage } from './OutageInputStage'
import { OutageMappingPanel } from './OutageMappingPanel'
import { OutageReplaceConfirm, OutageReviewFooter } from './OutageReviewFooter'
import { DATE_HEADS, OutageReviewRow, isRowValid, needsImpact } from './OutageReviewRow'
import type { Row } from './OutageReviewRow'

/** The SegmentOutage records for the valid rows. Only the fields that exist on a record go to the backend, and the
 *  mode-inapplicable date pair is omitted so a mode switch never leaves stale dates from the other kind. */
function payloadFor(rows: Row[], mode: OutageEventType): SegmentOutage[] {
  return rows.filter(isRowValid).map(r => ({
    segment_id: r.segment_id,
    fault_id: r.fault_id.trim() || r.segment_id,
    fault_date: r.fault_date,
    event_type: mode,
    ...(mode === 'planned_event'
      ? { planned_start: r.planned_start || undefined, planned_end: r.planned_end || undefined }
      : { repair_start: r.repair_start || undefined, estimated_repair_date: r.estimated_repair_date || undefined, service_impact: r.service_impact ?? undefined }),
    description: r.description,
  }))
}

const BLANK_ROW: Row = {
  segment_id: '', fault_id: '', fault_date: '', repair_start: null, estimated_repair_date: null, planned_start: null, planned_end: null,
  description: '', service_impact: null, matched: false, confidence: 'none', candidates: [], raw_cable: '', raw_segment: '',
}

export function OutageParserModal({ segments, onClose, onReplaced }: {
  segments: CableSegment[]
  onClose: () => void
  onReplaced: () => Promise<void> | void
}) {
  const t = useTheme()
  const [mode, setMode] = useState<OutageEventType>('outage')
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rows, setRows] = useState<Row[] | null>(null)
  const [result, setResult] = useState<OutageParseResponse | null>(null)
  const [mappings, setMappings] = useState<Record<string, OutageMapping>>({})
  const [edited, setEdited] = useState(false)
  const [showMapping, setShowMapping] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)

  const segOptions = useMemo(() => [...segments].sort((a, b) => a.id.localeCompare(b.id)), [segments])
  const segById = useMemo(() => Object.fromEntries(segments.map(s => [s.id, s])), [segments])

  const validCount = rows ? rows.filter(isRowValid).length : 0
  const invalidCount = rows ? rows.length - validCount : 0
  const unresolvedImpactCount = rows ? rows.filter(r => needsImpact(r, mode)).length : 0
  const canCommit = validCount > 0 && unresolvedImpactCount === 0
  const existingCount = result?.existing_count ?? 0


  /**
   * Read the current input (pasted text and/or files) and load the proposals into the review table. With `next`
   * mappings the same input is read again using the person's column / header / date-order choices. Flips the modal
   * from the input stage to the review stage (rendering is keyed off `rows !== null`).
   */
  async function read(next: Record<string, OutageMapping> = {}) {
    if (!text.trim() && files.length === 0) { setError('Paste a table or choose a CSV / XLSX file first.'); return }
    setReading(true); setError(null)
    try {
      const res = await api.parseOutages(text.trim(), files, mode, next)
      setRows(res.proposals)
      setResult(res)
      setMappings(next)
      setEdited(false)
      if (res.proposals.length === 0) setError(res.warnings.join('\n') || 'No rows could be read from that input.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setReading(false)
    }
  }

  /** The person changed a column / header / date order: read the table again with it, unless that would lose edits. */
  function remap(next: Record<string, OutageMapping>) {
    if (edited && !window.confirm('Reading the table again with this mapping discards the edits you have made to the rows. Continue?')) return
    void read(next)
  }

  function patchRow(i: number, patch: Partial<Row>) {
    setEdited(true)
    setRows(rs => rs ? rs.map((r, idx) => idx === i ? { ...r, ...patch } : r) : rs)
  }
  // Picking a segment from the dropdown makes the row valid + high confidence.
  function pickSegment(i: number, segId: string) {
    patchRow(i, { segment_id: segId, matched: !!segId, confidence: segId ? 'high' : 'none' })
  }
  function removeRow(i: number) {
    setEdited(true)
    setRows(rs => rs ? rs.filter((_, idx) => idx !== i) : rs)
  }
  /** A blank, unmatched row to fill in by hand — for a fault the table did not contain. */
  function addRow() {
    setEdited(true)
    setRows(rs => [...(rs ?? []), { ...BLANK_ROW }])
  }
  /** Give every matched outage row that has no Service Impact the same one (a table that never says). */
  function setAllUnset(value: ServiceImpact) {
    setEdited(true)
    setRows(rs => rs ? rs.map(r => needsImpact(r, mode) ? { ...r, service_impact: value } : r) : rs)
  }

  /**
   * Persist the reviewed rows: build the SegmentOutage payload from the currently VALID rows and call the
   * type-scoped, destructive replace endpoint, after the person has accepted the "wipes all existing {mode}
   * records" warning.
   */
  async function acceptAndReplace() {
    if (!rows) return
    setSaving(true); setError(null)
    try {
      // Only the SegmentOutage fields go to the backend; the mode-inapplicable date pair is omitted so a mode
      // switch never leaves stale dates from the other kind on the saved row.
      const payload = payloadFor(rows, mode)
      await api.replaceAllOutages(payload, mode)
      await onReplaced()
      onClose()
    } catch (e) {
      setError(`Save failed: ${e instanceof Error ? e.message : String(e)}`)
      setConfirming(false)
    } finally {
      setSaving(false)
    }
  }

  const ghost: React.CSSProperties = { fontSize: 11, color: t.textMuted, background: 'transparent', border: `1px solid ${t.border}`, borderRadius: 4, padding: '3px 10px', cursor: 'pointer' }
  const dateHeads = DATE_HEADS[mode]

  return (
    <div
      role="presentation"
      // Rendered inside RefDataModal, whose backdrop closes on click: stop clicks here bubbling up to it.
      onClick={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      className="rb-anim-fade"
      style={{ position: 'fixed', inset: 0, zIndex: 12000, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <style>{'@keyframes spin { from { transform: rotate(0deg) } to { transform: rotate(360deg) } }'}</style>
      <div className="rb-anim-pop" style={{
        width: 'min(1100px, 96vw)', maxHeight: '92vh', background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 10,
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 18px', borderBottom: `1px solid ${t.border}`, flexShrink: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: t.text }}>⚡ Outage Parser</div>
          <div style={{ fontSize: 11, color: t.textFaint, flex: 1 }}>
            Paste or upload your {mode === 'planned_event' ? 'planned events' : 'outage'} table — its columns are mapped by rule and each row matched to a segment.
          </div>
          <button onClick={onClose} aria-label="Close" style={{ background: 'transparent', border: 'none', color: t.textMuted, fontSize: 20, cursor: 'pointer', lineHeight: 1 }}>×</button>
        </div>

        <div style={{ overflowY: 'auto', padding: 18 }}>
          {!rows && (
            <OutageInputStage mode={mode} onMode={setMode} text={text} onText={setText} files={files} onFiles={setFiles} reading={reading} onRead={() => void read()} />
          )}

          {rows && result && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 12 }}>
                <span style={{ color: t.textMuted }}><strong style={{ color: t.text }}>{rows.length}</strong> read</span>
                <span style={{ color: t.green }}>● {validCount} ready</span>
                {invalidCount > 0 && <span style={{ color: t.red }}>● {invalidCount} need a segment</span>}
                {unresolvedImpactCount > 0 && <span style={{ color: t.red }}>● {unresolvedImpactCount} need Service Impact</span>}
                <span style={{ flex: 1 }} />
                <button onClick={() => setShowMapping(v => !v)} style={ghost} aria-expanded={showMapping}>{showMapping ? 'Hide' : 'Show'} column mapping</button>
                <button onClick={() => { setRows(null); setResult(null); setMappings({}); setError(null) }} style={ghost}>← New input</button>
              </div>

              {result.warnings.length > 0 && (
                <div style={{ fontSize: 11, color: t.orange, lineHeight: 1.5, border: `1px solid ${t.orange}55`, borderRadius: 6, padding: '6px 10px', background: t.orange + '12' }}>
                  {result.warnings.map(w => <div key={w}>{w}</div>)}
                </div>
              )}

              {showMapping && <OutageMappingPanel sources={result.sources} fields={result.fields} mappings={mappings} busy={reading} onChange={remap} />}

              {mode === 'outage' && unresolvedImpactCount > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: t.textMuted, flexWrap: 'wrap' }}>
                  The table does not say whether {unresolvedImpactCount === 1 ? 'one outage is' : `${unresolvedImpactCount} outages are`} service impacting. Set all of them to
                  {SERVICE_IMPACT_VALUES.map(v => (
                    <button key={v} onClick={() => setAllUnset(v)} style={{ ...ghost, color: impactColor(v, t), borderColor: impactColor(v, t) + '88', fontWeight: 700 }}>
                      {SERVICE_IMPACT_LABEL[v]}
                    </button>
                  ))}
                  <span style={{ color: t.textFaint }}>or choose per row below.</span>
                </div>
              )}

              {/* Date columns swap between the two modes. */}
              <div style={{ display: 'flex', gap: 6, fontSize: 9, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: t.textFaint, padding: '0 4px' }}>
                <div style={{ width: 16 }} />
                <div style={{ width: 190 }}>Segment</div>
                <div style={{ width: 110 }}>Fault ID</div>
                {dateHeads.map(h => <div key={h} style={{ width: 96 }}>{h}</div>)}
                {mode === 'outage' && <div style={{ width: 130 }}>Service Impact</div>}
                <div style={{ flex: 1 }}>Description</div>
                <div style={{ width: 24 }} />
              </div>

              {rows.map((r, i) => (
                <OutageReviewRow key={i} row={r} index={i} mode={mode} segOptions={segOptions} segById={segById}
                  onPatch={patchRow} onPick={pickSegment} onRemove={removeRow} />
              ))}

              <div>
                <button onClick={addRow} style={{ fontSize: 11, color: t.textMuted, background: 'transparent', border: `1px dashed ${t.border}`, borderRadius: 4, padding: '5px 12px', cursor: 'pointer' }}>+ Add row</button>
              </div>
            </div>
          )}

          {error && <div role="alert" style={{ marginTop: 12, fontSize: 12, color: t.red, whiteSpace: 'pre-wrap' }}>{error}</div>}
        </div>

        {rows && (
          <OutageReviewFooter mode={mode} invalid={invalidCount} validCount={validCount} unresolved={unresolvedImpactCount}
            canCommit={canCommit} onCancel={onClose} onAccept={() => setConfirming(true)} />
        )}
      </div>

      {confirming && (
        <OutageReplaceConfirm mode={mode} existing={existingCount} incoming={validCount} saving={saving}
          onCancel={() => setConfirming(false)} onConfirm={acceptAndReplace} />
      )}
    </div>
  )
}
