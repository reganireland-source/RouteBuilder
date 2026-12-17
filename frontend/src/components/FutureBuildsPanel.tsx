/**
 * The Future builds tab of Reference Data: scheduled capacity upgrades on segments (Future Build Capacity, backend app/future_builds.py).
 *
 * A build is extra capacity that does not exist yet, so none of it can be used, and part of it may already be reserved. It is kept apart from
 * the Capacity tab (Free / Total / Reserved) because the two come from different sources. Rows can be typed in here or loaded from a file
 * (Segment, Build Capacity, Amount Reserved, Timeframe; a file merges by segment and timeframe and leaves other rows alone). A build whose
 * quarter has passed is DUE: it no longer adds to future supply and is flagged, because the capacity file should carry it by then.
 */
// Where it sits: a tab in RefDataModal, so RouteBuilder and RouteForecaster both reach it. It fetches its own list and tells the parent
// (onChanged) after every change so the rest of the app can read the builds again. Writing needs Forecasting or InfraDev NDA, which the server
// checks; `canEdit` only hides the controls from people who cannot use them.
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import type { CableSegment, CableSystem, FutureBuild, FutureBuildImportResult } from '../types'
import { useTheme } from '../theme'
import { iconBtn, inputStyle } from './fullViewChrome'
import { NumberInput } from './NumberInput'
import { Hint } from './forecast/Hint'

type T = ReturnType<typeof useTheme>

const FILE_HELP = 'Columns: Segment, Build Capacity, Amount Reserved, Timeframe. Capacity is in Tbps, like the Capacity tab. Segment is the segment id (or its exact name). Timeframe is a quarter (2027-Q3) or a month (2027-05). A row for a segment and timeframe that already exists replaces it; rows that are not in the file are left alone. Amount Reserved is optional.'
const STATUS_TIP = {
  scheduled: 'Scheduled: its quarter has not passed. From the end of that quarter it adds the sellable part (build less reserved) to future supply.',
  due: 'Due: its quarter has passed, so it no longer adds to future supply. The capacity file should carry this capacity by now: update that, then delete this build.',
}

// Reads what a failed call says, without the HTTP code in front.
const why = (e: unknown) => (e instanceof Error ? e.message.replace(/^\d{3}:\s*/, '') : String(e))
const tbps = (v: number) => `${Math.round(v * 100) / 100} T`

function Status({ t, s }: { t: T; s: FutureBuild['status'] }) {
  const color = s === 'due' ? t.orange : t.blue
  return <span title={STATUS_TIP[s]} style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 10, color, background: color + '22', border: `1px solid ${color}55`, cursor: 'help', textTransform: 'uppercase' }}>{s}</span>
}

// The add form: a segment (type or pick), the two capacities and the timeframe.
function AddForm({ t, segments, systems, onAdded }: { t: T; segments: CableSegment[]; systems: CableSystem[]; onAdded: (b: FutureBuild) => void }) {
  const [segment, setSegment] = useState('')
  const [build, setBuild] = useState<number | null>(null)
  const [reserved, setReserved] = useState<number | null>(0)
  const [timeframe, setTimeframe] = useState('')
  const [error, setError] = useState<string | null>(null)
  const sysName = useMemo(() => Object.fromEntries(systems.map(s => [s.id, s.name])), [systems])
  const ready = segment.trim() && build != null && build > 0 && timeframe.trim()
  async function add() {
    setError(null)
    try {
      onAdded(await api.addFutureBuild({ segment_id: segment.trim(), build_capacity_t: build ?? 0, reserved_capacity_t: reserved ?? 0, timeframe: timeframe.trim() }))
      setSegment(''); setBuild(null); setReserved(0); setTimeframe('')
    } catch (e) { setError(why(e)) }
  }
  const lab: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ ...lab, flex: '2 1 240px' }}>Segment
          <input list="fb-segments" value={segment} onChange={e => setSegment(e.target.value)} placeholder="Segment id or name" style={inputStyle(t)} />
        </label>
        <datalist id="fb-segments">{segments.map(s => <option key={s.id} value={s.id} label={`${s.name} · ${sysName[s.system_id] ?? s.system_id}`} />)}</datalist>
        <label style={{ ...lab, flex: '0 1 120px' }}>Build (Tbps)<NumberInput value={build} min={0} decimals={3} allowEmpty onChange={setBuild} style={inputStyle(t)} /></label>
        <label style={{ ...lab, flex: '0 1 120px' }}>Reserved (Tbps)<NumberInput value={reserved} min={0} decimals={3} allowEmpty onChange={setReserved} style={inputStyle(t)} /></label>
        <label style={{ ...lab, flex: '0 1 150px' }}>Timeframe<input value={timeframe} onChange={e => setTimeframe(e.target.value)} placeholder="2027-Q3 or 2027-05" style={inputStyle(t)} /></label>
        <button type="button" disabled={!ready} onClick={() => void add()} style={{ ...iconBtn(t, ready ? t.green : undefined), opacity: ready ? 1 : 0.5 }}>Add build</button>
      </div>
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
    </div>
  )
}

// One row of the table, which turns into boxes when edited.
function Row({ t, b, name, system, canEdit, onChanged, onDeleted }: {
  t: T; b: FutureBuild; name: string; system: string; canEdit: boolean; onChanged: (old: string, b: FutureBuild) => void; onDeleted: (id: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [build, setBuild] = useState<number | null>(b.build_capacity_t)
  const [reserved, setReserved] = useState<number | null>(b.reserved_capacity_t)
  const [timeframe, setTimeframe] = useState(b.timeframe)
  const [error, setError] = useState<string | null>(null)
  async function save() {
    setError(null)
    try {
      onChanged(b.id, await api.changeFutureBuild(b.id, { segment_id: b.segment_id, build_capacity_t: build ?? 0, reserved_capacity_t: reserved ?? 0, timeframe }))
      setEditing(false)
    } catch (e) { setError(why(e)) }
  }
  async function remove() {
    if (!window.confirm(`Delete the ${b.timeframe} build on ${name}?`)) return
    try { await api.deleteFutureBuild(b.id); onDeleted(b.id) } catch (e) { setError(why(e)) }
  }
  const cell: React.CSSProperties = { padding: '6px 8px', fontSize: 12, color: t.text, borderBottom: `1px solid ${t.border}`, verticalAlign: 'middle' }
  const num = (v: number | null, set: (n: number | null) => void) => <NumberInput value={v} min={0} decimals={3} allowEmpty onChange={set} style={{ ...inputStyle(t), width: 90 }} />
  return (
    <tr style={{ background: b.status === 'due' ? t.orange + '10' : 'transparent' }}>
      <td style={cell}><b>{name}</b><div style={{ fontSize: 11, color: t.textFaint }}>{b.segment_id} · {system}</div></td>
      <td style={{ ...cell, textAlign: 'right' }}>{editing ? num(build, setBuild) : tbps(b.build_capacity_t)}</td>
      <td style={{ ...cell, textAlign: 'right' }}>{editing ? num(reserved, setReserved) : tbps(b.reserved_capacity_t)}</td>
      <td style={{ ...cell, textAlign: 'right', fontWeight: 700 }}>{tbps(Math.max(0, (editing ? (build ?? 0) - (reserved ?? 0) : b.sellable_t)))}</td>
      <td style={cell}>{editing ? <input value={timeframe} onChange={e => setTimeframe(e.target.value)} style={{ ...inputStyle(t), width: 110 }} /> : <>{b.timeframe}<div style={{ fontSize: 11, color: t.textFaint }}>counts from the end of {b.quarter}</div></>}</td>
      <td style={cell}><Status t={t} s={b.status} /></td>
      <td style={{ ...cell, whiteSpace: 'nowrap' }}>
        {canEdit && (editing
          ? <><button type="button" onClick={() => void save()} style={{ ...iconBtn(t, t.green), marginRight: 6 }}>Save</button><button type="button" onClick={() => setEditing(false)} style={iconBtn(t)}>Cancel</button></>
          : <><button type="button" onClick={() => setEditing(true)} style={{ ...iconBtn(t), marginRight: 6 }}>Edit</button><button type="button" onClick={() => void remove()} style={iconBtn(t, t.red)}>Delete</button></>)}
        {error && <div style={{ fontSize: 11, color: t.red, whiteSpace: 'normal' }}>⚠ {error}</div>}
      </td>
    </tr>
  )
}

// What an upload did: counts, then the skipped rows with their line and reason.
function ImportResult({ t, r }: { t: T; r: FutureBuildImportResult }) {
  return (
    <div style={{ fontSize: 12, color: t.textMuted, display: 'flex', flexDirection: 'column', gap: 3 }}>
      <div>Added <b style={{ color: t.text }}>{r.added}</b>, replaced <b style={{ color: t.text }}>{r.updated}</b>{r.skipped_count > 0 && <>, skipped <b style={{ color: t.orange }}>{r.skipped_count}</b></>}.</div>
      {r.skipped.map(s => <div key={s.line} style={{ color: t.orange }}>Line {s.line}: {s.reason}</div>)}
      {r.skipped_count > r.skipped.length && <div style={{ color: t.textFaint }}>…and {r.skipped_count - r.skipped.length} more.</div>}
    </div>
  )
}

export function FutureBuildsPanel({ segments, systems, canEdit: adminUnlocked, onChanged }: { segments: CableSegment[]; systems: CableSystem[]; canEdit: boolean; onChanged?: () => void }) {
  const t = useTheme()
  // Who may write: the server says Forecasting and InfraDev NDA (the roles RouteForecaster uses), so ask who this is, as well as the admin lock.
  // Either way the server checks again; this only decides whether the controls are shown.
  const [hasRole, setHasRole] = useState(false)
  useEffect(() => { api.forecastMe().then(v => setHasRole(v.roles.includes('forecasting') || v.roles.includes('infradev_nda'))).catch(() => setHasRole(false)) }, [])
  const canEdit = adminUnlocked || hasRole
  const [builds, setBuilds] = useState<FutureBuild[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<FutureBuildImportResult | null>(null)
  const [filter, setFilter] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const segById = useMemo(() => Object.fromEntries(segments.map(s => [s.id, s])), [segments])
  const sysName = useMemo(() => Object.fromEntries(systems.map(s => [s.id, s.name])), [systems])
  const reload = () => api.getFutureBuilds().then(setBuilds).catch(e => setError(why(e)))
  useEffect(() => { void reload() }, [])
  const touched = () => onChanged?.()
  async function upload(file: File) {
    setError(null); setResult(null)
    try { setResult(await api.importFutureBuilds(file)); await reload(); touched() } catch (e) { setError(why(e)) } finally { if (input.current) input.current.value = '' }
  }
  const nameOf = (id: string) => segById[id]?.name ?? id
  const systemOf = (id: string) => sysName[segById[id]?.system_id ?? ''] ?? segById[id]?.system_id ?? ''
  const q = filter.trim().toLowerCase()
  const rows = (builds ?? []).filter(b => !q || `${b.segment_id} ${nameOf(b.segment_id)} ${systemOf(b.segment_id)} ${b.timeframe}`.toLowerCase().includes(q))
    .sort((a, b) => a.quarter.localeCompare(b.quarter) || a.timeframe.localeCompare(b.timeframe) || nameOf(a.segment_id).localeCompare(nameOf(b.segment_id)))
  const due = (builds ?? []).filter(b => b.status === 'due').length
  const th: React.CSSProperties = { textAlign: 'left', padding: '5px 8px', fontSize: 11, fontWeight: 700, color: t.textFaint, borderBottom: `1px solid ${t.border}`, textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }
  return (
    <div style={{ padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: 12, overflowY: 'auto', flex: 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 14, color: t.text }}>Future build capacity</b>
        <Hint text="Scheduled capacity upgrades. Extra capacity that does not exist yet, so none of it can be used; part of it may be reserved. It is kept apart from the Capacity tab because it comes from a different source. In RouteBuilder it shows as a badge on the segment; in RouteForecaster it adds to supply from the end of its quarter, less the reserved part." />
        <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter builds…" style={{ ...inputStyle(t), flex: '1 1 160px', maxWidth: 280, marginLeft: 'auto' }} />
        {canEdit && <>
          <input ref={input} type="file" accept=".csv,.xlsx,.xlsm" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f) }} />
          <button type="button" onClick={() => input.current?.click()} style={iconBtn(t, t.blue)}>Upload file</button>
          <Hint text={FILE_HELP} />
        </>}
      </div>
      {canEdit && <AddForm t={t} segments={segments} systems={systems} onAdded={b => { setBuilds(prev => [...(prev ?? []).filter(x => x.id !== b.id), b]); touched() }} />}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {result && <ImportResult t={t} r={result} />}
      {due > 0 && <div style={{ fontSize: 12, color: t.orange }}>{due} build{due === 1 ? ' is' : 's are'} due: the quarter has passed, so {due === 1 ? 'it no longer counts' : 'they no longer count'} as future supply. Update the capacity file with {due === 1 ? 'it' : 'them'}, then delete {due === 1 ? 'the build' : 'the builds'}.</div>}
      {builds && rows.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint }}>{builds.length === 0 ? 'No future builds yet.' : 'No build matches that filter.'}</div>}
      {rows.length > 0 && (
        <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 760 }}>
            <thead><tr><th style={th}>Segment</th><th style={{ ...th, textAlign: 'right' }}>Build</th><th style={{ ...th, textAlign: 'right' }}>Reserved</th><th style={{ ...th, textAlign: 'right' }}>Sellable</th><th style={th}>When</th><th style={th}>Status</th><th style={th} /></tr></thead>
            <tbody>
              {rows.map(b => (
                <Row key={b.id} t={t} b={b} name={nameOf(b.segment_id)} system={systemOf(b.segment_id)} canEdit={canEdit}
                  onChanged={(old, nb) => { setBuilds(prev => [...(prev ?? []).filter(x => x.id !== old && x.id !== nb.id), nb]); touched() }}
                  onDeleted={id => { setBuilds(prev => (prev ?? []).filter(x => x.id !== id)); touched() }} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
