// What this file is: the list of deals on the Deals tab. DealsTab owns the data, the filters and the
// paging, and passes us the rows plus a small set of callbacks (ListActions). We only draw and report clicks.
// Inside, the pieces are: DealList (picks the layout), CompactRow and TableRow (one deal each), and a few
// small in-place controls (Pick, CloseCell, ProbCell, ArchitectCell, CountToggle, LevelCell, OverrideEditor).
// The one idea to hold: whether a field can be edited here depends on where the deal came from.
// editRules() below is the single place that decides it. If a control looks missing, check that first.
/**
 * DealList — the list of deals, with the key fields editable IN PLACE.
 *
 * Two layouts, chosen by the width of the list itself (not the window), so the
 * same component is right in RouteForecaster's side panel and in a wide popup:
 *   compact  a few short lines per deal — name, level, demand; then customer · seller and
 *            the little dropdowns; then level and systems. Dense: a dozen deals fit on a screen.
 *   table    columns, for a wide list (sortable headers).
 *
 * In situ (no need to open the deal): close quarter, probability, architect,
 * include-in-forecast, and a one-click Verify for deals ready to verify. The CRM
 * rules hold (spec §24.1): a CRM deal's close quarter and CRM probability are
 * read-only — its probability can only be OVERRIDDEN, with a reason — and its
 * architect is editable only while the CRM has not named one. A pre-opportunity
 * is entirely ours, so its probability and close quarter are set directly.
 * Anything a person may not change is shown as plain text, not a control.
 */
import { useEffect, useRef, useState } from 'react'
import type { DealRow, ForecastOpportunityInput } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle } from '../fullViewChrome'
import { LeadBadges } from './LeadFields'
import { PipeBadge } from './PipeBadge'
import { ProbabilitySlider } from './ProbabilitySlider'
import { SystemBadges } from './SystemBadges'
import { ENRICHMENT, asvTitle, enrichmentColor, fmtAsv, fmtDemand, pct, plural, quarterOptions, titleCase } from './forecastUi'

type T = ReturnType<typeof useTheme>
export type Patch = ForecastOpportunityInput

// The 1200 is measured on the list's own box, not the window. See useBoxWidth below.
/** Width at which the list switches from two-line rows to a table. */
const TABLE_MIN = 1200
/** A Pick's own border (1) and left padding (5): the text sits this far in from the cell's edge. */
const FLUSH = 6
// The probability choices offered for a pre-opportunity. If the deal already has some other value
// (say 33%), ProbCell adds it to the list so the dropdown can still show it.
const STEPS = [0, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90, 95, 100]

// The table layout. This string is shared by the header row and every deal row, so the columns line up.
// It has to have as many tracks as HEADERS has entries (12), in the same order.
const COLUMNS = '20px minmax(200px,2.2fr) minmax(130px,1.4fr) minmax(120px,1.1fr) 100px 92px 76px 62px minmax(120px,1fr) 92px 214px 40px'
// `sort` is the key sent to the server when the header is clicked (no `sort` means not sortable).
// `from` is a small tag showing where the column's data comes from: CRM (the imported snapshot) or
// RB (RouteBuilder, i.e. worked out or entered by us).
const HEADERS: { label: string; sort?: string; align?: 'right'; from?: 'CRM' | 'RB' }[] = [
  { label: '' }, { label: 'Deal', sort: 'name', from: 'CRM' }, { label: 'Customer', sort: 'customer', from: 'CRM' },
  { label: 'Seller · architect', sort: 'owner', from: 'CRM' }, { label: 'Stage', sort: 'stage', from: 'CRM' },
  { label: 'Close', sort: 'close', from: 'CRM' }, { label: 'Prob.', sort: 'probability', from: 'CRM' },
  { label: '# Sol.', align: 'right', from: 'RB' }, { label: 'Top systems', from: 'RB' },
  { label: 'Demand', sort: 'demand', align: 'right', from: 'RB' }, { label: 'Enrichment', sort: 'level', from: 'RB' }, { label: 'In', from: 'RB' },
]

// Decides which fields a viewer can change straight from the list. The rules come from the CRM
// import (spec section 24.1): the CRM owns the close quarter and the CRM probability, so we cannot edit
// those on a CRM deal. A pre-opportunity is a lead we entered ourselves, so we own all of it.
//   can          the server says this viewer may edit it, it is not NDA-redacted, and it is still open.
//   close        only for a pre-opportunity (a CRM deal's close quarter comes from the CRM).
//   probDirect   a pre-opportunity with no override: just set the probability.
//   probOverride everything else we may edit: the probability is overridden with a reason (BR-04).
//   architect    a pre-opportunity always, a CRM deal only while the CRM has not named one.
//   count        the "in the forecast" tick.
//   verify       the one-click Verify, only for deals read automatically with high confidence (BR-20).
/** What a viewer may change on a row, in place. */
export function editRules(d: DealRow) {
  const can = d.can_edit && !d.redacted && d.status === 'open'
  const pre = d.source === 'pre_opportunity'
  const direct = can && pre && d.probability_override == null
  return {
    close: can && pre,
    probDirect: direct,
    probOverride: can && !direct,
    architect: can && (pre || !d.architect),
    count: can,
    verify: can && d.enrichment_status === 'auto_high',
  }
}

// We choose the layout by the width of the list's own box, not the window, because the same list sits in a
// narrow side panel in one place and a wide popup in another. It starts at 0 and gets the real width once
// the element is on the page, so the first paint is the compact layout.
/** The width of an element, kept up to date (used to choose a layout by the room there actually is). */
export function useBoxWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el); setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

// What DealsTab gives the list. `onEdit` sends `patch` to the server. `optimistic` is the same change
// written as a DealRow, so the row can show it at once while the save is running. DealsTab re-reads the
// page afterwards, so the real figures replace the guess. `busyId` is the deal being saved or verified.
export interface ListActions {
  onOpen: (id: string) => void
  onEdit: (id: string, patch: Patch, optimistic: Partial<DealRow>) => void
  onVerify: (id: string) => void
  architects: string[]
  busyId: string | null
  /** The deal open beside the list (master–detail), highlighted in the list. */
  selectedId?: string | null
}

// Picks the layout (table when wide, two-line rows when not) and handles the empty and busy states.
// `filtered` only changes the empty message: filters on means "remove a filter", filters off means
// the system has no deals yet. `loaded` stops us showing "No deals" before the first answer arrives.
export function DealList({ items, sort, dir, onSort, busy, filtered, loaded, actions }: {
  items: DealRow[]; sort: string; dir: 'asc' | 'desc'; onSort: (k: string) => void; busy: boolean; filtered: boolean; loaded: boolean; actions: ListActions
}) {
  const t = useTheme()
  const [ref, width] = useBoxWidth()
  // Below 520px even the compact row is too tight, so it puts the flags on their own line (see CompactRow).
  const table = width >= TABLE_MIN
  return (
    <div ref={ref}>
      {loaded && items.length === 0 ? (
        <div style={{ padding: 24, fontSize: 13, color: t.textFaint, border: `1px dashed ${t.border}`, borderRadius: 8 }}>
          {filtered ? 'No deals match these filters. Remove a filter, or clear them all.' : 'No deals yet. Import a CRM snapshot, add a pre-opportunity, or load simulated demand in Settings.'}
        </div>
      ) : (
        <div role={table ? 'table' : 'list'} aria-label="Deals" style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden', opacity: busy ? 0.7 : 1 }}>
          {table && (
            <div role="row" style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 8, padding: '7px 12px', borderBottom: `1px solid ${t.border}`, background: t.bgDeep }}>
              {HEADERS.map((h, i) => <HeaderCell key={i} t={t} h={h} active={sort === h.sort} dir={dir} onSort={onSort} />)}
            </div>
          )}
          {items.map(d => <Row key={d.id} t={t} d={d} a={actions} table={table} narrow={width < 520} />)}
        </div>
      )}
    </div>
  )
}

// ── Small pieces ─────────────────────────────────────────────────────────────

function Row({ t, d, a, table, narrow }: { t: T; d: DealRow; a: ListActions; table: boolean; narrow: boolean }) {
  return table ? <TableRow t={t} d={d} a={a} /> : <CompactRow t={t} d={d} a={a} narrow={narrow} />
}

// One column heading. A sortable heading is a button with aria-sort set, so a screen reader can say
// which column is sorted and which way. The arrow shows the direction for sighted users.
function HeaderCell({ t, h, active, dir, onSort }: { t: T; h: (typeof HEADERS)[number]; active: boolean; dir: 'asc' | 'desc'; onSort: (k: string) => void }) {
  if (!h.sort) {
    // Not sortable: drawn exactly like a sortable header (same case, spacing and padding) so the row of headings sits on one line.
    return (
      <div role="columnheader" style={{ textAlign: h.align ?? 'left', padding: '5px 0', fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: t.textFaint }}>
        {h.label}{h.from && <span style={{ marginLeft: 4, fontSize: 11, fontWeight: 800, color: h.from === 'RB' ? t.green : t.textFaint }}>{h.from}</span>}
      </div>
    )
  }
  let aria: 'ascending' | 'descending' | 'none' = 'none'
  if (active) aria = dir === 'asc' ? 'ascending' : 'descending'
  return (
    <div role="columnheader" aria-sort={aria} style={{ textAlign: h.align ?? 'left' }}>
      <button type="button" onClick={() => onSort(h.sort!)} style={{ background: 'none', border: 'none', padding: '5px 0', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'inherit', fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: active ? t.blue : t.textFaint }}>
        {h.label}{active && (dir === 'asc' ? ' ▲' : ' ▼')}
        {h.from && <span aria-label={h.from === 'CRM' ? 'from the CRM' : 'RouteBuilder'} style={{ marginLeft: 4, fontSize: 11, fontWeight: 800, color: h.from === 'RB' ? t.green : t.textFaint }}>{h.from}</span>}
      </button>
    </div>
  )
}

/** Keeps a click or key inside an in-place control from opening the deal. */
const still = { onClick: (e: React.SyntheticEvent) => e.stopPropagation(), onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation() }

// The in-place dropdown. It looks like plain text until you hover or focus it, so the list stays quiet
// but you can see what is editable. A native <select> is used on purpose: it works with the keyboard
// and on touch screens for free. When `disabled` it is drawn as plain text and the `title` says why.
// `flush` is only for table columns: it pulls the control left by the width of its own border and
// padding, so the text lines up with the plain text above and below it.
/** A little dropdown that reads as plain text until you point at it. */
function Pick({ t, value, options, onChange, label, disabled, width, title, flush }: {
  t: T; value: string; options: [string, string][]; onChange: (v: string) => void; label: string; disabled?: boolean; width?: number; title?: string
  /** In a table column: pull the control left by its own border and padding so its text lines up with the plain text above and below it. */
  flush?: boolean
}) {
  const [hot, setHot] = useState(false)
  const shown = options.find(([v]) => v === value)?.[1] ?? value
  if (disabled) return <span title={title} style={{ fontSize: 12, color: t.text, whiteSpace: 'nowrap' }}>{shown || <span style={{ color: t.textFaint }}>—</span>}</span>
  return (
    <span {...still} title={title ?? `Change ${label.toLowerCase()}`} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: flush && width ? width + FLUSH : width, marginLeft: flush ? -FLUSH : undefined }}
      onMouseEnter={() => setHot(true)} onMouseLeave={() => setHot(false)}>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} onFocus={() => setHot(true)} onBlur={() => setHot(false)}
        style={{ appearance: 'none', WebkitAppearance: 'none', font: 'inherit', fontSize: 12, color: t.text, background: hot ? t.bgDeep : 'transparent', cursor: 'pointer',
          border: `1px solid ${hot ? t.border : 'transparent'}`, borderRadius: 6, padding: '2px 16px 2px 5px', width: '100%', minWidth: 0 }}>
        {options.map(([v, l]) => <option key={v || '∅'} value={v}>{l}</option>)}
      </select>
      <span aria-hidden style={{ position: 'absolute', right: 5, fontSize: 11, color: t.textFaint, pointerEvents: 'none', opacity: hot ? 1 : 0.55 }}>▾</span>
    </span>
  )
}

// Close quarter. The list always includes the deal's current quarter, even if it is in the past and no
// longer in the next-16-quarters list, so the dropdown never shows a blank for a real value.
function CloseCell({ t, d, a, flush }: { t: T; d: DealRow; a: ListActions; flush?: boolean }) {
  const can = editRules(d).close
  const opts: [string, string][] = [['', 'Not set'], ...[...new Set([d.close_quarter, ...quarterOptions()].filter(Boolean) as string[])].map(q => [q, q] as [string, string])]
  return <Pick t={t} label="Close quarter" value={d.close_quarter ?? ''} options={opts} disabled={!can} width={92} flush={flush}
    title={can ? undefined : 'From the CRM — change it there'} onChange={v => a.onEdit(d.id, { close_quarter: v || null }, { close_quarter: v || null })} />
}

// Three cases, depending on editRules:
//   1. a pre-opportunity: a plain dropdown that sets the probability directly;
//   2. a CRM deal we may edit: a button that opens OverrideEditor (you must give a reason);
//   3. anything else: plain text.
// A pencil mark shows that the figure is an override, and the tooltip gives the CRM's own number.
function ProbCell({ t, d, a, onOverride, flush }: { t: T; d: DealRow; a: ListActions; onOverride: () => void; flush?: boolean }) {
  const r = editRules(d)
  const pctVal = Math.round(d.probability * 100)
  if (r.probDirect) {
    const opts = [...new Set([...STEPS, pctVal])].sort((x, y) => x - y).map(n => [String(n), `${n}%`] as [string, string])
    return <Pick t={t} label="Probability" value={String(pctVal)} options={opts} width={72} flush={flush}
      onChange={v => a.onEdit(d.id, { crm_probability: Number(v) / 100 }, { probability: Number(v) / 100, crm_probability: Number(v) / 100 })} />
  }
  const overridden = d.probability_override != null
  const text = `${pctVal}%${overridden ? ' ✎' : ''}`
  if (!r.probOverride) return <span style={{ fontSize: 12, color: t.text }}>{pct(d.probability)}</span>
  return (
    <button type="button" {...still} onClick={e => { e.stopPropagation(); onOverride() }}
      title={overridden ? `Overridden (the CRM says ${pct(d.crm_probability)}). Click to change.` : `The CRM says ${pct(d.crm_probability)}. Click to override it with a reason.`}
      style={{ font: 'inherit', fontSize: 12, color: overridden ? t.orange : t.text, background: 'none', border: `1px dashed ${t.border}`, borderRadius: 6, padding: '3px 7px', minHeight: 24, cursor: 'pointer', marginLeft: flush ? -8 : undefined }}>
      {text} <span aria-hidden style={{ fontSize: 11, color: t.textFaint }}>▾</span>
    </button>
  )
}

// The solution architect for a deal. The names come from the facets (people who appear on some deal),
// plus the deal's current one. Names are stored lower-case and shown in title case.
function ArchitectCell({ t, d, a, flush }: { t: T; d: DealRow; a: ListActions; flush?: boolean }) {
  const can = editRules(d).architect
  const names = [...new Set([d.architect ?? '', ...a.architects])].filter(Boolean)
  const opts: [string, string][] = [['', 'No architect'], ...names.map(n => [n, titleCase(n)] as [string, string])]
  return <Pick t={t} label="Solution architect" value={d.architect ?? ''} options={opts} disabled={!can} width={140} flush={flush}
    title={can ? undefined : 'From the CRM — change it there'} onChange={v => a.onEdit(d.id, { solution_architect: v || null }, { architect: v || null })} />
}

// The "in the forecast" tick. Unticking a pre-opportunity also makes it a watchlist signal (BR-36:
// an open pre-opportunity that is not in the forecast), which is why the optimistic update sets watchlist too.
function CountToggle({ t, d, a }: { t: T; d: DealRow; a: ListActions }) {
  if (!editRules(d).count) return <span title={d.in_forecast ? 'In the forecast' : 'Not in the forecast'} style={{ fontSize: 11, color: t.textFaint }}>{d.in_forecast ? '✓' : '—'}</span>
  return (
    <label {...still} title={d.in_forecast ? 'In the forecast — untick to take it out' : 'Not in the forecast — tick to include it'} style={{ display: 'inline-flex', cursor: 'pointer' }}>
      <input type="checkbox" aria-label="Include in the forecast" checked={d.in_forecast}
        onChange={e => a.onEdit(d.id, { in_forecast: e.target.checked }, { in_forecast: e.target.checked, watchlist: !e.target.checked && d.source === 'pre_opportunity' })} />
    </label>
  )
}

// Shows how far the deal has been enriched (see ENRICHMENT in forecastUi) and, when the deal is ready,
// a Verify button. Only a person can verify, and the server still checks (BR-20).
function LevelCell({ t, d, a }: { t: T; d: DealRow; a: ListActions }) {
  const lvl = ENRICHMENT[d.enrichment_status]
  const color = enrichmentColor(t, d.enrichment_status)
  const can = editRules(d).verify
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <span title={lvl.hint} style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.03em', color, border: `1px solid ${color}77`, borderRadius: 3, padding: '0 5px', whiteSpace: 'nowrap' }}>{lvl.icon} {lvl.label}</span>
      {can && (
        <button type="button" {...still} onClick={e => { e.stopPropagation(); a.onVerify(d.id) }} disabled={a.busyId === d.id}
          title="Confirm this deal's solutions as correct (you are the solution architect)" style={{ ...iconBtn(t, t.green), padding: '3px 8px', minHeight: 24, fontSize: 11 }}>✓ Verify</button>
      )}
    </span>
  )
}

/** The CRM deal's probability can only be overridden — with a reason. */
function OverrideEditor({ t, d, a, onClose }: { t: T; d: DealRow; a: ListActions; onClose: () => void }) {
  const [v, setV] = useState(Math.round(d.probability * 100))
  const [reason, setReason] = useState('')
  const valid = reason.trim() !== ''
  const box: React.CSSProperties = { ...inputStyle(t), flex: '0 0 auto' }
  return (
    <div {...still} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', padding: '8px 10px', margin: '2px 0 4px', borderRadius: 6, background: t.bgDeep, fontSize: 12, color: t.textMuted }}>
      <span>The CRM says <b style={{ color: t.text }}>{pct(d.crm_probability)}</b>. Override with</span>
      <span style={{ flex: '1 1 240px', minWidth: 200 }}><ProbabilitySlider value={v / 100} chips={false} label="Override probability" onChange={p => setV(Math.round((p ?? 0) * 100))} /></span>
      <input aria-label="Reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="because… (required)" style={{ ...box, flex: '1 1 160px' }} />
      <button type="button" disabled={!valid} onClick={() => { a.onEdit(d.id, { probability_override: v / 100, probability_override_reason: reason.trim() }, { probability: v / 100, probability_override: v / 100 }); onClose() }}
        style={{ ...iconBtn(t, valid ? t.green : undefined), opacity: valid ? 1 : 0.5 }}>Save</button>
      {d.probability_override != null && (
        <button type="button" onClick={() => { a.onEdit(d.id, { probability_override: null, probability_override_reason: null }, { probability: d.crm_probability ?? d.probability, probability_override: null }); onClose() }} style={iconBtn(t)}>Use the CRM figure</button>
      )}
      <button type="button" onClick={onClose} style={iconBtn(t)}>Cancel</button>
    </div>
  )
}

/** Auto-enrichment state in the flags: "queued" (muted) while the deal waits for the run, "failed" (orange) when it could not be read. */
function EnrichFlag({ t, status }: { t: T; status: DealRow['enrich_status'] }) {
  if (status === 'pending') return <span title="Waiting for auto-enrichment" style={{ fontSize: 11, fontWeight: 600, color: t.textFaint, whiteSpace: 'nowrap' }}>queued</span>
  if (status === 'failed') return <span title="Auto-enrichment could not read this deal" style={{ fontSize: 11, fontWeight: 700, color: t.orange, whiteSpace: 'nowrap' }}>failed</span>
  return null
}

// The little badges on a deal: NDA lock, pipe stage, auto-enrichment state, IRU / lease, and the lead
// type / watchlist / stale marks. The same set is used in both layouts.
function Flags({ t, d }: { t: T; d: DealRow }) {
  return (
    <>
      {d.nda && <span title="Under NDA">🔒</span>}
      <PipeBadge stage={d.pipe_stage} />
      <EnrichFlag t={t} status={d.enrich_status} />
      {d.commercials?.includes('iru') && (
        <span title={d.commercials.includes('lease') ? 'Holds both an IRU and a lease' : 'IRU — indefeasible right of use, paid up front'}
          style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', padding: '0 5px', borderRadius: 3, color: t.orange, border: `1px solid ${t.orange}66`, background: t.orange + '1a' }}>
          {d.commercials.includes('lease') ? 'IRU + LEASE' : 'IRU'}
        </span>
      )}
      {(d.lead_type || d.watchlist || d.stale) && <LeadBadges t={t} type={d.lead_type} evidence={d.evidence} watchlist={d.watchlist} stale={d.stale} compact />}
    </>
  )
}

/** Record ids and codes: data, so set like data. */
const MONO: React.CSSProperties = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: '1em' }
// The look of a row. The selected deal (the one open beside the list) gets a tint and a blue bar on its left edge.
const rowBase = (t: T, selected = false): React.CSSProperties => ({ borderBottom: `1px solid ${t.border}`, cursor: 'pointer', background: selected ? t.blue + '14' : 'transparent', boxShadow: selected ? `inset 3px 0 0 ${t.blue}` : 'none' })
// Rows are focusable, so Enter should open the deal like a click does.
const onEnter = (open: () => void) => (e: React.KeyboardEvent) => { if (e.key === 'Enter') open() }

// ── Compact (two-line) row ───────────────────────────────────────────────────

// Three lines per deal. Line 1: enrichment dot, name, weighted demand. Line 2: flags, customer and seller,
// ASV and the in-place controls. Line 3: enrichment level, CRM stage, and solution / system counts.
// The demand is struck through when the deal does not count yet (BR-18: only verified and
// high-confidence solutions are added up), and the (i) mark gives the reason. `narrow` moves the flags onto their own line.
// `override` is local state: whether the override form is open under this row.
function CompactRow({ t, d, a, narrow }: { t: T; d: DealRow; a: ListActions; narrow: boolean }) {
  const [override, setOverride] = useState(false)
  const lvl = ENRICHMENT[d.enrichment_status]
  const who = [d.customer, d.owner ? titleCase(d.owner) : null].filter(Boolean).join(' · ')
  return (
    <div role="listitem" tabIndex={0} onClick={() => a.onOpen(d.id)} onKeyDown={onEnter(() => a.onOpen(d.id))}
      style={{ ...rowBase(t, a.selectedId === d.id), padding: '7px 12px 6px', display: 'flex', flexDirection: 'column', gap: 3, opacity: a.busyId === d.id ? 0.6 : 1 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
        <span aria-hidden title={lvl.label} style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, background: enrichmentColor(t, d.enrichment_status) }} />
        <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 700, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
        <span title={d.not_counted_reason ?? (lvl.counts ? 'Counted in the forecast' : 'Not counted until verified')}
          style={{ fontSize: 12.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: lvl.counts ? t.text : t.textFaint, textDecoration: lvl.counts ? 'none' : 'line-through', whiteSpace: 'nowrap' }}>
          {fmtDemand(d.weighted_gbps, d.weighted_fp)}
          {d.not_counted_reason && <span aria-label={d.not_counted_reason} style={{ marginLeft: 4, fontSize: 11, fontWeight: 400, color: t.textFaint, textDecoration: 'none', display: 'inline-block' }}>ⓘ</span>}
        </span>
      </div>
      {narrow && <div style={{ paddingLeft: 16 }}><Flags t={t} d={d} /></div>}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: narrow ? 'wrap' : 'nowrap', paddingLeft: 16 }}>
        {!narrow && <Flags t={t} d={d} />}
        <span style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: t.textMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{who || <span style={{ color: t.textFaint }}>no customer</span>}</span>
        {d.asv != null && <span title={asvTitle(d)} style={{ fontSize: 11.5, fontWeight: 700, color: t.textMuted, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>CRM ASV {fmtAsv(d.asv)}</span>}
        <ArchitectCell t={t} d={d} a={a} />
        <CloseCell t={t} d={d} a={a} />
        <ProbCell t={t} d={d} a={a} onOverride={() => setOverride(o => !o)} />
        <CountToggle t={t} d={d} a={a} />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', paddingLeft: 16, minHeight: 0 }}>
        <LevelCell t={t} d={d} a={a} />
        <span style={{ fontSize: 11, color: t.textFaint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{[d.stage, d.headline].filter(Boolean).join(' · ')}</span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
          <span title="Solutions in the deal" style={{ fontSize: 11, color: t.textFaint, whiteSpace: 'nowrap' }}>{plural(d.solution_count, 'solution')}</span>
          {!!d.top_systems?.length && <SystemBadges systems={d.top_systems} />}
        </span>
      </div>
      {override && <OverrideEditor t={t} d={d} a={a} onClose={() => setOverride(false)} />}
    </div>
  )
}

// ── Table row ────────────────────────────────────────────────────────────────

// The same deal as CompactRow, laid out in the COLUMNS grid. The cells here must stay in the same
// order as HEADERS. `override` works the same way as in CompactRow.
function TableRow({ t, d, a }: { t: T; d: DealRow; a: ListActions }) {
  const [override, setOverride] = useState(false)
  const lvl = ENRICHMENT[d.enrichment_status]
  const cell: React.CSSProperties = { fontSize: 12, color: t.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
  const sub: React.CSSProperties = { fontSize: 11, color: t.textFaint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
  return (
    <div role="row" tabIndex={0} onClick={() => a.onOpen(d.id)} onKeyDown={onEnter(() => a.onOpen(d.id))}
      style={{ ...rowBase(t, a.selectedId === d.id), padding: '7px 12px', opacity: a.busyId === d.id ? 0.6 : 1 }}>
      <div style={{ display: 'grid', gridTemplateColumns: COLUMNS, gap: 8, alignItems: 'center' }}>
        <span aria-hidden title={lvl.label} style={{ width: 9, height: 9, borderRadius: 5, background: enrichmentColor(t, d.enrichment_status) }} />
        <div role="cell" style={cell}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
            <span style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }} title={d.name}>{d.name}</span>
          </div>
          <div style={{ ...sub, display: 'flex', gap: 6, alignItems: 'center' }}>
            <Flags t={t} d={d} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}><span style={MONO}>{d.code}</span>{d.headline ? ` · ${d.headline}` : ''}</span>
          </div>
        </div>
        <div role="cell" style={cell}>{d.customer ?? '—'}<div style={sub}>{d.redacted ? '' : [d.segment, d.vertical].filter(Boolean).join(' · ')}{d.asv != null && <span title={asvTitle(d)} style={{ marginLeft: 6, fontWeight: 700 }}>CRM ASV {fmtAsv(d.asv)}</span>}</div></div>
        <div role="cell" style={cell}>{d.owner ? titleCase(d.owner) : '—'}<div><ArchitectCell t={t} d={d} a={a} flush /></div></div>
        <div role="cell" style={cell}>{d.stage ?? '—'}<div style={sub}>{d.commit_status ?? ''}</div></div>
        <div role="cell"><CloseCell t={t} d={d} a={a} flush /></div>
        <div role="cell"><ProbCell t={t} d={d} a={a} onOverride={() => setOverride(o => !o)} flush /></div>
        <div role="cell" title="Solutions in the deal" style={{ ...cell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{d.solution_count || '—'}</div>
        <div role="cell" style={cell}><SystemBadges systems={d.top_systems} /></div>
        <div role="cell" style={{ ...cell, textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums', textDecoration: lvl.counts ? 'none' : 'line-through', color: lvl.counts ? t.text : t.textFaint }}
          title={d.not_counted_reason ?? (lvl.counts ? 'Counted in the forecast' : 'Not counted until verified')}>
          {fmtDemand(d.weighted_gbps, d.weighted_fp)}
          {d.not_counted_reason && <div style={{ ...sub, fontWeight: 400, textDecoration: 'none', textAlign: 'right' }}>{d.not_counted_reason}</div>}
        </div>
        <div role="cell"><LevelCell t={t} d={d} a={a} /></div>
        <div role="cell" style={{ textAlign: 'center' }}><CountToggle t={t} d={d} a={a} /></div>
      </div>
      {override && <OverrideEditor t={t} d={d} a={a} onClose={() => setOverride(false)} />}
    </div>
  )
}
