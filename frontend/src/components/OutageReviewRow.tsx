/**
 * OutageReviewRow — one editable row of the Outage Parser's review table: a traffic light, the segment picker (the
 * reader's other candidates first), the reference, the dates for the current mode, Service Impact (outages only)
 * and the description. The row IS the proposal; every field edits it in place via `onPatch`.
 */
import { useTheme } from '../theme'
import type { CableSegment, OutageEventType, ParsedOutage, ServiceImpact } from '../types'
import { SERVICE_IMPACT_LABEL, SERVICE_IMPACT_VALUES, impactColor } from '../utils/outageImpact'

/** A review-table row. Same shape as the backend's ParsedOutage proposal. */
export type Row = ParsedOutage

/** A row is savable only once it points at a real segment_id. */
export function isRowValid(r: Row): boolean {
  return !!r.segment_id && r.matched
}

/** True when an outage-mode row still needs a person to pick a Service Impact before it can be saved — separate
 *  from isRowValid on purpose: an unresolved impact BLOCKS the whole commit rather than being silently skipped like
 *  an unmatched segment. A row that is already unmatched does not need one. Never true for planned events. */
export function needsImpact(r: Row, mode: OutageEventType): boolean {
  return mode === 'outage' && isRowValid(r) && !r.service_impact
}

/** Traffic-light colour for a row given its live (possibly edited) state. */
function statusColor(r: Row, ok: string, warn: string, bad: string): string {
  if (!isRowValid(r)) return bad
  return r.confidence === 'low' ? warn : ok
}

function matchTitle(r: Row): string {
  if (!isRowValid(r)) return 'No valid segment — pick one or delete'
  return r.match_reason ? `Matched on: ${r.match_reason}` : 'Matched'
}

export const DATE_HEADS: Record<OutageEventType, string[]> = {
  outage: ['Fault Date', 'Repair Start', 'ETA Repair'],
  planned_event: ['Date Raised', 'Planned Start', 'Planned End'],
}

export function OutageReviewRow({ row: r, index, mode, segOptions, segById, onPatch, onPick, onRemove }: {
  row: Row
  index: number
  mode: OutageEventType
  segOptions: CableSegment[]
  segById: Record<string, CableSegment>
  onPatch: (i: number, patch: Partial<Row>) => void
  onPick: (i: number, segId: string) => void
  onRemove: (i: number) => void
}) {
  const t = useTheme()
  const inp: React.CSSProperties = {
    width: '100%', padding: '5px 7px', fontSize: 12, borderRadius: 4,
    border: `1px solid ${t.border}`, background: t.bgInput, color: t.text, fontFamily: 'inherit',
  }
  const dot = statusColor(r, t.green, t.orange, t.red)
  const seg = r.segment_id ? segById[r.segment_id] : undefined
  const fromText = `${r.raw_cable} ${r.raw_segment}`.trim()
  const dateHeads = DATE_HEADS[mode]
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', padding: '6px 4px', borderTop: `1px solid ${t.border}` }}>
      <div
        title={matchTitle(r)}
        style={{ width: 16, paddingTop: 8, display: 'flex', justifyContent: 'center' }}>
        <span style={{ width: 9, height: 9, borderRadius: '50%', background: dot, flexShrink: 0 }} />
      </div>
      <div style={{ width: 190 }}>
        <select value={r.segment_id} onChange={e => onPick(index, e.target.value)} aria-label="Segment"
          style={{ ...inp, borderColor: isRowValid(r) ? t.border : t.red }}>
          <option value="">— unmatched —</option>
          {/* The reader's other plausible segments first, for quick amber resolution */}
          {r.candidates.filter(c => c !== r.segment_id).map(c => (
            <option key={`c-${c}`} value={c}>★ {c} — {segById[c]?.name ?? ''}</option>
          ))}
          {segOptions.map(s => <option key={s.id} value={s.id}>{s.id} — {s.name}</option>)}
        </select>
        {fromText && (
          <div style={{ fontSize: 9, color: t.textFaint, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={fromText}>
            from: {fromText}
          </div>
        )}
        {seg && <div style={{ fontSize: 9, color: t.textFaint, marginTop: 1 }}>{seg.name}</div>}
      </div>
      <div style={{ width: 110 }}><input value={r.fault_id} onChange={e => onPatch(index, { fault_id: e.target.value })} aria-label="Fault ID" style={inp} /></div>
      <div style={{ width: 96 }}><input value={r.fault_date} onChange={e => onPatch(index, { fault_date: e.target.value })} placeholder="YYYY-MM-DD" aria-label={dateHeads[0]} style={inp} /></div>
      {mode === 'planned_event' ? (
        <>
          <div style={{ width: 96 }}><input value={r.planned_start ?? ''} onChange={e => onPatch(index, { planned_start: e.target.value || null })} placeholder="YYYY-MM-DD" aria-label="Planned Start" style={inp} /></div>
          <div style={{ width: 96 }}><input value={r.planned_end ?? ''} onChange={e => onPatch(index, { planned_end: e.target.value || null })} placeholder="YYYY-MM-DD" aria-label="Planned End" style={inp} /></div>
        </>
      ) : (
        <>
          <div style={{ width: 96 }}><input value={r.repair_start ?? ''} onChange={e => onPatch(index, { repair_start: e.target.value || null })} placeholder="TBC" aria-label="Repair Start" style={inp} /></div>
          <div style={{ width: 96 }}><input value={r.estimated_repair_date ?? ''} onChange={e => onPatch(index, { estimated_repair_date: e.target.value || null })} placeholder="TBC" aria-label="ETA Repair" style={inp} /></div>
        </>
      )}
      {mode === 'outage' && (
        <div style={{ width: 130 }}>
          <select
            value={r.service_impact ?? ''}
            onChange={e => onPatch(index, { service_impact: (e.target.value || null) as ServiceImpact | null })}
            aria-label="Service Impact"
            title={needsImpact(r, mode) ? 'Required — pick one before this can be saved' : undefined}
            style={{
              ...inp,
              borderColor: needsImpact(r, mode) ? t.red : t.border,
              color: r.service_impact ? impactColor(r.service_impact, t) : t.textFaint,
              fontWeight: r.service_impact ? 700 : 400,
            }}
          >
            <option value="">{needsImpact(r, mode) ? '— required —' : '— unset —'}</option>
            {SERVICE_IMPACT_VALUES.map(v => <option key={v} value={v}>{SERVICE_IMPACT_LABEL[v]}</option>)}
          </select>
        </div>
      )}
      <div style={{ flex: 1 }}>
        <textarea value={r.description} onChange={e => onPatch(index, { description: e.target.value })} aria-label="Description"
          style={{ ...inp, minHeight: 34, resize: 'vertical', lineHeight: 1.4 }} />
      </div>
      <div style={{ width: 24, paddingTop: 4 }}>
        <button onClick={() => onRemove(index)} title="Remove row" aria-label="Remove row"
          style={{ background: 'transparent', border: 'none', color: t.textFaint, cursor: 'pointer', fontSize: 15 }}>×</button>
      </div>
    </div>
  )
}
