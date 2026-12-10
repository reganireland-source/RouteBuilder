/**
 * DemoWalkthrough — the "Demo walkthrough" page of the in-app guide (UserGuide page 13) and its PDF.
 *
 * A storyboard for a live demonstration of RouteForecaster: a run order, then one step per key feature, each with a user story (who needs it and
 * why), the screenshot, what to point at, and a line to say. The screenshots are in frontend/public/guide/demo/ and are of SIMULATED demand
 * (Settings → Simulated demand) — customers, deals and figures are invented; no CRM extract and none of the licensed TeleGeography data appears.
 *
 * Static HTML + images, so it prints with the rest of the guide (the print path renders every page at once, off-screen).
 */
import { useTheme } from '../theme'
import { Callout, DataTable, P, Section } from './guideKit'

interface Shot { file: string; caption: string }
interface Step {
  title: string
  who: string
  story: string
  shots: Shot[]
  show: string[]
  say: string
  minutes: number
}

const STEPS: Step[] = [
  {
    title: 'The pitch', who: 'Executive sponsor', minutes: 1,
    story: 'As a business leader, I want to know in a minute what this changes for us, so that I can decide whether it is worth the architects’ time.',
    shots: [{ file: '01-pitch.jpg', caption: 'The elevator pitch that opens the in-app guide (How it works).' }],
    show: ['The 15-second line first; the one-minute version if they lean in.', 'Business value on the left of the cards, technical depth on the right.'],
    say: '“One forecast of demand, landed on the real network — so we build, lease and sell with evidence. It asks for about two minutes per deal from a solution architect.”',
  },
  {
    title: 'One screen for the whole forecast', who: 'Head of network planning', minutes: 1.5,
    story: 'As the head of network planning, I want one screen that shows what we are selling and what we must build, so that I can decide where to invest without waiting for a monthly pack.',
    shots: [{ file: '02-dashboard.jpg', caption: 'Dashboard: RouteWise and SegmentWise, the bands, what needs attention, and the expected outcome with its P10–P90 band.' }],
    show: ['The two tiles: RouteWise (what we sell) and SegmentWise (what we build and plan) — both are right, never merged.', 'The shaded band on the chart: the Monte Carlo outcome, not just a sum.', 'Pipeline health: how much of the forecast is verified — live, not reported afterwards.'],
    say: '“Everything here is probability-weighted, and it updates when the CRM does. The band says what could actually land.”',
  },
  {
    title: 'See the demand on the network', who: 'Capacity planner', minutes: 2,
    story: 'As a capacity planner, I want to see demand drawn on the real cables, and whether the network can carry it, so that I know which segments to augment.',
    shots: [
      { file: '03-map-demand.jpg', caption: 'Demand: line thickness is the SegmentWise demand on each segment; lines can roll up to city, country or sub-region pairs.' },
      { file: '04-map-serviceability.jpg', caption: 'Serviceability: supply less demand — spare, tight or short — a different question, a different mode.' },
      { file: '05-map-segmentuse.jpg', caption: 'Segment use: search a segment and see who consumes it — end to end, one end onward, or through.' },
    ],
    show: ['Switch Demand → Serviceability on the same slider and filters.', 'Segment use: type “perth” in the search box and pick the Indigo West segment.'],
    say: '“Demand and serviceability are separate on purpose: a thick line is high demand; a red line is a shortfall.”',
  },
  {
    title: 'Find the deals that matter', who: 'Seller or architect', minutes: 1,
    story: 'As a seller, I want to see my pipeline with how well each deal is understood, so that I know what is counted and what still needs work.',
    shots: [{ file: '06-deals.jpg', caption: 'Deals: the three colour-coded pipe stages, presets, search, and each deal’s enrichment and demand.' }],
    show: ['The coloured buttons: orange pre-opportunity, blue CRM opportunity, green CRM opportunity with feasibility.', 'CRM fields are read-only and replaced weekly; the enrichment is ours and kept.'],
    say: '“Salesforce stays the source of truth for who and when. This holds what Salesforce cannot: the solution and how likely it is.”',
  },
  {
    title: 'A deal, on the real network', who: 'Solution architect', minutes: 1.5,
    story: 'As a solution architect, I want to see a deal’s solution and its circuit options on the real network, so that I can confirm it in about two minutes.',
    shots: [{ file: '07-deal.jpg', caption: 'A deal: what the CRM says (left, read-only), the solution and its three circuit options on the map (right), verified by the architect.' }],
    show: ['The map: one solid, one dashed and one dotted line are three different circuit options.', 'Each option lists the segments it uses and its length; the customer picks one.', 'Verify: once confirmed, a weekly import never overwrites it.'],
    say: '“The architect confirms; everything downstream — map, pyramid, projection — counts it at once.”',
  },
  {
    title: 'Describe a solution in words', who: 'Solution architect', minutes: 1,
    story: 'As a solution architect, I want to type what the customer asked for in plain words, so that the solutions are built for me.',
    shots: [{ file: '08-parser.jpg', caption: 'Typing “New 3.6T SG to US via Bifrost Echo and SEA-US · New 1.2T each on Bifrost Echo and SEA-US” builds three 1.2T solutions, one per cable.' }],
    show: ['It builds as you type: ends at each cable’s landing station, size, preferred cables.', 'Rule-based — no AI — so the same text always gives the same answer.'],
    say: '“Three solutions, one per cable, each ending at that cable’s landing station — read from one sentence.”',
  },
  {
    title: 'The architect’s worklist', who: 'Solution architect', minutes: 1,
    story: 'As an architect, I want my own worklist ordered by value, so that I spend my two minutes where it moves the forecast most.',
    shots: [{ file: '09-queue.jpg', caption: 'Enrichment queue: ready to verify, needs completing, not started — largest demand first, with one-click verify.' }],
    show: ['“Ready to verify” items are quick — the automatic reading only needs confirming.', 'Progress: how many of the architect’s open deals are verified.'],
    say: '“This is the cadence: the import refreshes, the queue refills, the architects verify, and completeness is visible live.”',
  },
  {
    title: 'How complete is the pipeline — and early signals', who: 'Sales lead', minutes: 1.5,
    story: 'As a sales lead, I want to see how complete the pipeline is and to record demand I know about before there is an opportunity, so that early signals count.',
    shots: [
      { file: '10-pipeline.jpg', caption: 'Pipeline: every open deal and how far it is through enrichment — by segment, with what is closing soon.' },
      { file: '11-signals.jpg', caption: 'Signals & intel: demand known before the CRM — classified by what drives it and how sure we are.' },
    ],
    show: ['Verified vs not complete, live — the biggest incomplete deals are listed in the order architects work in.', 'Weak and rumour-grade signals sit on the watchlist: visible, not in the firm forecast; evidence is separate from probability.'],
    say: '“An early signal needs no opportunity and no engineering feasibility request — it still counts, with a probability.”',
  },
  {
    title: 'Slice it any way', who: 'Planner or analyst', minutes: 1,
    story: 'As an analyst, I want to filter the forecast by anything — customer, place, cable, stage — and read it several ways, so that I can answer a question now.',
    shots: [{ file: '12-analytics.jpg', caption: 'Analytics: Filter & configure (what is counted) above, View & interpret (eight views) below.' }],
    show: ['Search “perth”, pick the place — every view below narrows.', 'The tabs: Demand, Pyramid, Segment use, Unmet demand, Cables, Price, Market.'],
    say: '“Filter once, then read the same demand eight ways.”',
  },
  {
    title: 'What could actually land', who: 'Finance and planning', minutes: 1,
    story: 'As a planner, I want the expected outcome with a range, so that I plan for the middle and protect the low end.',
    shots: [{ file: '13-projection.jpg', caption: 'Demand with the Projection on: expected line and P10–P90 band over the bars, from 2,000 simulated outcomes.' }],
    show: ['Big deals are won or lost as a whole; winners may slip a quarter or two.', 'Tune the slip chance and percentiles in Settings.'],
    say: '“A forecast that adds up probabilities will never be right for a big deal. This shows what could happen.”',
  },
  {
    title: 'Break it down, to scale', who: 'Network strategy', minutes: 1,
    story: 'As a strategist, I want the total broken down by sub-region, country, city and segment — to scale — so that I see where the demand really sits.',
    shots: [{ file: '14-pyramid.jpg', caption: 'Pyramid: click a block to highlight what sits under it; the bottom row (SegmentWise) covers what you picked.' }],
    show: ['Click “East Asia ↔ U.S. & Canada”: the rest fades; the bottom row follows.', 'Click again to zoom; Back or Esc to return.'],
    say: '“It is drawn to scale, and the change of basis from RouteWise to SegmentWise is marked, not hidden.”',
  },
  {
    title: 'What is a segment really for?', who: 'Capacity planner', minutes: 1.5,
    story: 'As a planner, I want to know how much of a segment’s load is its own end-to-end demand and which segments always go together, so that I do not strand capacity.',
    shots: [{ file: '15-segment-use.jpg', caption: 'Segment use: end to end, one end and through; consumed by city pair; affinity — segments used together and “plan together”.' }],
    show: ['Perth ↔ Singapore: 61% is the segment’s own demand, 39% is onward demand.', 'Affinity: segments that share most of their demand are flagged plan together.'],
    say: '“Segment load is not segment demand. This separates the two, and shows what must be built or retired together.”',
  },
  {
    title: 'What can we not serve — and where are we exposed?', who: 'Commercial and planning', minutes: 2,
    story: 'As a commercial lead, I want to see demand we cannot serve and demand that depends on a cable we do not hold, so that I know where to build, lease or chase.',
    shots: [
      { file: '16-unmet.jpg', caption: 'Unmet demand: no presence, no route yet, or not on our system.' },
      { file: '17-cables.jpg', caption: 'Cables: locked demand has no other option; fungible demand can move. Prospective and InfraDev NDA cables are flagged.' },
    ],
    show: ['Locked vs fungible: risk if a cable is not built.', 'A confidential (InfraDev NDA) cable is hidden from those without the role.'],
    say: '“Everything not serviceable is a lead: where to build, lease or chase — ranked.”',
  },
  {
    title: 'What will demand pay?', who: 'Pricing and commercial', minutes: 1,
    story: 'As a pricing lead, I want to see what demand on a route will pay against the capacity we have there, so that I know the price that clears it.',
    shots: [{ file: '18-price.jpg', caption: 'Price: each block is a deal — as wide as its quantity, as tall as its price; where Free capacity cuts the stairs is the clearing price.' }],
    show: ['Highest price first; the dashed line is our Free capacity.', 'Hong Kong ↔ US West Coast South: the firm deal clears at $295/Gbps.'],
    say: '“Free capacity against willingness to pay — on one route, in one picture.”',
  },
]

const total = STEPS.reduce((s, x) => s + x.minutes, 0)

function Figure({ shot }: { shot: Shot }) {
  const t = useTheme()
  return (
    <figure style={{ margin: '10px 0 4px' }}>
      <img src={`/guide/demo/${shot.file}`} alt={shot.caption} loading="eager" style={{ display: 'block', width: '100%', borderRadius: 8, border: `1px solid ${t.border}` }} />
      <figcaption style={{ fontSize: 12, color: t.textFaint, marginTop: 4 }}>{shot.caption}</figcaption>
    </figure>
  )
}

function PointAndSay({ s }: { s: Step }) {
  const t = useTheme()
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8 }}>
      <div style={{ flex: '1 1 320px', fontSize: 13, lineHeight: 1.55, color: t.textMuted }}>
        <b style={{ color: t.text }}>Point at</b>
        <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{s.show.map(x => <li key={x}>{x}</li>)}</ul>
      </div>
      <div style={{ flex: '1 1 320px' }}>
        <Callout kind="green" title="Say:">{s.say}</Callout>
      </div>
    </div>
  )
}

/** One step. In print, the story always travels with its first screenshot, and the last screenshot with the talking points, so nothing is stranded on a page of its own. */
function Step({ i, s }: { i: number; s: Step }) {
  const keep: React.CSSProperties = { breakInside: 'avoid', pageBreakInside: 'avoid' }
  const [first, ...rest] = s.shots
  const last = rest.length ? rest[rest.length - 1] : null
  const middle = rest.slice(0, -1)
  return (
    <Section n={i + 1} title={s.title}>
      <div style={keep}>
        <Callout kind="blue" title={`${s.who}:`}>{s.story}</Callout>
        <Figure shot={first} />
        {!last && <PointAndSay s={s} />}
      </div>
      {middle.map(sh => <div key={sh.file} style={keep}><Figure shot={sh} /></div>)}
      {last && <div style={keep}><Figure shot={last} /><PointAndSay s={s} /></div>}
    </Section>
  )
}

export function DemoWalkthrough() {
  const t = useTheme()
  return (
    <div style={{ maxWidth: 1040, margin: '0 auto', padding: '0 16px 60px', color: t.text, fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ marginBottom: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 800 }}>RouteForecaster — demo walkthrough</h1>
        <P>
          A storyboard for a live demonstration: {STEPS.length} steps and then the ask — each step a user story, the screen, what to point at and a line to say. About {Math.round(total)} minutes end to end;
          cut from the bottom of the run order if time is short. Every screenshot is of <b>simulated</b> demand — the customers, deals and figures are invented.
        </P>
      </header>

      <DataTable head={['#', 'Step', 'Who needs it', 'Min']} minWidth={560}
        rows={STEPS.map((s, i) => [String(i + 1), s.title, s.who, String(s.minutes)])} />

      <Callout kind="yellow" title="Before you go live:">
        load the simulated demand (Settings → Simulated demand) and unlock admin mode so every persona is available; choose the theme you will present in (it carries across RouteBuilder
        and RouteForecaster); enter a name. Have two spare minutes for the Describe a solution step — type the sentence slowly. Keep the elevator pitch (How it works) open in a tab.
      </Callout>

      {STEPS.map((s, i) => <Step key={s.title} i={i} s={s} />)}

      <Section n={STEPS.length + 1} title="What to ask for">
        <Callout kind="orange" title="The ask:">
          a weekly CRM import; about two minutes from a solution architect per deal (part of their objectives); and a standing Sales and Solutions rhythm to keep the pipeline verified —
          import, enrich and verify, review completeness, agree what to enrich next. It does not replace Salesforce, and it needs no engineering feasibility time to record an early signal.
        </Callout>
      </Section>
    </div>
  )
}
