/**
 * OwnershipNote — says plainly who owns what (spec §24).
 *
 *   CRM            read-only in RouteBuilder; replaced by every weekly import
 *   RouteBuilder   entered by people; kept permanently; never changed by an import
 *
 * `compact` is a one-line legend; the full form is a two-column explanation
 * shown where the distinction matters most (CRM import).
 */
import { useTheme } from '../../theme'

const CRM_FIELDS = ['Opportunity name, customer, seller', 'Segment and vertical', 'Stage, commit status, probability', 'Close date and open / won / lost', 'Description and line items (the text the wizard reads)']
const RB_FIELDS = ['Solutions and circuit options', 'Enrichment level and verification', 'Probability override and its reason', 'Notes and intel, NDA flag, in-forecast', 'Prices, Target Sites, linked deals, merged pre-opportunities']

export function OwnershipNote({ compact }: { compact?: boolean }) {
  const t = useTheme()
  if (compact) {
    return (
      <div style={{ fontSize: 11.5, color: t.textMuted, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <span><b style={{ color: t.textMuted }}>🔒 CRM</b> columns are read-only and replaced by each weekly import.</span>
        <span><b style={{ color: t.green }}>✎ RouteBuilder</b> enrichment is entered here and kept permanently — an import never changes it.</span>
      </div>
    )
  }
  const col = (title: string, color: string, items: string[]) => (
    <div style={{ flex: '1 1 260px', minWidth: 0 }}>
      <div style={{ fontSize: 12, fontWeight: 800, color, marginBottom: 4 }}>{title}</div>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: t.text, display: 'flex', flexDirection: 'column', gap: 2 }}>
        {items.map(i => <li key={i}>{i}</li>)}
      </ul>
    </div>
  )
  return (
    <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard }}>
      {col('🔒 From the CRM — read-only, replaced every week', t.textMuted, CRM_FIELDS)}
      {col('✎ RouteBuilder — entered here, kept permanently', t.green, RB_FIELDS)}
    </div>
  )
}
