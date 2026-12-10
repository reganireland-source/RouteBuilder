/**
 * guideKit — the drawing and page primitives shared by the Demand Logic guide (DemandLogicGuide.tsx) and its overview and
 * newer sections (DemandLogicOverview.tsx): the SVG diagram frame, text, box, arrow and pill; the numbered section, paragraph,
 * callout and table. Everything is static SVG / HTML (the print path renders every page at once, off-screen), and every
 * colour comes from the theme.
 */
import { createContext, useContext } from 'react'
import { useTheme } from '../theme'

export type T = ReturnType<typeof useTheme>
export type Tone = 'text' | 'blue' | 'green' | 'orange' | 'pink' | 'red' | 'yellow'

const Uid = createContext('d')

export const tone = (t: T, k: Tone): string => ({ text: t.textMuted, blue: t.blue, green: t.green, orange: t.orange, pink: t.pink, red: t.red, yellow: t.yellow })[k]

// ── Diagram primitives ───────────────────────────────────────────────────────

export function Diagram({ uid, w, h, title, children }: { uid: string; w: number; h: number; title: string; children: React.ReactNode }) {
  const t = useTheme()
  const tones: Tone[] = ['text', 'blue', 'green', 'orange', 'pink', 'red', 'yellow']
  return (
    <figure style={{ margin: '14px 0 6px' }}>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={title}
        style={{ display: 'block', background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, fontFamily: 'system-ui, sans-serif' }}>
        <defs>
          {tones.map(k => (
            <marker key={k} id={`${uid}-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill={tone(t, k)} />
            </marker>
          ))}
        </defs>
        <Uid.Provider value={uid}>{children}</Uid.Provider>
      </svg>
    </figure>
  )
}

export function Txt({ x, y, children, size = 12, bold = false, fill, anchor = 'start', halo = false }: {
  x: number; y: number; children: React.ReactNode; size?: number; bold?: boolean; fill?: string; anchor?: 'start' | 'middle' | 'end'; halo?: boolean
}) {
  const t = useTheme()
  return (
    <text x={x} y={y} fontSize={size} fontWeight={bold ? 700 : 400} fill={fill ?? t.textMuted} textAnchor={anchor}
      stroke={halo ? t.bgCard : undefined} strokeWidth={halo ? 5 : undefined} paintOrder={halo ? 'stroke' : undefined}>{children}</text>
  )
}

/** A rounded box: a bold title and up to a handful of quiet lines. */
export function Box({ x, y, w, h, title, lines = [], color = 'blue', dashed = false, align = 'middle', size = 11.5 }: {
  x: number; y: number; w: number; h: number; title: string; lines?: string[]; color?: Tone; dashed?: boolean; align?: 'middle' | 'start'; size?: number
}) {
  const t = useTheme()
  const c = tone(t, color)
  const tx = align === 'middle' ? x + w / 2 : x + 12
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={9} fill={c + '1c'} stroke={c} strokeWidth={1.5} strokeDasharray={dashed ? '6 4' : undefined} />
      <Txt x={tx} y={y + 21} bold size={13} fill={t.text} anchor={align}>{title}</Txt>
      {lines.map((l, i) => <Txt key={l} x={tx} y={y + 40 + i * (size + 4)} size={size} anchor={align}>{l}</Txt>)}
    </g>
  )
}

export function Arrow({ d, color = 'text', dashed = false, head = true }: { d: string; color?: Tone; dashed?: boolean; head?: boolean }) {
  const t = useTheme()
  const uid = useContext(Uid)
  return <path d={d} fill="none" stroke={tone(t, color)} strokeWidth={1.8} strokeDasharray={dashed ? '6 4' : undefined} markerEnd={head ? `url(#${uid}-${color})` : undefined} />
}

export function Pill({ x, y, w, label, color = 'blue', h = 28 }: { x: number; y: number; w: number; label: string; color?: Tone; h?: number }) {
  const t = useTheme()
  const c = tone(t, color)
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={h / 2} fill={c + '26'} stroke={c} strokeWidth={1.3} />
      <Txt x={x + w / 2} y={y + h / 2 + 4.5} bold size={12} fill={t.text} anchor="middle">{label}</Txt>
    </g>
  )
}

// ── Page furniture ───────────────────────────────────────────────────────────

export function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  const t = useTheme()
  return (
    <section style={{ marginTop: 40 }}>
      <h2 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 800, color: t.text, display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 28, height: 28, borderRadius: 14, background: t.blue, color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 14 }}>{n}</span>
        {title}
      </h2>
      {children}
    </section>
  )
}

export function P({ children }: { children: React.ReactNode }) {
  const t = useTheme()
  return <p style={{ margin: '6px 0', fontSize: 14, lineHeight: 1.6, color: t.textMuted, maxWidth: 820 }}>{children}</p>
}

export function Callout({ kind = 'blue', title, children }: { kind?: Tone; title: string; children: React.ReactNode }) {
  const t = useTheme()
  const c = tone(t, kind)
  return (
    <div style={{ margin: '10px 0', padding: '10px 14px', borderRadius: 8, background: c + '14', border: `1px solid ${c}55`, fontSize: 13, lineHeight: 1.55, color: t.textMuted, maxWidth: 860, breakInside: 'avoid' }}>
      <b style={{ color: t.text }}>{title}</b> {children}
    </div>
  )
}

export function DataTable({ head, rows, minWidth }: { head: string[]; rows: string[][]; minWidth: number }) {
  const t = useTheme()
  const th: React.CSSProperties = { textAlign: 'left', padding: '8px 10px', fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: `1px solid ${t.border}` }
  const td: React.CSSProperties = { padding: '8px 10px', fontSize: 12.5, color: t.textMuted, borderBottom: `1px solid ${t.border}`, verticalAlign: 'top' }
  return (
    <div style={{ overflowX: 'auto', margin: '12px 0' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%', minWidth, background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 8 }}>
        <thead><tr>{head.map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r[0]}>
              {r.map((cell, i) => <td key={cell} style={i === 0 ? { ...td, fontWeight: 700, color: t.text } : td}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

