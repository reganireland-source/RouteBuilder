/**
 * FeasibilityPreview — what the CRM import page shows when the file is the "EPL Opportunities flat file" (one row per
 * Engineering feasibility; docs/routeforecaster/feasibility-import.md): the three-stage pipe, then the feasibility rows, how the
 * cable paths read, the node codes that map and do not, the bandwidth, the status, and the order types that count.
 * The import itself is flat (feasibility-import.md §9): the preview states what it will and will not do. Also the progress of a big
 * file's background import, in case the server still runs one.
 */
// Used by: ImportTab, after a file is read and before it is applied. Nothing is saved by this page.
// The one idea: the numbers describe what is in the file and where its opportunities will land in the
// pipe. Reading paths and bandwidth into solutions happens after the import, in auto-enrichment.
import type { ImportJob, ImportPreview, PipeStage } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn } from '../fullViewChrome'
import { CODE_FONT } from './SegmentChain'
import { PIPE, PIPE_ORDER, pipeColor } from './forecastUi'

type T = ReturnType<typeof useTheme>
// How many of the unmapped node codes to list. The full list is on the Unmapped Node Codes page.
const TOP_CODES = 10
// Numbers with thousands separators.
const n = (v: number): string => v.toLocaleString()

// Small helpers for this page: a caption, a card, a label-and-number line and a grey note.
function Title({ t, children }: { t: T; children: React.ReactNode }) {
  return <div style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{children}</div>
}

function Card({ t, title, children }: { t: T; title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} style={{ flex: '1 1 230px', minWidth: 0, padding: 12, borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}`, display: 'flex', flexDirection: 'column', gap: 5 }}>
      <Title t={t}>{title}</Title>
      {children}
    </section>
  )
}

function Line({ t, label, value, tone }: { t: T; label: string; value: number; tone?: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, color: t.text }}>
      <span style={{ color: t.textMuted }}>{label}</span>
      <b style={{ color: tone ?? t.text, fontVariantNumeric: 'tabular-nums' }}>{n(value)}</b>
    </div>
  )
}

function Note({ t, children }: { t: T; children: React.ReactNode }) {
  return <div style={{ fontSize: 11.5, color: t.textFaint }}>{children}</div>
}

// The three pipe stages as big numbers. PIPE_ORDER and the colours come from forecastUi (orange for a
// lead we found, blue for a CRM opportunity, green for a CRM opportunity with feasibility).
function Tiles({ t, stages }: { t: T; stages: Record<PipeStage, number> }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
      {PIPE_ORDER.map(s => {
        const c = pipeColor(t, s)
        return (
          <div key={s} style={{ padding: '10px 12px', borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}`, borderTop: `3px solid ${c}`, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: c }}>{PIPE[s].label}</span>
            <span style={{ fontSize: 28, fontWeight: 800, color: t.text, fontVariantNumeric: 'tabular-nums', lineHeight: 1.15 }}>{n(stages[s] ?? 0)}</span>
            <span style={{ fontSize: 11.5, color: t.textMuted }}>{PIPE[s].line}</span>
          </div>
        )
      })}
    </div>
  )
}

// Node codes are the short PoP codes used in the feasibility paths (like SYEQ). A code we cannot
// match to one of our nodes is 'unmapped'. They are saved to a list on apply so someone can map them later.
function Codes({ t, codes, onReview }: { t: T; codes: NonNullable<ImportPreview['codes']>; onReview: () => void }) {
  const top = [...codes.unmapped].sort((a, b) => b.uses - a.uses).slice(0, TOP_CODES)
  return (
    <Card t={t} title="Node codes">
      <Line t={t} label="Distinct codes" value={codes.distinct} />
      <Line t={t} label="Mapped to a node" value={codes.mapped} tone={t.green} />
      <Line t={t} label="Unmapped" value={codes.unmapped.length} tone={codes.unmapped.length > 0 ? t.orange : undefined} />
      {top.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 1, marginTop: 2 }}>
          <Note t={t}>Most used unmapped codes</Note>
          {top.map(c => (
            <div key={c.code} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, color: t.text }}>
              <span style={{ fontFamily: CODE_FONT, overflowWrap: 'anywhere' }}>{c.code}</span>
              <span style={{ color: t.textMuted, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{n(c.uses)} {c.uses === 1 ? 'use' : 'uses'}</span>
            </div>
          ))}
        </div>
      )}
      <Note t={t}>Unmapped codes are stored in the Unmapped Node Codes list when you apply.</Note>
      <button type="button" onClick={onReview} style={{ ...iconBtn(t, t.blue), alignSelf: 'flex-start' }}>Review unmapped codes</button>
    </Card>
  )
}

/** "Renewal 164 · Reconfiguration 12", biggest first. */
function counts(rec: Record<string, number>): string {
  return Object.entries(rec).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${n(v)}`).join(' · ')
}

// Only some order types are new demand. Renewals, reconfigurations, commercial changes and
// relocations are imported for history and counted as zero.
function OrderTypes({ t, o }: { t: T; o: NonNullable<ImportPreview['order_types']> }) {
  const yes = counts(o.counted), no = counts(o.not_counted)
  return (
    <Card t={t} title="Order types">
      <div style={{ fontSize: 12, color: t.text }}><b>Counted as new demand:</b> {yes || 'none'}</div>
      <div style={{ fontSize: 12, color: t.text }}><b>Imported but not counted:</b> {no || 'none'}</div>
      <Note t={t}>Renewals, reconfigurations, commercial changes and relocations are kept for history; they add no new demand.</Note>
    </Card>
  )
}

/** What applying this file does and does not do — the import is flat; the reading is a separate, later step. */
// The import is 'flat': it copies the CRM rows in and does not read them. Turning the path and
// bandwidth text into solutions is a separate step afterwards (auto-enrichment, BR-19).
function FlatNote({ t }: { t: T }) {
  return (
    <div role="note" style={{ padding: '9px 12px', borderRadius: 8, border: `1px solid ${t.blue}55`, background: t.blue + '10', fontSize: 12, color: t.text }}>
      <b>Imports the CRM data as it is — no solutions are created yet; auto-enrichment reads them afterwards.</b>
      {' '}Applying keeps every CRM field, the status and each feasibility's codes and path text, stores the node codes below, and queues the opportunities
      that need reading. Nothing an architect has verified is touched. The paths and bandwidth below are what auto-enrichment will find in this file.
    </div>
  )
}

// Pure display. All the numbers come from the server's preview of the uploaded file (p), nothing
// is worked out here. Each block is optional because older or smaller previews may lack some of them.
export function FeasibilityPreview({ p, onReviewCodes }: { p: ImportPreview; onReviewCodes: () => void }) {
  const t = useTheme()
  const { stages, feasibilities: f, paths, codes, bandwidth, status, order_types: orders } = p
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <FlatNote t={t} />
      <Title t={t}>Pipe — where the opportunities in this file land</Title>
      {stages && <Tiles t={t} stages={stages} />}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {f && (
          <Card t={t} title="Feasibility rows">
            <Line t={t} label="Rows" value={f.rows} />
            <Line t={t} label="With a cable path" value={f.with_path} />
            <Line t={t} label="With both PoPs" value={f.with_both_pops} />
            <Line t={t} label="Empty" value={f.empty} tone={f.empty > 0 ? t.textFaint : undefined} />
          </Card>
        )}
        {paths && (
          <Card t={t} title="Cable paths">
            <Line t={t} label="Plain (system, segment)" value={paths.plain} />
            <Line t={t} label="Sequence (+)" value={paths.sequence} />
            <Line t={t} label="Alternates (/)" value={paths.alternates} />
            <Line t={t} label="Node-level notation" value={paths.node_level} />
            <Line t={t} label="Resolved" value={paths.resolved} tone={t.green} />
            <Line t={t} label="Unresolved" value={paths.unresolved} tone={paths.unresolved > 0 ? t.orange : undefined} />
            <Note t={t}>A path that does not resolve is kept as text on the feasibility, never guessed.</Note>
          </Card>
        )}
        {codes && <Codes t={t} codes={codes} onReview={onReviewCodes} />}
        {bandwidth && (
          <Card t={t} title="Bandwidth">
            <Line t={t} label="Readable" value={bandwidth.readable} tone={t.green} />
            <Line t={t} label="Unknown" value={bandwidth.unknown} tone={bandwidth.unknown > 0 ? t.orange : undefined} />
            <Note t={t}>Opportunities with no readable bandwidth import with no solution and are not counted until one is added.</Note>
          </Card>
        )}
        {status && (
          <Card t={t} title="Status">
            <Line t={t} label="Open" value={status.open} />
            <Line t={t} label="Won" value={status.won} tone={t.green} />
            <Line t={t} label="Lost" value={status.lost} tone={t.textFaint} />
            <Note t={t}>Lost opportunities are imported for history and never counted.</Note>
          </Card>
        )}
        {orders && <OrderTypes t={t} o={orders} />}
      </div>
    </div>
  )
}

// ── A big file's background import (the import is flat and fast; kept in case the server still runs one) ──

// Progress bar for a background import. Shown only if the server reports a running job.
// share is a percent, capped at 100 and 0 when we do not know the total yet. The bar is scaled with
// a transform, not a width, so it animates smoothly.
export function JobProgress({ job }: { job: ImportJob }) {
  const t = useTheme()
  const share = job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0
  if (job.state === 'failed') {
    return <div role="alert" style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.red}66`, background: t.red + '10', fontSize: 12, color: t.red }}>⚠ The import failed{job.error ? `: ${job.error}` : '.'}</div>
  }
  return (
    <div role="status" style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <b style={{ fontSize: 12, color: t.text }}>Importing in the background…</b>
      <div role="progressbar" aria-label="Import progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={share} style={{ height: 8, borderRadius: 4, background: t.bgDeep, overflow: 'hidden' }}>
        <div style={{ width: '100%', height: '100%', background: t.blue, transform: `scaleX(${share / 100})`, transformOrigin: 'left', transition: 'transform 0.4s' }} />
      </div>
      <span style={{ fontSize: 11.5, color: t.textMuted }}>{job.stage || 'Starting'}{job.total > 0 ? ` — ${n(job.done)} of ${n(job.total)}` : ''}</span>
    </div>
  )
}
