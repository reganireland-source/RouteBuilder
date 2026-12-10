/**
 * DemoWalkthrough — the "Demo walkthrough" page of the in-app guide (UserGuide page 13) and its PDF.
 *
 * The key features of RouteForecaster as artefacts for a demonstration: one step per feature, each with a user story (who needs it and
 * why) and the screenshots. The screenshots are in frontend/public/guide/demo/ and are of SIMULATED demand
 * (Settings → Simulated demand) — customers, deals and figures are invented; no CRM extract and none of the licensed TeleGeography data appears.
 *
 * Static HTML + images, so it prints with the rest of the guide (the print path renders every page at once, off-screen).
 */
import { useTheme } from '../theme'
import { Callout, P, Section } from './guideKit'

interface Shot { file: string; caption: string }
interface Step {
  title: string
  who: string
  story: string
  shots: Shot[]
}

const STEPS: Step[] = [
  {
    title: 'One screen for the whole forecast', who: 'Head of network planning',
    story: 'As the head of network planning, I want one screen that shows what we are selling and what we must build, so that I can decide where to invest without waiting for a monthly pack.',
    shots: [{ file: '02-dashboard.jpg', caption: 'Dashboard: RouteWise and SegmentWise, the bands, what needs attention, and the expected outcome with its P10–P90 band.' }],
  },
  {
    title: 'See the demand on the network', who: 'Capacity planner',
    story: 'As a capacity planner, I want to see demand drawn on the real cables, and whether the network can carry it, so that I know which segments to augment.',
    shots: [
      { file: '03-map-demand.jpg', caption: 'Demand: line thickness is the SegmentWise demand on each segment; lines can roll up to city, country or sub-region pairs.' },
      { file: '04-map-serviceability.jpg', caption: 'Serviceability: supply less demand — spare, tight or short — a different question, a different mode.' },
      { file: '05-map-segmentuse.jpg', caption: 'Segment use: search a segment and see who consumes it — end to end, one end onward, or through.' },
    ],
  },
  {
    title: 'Find the deals that matter', who: 'Seller or architect',
    story: 'As a seller, I want to see my pipeline with how well each deal is understood, so that I know what is counted and what still needs work.',
    shots: [{ file: '06-deals.jpg', caption: 'Deals: the three colour-coded pipe stages, presets, search, and each deal’s enrichment and demand.' }],
  },
  {
    title: 'A deal, on the real network', who: 'Solution architect',
    story: 'As a solution architect, I want to see a deal’s solution and its circuit options on the real network, so that I can confirm it in about two minutes.',
    shots: [{ file: '07-deal.jpg', caption: 'A deal: what the CRM says (left, read-only), the solution and its three circuit options on the map (right), verified by the architect.' }],
  },
  {
    title: 'Describe a solution in words', who: 'Solution architect',
    story: 'As a solution architect, I want to type what the customer asked for in plain words, so that the solutions are built for me.',
    shots: [{ file: '08-parser.jpg', caption: 'Typing “New 3.6T SG to US via Bifrost Echo and SEA-US · New 1.2T each on Bifrost Echo and SEA-US” builds three 1.2T solutions, one per cable.' }],
  },
  {
    title: 'The architect’s worklist', who: 'Solution architect',
    story: 'As an architect, I want my own worklist ordered by value, so that I spend my two minutes where it moves the forecast most.',
    shots: [{ file: '09-queue.jpg', caption: 'Enrichment queue: ready to verify, needs completing, not started — largest demand first, with one-click verify.' }],
  },
  {
    title: 'How complete is the pipeline — and early signals', who: 'Sales lead',
    story: 'As a sales lead, I want to see how complete the pipeline is and to record demand I know about before there is an opportunity, so that early signals count.',
    shots: [
      { file: '10-pipeline.jpg', caption: 'Pipeline: every open deal and how far it is through enrichment — by segment, with what is closing soon.' },
      { file: '11-signals.jpg', caption: 'Signals & intel: demand known before the CRM — classified by what drives it and how sure we are.' },
    ],
  },
  {
    title: 'Slice it any way', who: 'Planner or analyst',
    story: 'As an analyst, I want to filter the forecast by anything — customer, place, cable, stage — and read it several ways, so that I can answer a question now.',
    shots: [{ file: '12-analytics.jpg', caption: 'Analytics: Filter & configure (what is counted) above, View & interpret (eight views) below.' }],
  },
  {
    title: 'What could actually land', who: 'Finance and planning',
    story: 'As a planner, I want the expected outcome with a range, so that I plan for the middle and protect the low end.',
    shots: [{ file: '13-projection.jpg', caption: 'Demand with the Projection on: expected line and P10–P90 band over the bars, from 2,000 simulated outcomes.' }],
  },
  {
    title: 'Break it down, to scale', who: 'Network strategy',
    story: 'As a strategist, I want the total broken down by sub-region, country, city and segment — to scale — so that I see where the demand really sits.',
    shots: [{ file: '14-pyramid.jpg', caption: 'Pyramid: click a block to highlight what sits under it; the bottom row (SegmentWise) covers what you picked.' }],
  },
  {
    title: 'What is a segment really for?', who: 'Capacity planner',
    story: 'As a planner, I want to know how much of a segment’s load is its own end-to-end demand and which segments always go together, so that I do not strand capacity.',
    shots: [{ file: '15-segment-use.jpg', caption: 'Segment use: end to end, one end and through; consumed by city pair; affinity — segments used together and “plan together”.' }],
  },
  {
    title: 'What can we not serve — and where are we exposed?', who: 'Commercial and planning',
    story: 'As a commercial lead, I want to see demand we cannot serve and demand that depends on a cable we do not hold, so that I know where to build, lease or chase.',
    shots: [
      { file: '16-unmet.jpg', caption: 'Unmet demand: no presence, no route yet, or not on our system.' },
      { file: '17-cables.jpg', caption: 'Cables: locked demand has no other option; fungible demand can move. Prospective and InfraDev NDA cables are flagged.' },
    ],
  },
  {
    title: 'What will demand pay?', who: 'Pricing and commercial',
    story: 'As a pricing lead, I want to see what demand on a route will pay against the capacity we have there, so that I know the price that clears it.',
    shots: [{ file: '18-price.jpg', caption: 'Price: each block is a deal — as wide as its quantity, as tall as its price; where Free capacity cuts the stairs is the clearing price.' }],
  },
]

function Figure({ shot }: { shot: Shot }) {
  const t = useTheme()
  return (
    <figure style={{ margin: '10px 0 4px' }}>
      <img src={`/guide/demo/${shot.file}`} alt={shot.caption} loading="eager" style={{ display: 'block', width: '100%', borderRadius: 8, border: `1px solid ${t.border}` }} />
      <figcaption style={{ fontSize: 12, color: t.textFaint, marginTop: 4 }}>{shot.caption}</figcaption>
    </figure>
  )
}

/** One step: the user story with its first screenshot kept together in print, then any further screenshots. */
function Step({ i, s }: { i: number; s: Step }) {
  const keep: React.CSSProperties = { breakInside: 'avoid', pageBreakInside: 'avoid' }
  const [first, ...rest] = s.shots
  return (
    <Section n={i + 1} title={s.title}>
      <div style={keep}>
        <Callout kind="blue" title={`${s.who}:`}>{s.story}</Callout>
        <Figure shot={first} />
      </div>
      {rest.map(sh => <div key={sh.file} style={keep}><Figure shot={sh} /></div>)}
    </Section>
  )
}

export function DemoWalkthrough() {
  const t = useTheme()
  return (
    <div style={{ maxWidth: 1040, margin: '0 auto', padding: '0 16px 60px', color: t.text, fontFamily: 'system-ui, sans-serif' }}>
      <header style={{ marginBottom: 6 }}>
        <h1 style={{ margin: 0, fontSize: 30, fontWeight: 800 }}>RouteForecaster — key features</h1>
        <P>A user story and a screen for each key feature. Every screenshot is of <b>simulated</b> demand — the customers, deals and figures are invented.</P>
      </header>

      {STEPS.map((s, i) => <Step key={s.title} i={i} s={s} />)}

    </div>
  )
}
