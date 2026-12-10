/**
 * DemandLogicPitch — the elevator pitch that opens the Demand Logic guide, and the diagrams of its newer sections:
 *   the pitch          what RouteForecaster is, in fifteen seconds and in a minute; business value and technical depth
 *   16  the Demand Pyramid       one demand broken down to scale, five levels, RouteWise above and SegmentWise below
 *   17  the Projection           a seeded Monte Carlo over the whole pipeline: P10 · expected · P90, with slippage
 *   18  markets and the market   metros not towns; sub-region pairs; our share of the market's NEW growth (TeleGeography)
 *   19  where to look            filter and configure, then view and interpret: the eight Analytics views and the map's three modes
 * Static SVG / HTML like the rest of the guide (the print path renders every page at once, off-screen).
 */
import { useTheme } from '../theme'
import { Arrow, Diagram, Pill, Txt, tone } from './guideKit'
import type { Tone } from './guideKit'
import { NavIcon } from './forecast/NavIcon'

// ── The pitch ────────────────────────────────────────────────────────────────

const VALUE: { color: Tone; title: string; line: string }[] = [
  { color: 'green', title: 'Invest where the demand is', line: 'Build, augment, lease or chase a route from the demand on each segment, what is unmet, and which segments are already full — not from anecdote.' },
  { color: 'orange', title: 'Stop stranding capacity', line: 'See which demand is for a segment, which only passes over it, and which segments are always used together, so they are planned together.' },
  { color: 'blue', title: 'Sell what we can serve', line: 'Every deal is checked against the network we have today: serviceable now, no route yet, or not on our system at all.' },
  { color: 'pink', title: 'Decide in real time', line: 'Ask the question and see the answer now — no monthly pack — with the completeness of the pipeline shown live and a weekly Sales and Solutions rhythm behind it.' },
]

const DEPTH: { color: Tone; title: string; line: string }[] = [
  { color: 'blue', title: 'One language, any precision', line: 'Every line says from · to · how much · when · how likely, from “Japan ↔ US, 2 T, 2029” to a verified circuit. Detail rolls up from segment and PoP to sub-region pair; every total drills back to the deal.' },
  { color: 'orange', title: 'Two bases, never merged', line: 'RouteWise is what we sell; SegmentWise is what we build and plan. A 100 G circuit over four hops is 100 G on one basis and 400 G on the other — and both are right.' },
  { color: 'yellow', title: 'Risk-aware, not just a sum', line: 'Demand is probability-weighted, then simulated: a seeded Monte Carlo plays the whole pipeline thousands of times, big deals in or out and quarters slipping, and shows P10 · expected · P90.' },
  { color: 'pink', title: 'Calibrated to the market', line: 'Demand is grouped by metro, rolled up to TeleGeography’s sub-region pairs, and measured as a share of the market’s new growth.' },
  { color: 'green', title: 'Rules you can audit', line: 'Plain words and messy CRM paths are read by rules, not a model: the same text gives the same answer, and anything a person verified is never overwritten.' },
  { color: 'red', title: 'Safe by design', line: 'Confidential cables and landings are hidden from anyone without InfraDev NDA, and the licensed market data is shown only to those who may see it.' },
]

function PitchCard({ color, title, line }: { color: Tone; title: string; line: string }) {
  const t = useTheme()
  const c = tone(t, color)
  return (
    <div style={{ breakInside: 'avoid', padding: '10px 12px', borderRadius: 10, background: c + '14', border: `1px solid ${c}66` }}>
      <div style={{ fontSize: 13.5, fontWeight: 800, color: t.text, marginBottom: 3 }}>{title}</div>
      <div style={{ fontSize: 12, lineHeight: 1.5, color: t.textMuted }}>{line}</div>
    </div>
  )
}

function CardRow({ label, cards, min }: { label: string; cards: typeof VALUE; min: number }) {
  const t = useTheme()
  return (
    <div style={{ marginTop: 14, breakInside: 'avoid' }}>
      <div style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.textFaint, marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: 10 }}>
        {cards.map(c => <PitchCard key={c.title} {...c} />)}
      </div>
    </div>
  )
}

export function ElevatorPitch() {
  const t = useTheme()
  const para: React.CSSProperties = { margin: '8px 0', fontSize: 15, lineHeight: 1.65, color: t.text, maxWidth: 860 }
  return (
    <>
    <section aria-label="Elevator pitch" style={{ marginTop: 22, padding: '18px 20px', borderRadius: 12, border: `1px solid ${t.blue}66`, background: t.blue + '0f' }}>
      <div style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: '0.1em', textTransform: 'uppercase', color: t.blue }}>Elevator pitch</div>
      <h2 style={{ margin: '4px 0 0', fontSize: 22, fontWeight: 800, color: t.text, lineHeight: 1.3 }}>
        One forecast of demand, landed on the real network — so we build, lease and sell with evidence.
      </h2>
      <div style={{ marginTop: 14, fontSize: 11.5, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.textFaint }}>In fifteen seconds</div>
      <p style={para}>
        RouteForecaster turns every deal and early signal into one probability-weighted forecast of demand on our real network, down to the individual segment — so we invest in capacity,
        lease and sell with evidence, in real time.
      </p>
      <div style={{ marginTop: 10, fontSize: 11.5, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.textFaint }}>In a minute</div>
      <p style={para}>
        Every cable we build, lease or retire is a bet on demand — and no single tool today holds all of that demand in one picture. RouteForecaster is that picture. It takes every opportunity,
        early signal and won order, as fuzzy as “Japan to the US, 2 terabits, 2029” or as exact as a verified circuit, and lands it, weighted by how likely it is, on our real network:
        by market, country, sub-region, cable and segment. Solution architects add about two minutes per deal; the CRM stays the source of truth for who and when.
      </p>
      <p style={para}>
        What comes out is not a spreadsheet total. It is a live forecast with a P10–P90 outlook that copes with big all-or-nothing deals and slipping quarters, measured against the market’s own growth,
        and drillable from a regional total to the deal and the segments behind it. Decision makers ask and see the answer now — not in a monthly pack — and know which segment to augment, where to lease,
        which route to chase and what we can sell today.
      </p>
      <CardRow label="What the business gets" cards={VALUE} min={240} />
    </section>
    <div style={{ padding: '0 4px' }}>
      <CardRow label="What makes it trustworthy" cards={DEPTH} min={240} />
      <div style={{ marginTop: 14, fontSize: 12.5, lineHeight: 1.55, color: t.textMuted, maxWidth: 860 }}>
        <b style={{ color: t.text }}>What it asks of the business:</b> a weekly CRM import, about two minutes from a solution architect per deal (part of their objectives), and a regular
        Sales and Solutions rhythm to keep the pipeline verified. <b style={{ color: t.text }}>What it does not ask:</b> to replace Salesforce, to build on CloudSense, or to draw on engineering feasibility
        time just to record an early signal.
      </div>
    </div>
    </>
  )
}

// ── From signal to decision ──────────────────────────────────────────────────

const INPUTS: { color: Tone; title: string; line: string }[] = [
  { color: 'blue', title: 'CRM opportunities', line: 'weekly import · Salesforce stays the truth' },
  { color: 'yellow', title: 'Early signals', line: 'pre-opportunities · no feasibility needed' },
  { color: 'green', title: 'Won orders', line: 'certain · they never slip' },
  { color: 'pink', title: 'Market data', line: 'TeleGeography · by sub-region pair' },
]
const STEPS: { n: string; title: string; line: string }[] = [
  { n: '1', title: 'Enrich', line: 'a solution architect · about 2 minutes a deal' },
  { n: '2', title: 'Weight', line: 'by deal, solution and channel probability' },
  { n: '3', title: 'Land on the network', line: 'real cables, down to the segment' },
  { n: '4', title: 'Aggregate and drill', line: 'every level, and back to the deal' },
  { n: '5', title: 'Simulate', line: 'Monte Carlo · P10 · expected · P90' },
]
const DECISIONS: { color: Tone; title: string; line: string }[] = [
  { color: 'orange', title: 'Build or augment', line: 'segments that are owned but full' },
  { color: 'blue', title: 'Lease or buy', line: 'pools of similar demand' },
  { color: 'pink', title: 'Chase a route', line: 'unmet · Prospective · NDA cables' },
  { color: 'green', title: 'Sell today', line: 'what we can serve now' },
]

export function SignalToDecisionDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="s2d" w={1000} h={348} title="From signal to decision: CRM opportunities, early signals, won orders and market data go in; five steps — enrich, weight, land on the network, aggregate and drill, simulate — turn them into one forecast; it informs four decisions — build or augment, lease or buy, chase a route, sell today">
      <Txt x={20} y={26} bold size={12} fill={t.textFaint}>WHAT WE KNOW</Txt>
      <Txt x={370} y={26} bold size={12} fill={t.textFaint}>WHAT RouteForecaster DOES</Txt>
      <Txt x={735} y={26} bold size={12} fill={t.textFaint}>WHAT WE DECIDE</Txt>
      <rect x={360} y={36} width={290} height={296} rx={12} fill={t.blue + '10'} stroke={t.blue} strokeWidth={1.5} />
      {INPUTS.map((b, i) => {
        const y = 40 + i * 74
        const c = tone(t, b.color)
        return (
          <g key={b.title}>
            <rect x={20} y={y} width={250} height={62} rx={9} fill={c + '1c'} stroke={c} strokeWidth={1.5} />
            <Txt x={34} y={y + 25} bold size={13} fill={t.text}>{b.title}</Txt>
            <Txt x={34} y={y + 45} size={11.5}>{b.line}</Txt>
            <Arrow d={`M270 ${y + 31} H358`} color={b.color} />
          </g>
        )
      })}
      {STEPS.map((s, i) => {
        const y = 48 + i * 56
        return (
          <g key={s.n}>
            <circle cx={386} cy={y + 24} r={13} fill={t.blue} />
            <Txt x={386} y={y + 29} bold size={13} fill="#fff" anchor="middle">{s.n}</Txt>
            <Txt x={410} y={y + 20} bold size={13} fill={t.text}>{s.title}</Txt>
            <Txt x={410} y={y + 38} size={11}>{s.line}</Txt>
          </g>
        )
      })}
      {DECISIONS.map((b, i) => {
        const y = 40 + i * 74
        const c = tone(t, b.color)
        return (
          <g key={b.title}>
            <Arrow d={`M650 ${y + 31} H732`} color={b.color} />
            <rect x={734} y={y} width={246} height={62} rx={9} fill={c + '1c'} stroke={c} strokeWidth={1.5} />
            <Txt x={748} y={y + 25} bold size={13} fill={t.text}>{b.title}</Txt>
            <Txt x={748} y={y + 45} size={11.5}>{b.line}</Txt>
          </g>
        )
      })}
    </Diagram>
  )
}

// ── 16. The Demand Pyramid ───────────────────────────────────────────────────

interface Block { w: number; label: string; color: Tone }
const PYR_TIERS: { name: string; sub: string; blocks: Block[] }[] = [
  { name: 'Total demand', sub: 'RouteWise · 46 deals', blocks: [{ w: 100, label: '8.62 T', color: 'blue' }] },
  { name: 'Sub-region pair', sub: 'TeleGeography’s 13', blocks: [{ w: 42, label: 'East Asia ↔ U.S. & Canada', color: 'blue' }, { w: 37, label: 'East Asia ↔ East Asia', color: 'blue' }, { w: 15, label: 'East Asia ↔ Oceania', color: 'blue' }, { w: 6, label: '', color: 'blue' }] },
  { name: 'Country pair', sub: 'inside its sub-region pair', blocks: [{ w: 42, label: 'HK ↔ US', color: 'blue' }, { w: 9.5, label: 'HK ↔ TW', color: 'blue' }, { w: 9.3, label: 'MY ↔ SG', color: 'blue' }, { w: 6.6, label: 'JP ↔ SG', color: 'blue' }, { w: 11.6, label: 'other', color: 'blue' }, { w: 15, label: 'AU ↔ SG', color: 'blue' }, { w: 6, label: '', color: 'blue' }] },
  { name: 'City (market) pair', sub: 'inside its country pair', blocks: [{ w: 42, label: 'Hong Kong ↔ US West Coast South', color: 'blue' }, { w: 9.5, label: 'HK ↔ Taipei', color: 'blue' }, { w: 9.3, label: 'JB ↔ SG', color: 'blue' }, { w: 6.6, label: 'TYO ↔ SG', color: 'blue' }, { w: 11.6, label: 'other', color: 'blue' }, { w: 15, label: 'Perth ↔ SG', color: 'blue' }, { w: 6, label: '', color: 'blue' }] },
  { name: 'Wet segments + backhaul', sub: 'SegmentWise · the full width', blocks: [{ w: 21, label: 'Backhaul · US', color: 'green' }, { w: 16, label: 'Backhaul · HK', color: 'green' }, { w: 15, label: 'HK–Toucheng', color: 'orange' }, { w: 10, label: 'Seattle–Tokyo', color: 'orange' }, { w: 10, label: 'Segment', color: 'orange' }, { w: 6, label: 'Backhaul', color: 'green' }, { w: 6, label: 'Unity', color: 'orange' }, { w: 16, label: 'other', color: 'orange' }] },
]

export function PyramidDiagram() {
  const t = useTheme()
  const x0 = 190, wAll = 790, rowH = 50
  const ys = [34, 98, 162, 226, 318]
  return (
    <Diagram uid="pyr" w={1000} h={420} title="The Demand Pyramid: total demand, then sub-region pair, country pair and city pair, drawn to scale, each tier directly under the block it breaks down; the basis changes from RouteWise to SegmentWise before the bottom tier of wet segments and country backhaul, which uses the full width">
      <Txt x={20} y={22} bold size={12} fill={t.textFaint}>TIER</Txt>
      <Txt x={x0} y={22} bold size={12} fill={t.textFaint}>DRAWN TO SCALE — A BLOCK’S WIDTH IS ITS SHARE OF THE TOTAL (ILLUSTRATIVE FIGURES)</Txt>
      {PYR_TIERS.map((tier, i) => {
        const y = ys[i]
        let x = x0
        return (
          <g key={tier.name}>
            <Txt x={20} y={y + 21} bold size={12.5} fill={t.text}>{tier.name}</Txt>
            <Txt x={20} y={y + 38} size={10.5}>{tier.sub}</Txt>
            {tier.blocks.map((b, j) => {
              const w = (b.w / 100) * wAll
              const bx = x
              x += w
              const c = tone(t, b.color)
              return (
                <g key={`${tier.name}-${j}`}>
                  <rect x={bx + 1} y={y} width={Math.max(w - 2, 1)} height={rowH} rx={4} fill={c + (i === 4 ? '40' : '33')} stroke={c} strokeWidth={1.3} />
                  {b.label && b.label.length * (w > 140 ? 6.6 : 5.7) < w - 8 && <Txt x={bx + w / 2} y={y + rowH / 2 + 4} size={w > 140 ? 11.5 : 10} bold fill={t.text} anchor="middle">{b.label}</Txt>}
                </g>
              )
            })}
          </g>
        )
      })}
      <line x1={20} x2={980} y1={296} y2={296} stroke={t.orange} strokeWidth={1.5} strokeDasharray="7 5" />
      <Txt x={500} y={289} bold size={12} fill={t.orange} anchor="middle" halo>▲ RouteWise above — the circuit counted once · ▼ SegmentWise below — every segment it uses</Txt>
      <Txt x={20} y={392} size={12}>Click a block to highlight what sits under it; click it again to zoom in; Back or Esc to return. Show or hide backhaul with the toggle.</Txt>
      <Txt x={20} y={410} size={12}>The bottom tier is always SegmentWise: a RouteWise share of a segment means nothing, so it is marked as a change of basis and is wider than the city pair above it.</Txt>
    </Diagram>
  )
}

// ── 17. The Projection ───────────────────────────────────────────────────────

const RUN_RULES: { color: Tone; title: string; line: string }[] = [
  { color: 'blue', title: 'Win or lose each deal, as a whole', line: 'at its opportunity probability — a very large deal is in or out, never 40% of itself' },
  { color: 'blue', title: 'Then each of its solutions', line: 'at the solution’s probability' },
  { color: 'orange', title: 'A winning deal may slip', line: 'one quarter (70%) or two (30%), at the slip chance you set' },
  { color: 'green', title: 'Won deals are certain', line: 'they never slip' },
]
const PROJ = {
  sum: [60, 90, 118, 138, 156, 170],
  mean: [62, 92, 122, 144, 164, 180],
  lo: [48, 68, 86, 100, 112, 122],
  hi: [74, 118, 160, 190, 214, 236],
}

export function ProjectionDiagram() {
  const t = useTheme()
  const base = 330, x0 = 520, step = 74
  const pts = (k: number[]) => k.map((v, i) => `${x0 + i * step + 26},${base - v}`).join(' ')
  const band = [...PROJ.hi.map((v, i) => `${x0 + i * step + 26},${base - v}`), ...PROJ.lo.map((v, i) => `${x0 + i * step + 26},${base - v}`).reverse()].join(' ')
  return (
    <Diagram uid="proj" w={1000} h={400} title="The Projection: each of two thousand runs wins or loses every deal as a whole, then its solutions, and slips winning deals a quarter or two; the bars are the probability-weighted sum, the line the expected outcome, and the band the P10 to P90 range of what could actually land">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>EACH OF 2,000 RUNS PLAYS THE PIPELINE ONCE</Txt>
      {RUN_RULES.map((r, i) => {
        const y = 38 + i * 82
        const c = tone(t, r.color)
        return (
          <g key={r.title}>
            <rect x={20} y={y} width={440} height={70} rx={9} fill={c + '1c'} stroke={c} strokeWidth={1.5} />
            <Txt x={34} y={y + 26} bold size={13} fill={t.text}>{r.title}</Txt>
            <foreignObject x={32} y={y + 32} width={420} height={36}><div style={{ fontSize: 11.5, lineHeight: '15px', color: t.textMuted }}>{r.line}</div></foreignObject>
          </g>
        )
      })}
      <Txt x={500} y={24} bold size={12} fill={t.textFaint}>THE PICTURE: CUMULATIVE DEMAND BY QUARTER</Txt>
      <line x1={x0 - 10} x2={980} y1={base} y2={base} stroke={t.border} />
      {PROJ.sum.map((v, i) => <rect key={`b${i}`} x={x0 + i * step} y={base - v} width={52} height={v} rx={3} fill={t.blue + '55'} stroke={t.blue} strokeWidth={1.2} />)}
      <polygon points={band} fill={t.orange + '33'} stroke="none" />
      <polyline points={pts(PROJ.hi)} fill="none" stroke={t.orange} strokeWidth={1.2} strokeDasharray="4 3" />
      <polyline points={pts(PROJ.lo)} fill="none" stroke={t.orange} strokeWidth={1.2} strokeDasharray="4 3" />
      <polyline points={pts(PROJ.mean)} fill="none" stroke={t.text} strokeWidth={2.4} />
      {PROJ.mean.map((v, i) => <circle key={`m${i}`} cx={x0 + i * step + 26} cy={base - v} r={3.5} fill={t.text} />)}
      {['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6'].map((q, i) => <Txt key={q} x={x0 + i * step + 26} y={base + 18} size={11} anchor="middle">{q}</Txt>)}
      <Txt x={500} y={364} size={11.5}><tspan fill={t.blue} fontWeight={700}>▮ bars</tspan> the probability-weighted sum · <tspan fill={t.text} fontWeight={700}>— line</tspan> the expected outcome</Txt>
      <Txt x={500} y={382} size={11.5}><tspan fill={t.orange} fontWeight={700}>▒ band</tspan> P10 to P90 — what could actually land</Txt>
    </Diagram>
  )
}

// ── 18. Markets and the market yardstick ─────────────────────────────────────

const MARKET_GROUPS: { color: Tone; market: string; rule: string; towns: string[] }[] = [
  { color: 'blue', market: 'Greater Tokyo', rule: 'one metro, many landing towns', towns: ['Chikura', 'Minamiboso', 'Chiba', 'Tokyo'] },
  { color: 'green', market: 'US West Coast North', rule: 'at or above 42°N', towns: ['Seattle', 'Portland', 'Bandon'] },
  { color: 'orange', market: 'US West Coast South', rule: 'below 42°N', towns: ['San Francisco', 'Los Angeles', 'Grover Beach'] },
]
const LEVELS: { color: Tone; name: string; note: string }[] = [
  { color: 'text', name: 'Segment', note: 'one cable segment' },
  { color: 'blue', name: 'City pair', note: 'a market pair — Greater Tokyo, not Chikura' },
  { color: 'green', name: 'Country pair', note: 'Japan ↔ United States' },
  { color: 'pink', name: 'Sub-region pair', note: 'East Asia ↔ U.S. & Canada · 13 sub-regions in 7 regions' },
]

export function MarketsDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="mkt" w={1000} h={420} title="Towns roll up into markets, such as Greater Tokyo and the north and south of the US West Coast; demand is profiled at segment, city pair, country pair and sub-region pair; at sub-region pair our share is our new demand landing in the years divided by the growth in the market's used Gbps over the same years">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>MARKETS: A METRO, NOT A TOWN</Txt>
      {MARKET_GROUPS.map((g, i) => {
        const y = 38 + i * 118
        const c = tone(t, g.color)
        return (
          <g key={g.market}>
            {g.towns.map((town, j) => (
              <g key={town}>
                <Pill x={20} y={y + j * 26} w={124} h={22} label={town} color={g.color} />
                <Arrow d={`M144 ${y + j * 26 + 11} H196`} color={g.color} />
              </g>
            ))}
            <rect x={198} y={y} width={252} height={Math.max(g.towns.length * 26 - 4, 66)} rx={9} fill={c + '1c'} stroke={c} strokeWidth={1.5} />
            <Txt x={212} y={y + 26} bold size={13.5} fill={t.text}>{g.market}</Txt>
            <Txt x={212} y={y + 46} size={11.5}>{g.rule}</Txt>
          </g>
        )
      })}
      <Txt x={500} y={24} bold size={12} fill={t.textFaint}>FOUR LEVELS OF PROFILE, THEN THE MARKET YARDSTICK</Txt>
      {LEVELS.map((l, i) => {
        const y = 38 + i * 50
        const c = tone(t, l.color)
        return (
          <g key={l.name}>
            <rect x={500} y={y} width={480} height={42} rx={8} fill={c + '1c'} stroke={c} strokeWidth={1.4} />
            <Txt x={514} y={y + 26} bold size={13} fill={t.text}>{l.name}</Txt>
            <Txt x={640} y={y + 26} size={11.5}>{l.note}</Txt>
          </g>
        )
      })}
      <rect x={500} y={248} width={480} height={150} rx={10} fill={t.pink + '14'} stroke={t.pink} strokeWidth={1.5} />
      <Txt x={516} y={274} bold size={13.5} fill={t.text}>Our share of the market’s new growth</Txt>
      <Txt x={516} y={298} size={12} fill={t.text}>our new lit demand landing in the years</Txt>
      <line x1={516} x2={780} y1={308} y2={308} stroke={t.text} strokeWidth={1.4} />
      <Txt x={516} y={326} size={12} fill={t.text}>growth in the market’s used Gbps over the same years</Txt>
      <Txt x={516} y={352} size={11.5}>Border-crossing circuits only, as TeleGeography excludes domestic.</Txt>
      <Txt x={516} y={370} size={11.5}>A share of new growth, because our demand is sales: it is not total market share.</Txt>
      <Txt x={516} y={388} size={11.5}>Licensed data: uploaded and seen only by Forecasting or InfraDev NDA.</Txt>
    </Diagram>
  )
}

// ── 19. Where to look ────────────────────────────────────────────────────────

const VIEWS: { icon: string; name: string; q: string }[] = [
  { icon: 'demandbars', name: 'Demand', q: 'How much, where and when?' },
  { icon: 'pyramid', name: 'Pyramid', q: 'How does the total break down, to scale?' },
  { icon: 'segmentuse', name: 'Segment use', q: 'What is a segment really used for?' },
  { icon: 'unmet', name: 'Unmet demand', q: 'What can we not serve today?' },
  { icon: 'cables', name: 'Cables', q: 'Which cables carry locked or fungible demand?' },
  { icon: 'map', name: 'Map', q: 'Where is it, and can the network carry it?' },
  { icon: 'price', name: 'Price', q: 'What will demand pay, against our free capacity?' },
  { icon: 'market', name: 'Market', q: 'How does our new demand compare with the market’s growth?' },
]
export function AnalyticsLayoutDiagram() {
  const t = useTheme()
  const tabW = 116, gap = 4
  return (
    <Diagram uid="lay" w={1000} h={330} title="The Analytics page has two areas: Filter and configure, which says what is counted — slice, measure, mode, quarters, service, commercial and bands — and View and interpret, a row of eight tabs, each answering a different question about the same filtered demand">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>FILTER & CONFIGURE — WHAT IS COUNTED · APPLIES TO EVERY VIEW BELOW</Txt>
      <rect x={20} y={34} width={960} height={74} rx={10} fill={t.bgCard} stroke={t.border} strokeWidth={1.5} />
      <Pill x={32} y={44} w={430} h={24} label="Slice: customer · city pair · sub-region pair · cable · pipe stage…" color="blue" />
      <Pill x={474} y={44} w={80} h={24} label="Measure" color="text" />
      <Pill x={566} y={44} w={64} h={24} label="Mode" color="text" />
      <Pill x={642} y={44} w={150} h={24} label="From / to quarter" color="text" />
      <Pill x={32} y={74} w={310} h={24} label="Firm · Likely · Speculative · Won · Watchlist" color="green" />
      <Pill x={354} y={74} w={240} h={24} label="Service: Dark · Spectrum · Lit" color="text" />
      <Pill x={606} y={74} w={200} h={24} label="Commercial: IRU · Lease" color="text" />
      <Txt x={20} y={142} bold size={12} fill={t.textFaint}>VIEW & INTERPRET — CHOOSE A VIEW · EACH READS THE SAME FILTERED DEMAND DIFFERENTLY</Txt>
      {VIEWS.map((v, i) => {
        const x = 20 + i * (tabW + gap) + i * 0.5
        const c = i === 0 ? t.blue : t.textMuted
        return (
          <g key={v.name}>
            <path d={`M${x} 214 V166 a8 8 0 0 1 8 -8 H${x + tabW - 8} a8 8 0 0 1 8 8 V214`} fill={i === 0 ? t.blue + '1c' : t.bgDeep} stroke={i === 0 ? t.blue : t.border} strokeWidth={1.4} />
            <g transform={`translate(${x + 10},${176})`} style={{ color: c }}><NavIcon id={v.icon} size={18} /></g>
            <Txt x={x + 30} y={190} bold size={11} fill={i === 0 ? t.blue : t.text}>{v.name}</Txt>
            <foreignObject x={x + 4} y={222} width={tabW - 8} height={64}><div style={{ fontSize: 11, lineHeight: '14px', color: t.textMuted, textAlign: 'center' }}>{v.q}</div></foreignObject>
          </g>
        )
      })}
      <rect x={20} y={214} width={960} height={2} fill={t.border} />
      <Txt x={500} y={312} size={12} anchor="middle">The filters hide away on a phone, leaving a one-line summary of what is counted, so the views are on the first screen.</Txt>
    </Diagram>
  )
}
