/**
 * FinderParts — the pieces of the Option Finder: the tabs (Available / Prospective / InfraDev NDA), a result row, and the tray that holds
 * everything ticked across the tabs and lets the architect give each option its percentage before adding them all.
 */
import { onFill } from '../../utils/contrast'
import { NumberInput } from '../NumberInput'
import { useTheme } from '../../theme'
import type { CableSystem, ForecastOptionInput, Route } from '../../types'
import { iconBtn } from '../fullViewChrome'
import { SegmentChain } from './SegmentChain'
import { plural, routeSegmentIds, routeSystems, routeUsesAssumedLoop } from './forecastUi'
import { TAB_ORDER, sameRoute } from './finderSearch'
import type { Candidate, FinderTab } from './finderSearch'

type T = ReturnType<typeof useTheme>

export const TAB_LABEL: Record<FinderTab, string> = { available: 'Available', prospective: 'Prospective', nda: 'InfraDev NDA' }
export const TAB_HINT: Record<FinderTab, string> = {
  available: 'Cables we hold rights on, or can readily lease.',
  prospective: 'Publicly known cables on which we hold no capacity or agreement. An option on one is badged Prospective.',
  nda: 'Confidential InfraDev NDA cables. An option on one makes the deal an NDA deal.',
}

function tabColor(t: T, tab: FinderTab): string {
  if (tab === 'available') return t.green
  return tab === 'prospective' ? t.orange : t.pink
}

export interface Picked { c: Candidate; tab: FinderTab }

/** The tabs: where to look for routes. A count shows what the search found there, and a badge what is already ticked. */
export function FinderTabs({ t, tabs, active, counts, searching, ticked, onPick }: {
  t: T; tabs: FinderTab[]; active: FinderTab; counts: Partial<Record<FinderTab, number>>; searching: boolean; ticked: Record<FinderTab, number>; onPick: (tab: FinderTab) => void
}) {
  return (
    <div role="tablist" aria-label="Kinds of cable" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', borderBottom: `1px solid ${t.border}`, paddingBottom: 6 }}>
      {tabs.map(tab => {
        const on = active === tab
        const color = tabColor(t, tab)
        return (
          <button key={tab} type="button" role="tab" aria-selected={on} title={TAB_HINT[tab]} onClick={() => onPick(tab)}
            style={{ padding: '5px 13px', borderRadius: 14, border: `1px solid ${on ? color : t.border}`, background: on ? color + '22' : 'transparent', color: on ? color : t.textMuted,
              fontWeight: 700, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            {TAB_LABEL[tab]}
            {counts[tab] != null ? <span style={{ fontWeight: 500, color: t.textFaint }}>{counts[tab]}</span> : searching && <span aria-label="searching" style={{ fontWeight: 500, color: t.textFaint }}>…</span>}
            {ticked[tab] > 0 && <span style={{ fontSize: 11, fontWeight: 800, padding: '0 5px', borderRadius: 8, background: t.green, color: onFill(t.green) }}>{ticked[tab]} ✓</span>}
          </button>
        )
      })}
    </div>
  )
}

const chipStyle = (color: string): React.CSSProperties => ({ fontSize: 11, fontWeight: 700, color, border: `1px solid ${color}88`, borderRadius: 3, padding: '0 5px' })

export function ResultRow({ t, n, c, tab, systemsById, segmentNames, busy, showPair, ticked, onTick, onAdd }: {
  t: T; n: number; c: Candidate; tab: FinderTab; systemsById: Record<string, CableSystem>; segmentNames?: Record<string, string>; busy: boolean; showPair: boolean
  ticked: boolean; onTick: () => void; onAdd: () => void
}) {
  const loop = routeUsesAssumedLoop(c.primary) || routeUsesAssumedLoop(c.protect)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 9px', borderRadius: 6, background: ticked ? t.blue + '18' : t.bgDeep, flexWrap: 'wrap' }}>
      <input type="checkbox" checked={ticked} onChange={onTick} aria-label={`Select route ${n}`} />
      <span style={{ fontSize: 11, color: t.textFaint, fontVariantNumeric: 'tabular-nums' }}>{n}</span>
      <div style={{ flex: 1, minWidth: 0, fontSize: 12 }}>
        <div title={routeSystems(c.primary, systemsById)}><SegmentChain t={t} ids={routeSegmentIds(c.primary)} names={segmentNames} /></div>
        <div style={{ color: t.textFaint, fontSize: 11 }}>
          {showPair && <>{c.pair} · </>}
          {Math.round(c.primary.total_length_km).toLocaleString()} km · {c.primary.total_latency.toFixed(1)} ms
          {c.protect && <> · protect path {Math.round(c.protect.total_length_km).toLocaleString()} km</>}
        </div>
        {c.protect && <SegmentChain t={t} ids={routeSegmentIds(c.protect)} names={segmentNames} protect />}
      </div>
      {tab === 'prospective' && <span style={chipStyle(t.orange)}>PROSPECTIVE CABLE</span>}
      {tab === 'nda' && <span style={chipStyle(t.pink)}>INFRADEV NDA</span>}
      {loop && <span title="A leased cable's landing is not ours: a local loop to our site in that city is assumed, not owned" style={chipStyle(t.yellow)}>ASSUMED LOOP</span>}
      <button type="button" onClick={onAdd} disabled={busy} style={{ ...iconBtn(t, t.green), padding: '4px 10px' }}>Add option</button>
    </div>
  )
}

/** Whole percentages that add up to 100: 100 ÷ n, the remainder going to the first ones. */
export function evenShares(n: number): number[] {
  if (n <= 0) return []
  const base = Math.floor(100 / n)
  const extra = 100 - base * n
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1 : 0))
}

export function toOption(c: Candidate, systemsById: Record<string, CableSystem>, share: number | null): ForecastOptionInput {
  const label = routeSystems(c.primary, systemsById) + (c.protect ? ` / protect ${routeSystems(c.protect, systemsById)}` : '')
  const base = { label, search_label: c.pair, route_snapshot: c.primary as Route, protect_route_snapshot: c.protect }
  return share == null ? { ...base, share_overridden: false } : { ...base, share: share / 100, share_overridden: true }
}

/**
 * Everything ticked, across the tabs. Each option gets a percentage — shared evenly until the architect types their own — and the total
 * says what is left. Existing options that were not given a percentage share what these leave.
 */
export function FinderTray({ t, picked, shares, manual, busy, onShare, onEven, onRemove, onAdd }: {
  t: T; picked: Picked[]; shares: number[]; manual: boolean; busy: boolean
  onShare: (key: string, value: number) => void; onEven: () => void; onRemove: (key: string) => void; onAdd: () => void
}) {
  if (picked.length === 0) return null
  const total = shares.reduce((s, v) => s + v, 0)
  const over = total > 100
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 8, border: `1px solid ${t.green}66`, background: t.green + '0f' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13, color: t.text }}>Selected · {plural(picked.length, 'option')}</b>
        <span style={{ fontSize: 11.5, color: t.textFaint }}>The customer picks one: give each its chance.</span>
        <button type="button" onClick={onEven} disabled={!manual} style={{ ...iconBtn(t), marginLeft: 'auto', opacity: manual ? 1 : 0.5 }}>Split evenly</button>
      </div>
      {picked.map((p, i) => (
        <div key={sameRoute(p.c)} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
          <span style={{ ...chipStyle(tabColor(t, p.tab)), minWidth: 78, textAlign: 'center' }}>{TAB_LABEL[p.tab]}</span>
          <div style={{ flex: 1, minWidth: 0 }}><SegmentChain t={t} ids={routeSegmentIds(p.c.primary)} /></div>
          <NumberInput value={shares[i]} min={0} max={100} integer aria-label={`Percentage for option ${i + 1}`}
            onChange={n => onShare(sameRoute(p.c), n ?? 0)}
            style={{ width: 58, padding: '4px 6px', borderRadius: 4, border: `1px solid ${t.border}`, background: t.bgInput, color: t.text, fontFamily: 'inherit', fontSize: 12 }} />
          <span style={{ color: t.textFaint }}>%{manual ? '' : ' (even)'}</span>
          <button type="button" onClick={() => onRemove(sameRoute(p.c))} aria-label={`Remove option ${i + 1}`} style={{ background: 'none', border: 'none', color: t.textFaint, cursor: 'pointer', fontSize: 15 }}>×</button>
        </div>
      ))}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: over ? t.red : t.text }}>Total {total}%{over ? ' — over 100%' : ''}</span>
        {!over && total < 100 && <span style={{ fontSize: 11.5, color: t.textFaint }}>{100 - total}% left for the solution’s other options</span>}
        <button type="button" onClick={onAdd} disabled={busy || over} style={{ ...iconBtn(t, t.green), marginLeft: 'auto', opacity: over ? 0.5 : 1 }}>
          {busy ? 'Adding…' : `Add ${plural(picked.length, 'option')} to the solution`}
        </button>
      </div>
    </div>
  )
}

export { TAB_ORDER }
