/**
 * UnmappedCodesTab — the Unmapped Node Codes list (docs/routeforecaster/feasibility-import.md §6–7).
 * Forecasting Management and InfraDev NDA only.
 *
 * The feasibility import reads PoP node codes from Engineering's feasibilities. A code that is none of our node ids, an alias
 * rule, or an earlier resolution lands here, open, with how often it is used and the opportunities that use it. Each code is
 * resolved one of three ways (or reopened):
 *
 *   Target Site    link it to a place we are not present — the demand counts there as unmet demand
 *   Map to a node  it is a bad or alternate code for a node we have; remembered (an alias rule) for the next import
 *   Error          the code is wrong; it stays unresolved and the opportunity keeps counting at the city pair when the text allows
 *
 * Resolving marks every opportunity that uses the code as waiting for auto-enrichment again (never one an architect has verified);
 * nothing is re-read on the spot. The notice offers "Run auto-enrichment now". The panels open inline under the code, not in a modal.
 */
import { useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { CableNode, ForecastViewer, ResolveCodeInput, TargetSite, UnmappedCode, UnmappedCodeStatus } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { CODE_FONT } from './SegmentChain'
import { TargetSiteForm } from './TargetSiteForm'
import { useFetch } from './useFetch'
import { errText } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Filter = 'open' | 'resolved' | 'all'
type Panel = 'target_site' | 'map' | 'error'
type Run = (body: ResolveCodeInput) => Promise<void>

const FILTERS: { id: Filter; label: string }[] = [{ id: 'open', label: 'Open' }, { id: 'resolved', label: 'Resolved' }, { id: 'all', label: 'All' }]
const DONE: Record<ResolveCodeInput['action'], string> = {
  target_site: 'linked to a Target Site', map: 'mapped to a node', error: 'marked as an error', reopen: 'reopened',
}
const STATUS_TEXT: Record<UnmappedCodeStatus, string> = { open: 'Open', target_site: 'Target Site', mapped: 'Mapped to a node', error: 'Error' }
const NODE_HITS = 8

export const requeuedText = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'opportunity' : 'opportunities'} queued for re-enrichment`
const day = (iso: string): string => iso.slice(0, 10)

/** Nodes whose id, name, city or country contain every word typed — id matches first. */
export function findNodes(nodes: CableNode[], text: string, max = NODE_HITS): CableNode[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const first = words[0]
  const hits = nodes.filter(n => {
    const hay = `${n.id} ${n.name} ${n.city ?? ''} ${n.country}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
  hits.sort((a, b) => Number(b.id.toLowerCase().startsWith(first)) - Number(a.id.toLowerCase().startsWith(first)) || a.id.localeCompare(b.id))
  return hits.slice(0, max)
}

// ── The page ─────────────────────────────────────────────────────────────────

export function UnmappedCodesTab({ viewer, nodes, sites, onSites, onOpenDeal, onCount, onEnrichment }: {
  viewer: ForecastViewer
  nodes: CableNode[]
  sites: TargetSite[]
  onSites: (s: TargetSite[]) => void
  onOpenDeal: (id: string) => void
  /** The open count changed (the badge on the navigation). */
  onCount: (n: number | null) => void
  /** Go to the Auto-enrichment page (after "Run auto-enrichment now" started a run). */
  onEnrichment: () => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const allowed = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const [filter, setFilter] = useState<Filter>('open')
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const [version, setVersion] = useState(0)
  const [notice, setNotice] = useState<{ text: string; requeued: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const { data, error, loading } = useFetch(allowed ? () => api.getUnmappedCodes(filter, q) : null, [filter, q, version])
  const nodesById = useMemo(() => Object.fromEntries(nodes.map(n => [n.id, n])), [nodes])
  const sitesById = useMemo(() => Object.fromEntries(sites.map(s => [s.id, s])), [sites])

  function search(v: string) {
    setDraft(v)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setQ(v), 300)
  }

  async function resolve(code: string, body: ResolveCodeInput) {
    const r = await api.resolveUnmappedCode(code, body)
    setNotice({ text: `${code} ${DONE[body.action]}`, requeued: r.requeued })
    setVersion(v => v + 1)
    api.getUnmappedCodes('open', '', 1).then(c => onCount(c.counts.open)).catch(() => undefined)
  }

  if (!allowed) {
    return <div style={scrollerStyle(phone)}><div style={{ fontSize: 12.5, color: t.textMuted }}>Unmapped Node Codes are for Forecasting Management and InfraDev NDA.</div></div>
  }
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 1000 }}>
        <div style={{ fontSize: 12.5, color: t.text }}>
          PoP codes that came in on feasibilities and are none of our nodes. Until a code is resolved, an opportunity that uses it cannot be placed on our network.
          Link a code to a <b>Target Site</b> (a place we are not present — the demand counts as unmet), <b>map it to a node</b> we have (a bad or alternate code,
          remembered for the next import), or mark it an <b>error</b>. Every opportunity that uses the code is queued for re-enrichment; one an architect has verified is never changed.
        </div>
        <Toolbar t={t} filter={filter} onFilter={setFilter} counts={data?.counts ?? null} draft={draft} onSearch={search} />
        {notice && <Notice t={t} text={notice.text} requeued={notice.requeued} onRun={onEnrichment} />}
        {error && (
          <div role="alert" style={{ fontSize: 12, color: t.red, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>⚠ {error}</span>
            <button type="button" onClick={() => setVersion(v => v + 1)} style={iconBtn(t)}>Try again</button>
          </div>
        )}
        <CodeList t={t} data={data?.items ?? null} loading={loading} filter={filter} q={q}
          ctx={{ nodes, nodesById, sites, sitesById, onSites, onOpenDeal, resolve }} />
      </div>
    </div>
  )
}

/** The line after a resolution: what was done, how many opportunities are now waiting, and the way to run the enrichment. */
function Notice({ t, text, requeued, onRun }: { t: T; text: string; requeued: number; onRun: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function run() {
    setBusy(true); setError(null)
    try {
      await api.startEnrichment({ scope: 'pending' })
      onRun()
    } catch (e) { setError(errText(e)); setBusy(false) }
  }
  return (
    <div role="status" style={{ fontSize: 12, color: t.text, padding: '7px 10px', borderRadius: 6, border: `1px solid ${t.green}66`, background: t.green + '12', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ color: t.green }}>✓ {text} — {requeuedText(requeued)}.</span>
      {requeued > 0 && <button type="button" disabled={busy} onClick={() => void run()} style={iconBtn(t, t.blue)}>{busy ? 'Starting…' : 'Run auto-enrichment now'}</button>}
      {requeued > 0 && <button type="button" onClick={onRun} style={iconBtn(t)}>Open Auto-enrichment</button>}
      {error && <span role="alert" style={{ color: t.red }}>⚠ {error}</span>}
    </div>
  )
}

interface RowCtx {
  nodes: CableNode[]
  nodesById: Record<string, CableNode>
  sites: TargetSite[]
  sitesById: Record<string, TargetSite>
  onSites: (s: TargetSite[]) => void
  onOpenDeal: (id: string) => void
  resolve: (code: string, body: ResolveCodeInput) => Promise<void>
}

function Toolbar({ t, filter, onFilter, counts, draft, onSearch }: {
  t: T; filter: Filter; onFilter: (f: Filter) => void; counts: Record<UnmappedCodeStatus, number> | null; draft: string; onSearch: (v: string) => void
}) {
  const resolved = counts ? counts.target_site + counts.mapped + counts.error : null
  const shown: Record<Filter, number | null> = { open: counts?.open ?? null, resolved, all: counts && resolved != null ? counts.open + resolved : null }
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
      <div role="group" aria-label="Show codes" style={{ display: 'flex', gap: 6 }}>
        {FILTERS.map(f => (
          <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}
            style={{ ...iconBtn(t, filter === f.id ? t.blue : undefined), fontWeight: filter === f.id ? 800 : 600 }}>
            {f.label}{shown[f.id] != null && <span style={{ marginLeft: 6, fontVariantNumeric: 'tabular-nums' }}>{shown[f.id]!.toLocaleString()}</span>}
          </button>
        ))}
      </div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: t.textFaint, flex: '1 1 200px', maxWidth: 360 }}>
        <span>Search</span>
        <input type="search" value={draft} onChange={e => onSearch(e.target.value)} placeholder="a code, or part of one" style={{ ...inputStyle(t), fontFamily: CODE_FONT }} />
      </label>
    </div>
  )
}

function emptyText(filter: Filter, q: string): string {
  if (q.trim()) return `No codes match "${q.trim()}".`
  if (filter === 'open') return 'No unmapped node codes. Every code on the feasibilities imported so far is mapped to a node, a Target Site or marked as an error — or no feasibility file has been imported yet.'
  if (filter === 'resolved') return 'Nothing has been resolved yet.'
  return 'No node codes yet. They appear here when a feasibility file is imported.'
}

function CodeList({ t, data, loading, filter, q, ctx }: { t: T; data: UnmappedCode[] | null; loading: boolean; filter: Filter; q: string; ctx: RowCtx }) {
  if (data === null) return <div style={{ fontSize: 12, color: t.textFaint }}>{loading ? 'Loading…' : ''}</div>
  if (data.length === 0) {
    return <div style={{ padding: 20, fontSize: 12.5, color: t.textFaint, border: `1px dashed ${t.border}`, borderRadius: 8, opacity: loading ? 0.6 : 1 }}>{emptyText(filter, q)}</div>
  }
  return (
    <div role="list" aria-label="Unmapped node codes" aria-busy={loading} style={{ display: 'flex', flexDirection: 'column', gap: 8, opacity: loading ? 0.6 : 1 }}>
      {data.map(item => <CodeCard key={item.code} t={t} item={item} ctx={ctx} />)}
    </div>
  )
}

// ── One code ─────────────────────────────────────────────────────────────────

function statusColor(t: T, s: UnmappedCodeStatus): string {
  return { open: t.orange, target_site: t.blue, mapped: t.green, error: t.textMuted }[s]
}

function nodeText(id: string | null | undefined, nodesById: Record<string, CableNode>): string {
  if (!id) return 'a node'
  const n = nodesById[id]
  return n ? `${n.id} · ${n.name}` : id
}

function siteText(id: string | null | undefined, sitesById: Record<string, TargetSite>): string {
  if (!id) return 'a Target Site'
  const s = sitesById[id]
  return s ? `${s.id} · ${s.name}` : id
}

/** "Mapped to node SIN2 · Singapore", "Target Site TGT-SG-… · Equinix SG3", "Marked as an error". */
export function describeResolution(item: UnmappedCode, ctx: Pick<RowCtx, 'nodesById' | 'sitesById'>): string {
  const r = item.resolution
  if (!r) return STATUS_TEXT[item.status]
  if (r.action === 'map') return `Mapped to node ${nodeText(r.node_id, ctx.nodesById)}`
  if (r.action === 'target_site') return `Linked to Target Site ${siteText(r.target_site_id, ctx.sitesById)}`
  return 'Marked as an error'
}

function CodeCard({ t, item, ctx }: { t: T; item: UnmappedCode; ctx: RowCtx }) {
  const [panel, setPanel] = useState<Panel | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isOpen = item.status === 'open'

  const run: Run = async body => {
    setBusy(true); setError(null)
    try { await ctx.resolve(item.code, body); setPanel(null) }
    catch (e) { setError(errText(e)) }
    finally { setBusy(false) }
  }
  const toggle = (p: Panel) => { setError(null); setPanel(panel === p ? null : p) }

  return (
    <div role="listitem" style={{ padding: '10px 12px', borderRadius: 8, border: `1px solid ${t.border}`, background: t.bgCard, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <span style={{ fontFamily: CODE_FONT, fontSize: 15, fontWeight: 800, color: t.text, overflowWrap: 'anywhere' }}>{item.code}</span>
            <StatusChip t={t} status={item.status} />
          </div>
          <div style={{ fontSize: 11.5, color: t.textMuted }}>
            {item.uses.toLocaleString()} {item.uses === 1 ? 'use' : 'uses'} · {item.opportunity_count.toLocaleString()} {item.opportunity_count === 1 ? 'opportunity' : 'opportunities'} ·
            {' '}first seen {day(item.first_seen)} · last seen {day(item.last_seen)}
          </div>
          <Opportunities t={t} item={item} onOpenDeal={ctx.onOpenDeal} />
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {isOpen && <OpenActions t={t} panel={panel} onToggle={toggle} />}
          {!isOpen && <button type="button" onClick={() => void run({ action: 'reopen' })} disabled={busy} style={iconBtn(t)} title="Undo this resolution and read the opportunities again">{busy ? 'Reopening…' : 'Reopen'}</button>}
        </div>
      </div>
      {!isOpen && <ResolutionLine t={t} item={item} ctx={ctx} />}
      {!isOpen && error && <div role="alert" style={{ fontSize: 11.5, color: t.red }}>⚠ {error}</div>}
      {isOpen && panel && <ActionPanel t={t} code={item.code} panel={panel} ctx={ctx} busy={busy} error={error} run={run} onCancel={() => { setPanel(null); setError(null) }} />}
    </div>
  )
}

function StatusChip({ t, status }: { t: T; status: UnmappedCodeStatus }) {
  const c = statusColor(t, status)
  return <span style={{ fontSize: 11, fontWeight: 800, padding: '0 6px', borderRadius: 3, color: c, border: `1px solid ${c}77`, background: c + '14', whiteSpace: 'nowrap' }}>{STATUS_TEXT[status]}</span>
}

function Opportunities({ t, item, onOpenDeal }: { t: T; item: UnmappedCode; onOpenDeal: (id: string) => void }) {
  const more = item.opportunity_count - item.opportunities.length
  if (item.opportunities.length === 0) return null
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 10px', alignItems: 'baseline', fontSize: 12 }}>
      {item.opportunities.map(o => (
        <button key={o.id} type="button" onClick={() => onOpenDeal(o.id)} title={`Open ${o.name}`}
          style={{ background: 'none', border: 'none', padding: '2px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: t.blue, textDecoration: 'underline', textAlign: 'left', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {o.name}
        </button>
      ))}
      {more > 0 && <span style={{ fontSize: 11.5, color: t.textFaint }}>+ {more.toLocaleString()} more</span>}
    </div>
  )
}

function OpenActions({ t, panel, onToggle }: { t: T; panel: Panel | null; onToggle: (p: Panel) => void }) {
  const items: { id: Panel; label: string; title: string }[] = [
    { id: 'target_site', label: 'Target Site', title: 'A place we are not present: the demand counts as unmet demand there' },
    { id: 'map', label: 'Map to a node', title: 'A bad or alternate code for a node we have' },
    { id: 'error', label: 'Error', title: 'This code is wrong' },
  ]
  return (
    <>
      {items.map(i => (
        <button key={i.id} type="button" aria-expanded={panel === i.id} aria-pressed={panel === i.id} title={i.title} onClick={() => onToggle(i.id)}
          style={iconBtn(t, panel === i.id ? t.blue : undefined)}>{i.label}…</button>
      ))}
    </>
  )
}

function ResolutionLine({ t, item, ctx }: { t: T; item: UnmappedCode; ctx: RowCtx }) {
  const r = item.resolution
  return (
    <div style={{ fontSize: 12, color: t.text, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span><b>{describeResolution(item, ctx)}</b>{r && <span style={{ color: t.textMuted }}> · by {r.by} · {day(r.at)}</span>}</span>
      {r?.note && <span style={{ color: t.textMuted, fontStyle: 'italic' }}>“{r.note}”</span>}
    </div>
  )
}

// ── The inline panels ────────────────────────────────────────────────────────

interface PanelProps { t: T; busy: boolean; error: string | null; run: Run; onCancel: () => void }

function ActionPanel({ t, code, panel, ctx, busy, error, run, onCancel }: PanelProps & { code: string; panel: Panel; ctx: RowCtx }) {
  const common = { t, busy, error, run, onCancel }
  if (panel === 'target_site') return <SitePanel {...common} code={code} sites={ctx.sites} onSites={ctx.onSites} />
  if (panel === 'map') return <MapPanel {...common} code={code} nodes={ctx.nodes} />
  return <ErrorPanel {...common} code={code} />
}

function PanelFrame({ t, title, hint, actions, error, onCancel, children }: {
  t: T; title: string; hint: string; actions?: React.ReactNode; error: string | null; onCancel: () => void; children: React.ReactNode
}) {
  return (
    <div role="group" aria-label={title} onKeyDown={e => { if (e.key === 'Escape') onCancel() }}
      style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 8, background: t.bgDeep, border: `1px solid ${t.border}` }}>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: t.text }}>{title}</div>
      <div style={{ fontSize: 11.5, color: t.textMuted }}>{hint}</div>
      {children}
      {error && <div role="alert" style={{ fontSize: 11.5, color: t.red }}>⚠ {error}</div>}
      {actions && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}<button type="button" onClick={onCancel} style={iconBtn(t)}>Cancel</button></div>}
    </div>
  )
}

function FieldLabel({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}
      {children}
    </label>
  )
}

function NoteField({ t, value, onChange }: { t: T; value: string; onChange: (v: string) => void }) {
  return (
    <FieldLabel t={t} label="Note (optional)">
      <input value={value} onChange={e => onChange(e.target.value)} placeholder="Why — kept with the resolution"
        style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400, letterSpacing: 0 }} />
    </FieldLabel>
  )
}

const noteOf = (v: string): string | undefined => (v.trim() === '' ? undefined : v.trim())

function SitePanel({ t, code, sites, onSites, busy, error, run, onCancel }: PanelProps & { code: string; sites: TargetSite[]; onSites: (s: TargetSite[]) => void }) {
  const free = sites.filter(s => !s.promoted_to_node_id)
  const [mode, setMode] = useState<'existing' | 'new'>(() => (free.length > 0 ? 'existing' : 'new'))
  const [siteId, setSiteId] = useState('')
  const [note, setNote] = useState('')

  function created(site: TargetSite) {
    onSites([...sites.filter(s => s.id !== site.id), site])
    api.getTargetSites().then(onSites).catch(() => undefined)
    // If linking fails, the new site is already the one picked in the list.
    setSiteId(site.id); setMode('existing')
    void run({ action: 'target_site', target_site_id: site.id })
  }

  const modeBtn = (m: 'existing' | 'new', label: string) => (
    <button type="button" aria-pressed={mode === m} onClick={() => setMode(m)} style={iconBtn(t, mode === m ? t.blue : undefined)}>{label}</button>
  )
  const link = (
    <button type="button" disabled={!siteId || busy} onClick={() => void run({ action: 'target_site', target_site_id: siteId, note: noteOf(note) })}
      style={{ ...iconBtn(t, siteId ? t.green : undefined), opacity: siteId && !busy ? 1 : 0.5 }}>{busy ? 'Linking…' : 'Link to this Target Site'}</button>
  )
  return (
    <PanelFrame t={t} title={`Target Site for ${code}`} error={error} onCancel={onCancel} actions={mode === 'existing' ? link : undefined}
      hint="A place we are not present. The opportunities that use this code then count at that place as unmet demand, and build the case for popping out there.">
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{modeBtn('existing', 'Use an existing Target Site')}{modeBtn('new', 'Create from this code')}</div>
      {mode === 'existing' && (
        <>
          <FieldLabel t={t} label="Target Site">
            <select value={siteId} onChange={e => setSiteId(e.target.value)} style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400, letterSpacing: 0 }}>
              <option value="">{free.length > 0 ? 'Choose a Target Site…' : 'No Target Sites yet — create one from this code'}</option>
              {free.map(s => <option key={s.id} value={s.id}>{s.id} · {s.name} ({[s.city, s.country].filter(Boolean).join(', ')})</option>)}
            </select>
          </FieldLabel>
          <NoteField t={t} value={note} onChange={setNote} />
        </>
      )}
      {mode === 'new' && <TargetSiteForm initialName={code} onCreated={created} onCancel={() => setMode('existing')} />}
    </PanelFrame>
  )
}

function MapPanel({ t, code, nodes, busy, error, run, onCancel }: PanelProps & { code: string; nodes: CableNode[] }) {
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<CableNode | null>(null)
  const [note, setNote] = useState('')
  const hits = useMemo(() => findNodes(nodes, text), [nodes, text])
  const ready = !!picked && !busy
  const go = (
    <button type="button" disabled={!ready} onClick={() => { if (picked) void run({ action: 'map', node_id: picked.id, note: noteOf(note) }) }}
      style={{ ...iconBtn(t, ready ? t.green : undefined), opacity: ready ? 1 : 0.5 }}>{busy ? 'Mapping…' : 'Map to this node'}</button>
  )
  return (
    <PanelFrame t={t} title={`Map ${code} to a node`} error={error} onCancel={onCancel} actions={go}
      hint="A bad or alternate code for a node we have. It is remembered as an alias for the next import, and the opportunities that use it are queued for re-enrichment.">
      <FieldLabel t={t} label="Find a node by id, name or city">
        <input value={text} onChange={e => setText(e.target.value)} placeholder="e.g. singapore, or SIN2" autoComplete="off"
          style={{ ...inputStyle(t), textTransform: 'none', fontWeight: 400, letterSpacing: 0 }} />
      </FieldLabel>
      <NodeHits t={t} text={text} hits={hits} picked={picked} onPick={setPicked} total={nodes.length} />
      {picked && <div style={{ fontSize: 12, color: t.text }}>Map <span style={{ fontFamily: CODE_FONT, fontWeight: 700 }}>{code}</span> to <b>{picked.id}</b> · {picked.name}{picked.city ? `, ${picked.city}` : ''}</div>}
      <NoteField t={t} value={note} onChange={setNote} />
    </PanelFrame>
  )
}

function NodeHits({ t, text, hits, picked, onPick, total }: { t: T; text: string; hits: CableNode[]; picked: CableNode | null; onPick: (n: CableNode) => void; total: number }) {
  if (!text.trim()) return <div style={{ fontSize: 11.5, color: t.textFaint }}>Type to search {total.toLocaleString()} nodes.</div>
  if (hits.length === 0) return <div style={{ fontSize: 11.5, color: t.textFaint }}>No node matches “{text.trim()}”.</div>
  return (
    <div role="group" aria-label="Matching nodes" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      {hits.map(n => {
        const on = picked?.id === n.id
        return (
          <button key={n.id} type="button" aria-pressed={on} onClick={() => onPick(n)}
            style={{ display: 'flex', gap: 10, alignItems: 'baseline', textAlign: 'left', padding: '5px 8px', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: t.text,
              border: `1px solid ${on ? t.blue : t.border}`, background: on ? t.blue + '1f' : t.bgCard }}>
            <span style={{ fontFamily: CODE_FONT, fontWeight: 700, minWidth: 60 }}>{n.id}</span>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.name}</span>
            <span style={{ fontSize: 11.5, color: t.textMuted, whiteSpace: 'nowrap' }}>{[n.city, n.country].filter(Boolean).join(' · ')}</span>
          </button>
        )
      })}
    </div>
  )
}

function ErrorPanel({ t, code, busy, error, run, onCancel }: PanelProps & { code: string }) {
  const [note, setNote] = useState('')
  const go = (
    <button type="button" disabled={busy} onClick={() => void run({ action: 'error', note: noteOf(note) })}
      style={{ ...iconBtn(t, t.red), opacity: busy ? 0.5 : 1 }}>{busy ? 'Saving…' : 'Mark as an error'}</button>
  )
  return (
    <PanelFrame t={t} title={`${code} is not a real code`} error={error} onCancel={onCancel} actions={go}
      hint="This code is wrong. It stays unresolved, with no end point; the opportunity keeps counting at the city pair if it can be read from the text.">
      <NoteField t={t} value={note} onChange={setNote} />
    </PanelFrame>
  )
}
