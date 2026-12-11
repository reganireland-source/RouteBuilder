/**
 * CablesPanel — the cable view of the forecast: what kind of cable each demand rides on, and how locked or fungible it is.
 *
 * Three kinds of cable system (spec §32): AVAILABLE (we hold rights, or can readily lease — contracted or leasable), PROSPECTIVE
 * (publicly known, no rights or agreement of ours) and INFRADEV NDA (confidential, shown by code name). For each cable the demand
 * that runs over it is EXPOSED to it, in both bases (RouteWise and SegmentWise), and split (spec §33):
 *   locked           no option of the solution avoids the cable — if it is not built, or not ours, that demand has nowhere to go
 *   only one option  locked too, but only one option was modelled — alternatives may simply not have been entered
 *   fungible         another option exists, so the demand can move to it
 *   fungible, late   another option exists, but on a cable that is not ready in time
 */
// Where it sits: this is the "Cables" view inside the Analytics tab (AnalyticsTab.tsx mounts it).
// It gets the shared demand filters (`f`) and fetches one answer from the server, the cable
// exposure view (BR-70, backend demand.py `cable_exposure`).
// All the locked / fungible sorting is done on the server. This file only draws what comes back, so
// if a number looks wrong, look there first.
// Idea to hold on to: "locked" means that demand has nowhere else to go if this cable is not built
// or not ours. Fungible means another option could take it.
import { useState } from 'react'
import { api } from '../../api/client'
import type { CableExposure, CableExposureRow, CableType, CableTypeKey, DemandMetric, ExposureKind } from '../../types'
import { useTheme } from '../../theme'
import { BasisLine } from './basis'
import { demandQuery } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtSegTotal, fmtTotal } from './forecastUi'
import { Hint } from './Hint'
import type { UnitMode } from './forecastUi'
import { useFetch } from './useFetch'

type T = ReturnType<typeof useTheme>

// The four ways demand can be exposed to a cable, in the order we draw them. The split bar and the
// little legend both use this order.
// The hint text shows up as a tooltip.
const KINDS: { kind: ExposureKind; label: string; hint: string }[] = [
  { kind: 'locked', label: 'Locked', hint: 'No option avoids this cable' },
  { kind: 'locked_single', label: 'Only one option modelled', hint: 'Locked, but alternatives may not have been entered' },
  { kind: 'fungible', label: 'Fungible', hint: 'Another option exists' },
  { kind: 'fungible_late', label: 'Fungible, late', hint: 'The other option is on a cable that is not ready in time' },
]

// The server sends "available" as one type with a state (contracted or leasable). Here we show
// those two as separate cards, because "we hold rights" and "we could lease it" are different
// things to a planner (BR-66).
const TYPE_KEYS: { key: CableTypeKey; label: string }[] = [
  { key: 'available_contracted', label: 'Available · Contracted' },
  { key: 'available_leasable', label: 'Available · Leasable' },
  { key: 'prospective', label: 'Prospective' },
  { key: 'nda', label: 'InfraDev NDA' },
]

// Traffic-light colours, worst first: red is locked, orange is locked-but-only-one-option-was-
// modelled, green is fungible, yellow is fungible but the fallback is late.
function kindColor(t: T, k: ExposureKind): string {
  if (k === 'locked') return t.red
  if (k === 'locked_single') return t.orange
  if (k === 'fungible') return t.green
  return t.yellow
}

// One colour per cable kind, used on the card and on the badge in each row. Green, orange and pink
// are the same ones the Option Finder tabs use.
function typeColor(t: T, key: CableTypeKey): string {
  if (key === 'available_contracted') return t.green
  if (key === 'available_leasable') return t.yellow
  if (key === 'prospective') return t.orange
  return t.pink
}

// Joins the server's type and state back into one key, e.g. "available" + "contracted" becomes
// "available_contracted". Only Available cables have a state; the other two kinds use their type as
// is.
const keyOf = (c: CableExposureRow): CableTypeKey => (c.type === 'available' ? (`available_${c.state}` as CableTypeKey) : c.type)

/** The metric a bar is sized by: everything as capacity, or as fibre pairs. */
// The bar is sized by the "everything as" figures (eq_gbps or eq_fp), so lit Gbps and fibre-pair
// demand can share one bar. The "separate" unit has no single number to size by, so it falls back
// to everything as Gbps.
const sizeMetric = (unit: UnitMode): DemandMetric => (unit === 'fp' ? 'eq_fp' : 'eq_gbps')

// A small coloured chip. The colour + '77' and + '18' tricks add two hex digits of opacity to the
// colour (border and background).
function Badge({ color, children, title }: { color: string; children: React.ReactNode; title?: string }) {
  return <span title={title} style={{ fontSize: 11, fontWeight: 800, letterSpacing: '0.05em', padding: '0 5px', borderRadius: 3, color, border: `1px solid ${color}77`, background: color + '18', whiteSpace: 'nowrap' }}>{children}</span>
}

// The four summary cards at the top: how many cables of each kind carry demand, and how much, in
// both bases (RouteWise and SegmentWise).
function TypeCards({ t, data, unit }: { t: T; data: CableExposure; unit: UnitMode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
      {TYPE_KEYS.map(({ key, label }) => {
        const g = data.by_type[key]
        // "At risk" is locked plus only-one-option. That is the same "disappears if this is not
        // built" idea the rows use below (BR-70). We copy the object first so we don't change the
        // data we were given.
        const risk = { ...g.locked }
        for (const m of Object.keys(risk) as DemandMetric[]) risk[m] += g.locked_single[m]
        return (
          <div key={key} style={{ padding: 10, borderRadius: 8, border: `1px solid ${typeColor(t, key)}88`, background: t.bgCard }}>
            <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: typeColor(t, key) }}>{label}</div>
            <div style={{ fontSize: 11, color: t.textFaint }}>{g.cables} cable{g.cables === 1 ? '' : 's'} carrying demand</div>
            <div style={{ fontSize: 12.5, color: t.text, marginTop: 4 }}><BasisLine t={t} totals={g.exposed} unit={unit} /></div>
            <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 4 }}>
              Locked {fmtTotal(risk, unit)} · fungible {fmtTotal({ eq_gbps: g.fungible.eq_gbps + g.fungible_late.eq_gbps, eq_fp: g.fungible.eq_fp + g.fungible_late.eq_fp, gbps: g.fungible.gbps + g.fungible_late.gbps, fp: g.fungible.fp + g.fungible_late.fp }, unit)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// A thin bar that shows how one cable's exposed demand divides into the four kinds. Each slice is
// as wide as its share of the total.
// The `|| 1e-9` stops a divide by zero for a cable with no demand.
function SplitBar({ t, c, unit }: { t: T; c: CableExposureRow; unit: UnitMode }) {
  const m = sizeMetric(unit)
  const total = c.exposed[m] || 1e-9
  return (
    <div role="img" aria-label={KINDS.map(k => `${k.label} ${Math.round((c[k.kind][m] / total) * 100)}%`).join(', ')}
      style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: t.bgDeep }}>
      {KINDS.filter(k => c[k.kind][m] > 1e-9).map(k => <div key={k.kind} title={`${k.label}: ${fmtTotal(c[k.kind], unit)}`} style={{ flex: c[k.kind][m], background: kindColor(t, k.kind) }} />)}
    </div>
  )
}

// RFS is ready for service. We only mention it for a cable that is still planned, since a cable
// already built has nothing useful to say.
function rfsText(c: CableExposureRow): string {
  if (c.rfs_status === 'planned' && c.rfs_quarter) return `ready ${c.rfs_quarter}`
  return ''
}

// One cable and the demand over it. The "disappears if not built" line is only for Prospective and
// InfraDev NDA cables (anything that is not Available), because on an Available cable we already
// hold the rights.
// The name is shown as the server sends it. Without NDA access the server has already swapped in
// "NDA cable N", so we never see the real name here (BR-68).
function CableRow({ t, c, unit }: { t: T; c: CableExposureRow; unit: UnitMode }) {
  const key = keyOf(c)
  const atRisk = c.type !== 'available'
  const rfs = rfsText(c)
  return (
    <div style={{ padding: '9px 12px', borderBottom: `1px solid ${t.border}`, display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13, color: t.text }}>{c.name}</b>
        <Badge color={typeColor(t, key)} title={c.label}>{c.label.toUpperCase()}</Badge>
        {c.mixed && <Badge color={t.orange} title="We hold rights on some segments of this cable but not others">MIXED</Badge>}
        {rfs && <span style={{ fontSize: 11, color: t.textFaint }}>{rfs}</span>}
        <span style={{ marginLeft: 'auto', fontSize: 11, color: t.textFaint }}>{c.solutions} solution{c.solutions === 1 ? '' : 's'} · {c.deals} deal{c.deals === 1 ? '' : 's'}</span>
      </div>
      <div style={{ fontSize: 12.5, color: t.text }}><BasisLine t={t} totals={c.exposed} unit={unit} /></div>
      <SplitBar t={t} c={c} unit={unit} />
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11.5, color: t.textMuted }}>
        {KINDS.filter(k => c[k.kind].eq_gbps + c[k.kind].eq_fp > 1e-9).map(k => (
          <span key={k.kind} title={k.hint}><span aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: kindColor(t, k.kind), marginRight: 4 }} />{k.label} {fmtTotal(c[k.kind], unit)}</span>
        ))}
      </div>
      {atRisk && (
        <div style={{ fontSize: 12, color: t.red, fontWeight: 700 }}>Disappears if this is not built: {fmtTotal(c.at_risk, unit)} <span style={{ fontWeight: 500, color: t.textFaint }}>(SegmentWise {fmtSegTotal(c.at_risk, unit)})</span></div>
      )}
    </div>
  )
}

// The panel itself. The cable-kind tabs only filter the rows we already have, they don't call the
// server again.
export function CablesPanel({ f }: { f: Filters }) {
  const t = useTheme()
  const [type, setType] = useState<'all' | CableType>('all')
  // Fetch again whenever a filter that changes the demand changes. `f.bands.join()` is there
  // because an array is a new object each render, a string is not. The unit is left out on purpose:
  // the answer already holds every unit, we just print it differently.
  const { data, error, loading } = useFetch<CableExposure>(() => api.getCableExposure(demandQuery(f, {})),
    [f.from, f.to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  if (error) return <div style={{ fontSize: 12.5, color: t.red, padding: '14px 4px' }}>⚠ {error}</div>
  if (!data) return <div style={{ fontSize: 12.5, color: t.textFaint, padding: '14px 4px' }}>{loading ? 'Loading…' : 'No data.'}</div>
  const rows = data.cables.filter(c => type === 'all' || c.type === type)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <TypeCards t={t} data={data} unit={f.unit} />
      <div role="tablist" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
        {([['all', 'All cables'], ['available', 'Available'], ['prospective', 'Prospective'], ['nda', 'InfraDev NDA']] as ['all' | CableType, string][]).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={type === id} onClick={() => setType(id)}
            style={{ padding: '4px 12px', borderRadius: 14, border: `1px solid ${type === id ? t.blue : t.border}`, background: type === id ? t.blue + '22' : 'transparent', color: type === id ? t.blue : t.textMuted, fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' }}>{label}</button>
        ))}
        <Hint text="Each cable with the demand that runs over it. Locked demand has no other option: if the cable is not built, or not ours, it has nowhere to go. Fungible demand has another option to move to. A cable that is only a fallback but not ready in time is flagged late." style={{ marginLeft: 4 }} />
      </div>
      <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflow: 'hidden' }}>
        {rows.length === 0 && <div style={{ fontSize: 12.5, color: t.textFaint, padding: 14 }}>No demand runs over a cable of this kind in this window.</div>}
        {rows.map(c => <CableRow key={c.id} t={t} c={c} unit={f.unit} />)}
      </div>
    </div>
  )
}
