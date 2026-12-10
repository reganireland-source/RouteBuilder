/**
 * The segment search of the Segment use tab: one box, results are only segments, each row a segment with its details and the demand on it.
 * Same look as the other searches (ranked floating list, a SEGMENT chip on each row, ↑ ↓ Enter Esc) — but you can find a segment by anything
 * that touches it: its system, the cities, markets, countries or node codes at its two ends (utils/segmentSearch.ts).
 */
// Used by: DemandMapControls and the Segment use panel in Analytics. The matching and ranking is in
// utils/segmentSearch.ts. This file is only the box and the list, with keyboard handling.
import { useId, useMemo, useRef, useState } from 'react'
import type { CableNode, CableSegment, CableSystem } from '../../types'
import type { useTheme } from '../../theme'
import { buildSegmentOptions, searchSegments } from '../../utils/segmentSearch'
import type { DemandRow, SegmentOption } from '../../utils/segmentSearch'
import { COUNTRY_NAMES, KindChip } from '../AssetSearch'
import { inputStyle } from '../fullViewChrome'

type T = ReturnType<typeof useTheme>

// Long names get cut with ... instead of wrapping.
const ellipsis: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

// One result. The right-hand number is the demand on that segment in the unit the caller
// chose (fmt), or 'no demand'. The row reacts to mousedown, not click, for the reason below.
function Row({ t, o, active, selected, fmt, id, onPick, onHover }: {
  t: T; o: SegmentOption; active: boolean; selected: boolean; fmt: (v: number) => string; id: string; onPick: () => void; onHover: () => void
}) {
  return (
    // mousedown, not click: the input's blur would otherwise close the list before the click landed.
    <div id={id} role="option" aria-selected={selected} onMouseDown={e => { e.preventDefault(); onPick() }} onMouseEnter={onHover}
      style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', cursor: 'pointer', background: active ? t.bgDeep : 'transparent', borderBottom: `1px solid ${t.border}` }}>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ ...ellipsis, fontSize: 13, fontWeight: selected ? 800 : 600, color: t.text }}>{o.label}</div>
        {o.detail && <div style={{ ...ellipsis, fontSize: 11, color: t.textFaint, marginTop: 1 }}>{o.detail}</div>}
      </div>
      <span style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: o.demand > 0 ? t.text : t.textFaint }}>{o.demand > 0 ? fmt(o.demand) : 'no demand'}</span>
      <KindChip kind="segment" />
    </div>
  )
}

// A search box with a floating list, written by hand (not a library) so it looks like the other
// searches in the app. query / open / rawActive are all of its own state. The list of options is
// rebuilt only when the network or the demand rows change, and the search runs on that.
export function SegmentPicker({ t, nodes, segments, systems, rows, selected, fmt, onPick }: {
  t: T; nodes: CableNode[]; segments: CableSegment[]; systems: CableSystem[]; rows: DemandRow[]
  selected: string | null; fmt: (v: number) => string; onPick: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [rawActive, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const uid = useId()
  const options = useMemo(() => buildSegmentOptions(segments, nodes, systems, rows, COUNTRY_NAMES), [segments, nodes, systems, rows])
  const hits = useMemo(() => searchSegments(options, query), [options, query])
  const current = options.find(o => o.id === selected)
  // The keyboard highlight. If the list got shorter than the stored position (you kept typing), go back to the top.
  const active = rawActive < hits.length ? rawActive : 0
  const typed = query.trim().length > 0

  // Choosing hands the id up, then resets the box so it shows the chosen segment as its placeholder.
  const pick = (o: SegmentOption) => { onPick(o.id); setQuery(''); setOpen(false); setActive(0); inputRef.current?.blur() }
  // Keyboard: up and down move the highlight, Enter picks, Escape closes.
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); return }
    if (!open || hits.length === 0) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, hits.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(hits[active]) }
  }
  const panel: React.CSSProperties = { position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 1300, background: t.bgPanel, border: `1px solid ${t.border}`, borderRadius: 6, maxHeight: 340, overflowY: 'auto', boxShadow: '0 8px 28px rgba(0,0,0,0.35)' }

  return (
    <div style={{ position: 'relative', width: '100%', maxWidth: 640 }}>
      <input ref={inputRef} role="combobox" aria-expanded={open} aria-controls={`seg-list-${uid}`} aria-activedescendant={open && hits.length ? `seg-opt-${uid}-${active}` : undefined} aria-autocomplete="list"
        aria-label="Find a segment" placeholder={current ? `${current.label} — search to change` : 'Search segments by name, system, city, country or node…'}
        value={query} onChange={e => { setQuery(e.target.value); setOpen(true); setActive(0) }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
        style={{ ...inputStyle(t), width: '100%', boxSizing: 'border-box' }} />
      {open && (
        <div id={`seg-list-${uid}`} role="listbox" aria-label="Segments" style={panel}>
          {!typed && <div style={{ padding: '6px 10px', fontSize: 11, color: t.textFaint, borderBottom: `1px solid ${t.border}` }}>Busiest segments — type to search all {options.length}</div>}
          {hits.length === 0 && <div style={{ padding: '9px 12px', fontSize: 12, color: t.textFaint }}>{typed ? `No segment matches “${query.trim()}”` : 'No segment carries demand yet'}</div>}
          {hits.map((o, i) => (
            <Row key={o.id} t={t} o={o} id={`seg-opt-${uid}-${i}`} active={i === active} selected={o.id === selected} fmt={fmt} onPick={() => pick(o)} onHover={() => setActive(i)} />
          ))}
        </div>
      )}
    </div>
  )
}
