/**
 * SolutionParser — type a solution in plain words and watch it being built; then create it and generate circuits.
 *
 *   "Singapore to Tokyo 2 x 100G protected IRU Q3 2027 via Guam avoiding Hong Kong, no Russia, lowest latency"
 *
 * Read ON EVERY KEYSTROKE, in the browser, by the same rule-based engine as the CRM import and the Enrichment Wizard
 * (utils/solutionText.ts — no AI, no LLM, no request): places at every level (PoP, city), cable systems and segments,
 * via / avoid cues, protection and diversity types, hop limits, objective, RFS, price. The live card shows the solution as
 * it stands — each thing read with how sure the reading was — and what is still missing. When it is ready, "Create" makes
 * the solution (verified by you) and the standard circuit generation opens on it with the routing constraints applied;
 * "Edit details first" takes a snapshot into the full form for anything the words cannot say.
 */
// Where it sits: opened from a deal's Solutions area in RouteForecaster (OpportunityEditor.tsx),
// open by default. It owns only the text box and a few bits of screen state. The reading itself is
// utils/solutionText.ts (the browser copy of the rule-based engine in
// backend/app/forecast/wizard.py), the chips are RoutingChips.tsx, and the "edit first" form is
// SolutionForm from SolutionCard.tsx. Creating a solution is done by the parent through `onCreate`,
// which then opens circuit generation on it.
//
// The one idea: nothing is sent to the server while you type. Every keystroke re-reads the whole
// text in the browser, and the card below the box is just a picture of that reading. Only "Create"
// talks to the server, and a solution made this way is stored as verified by you (BR-20), because a
// person looked at it.
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { AliasRule, ForecastSolutionInput, ParsedSolution, WizardConfidence } from '../../types'
import { NO_ROUTING } from '../../types'
import { useTheme } from '../../theme'
import { Gazetteer, parseSolutionLines } from '../../utils/solutionText'
import { iconBtn } from '../fullViewChrome'
import { COMMERCIAL_LABEL, commercialOf, errText, fmtGbps } from './forecastUi'
import { RoutingChips } from './RoutingChips'
import { blankSolution, SolutionForm } from './SolutionCard'
import type { SolutionFormCtx } from './SolutionCard'
import { useFetch } from './useFetch'

// The theme object's type, so the helper components below can be given the colours.
type T = ReturnType<typeof useTheme>

// Shown as clickable examples while the box is empty, so a new person sees what to type.
const EXAMPLES = [
  'Singapore to Tokyo 2 x 100G protected IRU Q3 2027',
  'Perth to Los Angeles 400G via Hawaii avoid China and Russia',
  'Sydney to Singapore 100G wet diverse max 2 wet hops lowest latency',
  'Hong Kong to Los Angeles dark fibre 2 FP avoid APG',
]

// Turns a reading into the body the create call wants. It starts from a blank solution and fills in
// what was read. Routing is merged over NO_ROUTING so every constraint list exists even when empty.
function toInput(p: ParsedSolution): ForecastSolutionInput {
  return {
    ...blankSolution(), name: p.name, a_end: p.a_end.endpoint, z_end: p.z_end.endpoint, service_type: p.service_type,
    bandwidth_gbps: p.bandwidth_gbps, spectrum_fraction: p.spectrum_fraction, quantity: p.quantity,
    protected: p.protected, commercial: commercialOf(p.commercial), rfs_quarter: p.rfs_quarter, target_price: p.target_price,
    routing: { ...NO_ROUTING, ...p.routing },
  }
}

// The size as shown in the card: lit as "100G × 2", dark fibre as a pair count, spectrum as a share
// of a fibre pair.
function sizeText(p: ParsedSolution): string {
  if (p.service_type === 'fibre') return `dark fibre · ${p.quantity} FP`
  if (p.service_type === 'spectrum') return `spectrum · ${Math.round((p.spectrum_fraction ?? 0) * 100)}% of a fibre pair`
  return p.bandwidth_gbps ? `${fmtGbps(p.bandwidth_gbps)} × ${p.quantity}` : 'size not found'
}

/** What still stops it being created. */
function missing(p: ParsedSolution): string[] {
  const out: string[] = []
  if (!p.a_end.endpoint) out.push('the A end')
  if (!p.z_end.endpoint) out.push('the Z end')
  if (p.service_type === 'lit' && p.bandwidth_gbps == null) out.push('a size (e.g. 100G)')
  return out
}

// An identity for one reading: the line it came from, its name and both ends. Used as a React key
// and to remember which readings have already been created, so the others stay on screen.
const keyOf = (p: ParsedSolution) => `${p.source_line}|${p.name}|${JSON.stringify(p.a_end.endpoint)}|${JSON.stringify(p.z_end.endpoint)}`

/** How sure a reading was, in words and colour. `optional` fields that were not stated are not alarming. */
function badge(t: T, c: WizardConfidence | undefined, optional: boolean): { text: string; color: string } {
  if (c === 'exact' || c === 'alias') return { text: '✓ read', color: t.green }
  if (c === 'fuzzy') return { text: '≈ check', color: t.orange }
  if (c === 'guessed') return optional ? { text: 'not stated', color: t.textFaint } : { text: 'assumed', color: t.orange }
  return optional ? { text: 'not stated', color: t.textFaint } : { text: 'needed', color: t.red }
}

export function SolutionParser({ ctx, defaultQuarter, onCreate, onClose, focus = false }: {
  ctx: SolutionFormCtx
  defaultQuarter: string | null
  /** Put the cursor in the box straight away (when the person opened the parser themselves). */
  focus?: boolean
  /** Create the (checked) solution; the editor then opens circuit generation on it. */
  onCreate: (body: ForecastSolutionInput) => Promise<void>
  onClose: () => void
}) {
  // State. `text` is the box. `idx` is which reading is selected when the text has several lines
  // (it goes back to 0 when the text changes). `created` holds keys of readings already made, so
  // they drop out of the list. `editing` is a snapshot handed to the full form (`run` is only a
  // key, so the form starts fresh each time Edit is pressed). `busy` and `error` belong to the
  // create call.
  const t = useTheme()
  const [text, setText] = useState('')
  const [idx, setIdx] = useState(0)
  const [created, setCreated] = useState<string[]>([])
  const [editing, setEditing] = useState<{ run: number; initial: ForecastSolutionInput } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  // Put the cursor in the box only when the person opened the parser themselves (the `focus` prop).
  useEffect(() => { if (focus) box.current?.focus() }, [focus])

  // Words people have taught the CRM wizard ("SG3" = this PoP) work here too, if this user may read them.
  const { data: rules } = useFetch<AliasRule[]>(() => api.getAliasRules().catch(() => [] as AliasRule[]), [])
  // Building the gazetteer goes through every node, so it is kept and rebuilt only when the network
  // data or the taught rules change. Typing does not rebuild it.
  const gaz = useMemo(() => new Gazetteer({
    nodes: ctx.nodes, sites: ctx.sites, systems: Object.values(ctx.systemsById), segments: ctx.segments, rules: rules ?? [],
  }), [ctx.nodes, ctx.sites, ctx.systemsById, ctx.segments, rules])
  // Read on every keystroke: a few hundred microseconds of string matching, no request.
  const parsed = useMemo(() => parseSolutionLines(text, gaz, defaultQuarter), [text, gaz, defaultQuarter])
  // Readings that have not been created yet. After creating one of several lines, the rest stay.
  const proposals = parsed.proposals.filter(p => !created.includes(keyOf(p)))
  // The reading shown in the card. The index is clamped because the list gets shorter as readings
  // are created or the text changes.
  const p = proposals[Math.min(idx, proposals.length - 1)]

  // Create one solution. Both the card's Create button and the edit form's Save come here, `source`
  // is the reading it came from. On success: if that was the last reading the box is cleared so the
  // parser is ready for the next solution, otherwise only that reading is marked created. The
  // parser stays open either way. A failure shows the server's message under the box.
  async function create(body: ForecastSolutionInput, source: ParsedSolution) {
    setBusy(true); setError(null)
    try {
      await onCreate(body)
      setEditing(null)
      if (proposals.length <= 1) { setText(''); setCreated([]); setIdx(0) }        // ready for the next solution — the parser stays open
      else setCreated(c => [...c, keyOf(source)])
    } catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 14, borderRadius: 8, border: `2px solid ${t.blue}99`, background: t.blue + '0d' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 15, color: t.text }}>✎ Describe a solution</b>
        <span style={{ fontSize: 11.5, color: t.textFaint, flex: 1, minWidth: 220 }}>
          Type a solution in plain words and it is built as you type — places (city, PoP), size, protection, via / avoid cables, systems, segments and countries. Rule-based: no AI is used.
        </span>
        <button type="button" onClick={onClose} aria-label="Close the solution parser" style={{ ...iconBtn(t), padding: '2px 9px' }}>×</button>
      </div>
      <textarea ref={box} value={text} onChange={e => { setText(e.target.value); setIdx(0) }} rows={3} aria-label="Solution in plain words"
        placeholder="e.g. Singapore to Tokyo 2 x 100G protected via Guam avoiding Hong Kong, Q3 2027 — one solution per line"
        style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 6, border: `1px solid ${t.border}`, background: t.bgDeep, color: t.text, fontFamily: 'inherit', fontSize: 13, resize: 'vertical' }} />
      {!text.trim() && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: t.textFaint }}>Try:</span>
          {EXAMPLES.map(e => (
            <button key={e} type="button" onClick={() => setText(e)}
              style={{ background: 'none', border: `1px solid ${t.border}`, borderRadius: 12, padding: '2px 9px', color: t.textMuted, cursor: 'pointer', fontSize: 11, fontFamily: 'inherit' }}>{e}</button>
          ))}
        </div>
      )}
      {error && <div role="alert" style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}

      <div aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {text.trim() && parsed.unread.length > 0 && !p && (
          <div style={{ fontSize: 12, color: t.textFaint }}>No place found yet — say it like “Singapore to Tokyo 100G”.</div>
        )}
        {proposals.length > 1 && (
          <div role="tablist" aria-label="Solutions read" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {proposals.map((q, i) => (
              <button key={keyOf(q)} type="button" role="tab" aria-selected={q === p} onClick={() => setIdx(i)}
                style={{ ...iconBtn(t, q === p ? t.blue : undefined), padding: '3px 10px', fontSize: 11.5 }}>{i + 1}. {q.name}</button>
            ))}
          </div>
        )}
        {p && !editing && <LiveSolution t={t} p={p} ctx={ctx} busy={busy}
          onCreate={() => void create(toInput(p), p)} onEdit={() => setEditing({ run: Date.now(), initial: toInput(p) })} />}
        {p && editing && (
          <div style={{ padding: 12, borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgDeep }}>
            <div style={{ fontSize: 12, color: t.textMuted, marginBottom: 8 }}>
              Editing a snapshot of what was read. <b style={{ color: t.text }}>Create</b> marks the solution <b style={{ color: t.text }}>verified by you</b>, then circuit options are generated with the routing constraints.
            </div>
            <SolutionForm key={editing.run} ctx={ctx} initial={editing.initial} saveLabel="Create solution and find circuits" onCancel={() => setEditing(null)} onSave={b => create(b, p)} />
          </div>
        )}
      </div>
    </div>
  )
}

/** The solution as it stands: what was read (and how sure), the routing, what is missing — and the way to create it. */
function LiveSolution({ t, p, ctx, busy, onCreate, onEdit }: {
  t: T; p: ParsedSolution; ctx: SolutionFormCtx; busy: boolean; onCreate: () => void; onEdit: () => void
}) {
  // Create is only enabled when nothing is missing. Everything else (assumed values, warnings) does
  // not block it, but is shown so the person can see it.
  const gaps = missing(p)
  const ready = gaps.length === 0
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, padding: 12, borderRadius: 8, border: `1px solid ${ready ? t.green + '88' : t.border}`, background: t.bgDeep }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13.5, color: t.text }}>{p.name || 'Your solution'}</b>
        <span style={{ fontSize: 11, color: t.textFaint }}>building as you type</span>
      </div>
      <ReadSummary t={t} p={p} />
      {(p.routing_read ?? []).filter(c => c.what === 'landing').map(c => <div key={c.id} style={{ fontSize: 12, color: t.textMuted }}>↳ {c.label}</div>)}
      {(p.routing_read?.length ?? 0) > 0 && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Routing</span>
          <RoutingChips routing={{ ...NO_ROUTING, ...p.routing }} lookups={ctx} />
        </div>
      )}
      {(p.unresolved ?? []).map(u => <div key={u} style={{ fontSize: 12, color: t.orange }}>⚠ {u}</div>)}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" onClick={onCreate} disabled={!ready || busy} style={{ ...iconBtn(t, ready ? t.green : undefined), opacity: ready && !busy ? 1 : 0.5 }}>
          {busy ? 'Creating…' : 'Create solution and find circuits'}
        </button>
        <button type="button" onClick={onEdit} style={iconBtn(t)}>Edit details first</button>
        <span style={{ fontSize: 11.5, color: ready ? t.green : t.textFaint }}>
          {ready ? '✓ Ready — created as verified by you; circuit options follow, with this routing applied.' : `Still needs ${gaps.join(', ')}.`}
        </span>
      </div>
    </div>
  )
}

/** What was read, one line each, with how sure the reading was. */
function ReadSummary({ t, p }: { t: T; p: ParsedSolution }) {
  // For a place that was only matched approximately (a misspelling), say what text it was matched
  // from so the person can check it.
  const fuzzyNote = (e: ParsedSolution['a_end']) => (e.confidence === 'fuzzy' && e.matched ? `from “${e.matched}”` : undefined)
  // One line per thing read. `optional` rows (quantity, protection, commercial, RFS) show "not
  // stated" when nothing was said, instead of a red "needed" (see `badge`).
  const rows: { label: string; value: string; conf?: WizardConfidence; optional?: boolean; note?: string }[] = [
    { label: 'A end', value: p.a_end.label ?? 'not found', conf: p.a_end.confidence, note: fuzzyNote(p.a_end) },
    { label: 'Z end', value: p.z_end.label ?? 'not found', conf: p.z_end.confidence, note: fuzzyNote(p.z_end) },
    { label: 'Size', value: sizeText(p), conf: p.confidence.size },
    { label: 'Quantity', value: String(p.quantity), conf: p.confidence.quantity, optional: true },
    { label: 'Protection', value: protectionText(p), conf: p.confidence.protected, optional: true },
    { label: 'Commercial', value: p.commercial === 'unknown' ? 'Lease (the default — not stated)' : COMMERCIAL_LABEL[p.commercial], conf: p.confidence.commercial, optional: true },
    { label: 'RFS', value: p.rfs_quarter ?? 'not stated', conf: p.confidence.rfs_quarter, optional: true, note: p.confidence.rfs_quarter === 'guessed' ? 'the deal’s close quarter' : undefined },
  ]
  // These two only appear when the text had them.
  if (p.target_price != null) rows.push({ label: 'Target price', value: String(p.target_price), conf: 'exact' })
  if (p.systems_hint.length) rows.push({ label: 'Prefers', value: p.systems_hint.join(', '), conf: 'exact', note: 'a preference, not a rule' })
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '4px 18px' }} aria-label="What was read">
      {rows.map(r => {
        const b = badge(t, r.conf, !!r.optional)
        return (
          <div key={r.label} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5 }}>
            <span style={{ width: 82, color: t.textFaint, fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{r.label}</span>
            <span style={{ color: t.text, flex: 1, minWidth: 0 }}>{r.value}{r.note && <span style={{ color: t.textFaint }}> · {r.note}</span>}</span>
            <span style={{ color: b.color, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{b.text}</span>
          </div>
        )
      })}
    </div>
  )
}

// "unprotected", "protected", or "protected · wet diversity" when a diversity type was asked for.
function protectionText(p: ParsedSolution): string {
  if (!p.protected) return 'unprotected'
  const d = p.routing?.diversity
  return d ? 'protected · ' + d.replace(/_/g, ' ') + ' diversity' : 'protected'
}
