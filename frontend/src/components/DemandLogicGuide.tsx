/**
 * DemandLogicGuide — the "Demand Logic" page of the in-app guide (UserGuide page 11).
 *
 * A diagram-first explanation of how RouteForecaster works:
 *   1  why RouteForecaster: the gaps it fills, the solution architect's role, every maturity and depth, instant analytics
 *   2  the whole pipeline, source to screen
 *   3  one set of demand signals, four questions (three supply-side decisions that overlap)
 *   4  CRM → enrichment (what an import owns, the enrichment ladder, the weekly cycle)
 *   5  pre-opportunity types (families, evidence, dates, where a hand-entered signal goes)
 *   6  from a deal to weighted demand (probabilities, option shares, bands, units)
 *   7  RouteWise and SegmentWise (what you sell, what you build and plan)
 *   8  endpoint demand vs segment demand (end to end / one end / through) and segment affinity
 *   9  aggregation (one service counted at every level; quarters)
 *  10  disaggregation (from a total back to the deal, solution, circuit and segments)
 *  11  "can we serve it today?" (the serviceability decision)
 *  12  the four cable types, assumed local loops, and locked vs fungible demand
 *  13  real, target and future sites and cables (and where an InfraDev NDA cable fits)
 *  14  finding circuit options: the staged Option Finder
 *  15  describing a solution in words: the Solution Parser
 *
 * Section 6 also covers what the customer buys (Lease or IRU; Dark, Spectrum or Lit).
 *
 * Everything is static SVG / HTML: the guide's print path renders every page at once, off-screen,
 * so nothing here may depend on hover or a click. Diagrams take their colours from the theme.
 * The facts are the RouteForecaster documentation's (docs/routeforecaster/*.md), checked against the
 * screens; the original spec is archived in docs/routeforecaster/archive/.
 */
import { createContext, useContext } from 'react'
import { useTheme } from '../theme'
import { CODE_FONT } from './forecast/SegmentChain'

type T = ReturnType<typeof useTheme>
type Tone = 'text' | 'blue' | 'green' | 'orange' | 'pink' | 'red' | 'yellow'

const Uid = createContext('d')

const tone = (t: T, k: Tone): string => ({ text: t.textMuted, blue: t.blue, green: t.green, orange: t.orange, pink: t.pink, red: t.red, yellow: t.yellow })[k]

// ── Diagram primitives ───────────────────────────────────────────────────────

function Diagram({ uid, w, h, title, children }: { uid: string; w: number; h: number; title: string; children: React.ReactNode }) {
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

function Txt({ x, y, children, size = 12, bold = false, fill, anchor = 'start', halo = false }: {
  x: number; y: number; children: React.ReactNode; size?: number; bold?: boolean; fill?: string; anchor?: 'start' | 'middle' | 'end'; halo?: boolean
}) {
  const t = useTheme()
  return (
    <text x={x} y={y} fontSize={size} fontWeight={bold ? 700 : 400} fill={fill ?? t.textMuted} textAnchor={anchor}
      stroke={halo ? t.bgCard : undefined} strokeWidth={halo ? 5 : undefined} paintOrder={halo ? 'stroke' : undefined}>{children}</text>
  )
}

/** A rounded box: a bold title and up to a handful of quiet lines. */
function Box({ x, y, w, h, title, lines = [], color = 'blue', dashed = false, align = 'middle', size = 11.5 }: {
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

function Arrow({ d, color = 'text', dashed = false, head = true }: { d: string; color?: Tone; dashed?: boolean; head?: boolean }) {
  const t = useTheme()
  const uid = useContext(Uid)
  return <path d={d} fill="none" stroke={tone(t, color)} strokeWidth={1.8} strokeDasharray={dashed ? '6 4' : undefined} markerEnd={head ? `url(#${uid}-${color})` : undefined} />
}

function Pill({ x, y, w, label, color = 'blue', h = 28 }: { x: number; y: number; w: number; label: string; color?: Tone; h?: number }) {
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

function Section({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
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

function P({ children }: { children: React.ReactNode }) {
  const t = useTheme()
  return <p style={{ margin: '6px 0', fontSize: 14, lineHeight: 1.6, color: t.textMuted, maxWidth: 820 }}>{children}</p>
}

function Callout({ kind = 'blue', title, children }: { kind?: Tone; title: string; children: React.ReactNode }) {
  const t = useTheme()
  const c = tone(t, kind)
  return (
    <div style={{ margin: '10px 0', padding: '10px 14px', borderRadius: 8, background: c + '14', border: `1px solid ${c}55`, fontSize: 13, lineHeight: 1.55, color: t.textMuted, maxWidth: 860 }}>
      <b style={{ color: t.text }}>{title}</b> {children}
    </div>
  )
}

// ── 1. The whole pipeline ────────────────────────────────────────────────────

function PipelineDiagram() {
  const t = useTheme()
  const levels = ['Country', 'Country pair', 'City pair', 'Cable system', 'Segment', 'PoP', 'Customer']
  return (
    <Diagram uid="pipe" w={1000} h={496} title="From CRM and pre-opportunities, through deals, solutions and circuit options to demand lines, then aggregated into seven levels and shown on the dashboard, analytics, map and export">
      <Txt x={20} y={24} bold size={11} fill={t.textFaint}>WHERE DEMAND COMES FROM</Txt>
      <Box x={20} y={62} w={190} h={78} title="CRM (weekly import)" lines={['Opportunities from the CRM', 'its fields are read-only here']} color="blue" />
      <Box x={20} y={152} w={190} h={78} title="Pre-opportunities" lines={['Entered by hand — early signals:', 'RFPs, rumours, white-space']} color="orange" />
      <Arrow d="M210 101 H240" head={false} /><Arrow d="M210 191 H240" head={false} />
      <Arrow d="M240 101 V191" head={false} /><Arrow d="M240 176 H258" />
      <Box x={262} y={96} w={160} h={160} title="Deal" lines={['customer · seller · architect', 'probability (CRM, or an', 'architect override)', 'close quarter · NDA', 'A pre-opp and its CRM twin', 'count once']} color="blue" size={11} />
      <Arrow d="M422 176 H446" />
      <Box x={450} y={96} w={150} h={160} title="Solutions" lines={['what the customer buys', 'A end → Z end', 'size × quantity', 'Dark / Spectrum / Lit', 'protected? Lease / IRU', 'RFS quarter']} color="green" size={11} />
      <Arrow d="M600 176 H624" />
      <Box x={628} y={96} w={150} h={160} title="Circuit options" lines={['routes over real cables', 'the customer picks one:', 'shares total ≤ 100%', 'primary (+ protect path)', 'segments end to end']} color="green" size={11} />
      <Arrow d="M778 176 H802" />
      <Box x={806} y={96} w={174} h={160} title="Demand lines" lines={['one per circuit option', 'weighted Gbps and FP', 'quarter · band', 'serviceability reason', 'counted if verified or', 'auto high-confidence']} color="blue" size={11} />
      <Arrow d="M525 256 V292 H893 V260" dashed color="orange" />
      <Txt x={709} y={286} size={11} fill={t.orange} anchor="middle" halo>no route yet → still counted, at the solution’s city pair</Txt>

      <Txt x={20} y={328} bold size={11} fill={t.textFaint}>EVERY DEMAND LINE IS ADDED UP AT SEVEN LEVELS</Txt>
      <Arrow d="M893 260 V340" head={false} />
      <path d="M79 340 H893" stroke={t.textMuted} strokeWidth={1.8} fill="none" />
      {levels.map((l, i) => (
        <g key={l}>
          <Arrow d={`M${79 + i * 128} 340 V362`} />
          <Pill x={20 + i * 128} y={364} w={118} label={l} color="blue" />
        </g>
      ))}
      <Arrow d="M479 394 V422" />
      <Box x={140} y={426} w={720} h={36} title="Dashboard · Analytics · Map · Master export" lines={[]} color="green" />
      <Txt x={500} y={480} size={11} anchor="middle">every view reads the same demand lines, so they always agree</Txt>
    </Diagram>
  )
}

// ── 1b. One set of demand signals, four questions ────────────────────────────

const QUESTIONS: { y: number; color: Tone; title: string; tag: string; lines: string[] }[] = [
  { y: 14, color: 'blue', title: '1 · Where is our specific demand on our current network?', tag: 'SUPPLY · AOP', lines: [
    'Guides better AOP (annual operating plan) investment in the capacity we hold.',
    'SegmentWise demand on the segments and systems we own or lease; “owned but full”; the augmentation list.',
    'Today: Analytics (segment and system views) and Unmet demand → Owned but full.'] },
  { y: 116, color: 'green', title: '2 · Where do we have pools of similar demand?', tag: 'SUPPLY · OFFNET', lines: [
    'Guides the Offnet Supercell team to take down targeted bulk leases.',
    'Clusters of similar city-pair and route demand that one bulk lease could serve.',
    'Today: the Analytics city-pair and country-pair slices. A dedicated view is planned.'] },
  { y: 218, color: 'orange', title: '3 · Where is our general route demand?', tag: 'SUPPLY · INFRADEV', lines: [
    'Anchors investment in new InfraDev cable acquisitions.',
    'RouteWise demand on city and country pairs, including demand on Prospective and InfraDev NDA cables,',
    'and demand locked to a cable we do not have.',
    'Today: Analytics → Cables (locked vs fungible); Unmet demand → Prospective Cables wanted.'] },
  { y: 320, color: 'pink', title: '4 · What is the shape and size of our demand trajectory?', tag: 'BENCHMARK', lines: [
    'Demand over time by confidence band, checked against external industry totals.',
    'Not a supply decision: it tests whether the whole picture is believable.',
    'Today: Dashboard and the Analytics trend by band. Planned: comparison with industry aggregates.'] },
]

function FourQuestionsDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="fq" w={1000} h={456} title="One consolidated set of demand signals answers four questions: where our demand is on the current network, where pools of similar demand are, where general route demand is, and the shape and size of the demand trajectory; the first three guide supply-side decisions">
      <Box x={20} y={139} w={230} h={150} title="One demand signal" lines={['every deal’s weighted demand,', 'with its probability,', 'landed on real cables', '(city pair until routed)', 'RouteWise and SegmentWise', 'by quarter and band']} color="blue" size={11} />
      <Arrow d="M250 214 H270" head={false} /><Arrow d="M270 61 V367" head={false} />
      {QUESTIONS.map(q => (
        <g key={q.y}>
          <Arrow d={`M270 ${q.y + 47} H288`} />
          <Box x={292} y={q.y} w={688} h={94} title={q.title} lines={q.lines} color={q.color} align="start" size={11.5} />
          <Pill x={830} y={q.y + 8} w={140} h={22} label={q.tag} color={q.color} />
        </g>
      ))}
      <Txt x={500} y={444} size={11.5} anchor="middle" fill={t.textMuted}>Questions 1–3 guide supply-side decisions; question 4 checks the whole signal. All four read the same demand lines.</Txt>
    </Diagram>
  )
}

const VENN_CIRCLES: { cx: number; cy: number; color: Tone; n: string; lines: string[]; lx: number; ly: number }[] = [
  { cx: 215, cy: 215, color: 'blue', n: '1', lines: ['Current', 'network'], lx: 165, ly: 205 },
  { cx: 385, cy: 215, color: 'orange', n: '3', lines: ['New InfraDev', 'cable routes'], lx: 435, ly: 205 },
  { cx: 300, cy: 340, color: 'green', n: '2', lines: ['Pools of', 'similar demand'], lx: 300, ly: 395 },
]

const VENN_OVERLAPS: { cx: number; cy: number; w: number; label: string }[] = [
  { cx: 300, cy: 160, w: 46, label: '1+3' },
  { cx: 212, cy: 298, w: 46, label: '1+2' },
  { cx: 388, cy: 298, w: 46, label: '2+3' },
  { cx: 300, cy: 258, w: 58, label: '1+2+3' },
]

const VENN_EXAMPLES: { y: number; title: string; lines: string[] }[] = [
  { y: 44, title: '1 + 3 · New cable vs current network', lines: [
    'A new cable moves demand off our current routes:', 'a new Perth–Tokyo cable takes 40 G off a full', 'segment we had planned to augment. Buy it, and', 'the AOP augmentation need shrinks.'] },
  { y: 150, title: '1 + 2 · Bulk lease vs current network', lines: [
    'A bulk lease serves demand existing capacity', 'could have served: leasing Singapore–Hong Kong', 'while our own segment there sits part-empty', 'counts the same demand twice.'] },
  { y: 256, title: '2 + 3 · Bulk lease vs new cable', lines: [
    'One pool of demand can be met by either: a bulk', 'lease on the route weakens the case for the cable', 'that would carry it — and a new cable makes the', 'lease redundant.'] },
  { y: 362, title: '1 + 2 + 3 · All three at once', lines: [
    'One Sydney–Singapore deal can sit on an owned-but-', 'full segment, in a lease pool and on a Prospective', 'cable option at the same time. Count it once, and', 'say how it is shared between the answers.'] },
]

function SupplyVennDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="venn" w={1000} h={560} title="Three overlapping circles for the supply decisions: current network, bulk lease pools and new cable routes, sitting on one consolidated demand signal inside the frame of question 4, the whole demand trajectory; examples show what each overlap means">
      <rect x={10} y={10} width={980} height={540} rx={12} fill="none" stroke={tone(t, 'text')} strokeWidth={1.5} strokeDasharray="7 5" />
      <Txt x={24} y={32} bold size={12} fill={t.text}>4 · The frame: shape and size of the whole trajectory, tested against industry aggregates</Txt>
      {VENN_CIRCLES.map(c => (
        <circle key={c.n} cx={c.cx} cy={c.cy} r={135} fill={tone(t, c.color) + '26'} stroke={tone(t, c.color)} strokeWidth={1.8} />
      ))}
      {VENN_CIRCLES.map(c => (
        <g key={c.n}>
          <Txt x={c.lx} y={c.ly} size={22} bold fill={t.text} anchor="middle">{c.n}</Txt>
          {c.lines.map((l, i) => <Txt key={l} x={c.lx} y={c.ly + 18 + i * 14} size={11} anchor="middle" fill={t.text}>{l}</Txt>)}
        </g>
      ))}
      {VENN_OVERLAPS.map(o => <Pill key={o.label} x={o.cx - o.w / 2} y={o.cy - 11} w={o.w} h={22} label={o.label} color="pink" />)}
      <Arrow d="M300 486 V477" />
      <Box x={20} y={486} w={580} h={56} title="One consolidated demand signal" lines={['every deal, weighted by probability, on real cables']} color="blue" size={11} />
      {VENN_EXAMPLES.map(e => <Box key={e.title} x={620} y={e.y} w={360} h={96} title={e.title} lines={e.lines} color="pink" align="start" size={11} />)}
      <Txt x={620} y={488} size={11.5}>The circles overlap because the same weighted demand</Txt>
      <Txt x={620} y={504} size={11.5}>can be met by any of the three supply answers — so it</Txt>
      <Txt x={620} y={520} size={11.5}>has to be counted once, in one place.</Txt>
    </Diagram>
  )
}

// ── 2. CRM → enrichment ──────────────────────────────────────────────────────

function ImportDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="imp" w={1000} h={330} title="A weekly CRM snapshot replaces the CRM-owned fields of each deal but never the RouteBuilder-owned enrichment; deals missing from the snapshot leave the forecast but keep their history">
      <Box x={20} y={50} w={190} h={150} title="CRM export" lines={['one file, every week', 'Opportunity ID · name', 'account · owner · architect', 'stage · probability', 'close date · description', 'line items (free text)']} color="blue" />
      <Arrow d="M210 125 H290" />
      <Txt x={250} y={116} bold size={12} fill={t.text} anchor="middle" halo>Import</Txt>
      <Box x={294} y={30} w={310} h={118} title="CRM-owned · read-only" lines={['opportunity · customer · seller · architect', 'stage · CRM probability · close date', 'description · line items', 'replaced by every weekly import']} color="blue" />
      <Box x={294} y={166} w={310} h={134} title="RouteBuilder-owned · kept permanently" lines={['solutions · circuit options · paths', 'probability override + reason', 'notes · NDA flag · links', 'verification (who, when)', 'an import never touches these']} color="green" />
      <Arrow d="M604 89 H640" color="blue" />
      <Box x={644} y={30} w={336} h={72} title="Still in this week’s file" lines={['CRM fields refreshed, enrichment untouched']} color="blue" />
      <Box x={644} y={116} w={336} h={90} title="Missing, or closed-lost" lines={['leaves the forecast, keeps its history', 'comes back if it reappears']} color="orange" />
      <Box x={644} y={220} w={336} h={80} title="Closed-won" lines={['reported as won', 'does not change capacity or usage']} color="green" />
    </Diagram>
  )
}

function LadderDiagram() {
  const t = useTheme()
  const steps: { x: number; title: string; icon: string; lines: string[]; color: Tone }[] = [
    { x: 20, title: 'Unenriched', icon: '○', lines: ['no solutions yet', 'NOT counted'], color: 'red' },
    { x: 265, title: 'Auto · low confidence', icon: '◔', lines: ['read from CRM text, unsure', 'NOT counted until verified'], color: 'orange' },
    { x: 510, title: 'Auto · high confidence', icon: '◕', lines: ['exact matches in the text', 'COUNTED, awaiting verification'], color: 'blue' },
    { x: 755, title: 'Verified', icon: '●', lines: ['confirmed by a solution architect', 'COUNTED · never overwritten'], color: 'green' },
  ]
  return (
    <Diagram uid="lad" w={1000} h={270} title="The enrichment ladder: unenriched and low-confidence deals do not count; high-confidence and verified ones do; the goal is every deal verified">
      <Txt x={20} y={26} bold size={11} fill={t.textFaint}>EVERY DEAL SITS ON ONE RUNG</Txt>
      {steps.map(s => <Box key={s.title} x={s.x} y={40} w={225} h={92} title={`${s.icon}  ${s.title}`} lines={s.lines} color={s.color} />)}
      <Arrow d="M245 86 H261" /><Arrow d="M490 86 H506" /><Arrow d="M735 86 H751" />
      <path d="M20 152 H490" stroke={t.textFaint} strokeWidth={3} />
      <Txt x={255} y={174} bold size={12} fill={t.textFaint} anchor="middle">does not count in the forecast yet</Txt>
      <path d="M510 152 H980" stroke={t.green} strokeWidth={3} />
      <Txt x={745} y={174} bold size={12} fill={t.green} anchor="middle">counts in demand (high-confidence is marked “auto” and provisional)</Txt>
      <Box x={20} y={190} w={960} h={66} title="How a deal climbs" lines={['The Enrichment Wizard reads product, bandwidth, quantity, A/Z end, term, RFS and target price from the CRM line items and learns your alias rules;', 'the architect completes the solution and clicks Verify. The aim is 100% verified — the Pipeline page shows where the gap is.']} color="blue" align="start" size={11.5} />
    </Diagram>
  )
}

// ── 3. Pre-opportunity types ─────────────────────────────────────────────────

const FAMILIES: { name: string[]; color: Tone; types: string[]; note?: string }[] = [
  { name: ['Customer', 'procurement'], color: 'green', types: ['RFP / RFI pre-alert', 'RFP in preparation', 'Budgetary quote', 'Stated requirement', 'Capacity plan', 'Workshop or trial'] },
  { name: ['Existing-account', 'lifecycle'], color: 'green', types: ['Contract / IRU expiry', 'Growth on circuits', 'Migration', 'Win-back', 'Upsell / cross-sell', 'Our capacity trigger'] },
  { name: ['Customer', 'project'], color: 'green', types: ['DC or cloud region', 'New site or M&A'] },
  { name: ['Market and', 'ecosystem'], color: 'blue', types: ['New cable forming*', 'DC opening', 'Regulatory change*', 'Govt programme', 'Outage diversity'] },
  { name: ['Competitor', ''], color: 'blue', types: ['Win or loss*', 'Incumbent expiring', 'Price move*', 'Capacity shortage', 'Competitor exit*'] },
  { name: ['Channel and', 'referral'], color: 'blue', types: ['Partner referral', 'Carrier swap', 'Public tender'] },
  { name: ['Weak or', 'speculative'], color: 'orange', types: ['Rumour', 'Conference chatter', 'Press or hiring', 'White-space hunch'], note: 'WATCHLIST' },
]

function FamiliesDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="fam" w={1000} h={290} title="Seven families of hand-entered signal and the types in each; the weak or speculative family defaults to the watchlist">
      {FAMILIES.map((f, i) => {
        const x = 6 + i * 142
        const c = tone(t, f.color)
        return (
          <g key={f.name.join('')}>
            <rect x={x} y={14} width={136} height={196} rx={9} fill={c + '18'} stroke={c} strokeWidth={1.5} />
            {f.name.map((ln, k) => <Txt key={ln || 'x'} x={x + 10} y={34 + k * 15} bold size={12} fill={t.text}>{ln}</Txt>)}
            {f.types.map((ty, j) => <Txt key={ty} x={x + 10} y={72 + j * 21} size={11}>{ty}</Txt>)}
            {f.note && <Pill x={x + 10} y={176} w={116} h={22} label={f.note} color="orange" />}
          </g>
        )
      })}
      <Txt x={20} y={236} size={11.5}>* market intel only — no route or quantity; it attaches to a customer, place or cable and can spawn demand signals.</Txt>
      <Txt x={20} y={256} size={11.5}>Each type shows a typical probability range and our measured win rate as guidance — the probability is always typed by a person.</Txt>
      <Txt x={20} y={276} size={11.5}>Green = demand that starts with the customer · Blue = market and partners · Orange = unverified, worth watching, not counting.</Txt>
    </Diagram>
  )
}

const EVIDENCE_TONE: Tone[] = ['green', 'green', 'blue', 'blue', 'orange']

function SignalFlowDiagram() {
  const t = useTheme()
  const evidence = ['In writing', 'Verbal', 'Third party', 'Inference', 'Rumour']
  const dates = ['Hard date', 'Customer quarter', 'Our estimate', 'Placeholder']
  return (
    <Diagram uid="sig" w={1000} h={440} title="A hand-entered signal is either in the forecast or on the watchlist depending on its family and evidence; it ends by merging into a CRM opportunity, being won, retired or lost">
      <Box x={20} y={30} w={200} h={130} title="Hand-entered signal" lines={['type · customer', 'A → Z and size', 'evidence · dates', 'probability (typed)']} color="orange" />
      <Arrow d="M220 95 H262 V62 H300" /><Arrow d="M220 95 H262 V166 H300" />
      <Box x={304} y={20} w={270} h={76} title="In the forecast" lines={['counted by band from its probability']} color="green" />
      <Box x={304} y={126} w={270} h={96} title="On the watchlist" lines={['weak family, or rumour-grade evidence', 'visible · out of the firm forecast', 'can be included on purpose']} color="orange" />
      <Arrow d="M439 126 V100" dashed color="orange" />
      <Arrow d="M574 58 H600" head={false} /><Arrow d="M574 174 H600" head={false} /><Arrow d="M600 58 V255" head={false} />
      <Arrow d="M600 58 H628" /><Arrow d="M600 133 H628" /><Arrow d="M600 189 H628" /><Arrow d="M600 255 H628" />
      <Box x={632} y={20} w={348} h={78} title="Reaches the CRM → merge" lines={['counts once · notes and enrichment carry over', 'its class is kept to measure conversion']} color="blue" />
      <Box x={632} y={110} w={348} h={46} title="Won" lines={[]} color="green" />
      <Box x={632} y={166} w={348} h={46} title="Lost" lines={[]} color="red" />
      <Box x={632} y={222} w={348} h={66} title="Retired — with a reason" lines={['went to a competitor · cancelled · timing slipped', 'no longer relevant · duplicate']} color="text" />

      <Txt x={20} y={246} bold size={11} fill={t.textFaint}>HOW SURE ARE WE IT IS REAL?  (evidence — a different question from probability)</Txt>
      {evidence.map((e, i) => <Pill key={e} x={20 + i * 118} y={256} w={110} h={30} label={e} color={EVIDENCE_TONE[i]} />)}
      <Txt x={20} y={312} bold size={11} fill={t.textFaint}>HOW CERTAIN IS THE DATE?</Txt>
      {dates.map((e, i) => <Pill key={e} x={20 + i * 150} y={322} w={142} h={30} label={e} color={i === 3 ? 'orange' : 'blue'} />)}
      <Txt x={20} y={386} size={11.5}>A signal nobody has touched for 45 days (a setting) is flagged <tspan fontWeight={700} fill={t.text}>stale</tspan>, so it gets a look or is retired.</Txt>
      <Txt x={20} y={406} size={11.5}>Evidence and probability are different: a rumour can be about a huge deal; a written RFP can be a long shot.</Txt>
    </Diagram>
  )
}

// ── 4. Deal → weighted demand ────────────────────────────────────────────────

function WeightDiagram() {
  const t = useTheme()
  const chips: { w: number; title: string; v: string; sub: string; c: Tone }[] = [
    { w: 130, title: 'Size', v: '100 G', sub: 'per circuit', c: 'green' },
    { w: 120, title: 'Quantity', v: '2', sub: 'circuits', c: 'green' },
    { w: 168, title: 'Deal probability', v: '35%', sub: 'override, else CRM', c: 'blue' },
    { w: 150, title: 'Solution prob.', v: '100%', sub: 'default', c: 'blue' },
    { w: 130, title: 'Channel share', v: '100%', sub: 'linked deals', c: 'blue' },
  ]
  let x = 20
  return (
    <Diagram uid="wgt" w={1000} h={470} title="Weighted demand is size times quantity times the deal, solution and channel probabilities; it is split across the circuit options by their shares, banded by probability, and held in lit Gbps, fibre pairs or spectrum slices">
      <Txt x={20} y={24} bold size={11} fill={t.textFaint}>ONE SOLUTION, WEIGHTED   (example: 2 × 100 G on a 35% deal)</Txt>
      {chips.map((c, i) => {
        const bx = x
        x += c.w + 30
        return (
          <g key={c.title}>
            <rect x={bx} y={36} width={c.w} height={74} rx={9} fill={tone(t, c.c) + '1c'} stroke={tone(t, c.c)} strokeWidth={1.5} />
            <Txt x={bx + c.w / 2} y={56} size={11} anchor="middle">{c.title}</Txt>
            <Txt x={bx + c.w / 2} y={82} size={22} bold fill={t.text} anchor="middle">{c.v}</Txt>
            <Txt x={bx + c.w / 2} y={100} size={10.5} anchor="middle" fill={t.textFaint}>{c.sub}</Txt>
            {i < chips.length - 1 && <Txt x={bx + c.w + 15} y={80} size={22} bold fill={t.text} anchor="middle">×</Txt>}
          </g>
        )
      })}
      <Txt x={x - 15} y={80} size={22} bold fill={t.text} anchor="middle">=</Txt>
      <rect x={x + 4} y={36} width={1000 - x - 24} height={74} rx={9} fill={t.green + '30'} stroke={t.green} strokeWidth={2} />
      <Txt x={x + 4 + (1000 - x - 24) / 2} y={56} size={11} anchor="middle">Weighted demand</Txt>
      <Txt x={x + 4 + (1000 - x - 24) / 2} y={90} size={24} bold fill={t.text} anchor="middle">70 G</Txt>

      <Txt x={20} y={150} bold size={11} fill={t.textFaint}>…SPLIT ACROSS ITS CIRCUIT OPTIONS (the customer picks one — shares start even and total at most 100%)</Txt>
      {[0, 1, 2].map(i => (
        <g key={i}>
          <rect x={20 + i * 320} y={162} width={310} height={44} rx={8} fill={t.blue + ['40', '2a', '1a'][i]} stroke={t.blue} strokeWidth={1.3} />
          <Txt x={35 + i * 320} y={181} bold size={12} fill={t.text}>{`Option ${i + 1} · 33.3%`}</Txt>
          <Txt x={35 + i * 320} y={197} size={11}>23.3 G of the 70 G, on its own segments</Txt>
        </g>
      ))}

      <Txt x={20} y={244} bold size={11} fill={t.textFaint}>CONFIDENCE BAND  (deal probability × solution probability — the thresholds are settings)</Txt>
      <rect x={20} y={254} width={380} height={30} fill={t.orange + '40'} stroke={t.orange} /><Txt x={210} y={274} bold size={12} fill={t.text} anchor="middle">Speculative · below 40%</Txt>
      <rect x={400} y={254} width={350} height={30} fill={t.blue + '40'} stroke={t.blue} /><Txt x={575} y={274} bold size={12} fill={t.text} anchor="middle">Likely · 40% to 75%</Txt>
      <rect x={750} y={254} width={230} height={30} fill={t.green + '40'} stroke={t.green} /><Txt x={865} y={274} bold size={12} fill={t.text} anchor="middle">Firm · 75% and above</Txt>
      <Txt x={20} y={302} size={11}>0%</Txt><Txt x={400} y={302} size={11} anchor="middle">40%</Txt><Txt x={750} y={302} size={11} anchor="middle">75%</Txt><Txt x={980} y={302} size={11} anchor="end">100%</Txt>
      <Txt x={20} y={322} size={11.5}>Won deals are reported as won and watchlist signals as upside; neither is in the Firm / Likely / Speculative bands.</Txt>

      <Txt x={20} y={352} bold size={11} fill={t.textFaint}>THREE UNITS  (kept separate, or converted when you ask for one total)</Txt>
      <Box x={20} y={362} w={300} h={64} title="Lit capacity" lines={['Gbps × quantity']} color="blue" />
      <Box x={350} y={362} w={300} h={64} title="Dark (fibre)" lines={['1 fibre pair (FP) per circuit']} color="green" />
      <Box x={680} y={362} w={300} h={64} title="Spectrum" lines={['a fraction of an FP (¼ FP …)']} color="pink" />
      <Txt x={500} y={450} size={11.5} anchor="middle">Converting uses the route’s design capacity per FP: FP × capacity per FP = Gbps equivalent; Gbps ÷ capacity per FP = FP equivalent.</Txt>
    </Diagram>
  )
}

// ── 4b. RouteWise and SegmentWise ────────────────────────────────────────────

function BasisDiagram() {
  const t = useTheme()
  const hops: [string, 'terrestrial' | 'wet'][] = [['Terrestrial', 'terrestrial'], ['Wet', 'wet'], ['Wet', 'wet'], ['Terrestrial', 'terrestrial']]
  const xs = [60, 190, 320, 450, 580]
  const names = ['A', 'PoP', 'PoP', 'PoP', 'Z']
  const sell = ['Pipeline and deals', 'City pair · country pair', 'Customer · vertical · seller', 'Price per Gbps']
  const build = ['Cable segment · cable system', 'Prospective Cables wanted', 'Owned but full (augment)', 'Map thickness']
  return (
    <Diagram uid="basis" w={1000} h={440} title="A 100 G circuit over two terrestrial and two wet hops is 100 G RouteWise, the end-to-end circuit counted once, and 400 G SegmentWise, 200 G wet plus 200 G terrestrial, the capacity of every segment it uses">
      <Box x={20} y={14} w={640} h={44} title="One circuit: 100 G, A → Z, over 4 segments" lines={[]} color="green" />
      {hops.map(([label, kind], i) => (
        <g key={i}>
          <Arrow d={`M${xs[i] + 19} 118 H${xs[i + 1] - 19}`} head={false} color={kind === 'wet' ? 'blue' : 'orange'} />
          <Txt x={(xs[i] + xs[i + 1]) / 2} y={104} size={11} anchor="middle" fill={kind === 'wet' ? t.blue : t.orange} halo>{label}</Txt>
          <Txt x={(xs[i] + xs[i + 1]) / 2} y={138} size={11} anchor="middle" halo>100 G</Txt>
        </g>
      ))}
      {xs.map((x, i) => (
        <g key={x}>
          <circle cx={x} cy={118} r={19} fill={t.bgDeep} stroke={t.textMuted} strokeWidth={1.5} />
          <Txt x={x} y={122} bold size={11} fill={t.text} anchor="middle">{names[i]}</Txt>
        </g>
      ))}
      <Box x={20} y={176} w={316} h={140} title="RouteWise — 100 G" lines={['the end-to-end circuit, counted once', 'what we SELL', 'one customer, one service, one price']} color="blue" />
      <Box x={354} y={176} w={306} h={140} title="SegmentWise — 400 G" lines={['100 G on each of the 4 segments, summed', '= 200 G wet + 200 G terrestrial', 'what we BUILD and PLAN', 'a protect path adds its own segments']} color="orange" />
      <Box x={20} y={332} w={640} h={92} title="Both are valid. Never quote one without saying which." lines={['SegmentWise is the RouteWise × the number of segments (so it is always the larger one),', 'and a service with no route yet has RouteWise but no SegmentWise until it is routed.']} color="text" align="start" size={11.5} />
      <Box x={690} y={14} w={290} h={196} title="You sell RouteWise" lines={sell} color="blue" align="start" />
      <Box x={690} y={226} w={290} h={198} title="You build and plan SegmentWise" lines={build} color="orange" align="start" />
    </Diagram>
  )
}

// ── 5. Aggregation ───────────────────────────────────────────────────────────

function AggregateDiagram() {
  const t = useTheme()
  const rows: [string, string, string][] = [
    ['Cable segment', 'S1, S2, S3, S4, S5 — 50 G on each', 'a service counts on every segment it uses; a protect path uses its own'],
    ['Cable system', 'A, B, C — 50 G on each', 'once per system per path, however many of its segments the path crosses'],
    ['PoP', 'Handoff PER, TYO · transit DAR, HKG, SIN', 'Handoff Traffic: the route’s ends · Transiting plus Handoff traffic: every PoP on it'],
    ['City pair', 'Perth ↔ Tokyo — 50 G', 'once, on its end-to-end pair (either way round)'],
    ['Country pair', 'Australia ↔ Japan — 50 G', 'once, on its end-to-end pair'],
    ['Country', 'Australia 50 G · Japan 50 G', 'once for each end’s country'],
    ['Customer', 'Acme — 50 G', 'once (NDA deals are grouped as “NDA deals” unless you hold InfraDev NDA)'],
  ]
  const nodes: [string, number, number][] = [['PER', 50, 120], ['DAR', 140, 120], ['HKG', 230, 120], ['TYO', 320, 120], ['SIN', 185, 205]]
  return (
    <Diagram uid="agg" w={1000} h={470} title="One 50 G weighted service from Perth to Tokyo with a protect path is counted once or many times depending on the level it is aggregated to">
      <Box x={20} y={16} w={380} h={60} title="One service" lines={['100 G Perth → Tokyo, protected · deal at 50% = 50 G weighted']} color="green" />
      <Txt x={20} y={92} bold size={11} fill={t.textFaint}>ITS PATHS</Txt>
      <Arrow d="M75 120 H140" head={false} color="blue" /><Arrow d="M165 120 H230" head={false} color="blue" /><Arrow d="M255 120 H320" head={false} color="blue" />
      <Txt x={108} y={110} size={10.5} fill={t.blue} anchor="middle" halo>S1 · A</Txt><Txt x={198} y={110} size={10.5} fill={t.blue} anchor="middle" halo>S2 · B</Txt><Txt x={288} y={110} size={10.5} fill={t.blue} anchor="middle" halo>S3 · B</Txt>
      <Arrow d="M70 134 L185 200" head={false} color="orange" /><Arrow d="M200 204 L330 134" head={false} color="orange" />
      <Txt x={110} y={185} size={10.5} fill={t.orange} anchor="middle" halo>S4 · C</Txt><Txt x={282} y={185} size={10.5} fill={t.orange} anchor="middle" halo>S5 · C</Txt>
      {nodes.map(([n, cx, cy]) => (
        <g key={n}>
          <circle cx={cx} cy={cy} r={19} fill={t.bgDeep} stroke={t.textMuted} strokeWidth={1.5} />
          <Txt x={cx} y={cy + 4} bold size={11} fill={t.text} anchor="middle">{n}</Txt>
        </g>
      ))}
      <Txt x={20} y={252} size={11.5} fill={t.blue}>— primary path: 3 segments over 2 cable systems (A, B)</Txt>
      <Txt x={20} y={272} size={11.5} fill={t.orange}>— protect path: 2 segments over cable system C</Txt>
      <LoadWarning y={300} />
      {rows.map(([lvl, count, why], i) => {
        const y = 14 + i * 64
        return (
          <g key={lvl}>
            <rect x={430} y={y} width={550} height={56} rx={8} fill={t.bgDeep} stroke={t.border} />
            <Txt x={444} y={y + 20} bold size={12.5} fill={t.text}>{lvl}</Txt>
            <Txt x={560} y={y + 20} size={12} fill={t.blue}>{count}</Txt>
            <Txt x={444} y={y + 42} size={11}>{why}</Txt>
          </g>
        )
      })}
    </Diagram>
  )
}

function LoadWarning({ y }: { y: number }) {
  const t = useTheme()
  return (
    <g>
      <rect x={20} y={y} width={380} height={150} rx={9} fill={t.orange + '1c'} stroke={t.orange} strokeWidth={1.5} />
      <Txt x={34} y={y + 24} bold size={13} fill={t.text}>Segment, system and PoP rows are SegmentWise — do not add them</Txt>
      <Txt x={34} y={y + 46} size={11.5}>One 50 G service shows 250 G across the five segments</Txt>
      <Txt x={34} y={y + 64} size={11.5}>above — it really does use all five. Capacity planning</Txt>
      <Txt x={34} y={y + 82} size={11.5}>wants exactly that (“how loaded is this segment?”),</Txt>
      <Txt x={34} y={y + 100} size={11.5}>but that sum is SegmentWise, not what we sell (RouteWise).</Txt>
      <Txt x={34} y={y + 124} size={11.5}>For RouteWise, use City pair or Country pair: once each.</Txt>
    </g>
  )
}

function QuartersDiagram() {
  const t = useTheme()
  const qs = ['Q1', 'Q2', 'Q3', 'Q4']
  const added = [10, 5, 0, 20]
  const carried = 8
  let run = carried
  const cum = added.map(a => (run += a))
  return (
    <Diagram uid="qtr" w={1000} h={250} title="Demand is placed in the quarter it is needed; the cumulative view is the demand carried in plus a running total of the new demand each quarter">
      <Txt x={20} y={24} bold size={11} fill={t.textFaint}>NEW DEMAND PER QUARTER  (by each solution’s need-by quarter)</Txt>
      <Txt x={520} y={24} bold size={11} fill={t.textFaint}>CUMULATIVE  (what the dashboard and map show)</Txt>
      <rect x={20} y={36 + 150 - (carried / 50) * 150} width={60} height={(carried / 50) * 150} fill={t.textFaint + '55'} stroke={t.textFaint} />
      <Txt x={50} y={204} size={10.5} anchor="middle">carried in</Txt>
      {qs.map((q, i) => (
        <g key={q}>
          <rect x={100 + i * 90} y={36 + 150 - (added[i] / 50) * 150} width={60} height={(added[i] / 50) * 150} fill={t.blue + '66'} stroke={t.blue} />
          <Txt x={130 + i * 90} y={180 - (added[i] / 50) * 150} size={11} bold fill={t.text} anchor="middle">{`+${added[i]}`}</Txt>
          <Txt x={130 + i * 90} y={204} size={11} anchor="middle">{q}</Txt>
        </g>
      ))}
      {qs.map((q, i) => (
        <g key={q}>
          <rect x={520 + i * 110} y={36 + 150 - (cum[i] / 50) * 150} width={80} height={(cum[i] / 50) * 150} fill={t.green + '55'} stroke={t.green} />
          <Txt x={560 + i * 110} y={36 + 150 - (cum[i] / 50) * 150 - 6} size={12} bold fill={t.text} anchor="middle">{String(cum[i])}</Txt>
          <Txt x={560 + i * 110} y={204} size={11} anchor="middle">{q}</Txt>
        </g>
      ))}
      <Txt x={20} y={236} size={11.5}>Demand needed before the window starts is “carried in”. A deal counts from its need-by quarter onward — it never disappears at quarter end.</Txt>
    </Diagram>
  )
}

// ── 6. Disaggregation ────────────────────────────────────────────────────────

function DrillDiagram() {
  const t = useTheme()
  const steps: [string, string][] = [
    ['A total', 'tile or chart'],
    ['One group', 'system, pair…'],
    ['One quarter', 'click a bar'],
    ['Top deals', 'who contributes'],
    ['A deal', 'open it'],
    ['Its solution', 'what is bought'],
    ['Circuit option', 'its segments'],
  ]
  return (
    <Diagram uid="drl" w={1000} h={360} title="Drilling from an aggregate number down to the deal, solution, circuit option and its segments, and the filters that cut every page the same way">
      {steps.map(([a, b], i) => {
        const x = 14 + i * 140
        const y = 20 + i * 14
        return (
          <g key={a}>
            <Box x={x} y={y} w={122} h={62} title={a} lines={[b]} color={i < 3 ? 'blue' : 'green'} size={11} />
            {i < steps.length - 1 && <Arrow d={`M${x + 122} ${y + 31} L${x + 138} ${y + 45}`} />}
          </g>
        )
      })}
      <Txt x={20} y={196} bold size={11} fill={t.textFaint}>THE SAME SLICE EVERYWHERE</Txt>
      <Box x={20} y={208} w={300} h={120} title="Slice filters" lines={['customer · city pair · country pair', 'handoff PoP · handoff or transit PoP', 'segment · vertical · seller · architect', 'stage · enrichment · close quarter · cable']} color="blue" />
      <Arrow d="M320 268 H352" />
      <Box x={356} y={208} w={290} h={120} title="Every page follows" lines={['Dashboard · Analytics · Pipeline', 'Signals · Map', 'the Deals list shows the same deals', '“Show these deals” opens the slice']} color="green" />
      <Arrow d="M646 268 H678" />
      <Box x={682} y={208} w={298} h={120} title="Pick on the map, carry across" lines={['click a cable segment or system', 'Open these deals → the Deals list', 'Slice dashboard → every page', 'the filters travel with you']} color="pink" />
      <Txt x={500} y={350} size={11.5} anchor="middle">A segment total drills to the deals that use it; a deal drills down to the very segments its circuits run over.</Txt>
    </Diagram>
  )
}

// ── 7. Serviceability ────────────────────────────────────────────────────────

function ServiceDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="svc" w={1000} h={360} title="Each service is classed as no presence, not on our system, no route yet or serviceable, by three questions in order; serviceable demand over a segment's Free capacity is flagged owned but full">
      <Box x={14} y={118} w={120} h={60} title="One service" lines={['a circuit option']} color="green" />
      <Arrow d="M134 148 H166" />
      <Box x={170} y={106} w={170} h={84} title="An end at a Target Site?" lines={['a place with no presence']} color="blue" />
      <Arrow d="M340 148 H372" /><Txt x={356} y={140} size={10.5} anchor="middle" halo>no</Txt>
      <Box x={376} y={106} w={170} h={84} title="On a Prospective Cable?" lines={['no rights held (or NDA)']} color="blue" />
      <Arrow d="M546 148 H578" /><Txt x={562} y={140} size={10.5} anchor="middle" halo>no</Txt>
      <Box x={582} y={106} w={150} h={84} title="Has a route?" lines={['a circuit option exists']} color="blue" />
      <Arrow d="M732 148 H764" /><Txt x={748} y={140} size={10.5} anchor="middle" halo>yes</Txt>
      <Box x={768} y={106} w={218} h={84} title="Serviceable" lines={['on our network today']} color="green" />

      <Arrow d="M255 190 V232" color="orange" /><Txt x={265} y={216} size={10.5} fill={t.orange}>yes</Txt>
      <Box x={170} y={236} w={170} h={64} title="No presence" lines={['needs a PoP built there']} color="orange" />
      <Arrow d="M461 190 V232" color="orange" /><Txt x={471} y={216} size={10.5} fill={t.orange}>yes</Txt>
      <Box x={376} y={236} w={170} h={64} title="Not on our system" lines={['we would need rights']} color="orange" />
      <Arrow d="M657 190 V232" color="orange" /><Txt x={667} y={216} size={10.5} fill={t.orange}>no</Txt>
      <Box x={582} y={236} w={150} h={64} title="No route yet" lines={['counted at city pair']} color="orange" />
      <Arrow d="M877 190 V232" /><Txt x={868} y={216} size={10.5} anchor="end">then, per segment and quarter</Txt>
      <Box x={768} y={236} w={218} h={64} title="Owned but full?" lines={['demand above Free capacity']} color="red" />

      <Arrow d="M395 80 V104" color="pink" dashed />
      <Box x={14} y={16} w={400} h={64} title="On an InfraDev NDA cable?" lines={['its segments are “no rights held”, so it reads “not on our system”']} color="pink" />
      <Txt x={500} y={334} size={11.5} anchor="middle">Everything outside “serviceable” is unmet demand: it is how the dashboard says where to build, buy rights or open a PoP.</Txt>
    </Diagram>
  )
}

// ── 8. Real, target and future ───────────────────────────────────────

function SitesDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="sit" w={1000} h={290} title="A Target Site is a place with no presence; promoting it to a PoP makes it real and its demand follows; a city end point is a precision level, not a site">
      <Box x={20} y={24} w={290} h={150} title="Target Site" lines={['a place we want to serve, no presence yet', 'code TGT-AU-PER-001 (temporary)', 'can be an end point of a solution', 'never takes part in route search', 'demand there = “no presence”']} color="orange" align="start" />
      <Arrow d="M310 99 H410" />
      <Txt x={360} y={76} size={11.5} fill={t.text} anchor="middle" bold>Promote</Txt>
      <Txt x={360} y={91} size={11.5} fill={t.text} anchor="middle" bold>to a PoP</Txt>
      <Txt x={360} y={122} size={10.5} anchor="middle">Forecasting only</Txt>
      <Txt x={360} y={136} size={10.5} anchor="middle">history is kept</Txt>
      <Box x={414} y={24} w={290} h={150} title="Real PoP or landing station" lines={['in the network model', 'a code like SIN2 · on-net or off-net', 'takes part in route search', 'demand there is serviceable', 'a promoted Target Site’s demand moves here']} color="green" align="start" />
      <Box x={730} y={24} w={250} h={150} title="City end point" lines={['not a site — a precision level', 'the route ends at a landing', 'station in that city', 'a complete end point on its own', '(no PoP needs to be chosen)']} color="text" align="start" />
      <Box x={20} y={196} w={684} h={70} title="Landings of a cable we do not hold" lines={['ordinary nodes in the network model (NDA-flagged on an InfraDev NDA cable) — never Target Sites']} color="pink" align="start" />
      <Txt x={730} y={224} size={11.5}>A solution end can be any of the three:</Txt>
      <Txt x={730} y={244} size={11.5} fill={t.text} bold>PoP / site · Target Site · City</Txt>
    </Diagram>
  )
}

function CablesDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="cab" w={1000} h={440} title="How cables move from future (planned, not yet RFS), to in service where we hold rights, to end of life; a Prospective Cable is a real cable we hold no rights on and is promoted to a commercial tier; an InfraDev NDA cable becomes Available when we sign for it">
      <Txt x={20} y={22} bold size={11} fill={t.textFaint}>BUILD STATUS  (is it built yet?)  ·  LESS REAL  →  MORE REAL</Txt>
      <Box x={14} y={36} w={300} h={150} title="Future cable" lines={['named, under construction', 'status “planned” + an RFS quarter', 'in the network model', 'route search can ask “usable on this date”', '— offered only once built (RFS ≤ date)']} color="blue" size={11} />
      <Arrow d="M314 111 H342" /><Txt x={328} y={98} size={10} anchor="middle" halo>RFS</Txt>
      <Box x={346} y={36} w={300} h={150} title="In service · we hold rights" lines={['owned · IRU · consortium · lit lease · off-net', 'resale (contracted), or leasable', 'status “in service”', 'takes part in route search', 'carries demand; capacity is Free / Reserved / Used']} color="green" size={11} />
      <Arrow d="M646 111 H674" /><Txt x={660} y={98} size={10} anchor="middle" halo>EOL</Txt>
      <Box x={678} y={36} w={308} h={150} title="End of life" lines={['status “EOL” + a quarter', 'unusable after that date', 'a segment cannot outlive its cable system,', 'nor go live before it (the system is a', 'floor and a ceiling)']} color="text" size={11} />

      <Txt x={20} y={222} bold size={11} fill={t.textFaint}>RIGHTS  (do we hold any?)  ·  CABLES ON WHICH WE HOLD NONE</Txt>
      <Box x={14} y={236} w={300} h={150} title="Prospective Cable" lines={['a REAL cable, publicly known', 'lowest tier (below off-net resale)', 'drawn dashed and faint on the map', 'excluded from route search', 'unless you include it · “not on our system”']} color="orange" size={11} />
      <Arrow d="M314 311 H330 V230 H496 V190" color="orange" />
      <Txt x={326} y={350} size={11} fill={t.orange} bold>Promote to a commercial tier</Txt>
      <Txt x={326} y={365} size={10.5} fill={t.orange}>Forecasting only · demand history kept</Txt>
      <Box x={14} y={392} w={300} h={40} title="InfraDev NDA cable" lines={[]} color="pink" size={11} />
      <Txt x={326} y={410} size={11} fill={t.pink} bold>When we sign for it, it becomes Available</Txt>
      <Txt x={326} y={425} size={10.5} fill={t.pink}>clear the NDA flag and set real rights, by hand — its demand follows</Txt>
      <Box x={680} y={236} w={306} h={150} title="Two different questions" lines={['Do we hold rights?  (the cable type:', 'Available, Prospective or InfraDev NDA)', 'Is it built yet?  (status: planned or', 'in service, with an RFS quarter)', 'A Prospective Cable can be built and live', 'and still be one we hold no rights on.']} color="text" align="start" size={11} />
    </Diagram>
  )
}

const TABLE: [string, string, string, string, string][] = [
  ['Real PoP / landing station', 'Yes', 'Takes part', 'Serviceable', 'Already real'],
  ['Target Site', 'No — a place of interest', 'Never', '“No presence”', 'Promote to a PoP (Forecasting)'],
  ['City end point', 'No — a precision level', 'Ends at a landing station in the city', 'Serviceable if routed', 'Nothing to promote'],
  ['Cable in service (rights held)', 'Yes', 'Takes part', 'Serviceable', 'Already real'],
  ['Future cable (planned, not yet RFS)', 'Yes, with an RFS quarter', 'Offered once built, if you ask for a service date', 'Serviceable once routed', 'Reaches its RFS quarter'],
  ['Prospective Cable (no rights)', 'Yes, as a modelled cable', 'Only if you include it', '“Not on our system”', 'Promote to a commercial tier (Forecasting)'],
  ['InfraDev NDA cable (confidential)', 'Yes, hidden from everyone without InfraDev NDA', 'Never, unless InfraDev NDA asks on the NDA tab', '“Not on our system”', 'Signed: becomes Available (by hand)'],
]

// ── 9b. Cable types, assumed local loops, locked vs fungible ─────────────────

const CABLE_TYPE_BOXES: { x: number; color: Tone; title: string; lines: string[] }[] = [
  { x: 14, color: 'green', title: 'Available · contracted', lines: ['we hold rights on it', 'owned · IRU · consortium ·', 'lit lease · off-net resale', 'routed in solutions by default', 'capacity: Free / Reserved / Used'] },
  { x: 262, color: 'yellow', title: 'Available · leasable', lines: ['in service; likely leasable from', 'an existing partner, if required', 'no contract, no known Free capacity', 'routed in solutions by default', 'assumed local loops apply'] },
  { x: 510, color: 'orange', title: 'Prospective', lines: ['publicly known, built or building', 'no capacity, no agreement of ours', 'off by default in solutions —', 'toggle it in; an option is badged', 'formerly “Target Cable”'] },
  { x: 758, color: 'pink', title: 'InfraDev NDA', lines: ['a confidential project, by code name', 'always “no rights held”', 'never routed unless InfraDev NDA asks', 'others see “NDA cable N”', 'becomes Available once we sign'] },
]

function CableTypesDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="ctypes" w={1000} h={262} title="The four cable types: Available contracted, Available leasable, Prospective and InfraDev NDA; a cable's type is derived from the rights on its segments">
      <Txt x={14} y={20} bold size={11} fill={t.green}>AVAILABLE — we hold it, or can readily lease it</Txt>
      <path d="M14 27 H488" stroke={t.green} strokeWidth={2} fill="none" />
      <Txt x={510} y={20} bold size={11} fill={t.orange}>NO RIGHTS HELD — never counted as capacity</Txt>
      <path d="M510 27 H986" stroke={t.orange} strokeWidth={2} fill="none" />
      {CABLE_TYPE_BOXES.map(c => <Box key={c.title} x={c.x} y={38} w={228} h={134} title={c.title} lines={c.lines} color={c.color} size={11} />)}
      <Txt x={14} y={198} bold size={12} fill={t.text}>A cable’s type is derived from the rights on its segments — it is never typed in.</Txt>
      <Txt x={14} y={218} size={11.5}>Any contracted segment → Contracted; else any leasable segment → Leasable; else Prospective. The InfraDev NDA flag overrides all of these.</Txt>
      <Txt x={14} y={238} size={11.5}>A cable with some Prospective segments among its Available ones is Available and flagged mixed (+P). Build status (RFS, end of life) never changes the type.</Txt>
    </Diagram>
  )
}

const CABLE_TYPE_ROWS: string[][] = [
  ['Available · contracted', 'Routed by default. Our own capacity: Free, Reserved and Used are tracked.', 'Serviceable. Counts towards “owned but full”. Cable Type filter “Available · Contracted”.'],
  ['Available · leasable', 'Routed by default. A leased landing gets an assumed local loop (below).', 'Serviceable, but no Free capacity is known, so there is no “owned but full” reading. Cable Type filter “Available · Leasable”.'],
  ['Prospective', 'Off by default. Included only when a search asks (the Prospective tab of the Option Finder); the option is badged “uses a Prospective Cable”.', 'Demand reads “not on our system”. In the Cables tab its locked demand is “disappears if this is not built”. Forecasting can promote it to a commercial tier.'],
  ['InfraDev NDA', 'Never in anyone’s routes unless the viewer holds InfraDev NDA and uses the NDA tab. An option on it makes the deal an NDA deal.', 'Demand still counts everywhere, but anyone without InfraDev NDA sees “NDA cable N” — no name, partners or landings. Reads “not on our system”.'],
]

function LockedFungibleDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="lockfung" w={1000} h={248} title="Demand on a cable is fungible when another option of the same solution avoids it, fungible but late when that other option is not ready, and locked when every option uses it or only one option is modelled">
      <Txt x={14} y={20} bold size={12.5} fill={t.text}>Demand on a cable: locked or fungible?  (each solution is judged on its own options)</Txt>
      <Box x={14} y={34} w={300} h={86} title="One solution, two options" lines={['60% over Prospective cable X', '40% over Available cable Y', 'the customer picks one']} color="blue" size={11.5} />
      <Arrow d="M316 77 H356" />
      <Box x={358} y={34} w={300} h={86} title="Fungible" lines={['an option avoids X (option Y)', 'if X is not built, its share moves to Y', 'shown as fungible demand on X']} color="green" size={11.5} />
      <Box x={670} y={34} w={316} h={86} title="Fungible, late" lines={['the other option is on a cable', 'not ready by the solution’s quarter', 'still a fallback — flagged late']} color="orange" size={11.5} />
      <Box x={14} y={140} w={472} h={92} title="Locked" lines={['every option with demand uses the cable', 'if it is not built, or not ours, the demand has nowhere to go', 'the headline figure for Prospective and NDA cables:', '“disappears if this is not built”']} color="red" size={11.5} />
      <Box x={502} y={140} w={484} h={92} title="Only one option modelled" lines={['locked too — but shown apart, because alternatives', 'may simply not have been entered yet', 'adding options turns it into fungible demand']} color="pink" size={11.5} />
    </Diagram>
  )
}

const LOOP_SITES: { cy: number; label: string }[] = [{ cy: 84, label: 'CLS' }, { cy: 134, label: 'PoP' }, { cy: 184, label: 'PoP' }]

function LoopsDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="loops" w={1000} h={324} title="A cable we lease lands at a partner's landing station; where we own no backhaul, the search assumes a virtual local loop to each of our own sites in the same city, never stored, never owned, and a real backhaul always beats it">
      <rect x={250} y={30} width={370} height={206} rx={12} fill="none" stroke={tone(t, 'text')} strokeWidth={1.5} strokeDasharray="7 5" />
      <Txt x={262} y={50} bold size={11.5} fill={t.text}>One city — say Jakarta</Txt>
      <Arrow d="M20 134 H264" head={false} color="blue" />
      <Txt x={142} y={122} size={11} fill={t.blue} anchor="middle" halo>leased cable</Txt>
      <Txt x={142} y={152} size={10.5} anchor="middle" halo>lit lease · off-net resale · leasable</Txt>
      <circle cx={290} cy={134} r={24} fill={t.bgDeep} stroke={t.textMuted} strokeWidth={1.5} />
      <Txt x={290} y={138} bold size={11} fill={t.text} anchor="middle">CLS</Txt>
      <Txt x={290} y={176} size={10.5} anchor="middle">partner’s landing</Txt>
      <Txt x={290} y={190} size={10.5} anchor="middle">station — not ours</Txt>
      {LOOP_SITES.map(site => (
        <g key={site.cy}>
          <Arrow d={`M314 ${134 + (site.cy - 134) * 0.2} L512 ${site.cy}`} dashed color="orange" />
          <circle cx={540} cy={site.cy} r={24} fill={t.bgDeep} stroke={t.green} strokeWidth={1.8} />
          <Txt x={540} y={site.cy + 4} bold size={11} fill={t.text} anchor="middle">{site.label}</Txt>
        </g>
      ))}
      <Txt x={430} y={226} size={11} fill={t.orange} bold anchor="middle" halo>assumed local loops</Txt>
      <Txt x={540} y={222} size={10.5} anchor="middle">our own sites</Txt>
      <Box x={650} y={30} w={336} h={150} title="What an assumed loop is" lines={['a virtual terrestrial segment, made for one search', 'never stored, never owned', 'priced dear on purpose: a real', 'backhaul always beats an assumed one', 'routes needing fewer loops rank first', 'shown with an ASSUMED LOOP badge']} color="orange" align="start" size={11} />
      <Txt x={14} y={266} size={11.5}>Only our own landing stations and primary or secondary PoPs count. With no site of ours in that city there is no loop: a Target Site end stays “no presence”.</Txt>
      <Txt x={14} y={286} size={11.5}>A search adds loops only when asked — the Option Finder from its backhaul stage on, never in the subsea-only stage — and SegmentWise counts a loop as a terrestrial hop.</Txt>
      <Txt x={14} y={306} size={11.5}>Which sites are “ours” is a setting (the owner names), not something typed per deal.</Txt>
    </Diagram>
  )
}

/** A plain table in the guide's style: a header row, then rows of text cells (first column bold). */
function DataTable({ head, rows, minWidth }: { head: string[]; rows: string[][]; minWidth: number }) {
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

function StatusTable() {
  return <DataTable head={['Kind', 'In the network model?', 'Route search', 'Demand is classed as', 'Becomes real by']} rows={TABLE} minWidth={760} />
}

// ── 4c. What the customer buys: service type and Lease or IRU ────────────────

const SERVICE_BOXES: { x: number; color: Tone; title: string; lines: string[] }[] = [
  { x: 14, color: 'blue', title: 'Lit', lines: ['a circuit we light for them', 'sized in Gbps', 'size × quantity  (2 × 100 G)'] },
  { x: 222, color: 'green', title: 'Dark (fibre)', lines: ['a fibre pair they light themselves', 'sized in fibre pairs (FP)', 'quantity = number of pairs'] },
  { x: 430, color: 'pink', title: 'Spectrum', lines: ['a slice of a fibre pair', '⅛  ¼  ⅓  ½  ¾  or the whole pair', 'sized as a fraction of an FP'] },
]

function ServiceUnitsDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="svcu" w={1000} h={290} title="Every solution carries two independent choices: a service type, Lit, Dark or Spectrum, which sets its unit, and a commercial construct, Lease paid monthly or IRU paid up front once">
      <Txt x={14} y={22} bold size={11} fill={t.textFaint}>SERVICE TYPE — what is delivered, and so the unit it is counted in</Txt>
      {SERVICE_BOXES.map(b => <Box key={b.title} x={b.x} y={34} w={196} h={104} title={b.title} lines={b.lines} color={b.color} size={11} />)}
      <Txt x={670} y={22} bold size={11} fill={t.textFaint}>COMMERCIAL — how it is paid</Txt>
      <Box x={670} y={34} w={152} h={104} title="Lease" lines={['the default', 'paid monthly', 'price: per month']} color="blue" size={11} />
      <Box x={834} y={34} w={152} h={104} title="IRU" lines={['indefeasible right', 'of use: paid up front,', 'once — price is one-off']} color="orange" size={11} />
      <Txt x={14} y={170} bold size={12} fill={t.text}>The two are independent: a lit lease, a dark-fibre IRU, a spectrum lease … any pairing.</Txt>
      <Txt x={14} y={192} size={11.5}>A solution with no word on it is a lease. It belongs to the solution, not the deal — one deal can hold both, and the Deals list marks a deal that holds an IRU.</Txt>
      <Txt x={14} y={212} size={11.5}>The Service filter (Dark, Spectrum, Lit) and the Commercial filter (IRU, Lease) cut Analytics and the Dashboard the same way.</Txt>
      <Txt x={14} y={232} size={11.5}>The price curve keeps monthly and one-off prices apart, because a lease and an IRU are not the same price.</Txt>
      <Txt x={14} y={258} size={11.5}>Dark and Spectrum are counted in fibre pairs; Lit in Gbps. Converting one into the other uses the route’s design capacity per fibre pair (above).</Txt>
    </Diagram>
  )
}

// ── 12. The staged Option Finder ─────────────────────────────────────────────

const FINDER_STAGES: { x: number; color: Tone; title: string; lines: string[]; dashed?: boolean }[] = [
  { x: 14, color: 'blue', title: '1 · Subsea', lines: ['landing station to landing station', 'up to 4 landing stations per end', 'subsea only — no backhaul at all', 'answers “which wet cores connect', 'these two cities?” first, and fast'] },
  { x: 350, color: 'green', title: '2 · Backhaul', lines: ['adds the city’s primary PoP at each end', 'terrestrial backhaul is allowed', 'assumed local loops are allowed', 'finds routes that need a tail', 'to reach the PoP'] },
  { x: 686, color: 'orange', title: '3 · Search deeper', lines: ['on request: the “Search deeper” button', 'more nodes at each end', 'up to 4 candidate nodes per end', 'slower — only when you ask', 'only pairs not already searched'], dashed: true },
]

function FinderStagesDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="fstg" w={1000} h={414} title="The Option Finder searches in three stages, subsea landing station to landing station first, then the primary PoP and backhaul, then deeper on request, across three tabs in one background job; results are different wet cores, ranked, and added at the end of the list">
      <Txt x={14} y={22} bold size={11} fill={t.textFaint}>THREE STAGES, CHEAPEST FIRST — each only adds what the earlier ones did not find</Txt>
      {FINDER_STAGES.map(st => <Box key={st.title} x={st.x} y={34} w={300} h={140} title={st.title} lines={st.lines} color={st.color} dashed={st.dashed} size={11} />)}
      <Arrow d="M314 104 H346" /><Arrow d="M650 104 H682" dashed color="orange" />
      <Txt x={14} y={204} bold size={11} fill={t.textFaint}>THREE TABS — where to look (one background job searches all of them; switching tabs restarts nothing)</Txt>
      <Pill x={14} y={216} w={130} label="Available" color="green" />
      <Pill x={154} y={216} w={130} label="Prospective" color="orange" />
      <Pill x={294} y={216} w={250} label="InfraDev NDA · for NDA viewers" color="pink" />
      <Txt x={560} y={235} size={11.5}>A route is kept on the tab of the cables it uses.</Txt>
      <Txt x={14} y={266} size={11.5}>The first answers appear while later stages keep looking: anything new is added at the end of the list, so it never reshuffles under your hands.</Txt>
      <Txt x={14} y={284} size={11.5}>A PoP or Target Site end has no landing station to start from, so its search begins at stage 2.</Txt>
      <Box x={14} y={298} w={472} h={104} title="Ranked, then added at the end" lines={['best weighted cost first (the RouteBuilder default);', 'routes that need fewer assumed local loops come first', 'up to 8 options per tab; later stages add a few more']} color="blue" align="start" size={11.5} />
      <Box x={502} y={298} w={484} h={104} title="Then you choose" lines={['tick options on any tab — the ticks are kept', 'give each its percentage (even by default, total ≤ 100%)', 'Add them all — or “Full select in RouteBuilder ↗”']} color="green" align="start" size={11.5} />
    </Diagram>
  )
}

const CORE_ROWS: { y: number; a: string; wet: string; z: string; note: string; color: Tone }[] = [
  { y: 44, a: 'Backhaul 1', wet: 'Wet: X1 + X2', z: 'Backhaul 1', note: 'Option 1 — offered', color: 'green' },
  { y: 94, a: 'Backhaul 2', wet: 'Wet: X1 + X2', z: 'Backhaul 2', note: 'same wet core, another tail — shown once', color: 'text' },
  { y: 144, a: 'Backhaul 1', wet: 'Wet: Y1', z: 'Backhaul 3', note: 'Option 2 — a different wet core — offered', color: 'green' },
]

function WetCoreDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="wcore" w={1000} h={222} title="Circuit options are different wet cores: routes that share the same wet segments and differ only in backhaul are offered once; a route over different wet segments is a separate option">
      <Txt x={14} y={22} bold size={11} fill={t.textFaint}>THREE CANDIDATE ROUTES, SINGAPORE → TOKYO</Txt>
      {CORE_ROWS.map(r => (
        <g key={r.y}>
          <rect x={14} y={r.y} width={92} height={32} rx={8} fill={t.orange + '1c'} stroke={t.orange} strokeWidth={1.3} />
          <Txt x={60} y={r.y + 21} size={11} fill={t.text} anchor="middle">{r.a}</Txt>
          <rect x={116} y={r.y} width={138} height={32} rx={8} fill={t.blue + '26'} stroke={t.blue} strokeWidth={1.5} />
          <Txt x={185} y={r.y + 21} bold size={11} fill={t.text} anchor="middle">{r.wet}</Txt>
          <rect x={264} y={r.y} width={92} height={32} rx={8} fill={t.orange + '1c'} stroke={t.orange} strokeWidth={1.3} />
          <Txt x={310} y={r.y + 21} size={11} fill={t.text} anchor="middle">{r.z}</Txt>
          <Txt x={372} y={r.y + 21} size={11.5} fill={tone(t, r.color)} bold>{r.note}</Txt>
        </g>
      ))}
      <Txt x={14} y={204} size={11.5}>Wet (submarine) segments in blue, terrestrial backhaul in orange.</Txt>
      <Box x={660} y={34} w={326} h={130} title="Why wet cores" lines={['a city pair is a question about subsea cable', 'routes over the same wet segments are', 'one option to the customer: only the', 'backhaul differs, so each is offered once', 'the options are real alternatives —', 'the customer picks one (shares ≤ 100%)']} color="blue" align="start" size={11} />
    </Diagram>
  )
}

// ── 13. The Solution Parser ──────────────────────────────────────────────────

const READ_CARDS: { color: Tone; title: string; lines: string[] }[] = [
  { color: 'green', title: 'Ends', lines: ['Singapore → Tokyo', 'cities: each ends at a', 'landing station'] },
  { color: 'green', title: 'Size', lines: ['2 × 100 G', 'service type: Lit'] },
  { color: 'green', title: 'Protected', lines: ['yes — a protect', 'path is searched too'] },
  { color: 'green', title: 'Commercial', lines: ['IRU', '(none said: Lease)'] },
  { color: 'green', title: 'RFS', lines: ['Q3 2027 → 2027-Q3', 'also the service date'] },
  { color: 'blue', title: 'Constraints', lines: ['＋ via Guam', '− avoid Hong Kong'] },
]

function ParserDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="parse" w={1000} h={316} title="A sentence typed in plain words is read live, by rules and with no AI, into ends, size, protection, commercial construct, ready-for-service quarter and via or avoid constraints">
      <rect x={14} y={12} width={972} height={44} rx={9} fill={t.bgDeep} stroke={t.border} />
      <text x={30} y={40} fontSize={13} fill={t.text} fontFamily={CODE_FONT}>Singapore to Tokyo 2 x 100G protected IRU Q3 2027 via Guam avoiding Hong Kong</text>
      {READ_CARDS.map((c, i) => (
        <g key={c.title}>
          <Arrow d={`M${91 + i * 163} 56 V76`} color={c.color} />
          <Box x={14 + i * 163} y={80} w={154} h={86} title={c.title} lines={c.lines} color={c.color} size={11} />
        </g>
      ))}
      <Txt x={14} y={196} bold size={11} fill={t.textFaint}>LIVE · RULE-BASED · NO AI</Txt>
      <Txt x={14} y={216} size={11.5}>It reads in your browser on every keystroke — no request, no model. TSABuddy, the CRM import and the Enrichment Wizard use the same rule engine.</Txt>
      <Txt x={14} y={236} size={11.5}>Every reading says how sure it is: ✓ read · ≈ check (a fuzzy match) · assumed · not stated · needed. Only what is missing blocks the button.</Txt>
      <Txt x={14} y={256} size={11.5}>One solution per line: several lines become tabs. “Create solution and find circuits” saves it as verified by you and opens the Option Finder</Txt>
      <Txt x={14} y={276} size={11.5}>with the via / avoid constraints already applied. “Edit details first” hands the reading to the full form for anything words cannot say.</Txt>
    </Diagram>
  )
}

const CITY_END_BOXES: { x: number; color: Tone; title: string; lines: string[] }[] = [
  { x: 14, color: 'blue', title: 'A city, no PoP named', lines: ['Singapore to Tokyo', 'each end is a landing station', 'in that city; no metro segment', 'is added'] },
  { x: 262, color: 'green', title: 'A cable is named', lines: ['… using BiFrost', 'each end becomes that cable’s', 'landing station: TUAS, LAX1', 'a chip says so; name one to choose'] },
  { x: 510, color: 'orange', title: 'No landing station in town', lines: ['Tokyo’s are outside Tokyo: the', 'nearest ones in the same country', 'are used — the named cable’s first,', 'then the city’s own PoPs'] },
  { x: 758, color: 'pink', title: 'A country', lines: ['not an end on its own: pick', 'a city or a PoP — unless a', 'cable is named, as in', '“to USA using BiFrost”'] },
]

function CityEndDiagram() {
  const t = useTheme()
  return (
    <Diagram uid="cend" w={1000} h={226} title="A city is a complete end point and always ends at a cable landing station; naming a cable picks its landing station; a city with none of its own uses the nearest in its country; a country is an end only when a cable is named">
      <Txt x={14} y={22} bold size={11} fill={t.textFaint}>A CITY ENDS AT A LANDING STATION — so you never have to pick a PoP</Txt>
      {CITY_END_BOXES.map(c => <Box key={c.title} x={c.x} y={34} w={228} h={134} title={c.title} lines={c.lines} color={c.color} size={11} />)}
      <Txt x={14} y={196} size={11.5}>The Option Finder then tries each end’s landing stations (up to four) and finds the wet cores between them, as in section 14.</Txt>
      <Txt x={14} y={214} size={11.5}>A Target Site cannot be routed via or around; a PoP named as an end is itself.</Txt>
    </Diagram>
  )
}

const CUE_ROWS: string[][] = [
  ['A place (PoP or city)', 'An end point of the solution', 'A constraint. Via a PoP is that PoP; via a city is its best-connected landing station; avoid a city removes every connected node there'],
  ['A cable system', 'A soft preference — “a preference, not a rule”', 'A hard rule: “via BiFrost”, “over APG” must be used; “avoid SMW3” must not be'],
  ['A cable segment', 'A constraint (include)', 'Include or avoid that segment'],
  ['A country', 'Not an end — unless a cable is named', 'Include or avoid the country: no landing there will appear'],
]

// ── The big idea: one language at every level of detail and every horizon ────

/** Tiers of the pyramid, apex (fuzziest, furthest) to base (exact, nearest). */
const SCALE_TIERS: { name: string; example: string; source: string; when: string; color: Tone; planned?: boolean }[] = [
  { name: 'Region ↔ region', example: 'Asia ↔ North America · 2030 · 5 T', source: 'A market view or rumour, no deal yet (planned level)', when: '3–5 yrs', color: 'orange', planned: true },
  { name: 'Country pair', example: 'Japan ↔ United States · 2029 · 2 T', source: 'A hand-entered signal or intel at country level', when: '2–4 yrs', color: 'yellow' },
  { name: 'City pair', example: 'Tokyo ↔ Los Angeles · 2028-Q2 · 100 G', source: 'A CRM deal with no route yet — counts here', when: '1–2 yrs', color: 'blue' },
  { name: 'Cable system · PoP', example: 'on Unity or Jupiter · handoff Tokyo', source: 'A circuit option picked, not yet verified to the segment', when: 'next year', color: 'blue' },
  { name: 'Segments and backhauls', example: 'UNITY-CHK-HAW · JP06 backhaul', source: 'A real, verified deal on our own network', when: 'this quarter', color: 'green' },
]

function ScaleDiagram() {
  const t = useTheme()
  const top = 44, tierH = 66, gap = 6, cx = 345, apexW = 34, baseW = 470
  const widthAt = (y: number) => apexW + ((y - top) / (5 * tierH + 4 * gap)) * (baseW - apexW)
  const examples: { title: string; line: string; color: Tone }[] = [
    { title: 'Fuzzy', line: 'Japan ↔ US · 2 T · 2029 · 20%', color: 'yellow' },
    { title: 'In between', line: 'Tokyo ↔ Los Angeles · 100 G · 2028-Q2 · 50%', color: 'blue' },
    { title: 'Exact', line: 'Chikura → Hawaii → LA · 100 G · 2027-Q1 · 90% · on UNITY-CHK-HAW, JP06', color: 'green' },
  ]
  return (
    <Diagram uid="scale" w={1000} h={640} title="A pyramid of five levels of detail, from a region pair in three to five years down to the segments and backhauls of a verified deal this quarter; detail rolls up into the same language as fuzzy forecasts, and every macro number drills back down">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>HOW MANY LINES</Txt>
      <Txt x={640} y={24} bold size={12} fill={t.textFaint}>WHAT IT IS</Txt>
      <Txt x={928} y={24} bold size={12} fill={t.textFaint} anchor="middle">HORIZON</Txt>
      {SCALE_TIERS.map((tier, i) => {
        const y1 = top + i * (tierH + gap), y2 = y1 + tierH
        const w1 = widthAt(y1), w2 = widthAt(y2)
        const c = tone(t, tier.color)
        return (
          <g key={tier.name}>
            <polygon points={`${cx - w1 / 2},${y1} ${cx + w1 / 2},${y1} ${cx + w2 / 2},${y2} ${cx - w2 / 2},${y2}`}
              fill={c + (tier.planned ? '14' : '33')} stroke={c} strokeWidth={1.6} strokeDasharray={tier.planned ? '6 4' : undefined} />
            <Txt x={cx} y={(y1 + y2) / 2 + 5} bold size={i < 2 ? 11 : 13} fill={t.text} anchor="middle">{i < 2 ? ['few', 'some'][i] : ['', '', 'many', 'more', 'most'][i]}</Txt>
            <line x1={cx + w2 / 2 + 14} x2={634} y1={(y1 + y2) / 2} y2={(y1 + y2) / 2} stroke={t.border} strokeDasharray="2 4" />
            <Txt x={640} y={(y1 + y2) / 2 - 8} bold size={13.5} fill={t.text}>{tier.name}{tier.planned ? '  (planned)' : ''}</Txt>
            <Txt x={640} y={(y1 + y2) / 2 + 9} size={11.5} fill={c}>{tier.example}</Txt>
            <Txt x={640} y={(y1 + y2) / 2 + 25} size={11}>{tier.source}</Txt>
            <Pill x={884} y={(y1 + y2) / 2 - 13} w={88} h={26} label={tier.when} color={tier.color} />
          </g>
        )
      })}
      <Arrow d="M36 400 V70" color="blue" />
      <Txt x={36} y={428} size={11} bold fill={t.blue} anchor="middle">EXACT</Txt>
      <Txt x={36} y={60} size={11} bold fill={t.blue} anchor="middle">FUZZY</Txt>
      <Arrow d="M80 400 V70" color="green" />
      <Txt x={80} y={428} size={11} bold fill={t.green} anchor="middle">NOW</Txt>
      <Txt x={80} y={60} size={11} bold fill={t.green} anchor="middle">LATER</Txt>
      <Txt x={500} y={470} bold size={13} fill={t.green} anchor="middle">↑ AGGREGATE — detail rolls up into the same language as the fuzzy lines</Txt>
      <Txt x={500} y={490} bold size={13} fill={t.pink} anchor="middle">↓ DRILL — every macro number opens to the deals, circuits and segments behind it</Txt>
      <Txt x={20} y={528} bold size={12} fill={t.textFaint}>ONE KIND OF LINE, ANY PRECISION: from · to · how much · when · how likely</Txt>
      {examples.map((e, i) => {
        const x = 20 + i * 322
        return (
          <g key={e.title}>
            <rect x={x} y={540} width={308} height={74} rx={9} fill={tone(t, e.color) + '1c'} stroke={tone(t, e.color)} strokeWidth={1.5} />
            <Txt x={x + 12} y={562} bold size={12.5} fill={t.text}>{e.title}</Txt>
            <foreignObject x={x + 10} y={568} width={288} height={44}>
              <div style={{ fontSize: 11.5, lineHeight: '15px', color: t.textMuted }}>{e.line}</div>
            </foreignObject>
          </g>
        )
      })}
    </Diagram>
  )
}

// ── 1. Why RouteForecaster ───────────────────────────────────────────────────

const GAPS: { title: string; line: string; role: 0 | 1 | 2 }[] = [
  { title: 'Salesforce CRM is a commercial tool', line: 'It tracks the sale. It cannot show a detailed solution, or a probabilistic likelihood of the demand.', role: 0 },
  { title: 'We should not build on CloudSense CPQO', line: 'Its long-term usability is in question, so augmenting Salesforce with it is not advisable.', role: 0 },
  { title: 'Feasibility is a resource check, not demand capture', line: 'It is getting more granular but is still not deep enough, and it draws on engineering resource, so it cannot capture demand alone.', role: 1 },
  { title: 'An opportunity is too heavy for an early signal', line: 'Even upgraded, opening and maintaining one is a commitment: it does not suit speculative, long-term or early-phase demand.', role: 1 },
  { title: 'Mapping all the demand is not the end', line: 'Even with every demand mapped, the analytics platform still has to be built.', role: 2 },
]

function GapsDiagram() {
  const t = useTheme()
  const roles: { title: string; lines: string[]; color: Tone; y: number; h: number }[] = [
    { title: 'Solution enrichment tool', lines: ['Turns CRM text into solutions, circuit', 'options and probabilities — built', 'beside Salesforce, not inside it'], color: 'blue', y: 36, h: 146 },
    { title: 'Demand speculation capability', lines: ['Early, long-term and uncertain demand', 'with a probability, and no ask of', 'engineering resource to record it'], color: 'yellow', y: 192, h: 146 },
    { title: 'Analytics engine', lines: ['Built in and instant, at every level', 'from country pair to segment'], color: 'green', y: 348, h: 68 },
  ]
  const colors: Tone[] = ['blue', 'yellow', 'green']
  return (
    <Diagram uid="gaps" w={1000} h={432} title="Five gaps in the existing tools — the CRM is commercial, CloudSense CPQO is not a safe base, feasibility is a resource check, an opportunity is too heavy for early signals, and the analytics platform is still to build — answered by RouteForecaster as a solution enrichment tool, a demand speculation capability and an analytics engine">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>THE GAPS</Txt>
      <Txt x={700} y={24} bold size={12} fill={t.textFaint}>WHAT ROUTEFORECASTER IS</Txt>
      {GAPS.map((g, i) => {
        const y = 36 + i * 78, c = tone(t, colors[g.role])
        return (
          <g key={g.title}>
            <rect x={20} y={y} width={520} height={68} rx={9} fill={t.bgCard} stroke={t.border} strokeWidth={1.4} />
            <rect x={20} y={y} width={6} height={68} rx={3} fill={c} />
            <Txt x={38} y={y + 22} bold size={13} fill={t.text}>{g.title}</Txt>
            <foreignObject x={36} y={y + 28} width={494} height={40}>
              <div style={{ fontSize: 11.5, lineHeight: '15px', color: t.textMuted }}>{g.line}</div>
            </foreignObject>
            <Arrow d={`M544 ${y + 34} H696`} color={colors[g.role]} />
          </g>
        )
      })}
      {roles.map(r => <Box key={r.title} x={700} y={r.y} w={280} h={r.h} title={r.title} lines={r.lines} color={r.color} />)}
    </Diagram>
  )
}

function ArchitectDiagram() {
  const t = useTheme()
  const steps: { title: string; lines: string[] }[] = [
    { title: '1 · Say it in words', lines: ['Type or paste the solution;', 'the Parser builds it', 'as you type'] },
    { title: '2 · Check the ends', lines: ['Cities or PoPs, how much,', 'when, how likely'] },
    { title: '3 · Pick the circuit', lines: ['The Option Finder proposes', 'real routes; choose the', 'one or more that apply'] },
    { title: '4 · Verify', lines: ['Verified work counts in full', 'and a re-import never', 'overwrites it'] },
  ]
  return (
    <Diagram uid="architect" w={1000} h={290} title="What a solution architect does for each deal: say the solution in words, check the ends, pick the circuit, verify — about two minutes — and it is counted at once in the forecast, the map, the Pyramid, the Projection and the analytics">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>WHAT A SOLUTION ARCHITECT DOES, PER DEAL</Txt>
      <Box x={20} y={64} w={180} h={130} title="Solution architect" color="pink" lines={['Knows what is being', 'bought and where it', 'should run — the one role', 'that can confirm it']} />
      <Pill x={500} y={40} w={200} label="about two minutes" color="green" />
      <Arrow d="M216 128 H232" color="pink" />
      {steps.map((st, i) => {
        const x = 236 + i * 188
        return (
          <g key={st.title}>
            <Box x={x} y={78} w={170} h={102} title={st.title} lines={st.lines} color="blue" size={11} />
            {i < steps.length - 1 && <Arrow d={`M${x + 172} 129 H${x + 186}`} color="blue" />}
          </g>
        )
      })}
      <Arrow d="M590 184 V212" color="green" />
      <Box x={236} y={216} w={726} h={58} title="Counted at once" color="green" lines={['Forecast · map · Pyramid · Projection · analytics at every level — nothing to export or rebuild']} size={11.5} />
    </Diagram>
  )
}

const MATURITY = ['Signal', 'Pre-opportunity', 'CRM opportunity', 'Won']
const DEPTH: { name: string; sub: string }[] = [
  { name: 'City pair', sub: 'markets only' }, { name: 'PoP', sub: 'handoff known' }, { name: 'Routed circuit', sub: 'on real cables' }, { name: 'Verified', sub: 'architect-checked' },
]
const MD_CELLS: string[][] = [
  ['Japan ↔ US · 2 T · 2029 · 20%', 'Tokyo ↔ LA, from a conversation', 'CRM text only: “Sydney to Auckland”', 'Won, not yet designed'],
  ['Two PoPs named, no cable yet', 'PoPs agreed with the customer', 'Ends mapped from a feasibility', 'PoPs fixed for the order'],
  ['Option on a Prospective cable', 'Cable chosen, e.g. Unity', 'Routed from the feasibility path', 'Circuit routed'],
  ['Architect-verified signal', 'Architect-verified: firm', 'Architect-verified: firm', 'Verified: won demand'],
]

function MaturityDepthDiagram() {
  const t = useTheme()
  const alpha = ['14', '22', '32', '44']
  return (
    <Diagram uid="matdepth" w={1000} h={420} title="A grid of deal maturity across (signal, pre-opportunity, CRM opportunity, won) against technical depth down (city pair, PoP, routed circuit, verified): every one of the sixteen cells is accepted and weighted by its probability">
      <Txt x={160} y={22} bold size={12} fill={t.textFaint}>DEAL MATURITY →</Txt>
      <Txt x={20} y={58} bold size={12} fill={t.textFaint}>TECHNICAL DEPTH ↓</Txt>
      {MATURITY.map((m, c) => <Pill key={m} x={160 + c * 206} y={34} w={200} label={m} color="blue" />)}
      {DEPTH.map((d, r) => (
        <g key={d.name}>
          <Txt x={20} y={104 + r * 76} bold size={13} fill={t.text}>{d.name}</Txt>
          <Txt x={20} y={122 + r * 76} size={11}>{d.sub}</Txt>
          {MATURITY.map((m, c) => (
            <g key={m}>
              <rect x={160 + c * 206} y={78 + r * 76} width={200} height={68} rx={9} fill={t.blue + alpha[Math.min(3, Math.floor((r + c) / 2))]} stroke={t.blue} strokeWidth={1.2} />
              <foreignObject x={168 + c * 206} y={84 + r * 76} width={186} height={56}>
                <div style={{ fontSize: 11.5, lineHeight: '15px', color: t.text, display: 'flex', alignItems: 'center', height: 56 }}>{MD_CELLS[r][c]}</div>
              </foreignObject>
            </g>
          ))}
        </g>
      ))}
      <Txt x={500} y={392} bold size={13} fill={t.green} anchor="middle">All sixteen cells count, weighted by their probability — none waits for a CRM opportunity or an engineering feasibility</Txt>
      <Txt x={500} y={410} size={11.5} anchor="middle">the same demand lines at every depth, so the analytics read all of them together</Txt>
    </Diagram>
  )
}

function RealTimeDiagram() {
  const t = useTheme()
  const asks: { text: string; color: Tone }[] = [
    { text: 'Demand by country pair, market, cable, segment or PoP', color: 'blue' },
    { text: 'Can we serve it today? What is unmet?', color: 'blue' },
    { text: 'What is locked to a cable we do not have?', color: 'orange' },
    { text: 'How much of the pipeline is verified, right now?', color: 'green' },
  ]
  const bar: { label: string; w: number; color: Tone }[] = [
    { label: 'Verified', w: 0.4, color: 'green' }, { label: 'Auto-read, high confidence', w: 0.45, color: 'blue' }, { label: 'Not counted yet', w: 0.15, color: 'orange' },
  ]
  let x0 = 400
  return (
    <Diagram uid="realtime" w={1000} h={330} title="The monthly pack is built by hand once a month and is out of date when sent; with RouteForecaster a decision maker asks the question now and sees how complete the pipeline verification is, live">
      <Box x={20} y={84} w={300} h={162} title="The monthly pack" color="text" dashed
        lines={['Built by hand, once a month', 'Out of date the day it is sent', 'A new question means a new pack', 'How complete it is, is a guess']} />
      <Arrow d="M326 165 H382" color="green" />
      <Txt x={354} y={152} size={11} bold fill={t.green} anchor="middle">now</Txt>
      <rect x={390} y={40} width={590} height={250} rx={9} fill={t.green + '10'} stroke={t.green} strokeWidth={1.5} />
      <Txt x={410} y={64} bold size={13} fill={t.text}>RouteForecaster — ask it, get it, as it stands</Txt>
      {asks.map((a, i) => (
        <g key={a.text}>
          <rect x={404 + (i % 2) * 288} y={76 + Math.floor(i / 2) * 54} width={278} height={46} rx={9} fill={tone(t, a.color) + '1c'} stroke={tone(t, a.color)} strokeWidth={1.3} />
          <foreignObject x={412 + (i % 2) * 288} y={80 + Math.floor(i / 2) * 54} width={262} height={40}>
            <div style={{ fontSize: 12, lineHeight: '16px', color: t.text, display: 'flex', alignItems: 'center', height: 38 }}>{a.text}</div>
          </foreignObject>
        </g>
      ))}
      <Txt x={410} y={206} bold size={11.5} fill={t.textFaint}>PIPELINE VERIFICATION, LIVE (illustrative)</Txt>
      {bar.map(b => {
        const w = b.w * 566, x = x0
        x0 += w
        return (
          <g key={b.label}>
            <rect x={x + 2} y={214} width={w - 4} height={22} rx={5} fill={tone(t, b.color) + '66'} stroke={tone(t, b.color)} strokeWidth={1.2} />
            <Txt x={x + w / 2} y={254} size={11} anchor="middle">{b.label}</Txt>
          </g>
        )
      })}
      <Txt x={683} y={278} size={11} anchor="middle">on the Dashboard and above every Analytics page — it moves as architects verify</Txt>
    </Diagram>
  )
}

function CadenceDiagram() {
  const t = useTheme()
  const steps: { who: string; title: string; lines: string[]; color: Tone }[] = [
    { who: 'SALES', title: 'Keep the CRM current', lines: ['stage, probability,', 'close date, value'], color: 'blue' },
    { who: 'THE IMPORT', title: 'Refresh and queue', lines: ['who, when, how likely;', 'deals needing a reading', 'join the work queue'], color: 'green' },
    { who: 'SOLUTIONS', title: 'Enrich and verify', lines: ['work the queue,', 'highest value and', 'soonest close first'], color: 'pink' },
    { who: 'BOTH', title: 'Review the numbers', lines: ['how much is verified?', 'what needs attention?'], color: 'yellow' },
  ]
  return (
    <Diagram uid="cadence" w={1000} h={300} title="A standing rhythm between Sales and Solutions: Sales keeps the CRM current, the import refreshes and queues, Solutions enriches and verifies, both review completeness and accuracy, then agree what to enrich next">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>THE FORECASTING CADENCE — SALES AND SOLUTIONS, EVERY CYCLE</Txt>
      {steps.map((st, i) => {
        const x = 20 + i * 246, c = tone(t, st.color)
        return (
          <g key={st.title}>
            <Txt x={x + 105} y={54} bold size={11} fill={c} anchor="middle">{st.who}</Txt>
            <Box x={x} y={62} w={210} h={112} title={st.title} lines={st.lines} color={st.color} />
            {i < steps.length - 1 && <Arrow d={`M${x + 214} 118 H${x + 242}`} color={st.color} />}
          </g>
        )
      })}
      <Arrow d="M878 178 V222 H125 V180" color="pink" />
      <Txt x={500} y={214} size={12} bold fill={t.pink} anchor="middle">agree what to enrich next, then go round again</Txt>
      <Pill x={330} y={246} w={340} label="a standing rhythm, kept with operational discipline" color="green" />
    </Diagram>
  )
}

// ── 8. Endpoint demand versus segment demand, and segments that go together ──

function EndpointVsSegmentDiagram() {
  const t = useTheme()
  const nodes: { x: number; label: string }[] = [{ x: 70, label: 'Jakarta' }, { x: 250, label: 'Singapore' }, { x: 470, label: 'Philippines' }, { x: 690, label: 'Japan' }]
  const y = 250
  const rows: { cls: string; who: string; g: string; color: Tone; d: string }[] = [
    { cls: 'END TO END', who: 'Singapore ↔ Philippines', g: '60 G', color: 'green', d: 'M250 244 C 300 150, 420 150, 470 244' },
    { cls: 'ONE END', who: 'Singapore ↔ Japan, onward', g: '40 G', color: 'blue', d: 'M250 244 C 340 100, 600 100, 690 244' },
    { cls: 'THROUGH', who: 'Jakarta ↔ Japan, transit', g: '20 G', color: 'text', d: 'M70 244 C 200 60, 580 60, 690 244' },
  ]
  return (
    <Diagram uid="endseg" w={1000} h={400} title="On the Singapore to Philippines segment, 120 G of demand is split into 60 G end to end (Singapore to Philippines), 40 G one end (Singapore to Japan, going on past it) and 20 G through (Jakarta to Japan, transit)">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>ONE SEGMENT, THREE KINDS OF DEMAND (illustrative)</Txt>
      {rows.map(r => <Arrow key={r.cls} d={r.d} color={r.color} head={false} />)}
      <line x1={250} x2={470} y1={y} y2={y} stroke={t.orange} strokeWidth={9} strokeLinecap="round" />
      <line x1={470} x2={690} y1={y} y2={y} stroke={t.border} strokeWidth={5} strokeLinecap="round" />
      <line x1={70} x2={250} y1={y} y2={y} stroke={t.border} strokeWidth={5} strokeLinecap="round" />
      {nodes.map(n => (
        <g key={n.label}>
          <circle cx={n.x} cy={y} r={8} fill={t.bgCard} stroke={t.text} strokeWidth={2} />
          <Txt x={n.x} y={y + 30} bold size={12.5} fill={t.text} anchor="middle">{n.label}</Txt>
        </g>
      ))}
      <Txt x={360} y={y + 52} bold size={12} fill={t.orange} anchor="middle">the segment being looked at</Txt>
      <Txt x={360} y={y + 68} size={11} anchor="middle">Singapore ↔ Philippines</Txt>
      {rows.map((r, i) => (
        <g key={r.cls}>
          <rect x={740} y={52 + i * 62} width={240} height={52} rx={9} fill={tone(t, r.color) + '1c'} stroke={tone(t, r.color)} strokeWidth={1.4} />
          <Txt x={752} y={72 + i * 62} bold size={11.5} fill={tone(t, r.color)}>{r.cls}  ·  {r.g}</Txt>
          <Txt x={752} y={90 + i * 62} size={11.5}>{r.who}</Txt>
        </g>
      ))}
      <Txt x={740} y={246} bold size={12.5} fill={t.text}>120 G is loaded on the segment —</Txt>
      <Txt x={740} y={264} bold size={12.5} fill={t.green}>only 60 G is demand FOR it</Txt>
      <Txt x={20} y={356} bold size={12} fill={t.textFaint}>THE SAME DEMAND, BY THE CIRCUITS’ END-TO-END PAIR</Txt>
      <Pill x={20} y={364} w={210} label="city pair (market)" color="blue" h={26} />
      <Pill x={244} y={364} w={170} label="country pair" color="blue" h={26} />
      <Pill x={428} y={364} w={190} label="sub-region pair" color="blue" h={26} />
      <Txt x={640} y={382} size={11.5}>every segment can be opened to see who consumes it</Txt>
    </Diagram>
  )
}

function AffinityDiagram() {
  const t = useTheme()
  const u = 3                                   // 1 G = 3 px
  const x0 = 40
  const half = 60 * u
  return (
    <Diagram uid="affinity" w={1000} h={340} title="Segment A carries 120 G, of which 60 G also uses segment B; segment B carries 60 G, all of which also uses segment A, so B depends wholly on A and the two are planned together or capacity is stranded">
      <Txt x={20} y={24} bold size={12} fill={t.textFaint}>SEGMENT AFFINITY — WHICH SEGMENTS THE SAME CIRCUITS USE TOGETHER (illustrative)</Txt>
      <Txt x={x0} y={62} bold size={13} fill={t.text}>A · Singapore ↔ Philippines segment</Txt>
      <rect x={x0} y={72} width={half} height={36} rx={6} fill={t.orange + '44'} stroke={t.orange} strokeWidth={1.4} />
      <rect x={x0 + half} y={72} width={half} height={36} rx={6} fill={t.green + '33'} stroke={t.green} strokeWidth={1.4} />
      <Txt x={x0 + half / 2} y={95} bold size={12} fill={t.text} anchor="middle">60 G also uses B</Txt>
      <Txt x={x0 + half * 1.5} y={95} bold size={12} fill={t.text} anchor="middle">60 G uses A alone</Txt>
      <line x1={x0} x2={x0} y1={110} y2={176} stroke={t.orange} strokeDasharray="4 4" />
      <line x1={x0 + half} x2={x0 + half} y1={110} y2={176} stroke={t.orange} strokeDasharray="4 4" />
      <Txt x={x0 + half + 12} y={146} size={11.5} fill={t.orange}>the same circuits</Txt>
      <Txt x={x0 + half + 12} y={162} size={11.5} fill={t.orange}>(Singapore ↔ Japan, …)</Txt>
      <Txt x={x0} y={196} bold size={13} fill={t.text}>B · Philippines ↔ Japan segment</Txt>
      <rect x={x0} y={206} width={half} height={36} rx={6} fill={t.orange + '44'} stroke={t.orange} strokeWidth={1.4} />
      <Txt x={x0 + half / 2} y={229} bold size={12} fill={t.text} anchor="middle">60 G, all also uses A</Txt>
      <Box x={460} y={52} w={520} h={86} title="Shared demand: 60 G" color="orange" align="start" lines={['half of A’s demand (60 of 120 G) and all of B’s (60 of 60 G)', 'A and B are consumed together: plan them together']} />
      <Box x={460} y={152} w={520} h={86} title="Why it matters" color="pink" align="start" lines={['Build B without A, and all of B’s demand has no way through.', 'Lose A, and the 60 G on B is stranded with it.']} />
      <Txt x={20} y={272} bold size={12} fill={t.textFaint}>THE VIEW SHOWS, FOR EVERY PAIR OF SEGMENTS</Txt>
      <Pill x={20} y={282} w={170} label="demand they share" color="orange" h={26} />
      <Pill x={204} y={282} w={210} label="each one’s share of the other" color="orange" h={26} />
      <Pill x={428} y={282} w={110} label="relation" color="blue" h={26} />
      <Pill x={552} y={282} w={240} label="why — the circuits behind it" color="blue" h={26} />
      <Txt x={20} y={326} size={11.5}>relation: in series (adjacent on one path) · protect pair (a primary and its diverse path) · same routes (not adjacent)</Txt>
    </Diagram>
  )
}

// ── The page ─────────────────────────────────────────────────────────────────

export function DemandLogicGuide({ printMode = false }: { printMode?: boolean }) {
  const t = useTheme()
  return (
    <div style={{ maxWidth: 1040, margin: '0 auto', padding: printMode ? '0 8px 24px' : '0 16px 60px', color: t.text, fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ marginBottom: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 800 }}>How demand works</h1>
        <P>
          RouteForecaster turns sales opportunities and early signals into a forecast of demand on the network — then lets you add it up by country, city pair,
          cable, segment or PoP and drill back down to the deal. This page shows the logic in pictures; the rules are in the RouteForecaster documentation.
        </P>
      </header>

      <section style={{ marginTop: 26 }}>
        <h2 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 800, color: t.text }}>The big idea: one language, at every level of detail and every horizon</h2>
        <P>
          A forecast does not have to be detailed to count, and a detailed one is not wasted when all you want is the big picture. Every demand line says the same five things —
          <b> from, to, how much, when, how likely</b> — and it can be as fuzzy as “Japan ↔ the US, 2 T, 2029, 20%” or as exact as the segments and backhauls of a verified deal on our own network this quarter. The same weighting and the same totals apply to both.
        </P>
        <ScaleDiagram />
        <Callout kind="green" title="Detail rolls up:">a verified 100 G circuit that runs over five segments is also 100 G on its city pair, 100 G on its country pair and — when regions arrive — 100 G between its two regions. Aggregating detail lands it in exactly the language the fuzzy forecasts are already written in, so the two add up in one macro view without translation.</Callout>
        <Callout kind="yellow" title="Fuzzy comes in:">a signal or a deal that is only known at city or country level still counts. It carries RouteWise (what we would sell) straight away; SegmentWise (what we would build) appears only as it gains a route, so the detailed demand grows out of the fuzzy as deals firm up — and nothing is double-counted while it does.</Callout>
        <Callout kind="pink" title="Drill the other way:">every macro number opens back down — to the country pairs, the city pairs, the deals, their circuits and finally the segments and backhauls. The macro forecast and the network plan are one set of numbers cut at different depths.</Callout>
      </section>

      <Section n={1} title="Why RouteForecaster, and the solution architect’s role">
        <P>Demand has to be captured somewhere before it can be forecast. None of the tools we already have can hold all of it, and each gap is a reason RouteForecaster exists.</P>
        <GapsDiagram />
        <Callout kind="blue" title="The CRM stays the source of truth for who and when:">RouteForecaster does not replace Salesforce. It holds what Salesforce is not built to hold — the solution, how likely it is, and what it does to the network — and reads the CRM every week for the rest.</Callout>
        <P>It is three things in one tool: a <b>demand speculation capability</b> (early, long-term and uncertain demand with a probability, without opening an opportunity or asking engineering for a feasibility), a <b>solution enrichment tool</b> (the technical solution, its circuit options and its probability, kept beside the CRM) and an <b>analytics engine</b> (every view of that demand, built in). Because it is one tool, a piece of demand is entered once and used everywhere.</P>
        <P>The <b>solution architect</b> is the person who knows what is actually being bought and where it should run. RouteForecaster puts that knowledge to work in about two minutes per deal.</P>
        <ArchitectDiagram />
        <Callout kind="green" title="Part of the solution architect’s OKRs:">modelling their demand in RouteForecaster is part of each solution architect’s objectives and key results — stated as an outcome rather than a task: every open deal and every credible early signal in their patch is modelled, and the ones that matter are verified.</Callout>
        <Callout kind="yellow" title="Why the two minutes matter:">the import and the auto-enrichment read what they can from CRM text, but only an architect can confirm a circuit. Verified work is never overwritten, so a deal is modelled once and stays right.</Callout>
        <P>RouteForecaster brings together demand at <b>every phase of deal maturity and every level of technical depth</b> — from a one-line signal about two cities to the verified circuit of a won order.</P>
        <MaturityDepthDiagram />
        <Callout kind="green" title="Analytics is instant and built in:">because every phase lands in the same demand lines, nothing is exported, joined or rebuilt. The Dashboard, Analytics by country pair, market pair, cable, system, segment or PoP, the Pyramid, the map (Demand and Serviceability) and the Projection all read the same lines the moment an architect saves. Even with all demand mapped, this is the analytics platform that would otherwise still have had to be built.</Callout>
        <P>That also changes how decisions are made. <b>Decision makers can query and pull their information in real time</b> — they do not wait for a monthly pack or update.</P>
        <RealTimeDiagram />
        <Callout kind="green" title="Completeness is live too:">how far the pipeline’s verification has got is not reported afterwards — it is counted as it stands: the deals that are verified, the deals read automatically at high confidence, and the deals not yet counted. It is on the Dashboard and in the strip above every Analytics page, so anyone can see how much to trust a number at the moment they use it.</Callout>
        <P><b>Solutions and Sales run a forecasting cadence</b> — a regular rhythm to track enrichment and accuracy with operational discipline.</P>
        <CadenceDiagram />
        <Callout kind="yellow" title="What the rhythm tracks:">how much of the pipeline is modelled, how much of it is verified by an architect rather than only read automatically, and what needs attention — deals that are ready to verify, incomplete and closing soon, or stale. These are the Dashboard’s “Needs attention” line and the architects’ work queue, so whether the cadence is being kept shows in the numbers.</Callout>
      </Section>

      <Section n={2} title="The whole pipeline, source to screen">
        <P>Two kinds of source feed deals: the weekly CRM import and signals entered by hand. A deal holds solutions; each solution has circuit options; each option becomes a demand line. Every view reads the same lines.</P>
        <PipelineDiagram />
        <Callout title="Remember:">a solution with no route yet is not lost — it counts at the city pair between its ends, and moves onto real segments as soon as a circuit option is added.</Callout>
        <Callout kind="pink" title="Demand on a cable we do not hold:">is not a separate source. It is an ordinary solution whose circuit option runs over a Prospective or InfraDev NDA cable (section 12). A confidential project is an InfraDev NDA cable, not a separate kind of record.</Callout>
      </Section>

      <Section n={3} title="One set of demand signals, four questions">
        <P>Everything in section 2 ends in one place: a single, consolidated set of demand signals — every deal’s weighted demand, with its probability, landed on real cables. That one set is used to answer <b>four questions</b>. The first three guide <b>supply-side</b> decisions (where to invest, lease or buy); the fourth checks that the whole picture is credible.</P>
        <FourQuestionsDiagram />
        <P>Which basis to read follows the question: you sell RouteWise and you build and plan SegmentWise (section 7). Question 1 reads mostly SegmentWise — how loaded is this segment? Questions 2 and 3 read RouteWise — how much do customers want to go between these places?</P>
        <Callout kind="orange" title="Be clear about what is built:">questions 1 and 3 are served directly today — Analytics → Cables (per-cable exposure, locked vs fungible demand and “disappears if this is not built”), Unmet demand (Prospective Cables wanted, Owned but full) and the Dashboard. Question 2 (pools of similar demand) and the industry comparison in question 4 do not yet have a dedicated view: today the Analytics slices serve them, and the dedicated views are <b>planned</b>.</Callout>
        <P>The three supply decisions are not separate choices. They overlap, because the same demand can be met in more than one way.</P>
        <SupplyVennDiagram />
        <Callout kind="pink" title="One view, not one forecast per decision:">supply and demand are all interlinked. Buying a new cable (3) changes the demand that still needs our current assets (1); taking down a new bulk lease (2) serves demand that could have been served by existing capacity (1) or by a new cable (3). If each decision had its own forecast, the same demand would be counted — and invested against — more than once. So there is one consolidated view of demand and its probability, and every question is a different cut of it.</Callout>
      </Section>

      <Section n={4} title="CRM → enrichment">
        <P>The CRM is the source of truth for who and when; RouteBuilder is the source of truth for what is bought and where it runs. A weekly import refreshes the first and never touches the second.</P>
        <ImportDiagram />
        <P>CRM text is rarely precise enough to use as-is, so each deal is <b>enriched</b> into solutions. Only enriched, trustworthy readings count towards demand.</P>
        <LadderDiagram />
      </Section>

      <Section n={5} title="Pre-opportunity types">
        <P>Demand is visible long before it is in the CRM. A hand-entered signal is described along independent dimensions — what drives it, how sure we are, how certain the date is — rather than one “type”.</P>
        <FamiliesDiagram />
        <SignalFlowDiagram />
        <Callout kind="orange" title="Watchlist:">weak or speculative signals and rumour-grade evidence stay visible but out of the firm forecast, and can be included on purpose as upside.</Callout>
      </Section>

      <Section n={6} title="From a deal to weighted demand">
        <P>Every demand line is weighted by how likely it is. The same figure is split across circuit options, banded by confidence, and kept in the unit the customer buys.</P>
        <WeightDiagram />
        <P>What the customer buys has two independent parts: the <b>service type</b> sets the unit (Lit in Gbps, Dark and Spectrum in fibre pairs), and the <b>commercial construct</b> says how it is paid (Lease monthly, IRU up front).</P>
        <ServiceUnitsDiagram />
      </Section>

      <Section n={7} title="Two numbers: RouteWise and SegmentWise">
        <P>Every demand figure comes in two bases that are never merged. <b>RouteWise</b> is the capacity of the end-to-end circuit, counted once — it is what you <i>sell</i>. <b>SegmentWise</b> is the capacity of every segment the circuit uses, summed (wet and terrestrial shown apart) — it is what you <i>build and plan</i>.</P>
        <BasisDiagram />
        <Callout title="Where you see them:">the Dashboard tiles, the Analytics rankings and charts, the drill-down, unmet demand, the map and the Master Export all name both. Rank the Analytics list by either with the <b>Rank by</b> switch; on a single segment the two figures are the same, which is why the segment rows add up to SegmentWise, never to RouteWise.</Callout>
      </Section>

      <Section n={8} title="Endpoint demand versus segment demand, and segments that go together">
        <P>SegmentWise tells you how loaded a segment is; it does not tell you <b>why</b>. The load on a segment is everything that runs over it — but only part of it is demand <i>for</i> that segment. Each circuit that uses a segment is classed by where its own two ends are, against the segment’s two ends:</P>
        <EndpointVsSegmentDiagram />
        <P>Take the Singapore ↔ Philippines segment. A <b>Singapore ↔ Philippines</b> circuit uses it because that is the pair the customer wants (<b>end to end</b>). A <b>Singapore ↔ Japan</b> circuit uses it because it is on the way (<b>one end</b>: it starts here and goes on). An <b>Indonesia ↔ Japan</b> circuit that only passes over it is <b>through</b> demand. Separating them says how much of a segment’s load is really the segment’s own endpoint demand and how much is onward or transit demand that another route could carry — which decides whether to build, lease or augment it.</P>
        <Callout kind="green" title="Consumed by pair, at every level:">for any segment, Analytics → <b>Segment use</b> shows its demand by the circuits’ end-to-end <b>city pair</b>, <b>country pair</b> and <b>sub-region pair</b>, each row marked end to end, one end or through, with its share and the deals behind it. It is the pyramid read from the segment upwards: who is this segment really for?</Callout>
        <P>The other direction is <b>segment affinity</b>: the same circuits use several segments, so segments are consumed <i>together</i>. Where most of one segment’s demand also uses another, the two have to be planned together.</P>
        <AffinityDiagram />
        <Callout kind="orange" title="Plan together to avoid stranding:">for each pair of segments the view shows the demand they share, each one’s share of the other — the part that is stranded if the other is not there — the relation (in series, protect pair or same routes) and the end-to-end pairs behind it. Pairs where one segment shares at least half its demand are flagged <b>plan together</b>: build, lease and retire them as a set, so capacity on one is not left without the other.</Callout>
      </Section>

      <Section n={9} title="How it aggregates">
        <P>One service is counted differently at each level. Segment, cable-system and PoP levels measure <i>load</i> (the service uses all of them); pair and country levels measure <i>volume</i> (the service counts once).</P>
        <AggregateDiagram />
        <P>Demand is also laid out in time, by the quarter each solution is needed.</P>
        <QuartersDiagram />
      </Section>

      <Section n={10} title="How it disaggregates">
        <P>Nothing is a dead end. Every number opens to the lines behind it, and the same slice can be applied to every page.</P>
        <DrillDiagram />
      </Section>

      <Section n={11} title="Can we serve it today?">
        <P>Each service is classed by three questions asked in order. Everything that is not serviceable is unmet demand.</P>
        <ServiceDiagram />
      </Section>

      <Section n={12} title="Four cable types, local loops, and locked vs fungible demand">
        <P>Every cable system is one of four types: <b>Available · contracted</b> (we hold rights), <b>Available · leasable</b> (we could readily lease it), <b>Prospective</b> (publicly known, no rights of ours) or <b>InfraDev NDA</b> (confidential, shown by code name). The type decides whether a cable is routed in a solution and how its demand is reported.</P>
        <CableTypesDiagram />
        <DataTable head={['Type', 'For routing', 'For reporting']} rows={CABLE_TYPE_ROWS} minWidth={760} />
        <P>A cable we lease lands at a partner’s landing station, where we do not own the backhaul. So that a leased cable is still useful, a search can assume a short local loop to our own site in the same city.</P>
        <LoopsDiagram />
        <P>On the <b>Cables</b> tab of Analytics, the demand that runs over each cable is split into <b>locked</b> — no other option exists — and <b>fungible</b> — it can move to another option.</P>
        <LockedFungibleDiagram />
        <Callout kind="orange" title="Read it as risk:">locked demand on a Prospective or InfraDev NDA cable is the demand that disappears if that cable is not built. Fungible demand shows where the book is resilient. The Dashboard tile “Locked to a cable we don’t have” adds up exactly that.</Callout>
        <Callout kind="blue" title="Why one consolidated, probability-weighted view matters here:">a solution’s options are alternatives — the customer picks one — so its weighted demand is shared across them by their shares, and counted once. Judge it per decision and the same 60 G is “at risk” on the new cable, “served” by a lease and “load” on our own segment, all at once. The probability decides how much is actually at risk: a 35% deal puts 35% of its demand behind a cable that may not be built.</Callout>
      </Section>

      <Section n={13} title="Real, target, future — sites and cables">
        <P>Sites and cables have a status for two separate questions: <b>is it real and do we hold rights</b>, and <b>is it built yet</b>. These diagrams show the states and how one becomes another.</P>
        <SitesDiagram />
        <CablesDiagram />
        <StatusTable />
        <Callout kind="pink" title="InfraDev NDA replaces “cable under discussion”:">a confidential project is simply an InfraDev NDA cable, with a code name, and a publicly known one is a Prospective Cable. Both gather demand through ordinary solutions. There is no automatic promotion: when we sign, an InfraDev NDA cable is edited into an Available one by hand.</Callout>
      </Section>

      <Section n={14} title="Finding circuit options: the staged Option Finder">
        <P>A solution says where it starts and ends; the Option Finder proposes the routes to add to it, without asking you to pick a PoP. A city pair is a question about subsea cable, so it looks at the subsea first and adds backhaul only afterwards.</P>
        <FinderStagesDiagram />
        <P>The options it offers are different <b>wet cores</b> — different submarine segments — not the same cable with another tail.</P>
        <WetCoreDiagram />
        <Callout kind="orange" title="A protected solution:">is searched with diversity, so each result is a primary route plus a matching protect path. “Choose the PoPs myself” and “Full select in RouteBuilder ↗” stay available for one specific pair or a long list.</Callout>
      </Section>

      <Section n={15} title="Describing a solution in words: the Solution Parser">
        <P>Type a solution in plain words and see it built as you type. It is a rule reader, not an AI: it knows the network’s own names, abbreviations, cable systems and the cue words that turn a place into a constraint.</P>
        <ParserDiagram />
        <P>What you name decides what it becomes. A cue word — <b>via, through, over, using, including</b> to require; <b>avoid, avoiding, without, excluding, except</b> to forbid — turns a thing into a constraint. Technical phrases are read too: wet or terrestrial diversity, “at most 2 wet hops”, “lowest latency”, “include Prospective cables”.</P>
        <DataTable head={['You name', 'With no cue word', 'After via / avoid']} rows={CUE_ROWS} minWidth={760} />
        <CityEndDiagram />
      </Section>
    </div>
  )
}
