/**
 * The pieces of the segment affinity list (business-rules BR-94): the badges, what they mean, and the list itself.
 *
 * Two segments have AFFINITY when the same circuits use both. The list shows each pair with four things, each in its own place so a colour
 * only ever means one thing:
 *   RELATION  (blue / pink / green badge)   what kind of link it is: in series, same routes or protect pair
 *   STRENGTH  (red / orange / grey badge)   how much would be stranded if one went: tied, linked or loose
 *   SHARE     (a bar beside each segment)   how much of THAT segment's demand also uses the other one
 *   SHARED    (the number)                  the demand the two have in common
 * Every badge explains itself on hover.
 */
// Where it sits: SegmentUsePanel mounts AffinityList in both modes: the partners of one segment (Interrogate segment) and the ranking of
// every pair (Segment affinity). No fetching here. It only draws the rows it is given.
import type { AffinityPair } from '../../types'
import { useTheme } from '../../theme'
import { Hint } from './Hint'
import { NavIcon } from './NavIcon'
import { Tooltip } from '../Tooltip'

type T = ReturnType<typeof useTheme>

export type Relation = AffinityPair['relation']
export type Strength = 'tied' | 'linked' | 'loose'

// What each kind of link is, in plain words. The colour is the badge's own, so the list can be read by colour alone.
export const RELATION_META: Record<Relation, { label: string; icon: string; tone: (t: T) => string; tip: string }> = {
  'in series': { label: 'In series', icon: 'inseries', tone: t => t.blue,
    tip: 'The two segments are next to each other (they meet at a landing) and circuits run along one and then the other.' },
  'same routes': { label: 'Same routes', icon: 'sameroutes', tone: t => t.pink,
    tip: 'Not next to each other, yet the same circuits use both. Often a long route that touches two separate cables: the surprising links.' },
  'protect pair': { label: 'Protect pair', icon: 'protect', tone: t => t.green,
    tip: 'Mostly protection traffic: a circuit’s main path uses one and its diverse (protect) path uses the other. They back each other up.' },
}

// How much would be stranded if one segment were not there: the bigger of the two shares. Half or more is "tied" (the same threshold as
// "plan together" in BR-94), a quarter to a half is "linked", less is "loose".
export const STRENGTH_META: Record<Strength, { label: string; tone: (t: T) => string; tip: string }> = {
  tied: { label: 'Tied', tone: t => t.red, tip: 'Half or more of one segment’s demand also uses the other. Plan them together: build, lease or retire one and that demand is stranded on the other.' },
  linked: { label: 'Linked', tone: t => t.orange, tip: 'A quarter to a half of one segment’s demand also uses the other. Worth checking before changing either.' },
  loose: { label: 'Loose', tone: t => t.textFaint, tip: 'Less than a quarter of either segment’s demand is shared. They overlap but mostly stand on their own.' },
}

export function strengthOfShare(share: number): Strength {
  if (share >= 0.5) return 'tied'
  return share >= 0.25 ? 'linked' : 'loose'
}
export const strengthOf = (r: AffinityPair): Strength => strengthOfShare(Math.max(r.share_a, r.share_b))

// A share as a percentage. Anything above zero but under 1% shows as "<1%" so it does not read as nothing.
const pct = (v: number) => (v < 0.01 && v > 0 ? '<1%' : `${Math.round(v * 100)}%`)

// A small coloured badge, with its meaning on hover. The tint is a light wash of the colour, the border and the text are the colour itself.
export function Badge({ tone, label, icon, tip }: { tone: string; label: string; icon?: string; tip: string }) {
  return (
    <Tooltip label={tip} delay={250}>
      <span tabIndex={0} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 11, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', cursor: 'help',
        color: tone, background: tone + '1f', border: `1px solid ${tone}66` }}>
        {icon && <NavIcon id={icon} size={12} />}{label}
      </span>
    </Tooltip>
  )
}

export function RelationBadge({ t, r }: { t: T; r: Relation }) {
  const m = RELATION_META[r]
  return <Badge tone={m.tone(t)} label={m.label} icon={m.icon} tip={m.tip} />
}
export function StrengthBadge({ t, s }: { t: T; s: Strength }) {
  const m = STRENGTH_META[s]
  return <Badge tone={m.tone(t)} label={m.label} tip={m.tip} />
}

// One segment's line inside a pair: its name (a button that opens it) and cable, then how much of ITS demand also uses the other segment.
function SegmentLine({ t, name, system, share, other, focus, onPick }: { t: T; name: string; system: string; share: number; other: string; focus: boolean; onPick: () => void }) {
  const tone = STRENGTH_META[strengthOfShare(share)].tone(t)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 70px 38px', gap: 8, alignItems: 'center' }}>
      <div style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <button type="button" onClick={onPick} title="Interrogate this segment: how it is consumed and what goes with it"
          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontWeight: focus ? 800 : 600, fontSize: 12.5, color: focus ? t.text : t.blue, textAlign: 'left' }}>{name}</button>
        <span style={{ color: t.textFaint, fontSize: 11 }}> · {system}</span>
      </div>
      <Tooltip label={`${pct(share)} of ${name}’s demand also uses ${other}. That much is stranded on it if ${other} is not there.`} delay={250}>
        <span aria-hidden style={{ display: 'block', height: 7, background: t.border, borderRadius: 4, overflow: 'hidden' }}>
          <span style={{ display: 'block', height: '100%', width: `${Math.max(share, 0.01) * 100}%`, background: tone }} />
        </span>
      </Tooltip>
      <span style={{ fontSize: 11.5, fontWeight: 700, color: tone, fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>{pct(share)}</span>
    </div>
  )
}

// The list. `focus` is the segment being interrogated (shown bold). With `rank`, a rank number leads each row and a bar under the shared
// demand shows the measure the list is ranked by.
export function AffinityList({ t, rows, fmt, focus, onPick, rank }: {
  t: T; rows: AffinityPair[]; fmt: (v: number) => string; focus?: string; onPick: (id: string) => void; rank?: 'shared' | 'tied'
}) {
  const cols = `${rank ? '30px ' : ''}minmax(300px, 4fr) 120px 190px minmax(170px, 2fr)`
  const head: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: 5 }
  const top = Math.max(...rows.map(r => (rank === 'tied' ? r.jaccard : r.shared)), 1e-9)
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <div style={{ minWidth: 860 }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 14, padding: '7px 12px', borderBottom: `1px solid ${t.border}` }}>
          {rank && <span style={head}>#</span>}
          <span style={head}>Segments used together
            <Hint text="The bar and percentage beside each segment: how much of THAT segment’s demand also uses the other one. It is what would be stranded on it if the other segment were not there. Red: half or more, orange: a quarter to a half, grey: less." /></span>
          <span style={{ ...head, justifyContent: 'flex-end' }}>Shared demand
            <Hint text="The demand of the circuits that use both segments." /></span>
          <span style={head}>Link
            <Hint text="Relation (blue, pink, green) is what kind of link it is. Strength (red, orange, grey) is how much would be stranded. Hover a badge for its meaning." /></span>
          <span style={head}>Mostly carries
            <Hint text="The end-to-end routes of the circuits behind the pair, biggest first." /></span>
        </div>
        {rows.map((r, i) => {
          const m = rank === 'tied' ? r.jaccard : r.shared
          return (
            <div key={`${r.a.id}|${r.b.id}`} style={{ display: 'grid', gridTemplateColumns: cols, gap: 14, alignItems: 'center', padding: '8px 12px', borderTop: i ? `1px solid ${t.border}` : 'none', fontSize: 12 }}>
              {rank && <span style={{ color: t.textFaint, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}>
                <SegmentLine t={t} name={r.a.name} system={r.a.system} share={r.share_a} other={r.b.name} focus={r.a.id === focus} onPick={() => onPick(r.a.id)} />
                <SegmentLine t={t} name={r.b.name} system={r.b.system} share={r.share_b} other={r.a.name} focus={r.b.id === focus} onPick={() => onPick(r.b.id)} />
              </div>
              <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                <b style={{ fontSize: 13 }}>{fmt(r.shared)}</b>
                <div style={{ color: t.textFaint, fontSize: 11 }}>{r.deals} deal{r.deals === 1 ? '' : 's'}{rank === 'tied' ? ` · ${pct(r.jaccard)} alike` : ''}</div>
                {rank && (
                  <span aria-hidden style={{ display: 'block', height: 4, background: t.border, borderRadius: 2, overflow: 'hidden', marginTop: 3 }}>
                    <span style={{ display: 'block', height: '100%', width: `${(m / top) * 100}%`, background: t.blue }} />
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <RelationBadge t={t} r={r.relation} />
                <StrengthBadge t={t} s={strengthOf(r)} />
              </div>
              <div style={{ color: t.textMuted, fontSize: 11.5, minWidth: 0 }}>
                {r.why[0] ? <>{r.why[0].label} <span style={{ color: t.textFaint }}>{fmt(r.why[0].value)}</span></> : '—'}
                {r.why.length > 1 && (
                  <Tooltip label={r.why.slice(1).map(w => `${w.label} ${fmt(w.value)}`).join(' · ')} delay={250}>
                    <span tabIndex={0} style={{ color: t.textFaint, cursor: 'help' }}> +{r.why.length - 1} more</span>
                  </Tooltip>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
