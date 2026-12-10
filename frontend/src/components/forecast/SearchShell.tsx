/**
 * SearchShell — a progress bar and a small terminal that shows a route search at work.
 *
 * The bar is real progress: pairings finished out of pairings to search, eased between answers so it keeps moving while a search is out.
 * The terminal prints the real events (each pairing dispatched, answered, ranked) in between a fast crawl of the actual subsea and
 * terrestrial network outwards from the start node — segments relaxed, segments pruned for this tab — so a search feels like what it is:
 * the network being walked.
 */
// Used by: OptionFinder, while a search runs. It only displays what it is given. The real searching is
// in finderSearch.ts and useFinderSearch.ts.
import { useEffect, useRef, useState } from 'react'
import { useTheme } from '../../theme'
import { CODE_FONT } from './SegmentChain'

type T = ReturnType<typeof useTheme>

// How many lines the terminal shows at once.
const VISIBLE = 13
const EVERY = 7            // a real event is printed after every 7 crawl lines

// The first character of a line says what kind it is ($ command, » sent, ✓ answered, ✗ nothing found,
// · quiet crawl line), so we colour by it.
function lineColor(t: T, line: string): string {
  const c = line[0]
  if (c === '$') return t.green
  if (c === '»') return t.blue
  if (c === '✓') return t.green
  if (c === '✗') return t.orange
  if (c === '·') return t.textFaint
  if (line.startsWith('rank') || line.startsWith('done')) return t.yellow
  return t.textMuted
}

/** The bar: overall progress across every kind of cable. It moves smoothly towards (but never past) the next answer, and never goes backwards. */
// Why it is not a plain done/total bar: answers arrive in lumps, and a bar that sits still for ten
// seconds looks stuck. So every 60 ms it creeps part of the way towards the next answer, but never
// more than 85% of one step, and never above 98% overall. Math.max stops it ever moving back.
// When a real answer comes in, done goes up and the creep starts again from that point.
export function SearchBar({ done, total, label }: { done: number; total: number; label?: string }) {
  const t = useTheme()
  const [value, setValue] = useState(0)
  // Kept in a ref so the timer can read the newest numbers without being restarted each time.
  const live = useRef({ done, total, since: 0, ticks: 0 })
  useEffect(() => {
    live.current.done = done
    live.current.total = total
    live.current.since = live.current.ticks               // an answer came in: ease towards the next one from here
  }, [done, total])
  useEffect(() => {
    const id = setInterval(() => {
      const l = live.current
      l.ticks += 1
      const eased = 0.85 * (1 - Math.exp(-(l.ticks - l.since) / 45))
      const target = l.total > 0 ? Math.min(0.98, (l.done + eased) / l.total) : 0
      setValue(v => Math.max(v, target))
    }, 60)
    return () => clearInterval(id)
  }, [])
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {label && <div style={{ fontSize: 11.5, color: t.textFaint }}>{label}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label="Searching for routes"
          style={{ flex: 1, height: 8, borderRadius: 4, background: t.bgDeep, border: `1px solid ${t.border}`, overflow: 'hidden' }}>
          <div style={{ width: '100%', height: '100%', background: `linear-gradient(90deg, ${t.blue}, ${t.green})`, transform: `scaleX(${value})`, transformOrigin: 'left', transition: 'transform 0.12s linear' }} />
        </div>
        <span style={{ fontSize: 11.5, fontWeight: 700, color: t.text, fontVariantNumeric: 'tabular-nums', minWidth: 74, textAlign: 'right' }}>
          {Math.round(value * 100)}% · {done}/{total}
        </span>
      </div>
    </div>
  )
}

// The terminal. The crawl lines are a walk of the real network, handed in ready-made by the caller,
// and the events are the real search events (each pairing sent, answered, ranked). The crawl is repeated in a loop, and after every EVERY lines
// we slip in the next real event, so the real news shows up in between. Only the last VISIBLE
// lines are drawn and the older ones fade out. It is decoration for the eyes, so screen
// readers skip it (aria-hidden), and the SearchBar above has the real progress.
export function SearchShell({ events, crawl, done, total, note }: { events: string[]; crawl: string[]; done: number; total: number; note?: string }) {
  const t = useTheme()
  // A counter that goes up every 28 ms and drives all the scrolling.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 28)
    return () => clearInterval(id)
  }, [])
  const shownEvents = Math.min(events.length, Math.floor(tick / EVERY))
  const lines: string[] = []
  for (let i = Math.max(0, tick - VISIBLE * 2); i <= tick; i++) {
    lines.push(crawl[i % crawl.length])
    if ((i + 1) % EVERY === 0 && (i + 1) / EVERY <= shownEvents) lines.push(events[(i + 1) / EVERY - 1])
  }
  const visible = lines.slice(-VISIBLE)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <SearchBar done={done} total={total} label={note} />
      <div aria-hidden style={{
        fontFamily: CODE_FONT, fontSize: 11, lineHeight: '15px', height: VISIBLE * 15 + 16, overflow: 'hidden',
        padding: '8px 10px', borderRadius: 6, background: t.bgDeep, border: `1px solid ${t.border}`,
      }}>
        {visible.map((l, i) => (
          <div key={`${tick}-${i}`} style={{ whiteSpace: 'pre', overflow: 'hidden', textOverflow: 'ellipsis', color: lineColor(t, l), opacity: 0.45 + (0.55 * i) / VISIBLE }}>{l}</div>
        ))}
        <span style={{ color: t.green }}>▌</span>
      </div>
    </div>
  )
}
