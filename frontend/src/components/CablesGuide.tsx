/**
 * CablesGuide — "Cables & Forecaster", page 12 of the in-app guide (UserGuide.tsx).
 *
 * The practical companion to page 11 (Demand Logic): which tool to use for which cable job, the Cable Wizard and
 * Cable Review, the cable properties in Reference Data, the Network Editor, the Outage Parser, InfraDev NDA basics
 * and a map of the RouteForecaster pages. Everything is static (the guide's print path renders every page at once,
 * off-screen), takes its colours from the theme and uses the same cards and gradients as the other guide pages.
 * Labels are copied from the screens they describe: cablewizard/*, RefDataModal.tsx, NetworkEditor.tsx,
 * OutageParserModal.tsx and forecast/DemandShell.tsx.
 */
import { useTheme } from '../theme'
import { CODE_FONT } from './forecast/SegmentChain'

type Theme = ReturnType<typeof useTheme>

// ── Data ─────────────────────────────────────────────────────────────────────

const WHICH_TOOL: { job: string; tool: string; where: string }[] = [
  { job: 'Add a whole new cable: its landings, segments and rights', tool: 'Cable Wizard', where: 'Reference Data → Systems → New cable wizard, Network Editor → Create → New cable (wizard), or RouteForecaster → Cable wizard' },
  { job: 'Check an existing cable, fill its gaps and mark it verified', tool: 'Cable Review', where: 'Reference Data → Systems → Review, or search it on the Cable Wizard start screen' },
  { job: 'Change one value: a name, margin, fibre-pair count, one segment’s capacity or rights', tool: 'Reference Data', where: 'Top-level Ref Data → Systems / Segments / Nodes (admin)' },
  { job: 'Move a node, reshape a cable’s path on the map, delete an asset', tool: 'Network Editor', where: 'Network Editor mode (admin) — geographic and minor edits' },
  { job: 'Sketch a competitor or future cable we do not own from a public cable map', tool: 'Cable Import Wizard', where: 'Controls → Cable Import (admin); can hand on to Chop Import for the real route' },
]

const WIZARD_STEPS: { n: string; title: string; color: 'blue' | 'green' | 'orange' | 'pink'; points: string[] }[] = [
  { n: '1', title: 'Cable', color: 'blue', points: [
    'Pick the cable type: Available · contracted, Available · leasable, Prospective or InfraDev NDA. It sets the default rights of every segment.',
    'Id (letters and digits, up to 15), name, lifecycle (Ready for service, End of life with its quarter), fibre pairs, design capacity per pair (Tbps), margin, consortium owners.',
    'An InfraDev NDA cable also needs a code name — how everyone else will see its demand.',
  ] },
  { n: '2', title: 'Landings', color: 'green', points: [
    'Search the network’s nodes by id, name or city and add them in the order the cable runs, or create a new landing.',
    'Each neighbouring pair is joined by a segment as you add it. A new landing is tagged “new”; on an NDA cable new landings are confidential.',
  ] },
  { n: '3', title: 'Segments', color: 'orange', points: [
    'One row per pair of neighbours: wet or terrestrial, rights (the cable’s default, or an override), length, latency, cost weight and reliability.',
    'Numbers are estimated from the distance (×1.2 wet, ×1.3 terrestrial) and tagged “estimated” until you edit a number or press Confirm all estimates.',
    'Join missing landings and + Add a branch cover a segment between non-neighbours; lifecycle, design capacity and waypoints sit under More.',
  ] },
  { n: '4', title: 'Review', color: 'pink', points: [
    'The server checks the whole cable. Errors block publishing; warnings (a missing fibre-pair count, an estimated length, a landing that looks like an existing node) do not.',
    'Each message has a “Fix in …” button that jumps to the step. Tick “Mark nodes and segments verified” to publish them as verified.',
    'Publish cable writes the cable, its new landings and its segments in one step. The server re-checks first and writes nothing if anything fails.',
  ] },
]

const REF_POINTS: string[] = [
  'Systems tab: a Cable type badge on every cable — Available · Contracted, Available · Leasable, Prospective or InfraDev NDA (with +P when an Available cable also has Prospective segments) — plus fibre pairs, Tbps / FP (design capacity per pair), lifecycle, owners and margin.',
  'Editing a cable adds Design cap / fibre pair, Fibre pairs, Consortium owners, the Ready-for-service and End-of-life fields, and an InfraDev NDA cable checkbox with its Code name. Only InfraDev NDA can set the flag.',
  'Segments tab: a Cable type column, and Design cap / fibre pair per segment (blank uses the cable’s). Nodes tab: an NDA badge and checkbox for a confidential landing.',
  'Segment rights now include Leasable (not contracted) and Prospective (no rights) — what used to be called a Target Cable is a Prospective Cable everywhere.',
  'The main map’s filter has a Cable Type filter with the same four values, applied segment by segment.',
  'Admins also see a Review action on each cable in the Systems tab: it opens the Cable Wizard on that cable.',
]

const NDA_ROWS: { who: string; sees: string }[] = [
  { who: 'Without InfraDev NDA', sees: 'No confidential cable, segment or landing in any list or route. In the forecast views the cable keeps its place as “NDA cable N” (legs “NDA cable N · leg k”, landings “NDA landing”) and its demand still counts in every total. An NDA deal shows quantities only.' },
  { who: 'With InfraDev NDA', sees: 'The real name and code name everywhere. Can create and edit confidential cables (Cable Wizard type InfraDev NDA, Reference Data checkbox, the InfraDev NDA Cables page), flag landings confidential and add circuit options on an NDA cable — which makes the deal an NDA deal.' },
  { who: 'In routing', sees: 'An InfraDev NDA cable is never in anyone’s routes. Only the InfraDev NDA tab of the Option Finder, for a viewer who holds InfraDev NDA, asks for it.' },
]

const FORECASTER_GROUPS: { title: string; items: string[] }[] = [
  { title: 'Overview', items: [
    'Dashboard — tiles for RouteWise and SegmentWise, bands, unmet demand and “Locked to a cable we don’t have”; Handoff Traffic (the PoP where a circuit is handed off to the customer — the demand signal) and Transiting plus Handoff traffic (every PoP circuits end at or pass through) — click a PoP to slice the page — then Top cables, Top city pairs and Top customers.',
    'Map — demand drawn on the network: thicker with more SegmentWise demand, coloured by headroom.',
    'Analytics — Demand, Unmet demand, Cables (locked vs fungible) and Price.',
  ] },
  { title: 'Work', items: [
    'Deals — the list with # Sol. (how many solutions) and Top systems (the wet cables most circuits use), edited in place; open a deal for its solutions and circuit options.',
    'Enrichment queue, Pipeline, Linked deals and Signals & intel.',
  ] },
  { title: 'Reference', items: [
    'Target Sites — places we want to serve but have no presence in.',
    'InfraDev NDA Cables — create, edit and delete confidential cables and flag their landings (InfraDev NDA only).',
    'Cable wizard — the same wizard, as a page (Forecasting and InfraDev NDA).',
    'Master export — one workbook or a zip of CSV files.',
  ] },
  { title: 'Admin', items: ['CRM import, Unmapped Node Codes and Settings.'] },
]

// ── Small building blocks ────────────────────────────────────────────────────

const cardStyle = (t: Theme, color?: string): React.CSSProperties => ({
  background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, padding: '16px 18px',
  ...(color ? { border: `1px solid ${color}77` } : {}),
})

function Label({ children }: { children: React.ReactNode }) {
  const t = useTheme()
  return <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: t.blue, marginBottom: 14 }}>{children}</div>
}

function Para({ children }: { children: React.ReactNode }) {
  const t = useTheme()
  return <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 12px' }}>{children}</p>
}

function Bullets({ items }: { items: string[] }) {
  const t = useTheme()
  return (
    <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 5 }}>
      {items.map(i => <li key={i} style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>{i}</li>)}
    </ul>
  )
}

function Block({ title, color, children }: { title: string; color: string; children: React.ReactNode }) {
  const t = useTheme()
  return (
    <div style={cardStyle(t, color)}>
      <div style={{ fontSize: 13, fontWeight: 800, color: t.text, marginBottom: 8 }}>{title}</div>
      {children}
    </div>
  )
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 28 }}>
      <Label>{label}</Label>
      {children}
    </div>
  )
}

// ── Sections ─────────────────────────────────────────────────────────────────

function Hero() {
  return (
    <div style={{ background: 'linear-gradient(135deg, #0f1e3c 0%, #0d2640 60%, #0c3a3a 100%)', borderRadius: 16, padding: '32px 36px', marginBottom: 28, color: '#fff' }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: '#6ee7b7', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 8 }}>CABLES & FORECASTER</div>
      <h1 style={{ margin: '0 0 12px', fontSize: 26, fontWeight: 900, lineHeight: 1.2 }}>Adding, checking and forecasting cables</h1>
      <p style={{ margin: 0, fontSize: 13, color: 'rgba(180,230,220,0.85)', lineHeight: 1.7, maxWidth: 600 }}>
        Which tool to use for which cable job, how the Cable Wizard builds and reviews a cable, what Reference Data now holds,
        how InfraDev NDA keeps a confidential cable confidential, and where everything is in RouteForecaster.
        How demand is counted over these cables is on the Demand Logic page.
      </p>
    </div>
  )
}

function WhichTool() {
  const t = useTheme()
  return (
    <Section label="Which tool for which job">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {WHICH_TOOL.map(w => (
          <div key={w.tool} style={{ ...cardStyle(t), display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10, padding: '12px 14px' }}>
            <div style={{ fontSize: 11, color: t.text, lineHeight: 1.5 }}>{w.job}</div>
            <div style={{ fontSize: 12, fontWeight: 800, color: t.blue }}>{w.tool}</div>
            <div style={{ fontSize: 10.5, color: t.textMuted, lineHeight: 1.5 }}>{w.where}</div>
          </div>
        ))}
      </div>
    </Section>
  )
}

function StepCard({ step }: { step: (typeof WIZARD_STEPS)[number] }) {
  const t = useTheme()
  const c = { blue: t.blue, green: t.green, orange: t.orange, pink: t.pink }[step.color]
  return (
    <div style={cardStyle(t, c)}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, background: c + '22', border: `2px solid ${c}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800, color: c }}>{step.n}</div>
        <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>{step.title}</div>
      </div>
      <Bullets items={step.points} />
    </div>
  )
}

function Wizard() {
  const t = useTheme()
  return (
    <Section label="Cable Wizard — four steps">
      <Para>
        Use the wizard when a cable is new, or when an existing one needs a proper look. Start from <b style={{ color: t.text }}>+ New cable</b>, or continue one of your drafts.
        Everything you enter is saved to the server as a <b style={{ color: t.text }}>draft</b> as you go, so you can leave and come back (Save draft, Discard draft, ← Drafts).
        A draft is outside the network: it is never routed over or counted until you publish it, and an InfraDev NDA draft is invisible to everyone without InfraDev NDA.
      </Para>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
        {WIZARD_STEPS.map(s => <StepCard key={s.n} step={s} />)}
      </div>
    </Section>
  )
}

function Review() {
  const t = useTheme()
  return (
    <Section label="Cable Review">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
        <Block title="Review an existing cable" color={t.green}>
          <Bullets items={[
            'Press Review on a cable in Reference Data → Systems, or search for it under “Review an existing cable” on the wizard’s start screen.',
            'The same four steps, filled in from the network. The id cannot change.',
            'On the last step the warnings become a Review checklist of gaps — tick each one off as you fix it, with “Fix in …” to jump to it.',
            'Save changes to the network writes your corrections, and verifies the nodes and segments if you ticked the box.',
          ]} />
        </Block>
        <Block title="Estimated numbers and checks" color={t.orange}>
          <Bullets items={[
            'An “estimated” tag means a length, latency or cost came from the distance, not from a survey or a contract. Confirm it, or type the real figure.',
            'Errors must be fixed before you can publish; the Review step says how many are left.',
            'Publishing is a reference-data write, so it needs the same edit access as Reference Data. Building an InfraDev NDA cable also needs InfraDev NDA.',
          ]} />
        </Block>
      </div>
    </Section>
  )
}

function RefDataAndEditor() {
  const t = useTheme()
  return (
    <Section label="Reference Data and the Network Editor">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12 }}>
        <Block title="Reference Data — cable properties" color={t.blue}><Bullets items={REF_POINTS} /></Block>
        <Block title="Network Editor — geographic and minor edits" color={t.green}>
          <Bullets items={[
            'Drag a node, reshape a cable’s path, delete an asset: changes are staged on the map and written only when you press Save All.',
            'To create a whole cable, use the New cable (wizard) button in the Create tool. It opens the Cable Wizard over the map, and the lists refresh after you publish.',
            'Anything the editor writes is marked Draft until someone verifies it.',
          ]} />
        </Block>
      </div>
    </Section>
  )
}

function OutageParserCard() {
  const t = useTheme()
  return (
    <Section label="Outage Parser — no AI">
      <div style={cardStyle(t, t.orange)}>
        <Para>
          Open it with ⚡ Outage Parser on the Outages tab of Reference Data (admin). Pick Outages or Planned Events, paste a table or drop a CSV / XLSX, and press <b style={{ color: t.text }}>Read table</b>.
          Every step is a fixed rule — there is no AI service: the header row is found, each column is mapped to a field by its header and then by what it holds, dates and references are read,
          and each cable or segment description is matched to a real segment, or to none.
        </Para>
        <Bullets items={[
          'The mapping is shown with a dropdown on every column, the header row and the date order; change any of them and the table is read again.',
          'Each row gets a traffic light: green clear, amber best guess, red no match (excluded until fixed). Service Impact is set only from explicit wording; where the table is silent you decide.',
          'Nothing is saved until Accept All & Replace, which replaces only the type you read. Screenshots cannot be read: copy the cells instead.',
        ]} />
      </div>
    </Section>
  )
}

function NdaBasics() {
  const t = useTheme()
  return (
    <Section label="InfraDev NDA basics">
      <Para>
        A confidential cable project is an <b style={{ color: t.text }}>InfraDev NDA cable</b>: always “no rights held”, known by a code name, and hidden from everyone who has not been told of it.
        It stays in the one cable record — only visibility and routing differ — and becomes an ordinary Available cable when we sign for it.
      </Para>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {NDA_ROWS.map(r => (
          <div key={r.who} style={{ ...cardStyle(t, t.pink), display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, padding: '12px 14px' }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>{r.who}</div>
            <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, gridColumn: 'span 2' }}>{r.sees}</div>
          </div>
        ))}
      </div>
      <div style={{ ...cardStyle(t, t.blue), marginTop: 10 }}>
        <div style={{ fontSize: 13, fontWeight: 800, color: t.text, marginBottom: 8 }}>The InfraDev NDA Cables page</div>
        <Para>
          In RouteForecaster, under Reference (shown only to people with InfraDev NDA). Each cable has an id, a code name and a real name (both required), Ready for service (In service, or Planned with an RFS quarter),
          a lifecycle (Active, or End of life with its quarter), fibre pairs, design capacity per pair and consortium owners. Expand a cable to see its segments (attached in Reference Data or the Cable Wizard)
          and its landings; tick a landing to flag it confidential — the page warns when it also serves other cables.
        </Para>
      </div>
    </Section>
  )
}

function ForecasterMap() {
  const t = useTheme()
  return (
    <Section label="RouteForecaster — where things are">
      <Para>
        RouteForecaster is a separate application in the RouteSuite, next to RouteBuilder. It turns CRM opportunities and early signals into a forecast of demand on this network,
        and shares sign-in and reference data with RouteBuilder. Its <b style={{ color: t.text }}>How it works</b> button opens the Demand Logic page of this guide.
        Circuits are viewed by handing off to RouteBuilder, with a way back to the same deal.
      </Para>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
        {FORECASTER_GROUPS.map(g => (
          <Block key={g.title} title={g.title} color={t.blue}><Bullets items={g.items} /></Block>
        ))}
        <Block title="Finding circuits and describing solutions" color={t.green}>
          <Bullets items={[
            'In a deal, “Describe a solution in plain words” reads your sentence live, by rule — places, size, protection, Lease or IRU, quarter, and via / avoid.',
            '+ Add circuit option opens the Option Finder: subsea landing station to landing station first, then the primary PoP and backhaul, then Search deeper. Available, Prospective and InfraDev NDA tabs are searched in the background.',
            'Both are explained with pictures on the Demand Logic page, sections 13 and 14.',
          ]} />
        </Block>
      </div>
    </Section>
  )
}

function Footer() {
  const t = useTheme()
  return (
    <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}`, fontSize: 11, color: t.textFaint }}>
      International Telco · <span style={{ fontFamily: CODE_FONT }}>RouteSuite</span> · Cables & Forecaster
    </div>
  )
}

export function CablesGuide() {
  const t = useTheme()
  return (
    <div style={{ maxWidth: 860, margin: '0 auto', padding: '0 16px 60px', fontFamily: 'system-ui, sans-serif', color: t.text }}>
      <Hero />
      <WhichTool />
      <Wizard />
      <Review />
      <RefDataAndEditor />
      <OutageParserCard />
      <NdaBasics />
      <ForecasterMap />
      <Footer />
    </div>
  )
}
