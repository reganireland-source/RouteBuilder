/**
 * OutageReviewFooter / OutageReplaceConfirm — the commit controls of the Outage Parser's review stage.
 * "Accept All & Replace" is type-scoped and destructive, so it goes through a confirm that states exactly what is
 * deleted and what is untouched; both texts key off the CURRENT mode (Outages vs Planned Events).
 */
import { useTheme } from '../theme'
import type { OutageEventType } from '../types'

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

export function OutageReviewFooter({ mode, invalid, validCount, unresolved, canCommit, onCancel, onAccept }: {
  mode: OutageEventType
  invalid: number
  validCount: number
  unresolved: number
  canCommit: boolean
  onCancel: () => void
  onAccept: () => void
}) {
  const t = useTheme()
  const modeColor = mode === 'planned_event' ? t.orange : t.red
  const label = mode === 'planned_event' ? 'Planned Event' : 'Outage'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 18px', borderTop: `1px solid ${t.border}`, flexShrink: 0 }}>
      {invalid > 0 && (
        <span style={{ fontSize: 11, color: t.orange }}>{invalid} unmatched {plural(invalid, 'row', 'rows')} will be skipped.</span>
      )}
      {unresolved > 0 && (
        <span style={{ fontSize: 11, color: t.red, fontWeight: 700 }}>
          {unresolved} {plural(unresolved, 'row needs', 'rows need')} Service Impact before you can continue.
        </span>
      )}
      <span style={{ flex: 1 }} />
      <button onClick={onCancel} style={{ fontSize: 12, color: t.textMuted, background: 'transparent', border: `1px solid ${t.border}`, borderRadius: 5, padding: '8px 14px', cursor: 'pointer' }}>Cancel</button>
      <button
        onClick={onAccept}
        disabled={!canCommit}
        title={unresolved > 0 ? 'Every matched row needs Service Impact set before you can continue' : undefined}
        style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: canCommit ? modeColor : t.textFaint, border: 'none', borderRadius: 5, padding: '8px 16px', cursor: canCommit ? 'pointer' : 'default' }}
      >
        Accept All &amp; Replace {label}s ({validCount})
      </button>
    </div>
  )
}

export function OutageReplaceConfirm({ mode, existing, incoming, saving, onCancel, onConfirm }: {
  mode: OutageEventType
  existing: number
  incoming: number
  saving: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useTheme()
  const planned = mode === 'planned_event'
  const modeColor = planned ? t.orange : t.red
  const label = planned ? 'planned event' : 'outage'
  const other = planned ? 'Outage' : 'Planned Event'
  return (
    <div className="rb-anim-fade" style={{ position: 'fixed', inset: 0, zIndex: 12100, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div className="rb-anim-pop" style={{ width: 'min(440px, 92vw)', background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 10, padding: 20 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: t.text, marginBottom: 8 }}>Replace all {label}s?</div>
        <div style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.6, marginBottom: 18 }}>
          This will <strong style={{ color: modeColor }}>permanently delete all {existing} existing {label}{existing === 1 ? '' : 's'}</strong> and replace them with
          the <strong style={{ color: t.text }}>{incoming}</strong> reviewed {plural(incoming, 'row', 'rows')}. This cannot be undone. Existing {other}s are untouched.
        </div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button onClick={onCancel} disabled={saving} style={{ fontSize: 12, color: t.textMuted, background: 'transparent', border: `1px solid ${t.border}`, borderRadius: 5, padding: '8px 14px', cursor: 'pointer' }}>Cancel</button>
          <button onClick={onConfirm} disabled={saving} style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: modeColor, border: 'none', borderRadius: 5, padding: '8px 16px', cursor: saving ? 'default' : 'pointer', opacity: saving ? 0.6 : 1 }}>
            {saving ? 'Replacing…' : `Replace ${existing} → ${incoming}`}
          </button>
        </div>
      </div>
    </div>
  )
}
