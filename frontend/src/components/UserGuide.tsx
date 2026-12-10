/**
 * ============================================================================
 *  UserGuide.tsx — the in-app platform guide / help & onboarding screens.
 * ============================================================================
 *
 * A full-screen, multi-page guide shown to end users. Mounted from App.tsx (and
 * MobileLayout) as a portal overlay when the user clicks the RouteBuilder logo /
 * the "?" help tab; App wraps it in a fixed backdrop with a close button.
 *
 * It paginates (state `page`, 1..12 — see the `Page` type) through: a
 * step-by-step how-to (the STEPS array — open RouteFinder, pick endpoints, set
 * diversity, add constraints, search, review/sort, pin & export), a product
 * roadmap (ROADMAP), a feature-request form that reads/writes via
 * api.getFeatureRequests / submitFeatureRequest, a Product History metro
 * map of everything shipped so far (ProductHistory.tsx), and a condensed index
 * (page 10) into the standalone Post-August Feature Rebuild Guide PDF handed
 * to Enterprise IT, the RouteForecaster "How demand works" diagrams (page 11,
 * DemandLogicGuide.tsx) and a practical "Cables & Forecaster" page (page 12,
 * CablesGuide.tsx: Cable Wizard / Review, Reference Data, InfraDev NDA, the
 * RouteForecaster pages).
 *
 * Notable behaviour: it can also "print all" — when `printAll` is set it injects
 * a print stylesheet and renders every page into a hidden print portal so the
 * whole guide prints as one document; "Export as PDF" is that print path, not a
 * separate generator. Anything added to a page therefore has to render with no
 * interaction (no hover-only or click-to-expand content), because the print
 * portal renders every page at once, off-screen, with nothing hovered.
 * ============================================================================
 */
import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useTheme, ThemeContext, lightTheme } from '../theme'
import { api } from '../api/client'
import { ProductHistory } from './ProductHistory'
import { DemandLogicGuide } from './DemandLogicGuide'
import { CablesGuide } from './CablesGuide'
import { DemoWalkthrough } from './DemoWalkthrough'

import type { CableNode, CableSegment, CableSystem, FeatureRequest } from '../types'


// Static copy for the "Flip, Pin & Export"-style step-by-step how-to shown on
// the Product Overview page (page 1). Purely presentational data — each row
// is rendered by mapping over this array (see `STEPS.map(...)` below), so
// adding/reordering a step is a one-line edit here with no JSX changes needed.
const STEPS = [
  { title: 'Open RouteFinder', desc: 'Select the RouteBuilder top-level tab, then the RouteFinder sub-tab. TSABuddy appears at the top — use it for natural language, or configure the search manually below.' },
  { title: 'Select Origin & Destination', desc: 'Type a city or node name in the search boxes. The live combobox filters as you type — select the specific landing station or PoP you need. Use the ⇅ swap button between the two fields to flip origin and destination instantly.' },
  { title: 'Set Diversity', desc: 'Choose a diversity type if required. Wet isolates submarine segments only. Full means no shared segments end-to-end. Full-Node adds node isolation on top. Terrestrial variants isolate backhaul at the origin end, destination end, or both. Leave as None for a single best-path search.' },
  { title: 'Add Constraints (optional)', desc: 'Expand Advanced Constraints to force via or avoid on specific nodes, segments, cable systems or entire countries. Country constraints are a hard geopolitical filter — no landing node in an avoided country will appear on any result.' },
  { title: 'Search', desc: 'Press Find Routes. The animated button indicates the search is running. Results appear in seconds.' },
  { title: 'Review & Sort', desc: 'Route cards show the path, margin badge, on-net classification and capacity. Sort by Hops, Distance, RTD, Availability, Margin, Capacity or On-Net. Click any sort button to activate it; clicking the active button again flips the sort direction. Toggle "UP" to push outage-affected routes down. Use the − / + stepper to show 1–10 routes (default 5).' },
  { title: 'Flip, Pin & Export', desc: 'In a diversity pair, click ⇅ to swap Worker and Protect roles — the route data (path, stats, map colour) trades places completely. Pin up to 5 routes using 📍, then export a straight-line diagram. Click ⬡ SLD → choose a version label (Proposal / Draft / Final) → Export PDF for a branded diagram, or Export DrawIO for an editable DrawIO / Visio XML file.' },
]

// Static roadmap tiles rendered near the bottom of the Product Overview page.
// This is a curated, hand-written subset (not the full backlog) — for the
// complete, categorised backlog + live user-submitted requests, see the
// `COMPLETED_FEATURES` / `IN_DEV_FEATURES` / `BACKLOG_FEATURES` arrays and the
// Feature Backlog page (page 6) further down this file.
const ROADMAP = [
  { icon: '📶', title: 'Real-Time Network Data',       desc: 'Network capacity from Inventory systems, outage feeds from TSM, and live latency data from NMS — removing the lag between network events and commercial decisions.', tag: 'In Planning', color: '#22c55e' },
  { icon: '💵', title: 'Quoting & Pricing Integration', desc: 'Bridge margin scores to actual pricing outputs, enabling indicative quotes directly from a route design.', tag: 'In Planning', color: '#f97316' },
  { icon: '🧠', title: 'Proactive Recommendations',     desc: 'TSABuddy and RouteForecaster evolve towards a commercial advisor — surfacing market intelligence and suggesting better routes and cables from the rules and data already held. Rule-based by design: no AI service.', tag: 'Future', color: '#3b82f6' },
  { icon: '🌐', title: 'Customer-Facing Portal',        desc: 'A self-serve experience for enterprise customers to explore the network, model routes and initiate enquiries independently.', tag: 'Future', color: '#3b82f6' },
]

/** The guide's pages, in tab order. Kept as a named type so adding a page is
 *  one edit here plus one row in `pageTabs` — not a hunt through unions. */
type Page = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13

/**
 * Props for {@link UserGuide}.
 *
 * These are the live network entities (from the app's top-level fetch/state)
 * that the guide reads purely to compute display counts — e.g. "an
 * {nodeCount}-node subsea network" — so the copy always reflects the real,
 * current network size instead of a hard-coded number that would drift out
 * of date. The guide never mutates or persists these; it is read-only.
 */
interface Props {
  /** All cable landing stations / PoPs / branching units currently loaded. */
  nodes: CableNode[]
  /** All wet + terrestrial segments currently loaded. */
  segments: CableSegment[]
  /** All cable systems currently loaded (includes the synthetic 'TERRESTRIAL' system — see `systemCount` below, which filters it out for display). */
  systems: CableSystem[]
  /** Open on this page (the Demand Logic page is 11, Cables & Forecaster 12, the Demo walkthrough 13); defaults to the overview. */
  initialPage?: number
  /** Internal: render only this page (or the whole guide) as a document to print, with no navigation — see `UserGuide` below. */
  printOnly?: 'all' | Page
  /** Internal: ask the wrapper to print this page (or the whole guide) as a PDF. */
  onPrint?: (job: 'all' | Page) => void
}

/**
 * UserGuide — full-screen, paginated in-app help / product guide & onboarding
 * screen (the only export of this file).
 *
 * Rendered as a fixed-position overlay by the parent (App.tsx / MobileLayout)
 * when the user opens help; this component itself renders only the guide's
 * content — the backdrop and close button live in the parent. It is a pure
 * "view" over its `nodes` / `segments` / `systems` props (used only to
 * interpolate live counts into the copy) plus its own local UI state — it
 * does not fetch network data itself.
 *
 * State machine, in brief:
 *  - `page` (1–12) selects which of the twelve guide pages is shown; each page's
 *    JSX is built as a local `const` (e.g. `overview`, `arch`, `algo`, …)
 *    further down, and a chain of `if (page === N) return <pageConst>`
 *    statements does the actual switching (see below in this function body).
 *  - `printAll` switches the component into a special "print everything"
 *    mode (see the second `useEffect` below and the print-portal branch at
 *    the end of the function) used by the "Export as PDF" button, which
 *    prints the whole guide as one document rather than just the current page.
 *  - `featureRequests` / `reqForm` / `reqSubmitting` / `reqDone` back the
 *    feature-request form on the Feature Backlog page (page 6) — see
 *    `submitFeatureRequest` further down.
 *
 * @param props.nodes    Live node list, used only to compute display counts (e.g. "an N-node network").
 * @param props.segments Live segment list, used only to compute display counts.
 * @param props.systems  Live cable system list, used only to compute display counts.
 * @returns The JSX for whichever guide page is currently selected (or, in
 *   print-all mode, a portal containing every page stacked for printing).
 */
function UserGuideBody({ nodes, segments, systems, initialPage, printOnly, onPrint }: Props) {
  const t = useTheme()
  const [page, setPage] = useState<Page>(() => (initialPage && initialPage >= 1 && initialPage <= 13 ? (initialPage as Page) : 1))
  // True in the print copy of the guide (see `UserGuide` below): every page's content is built and the navigation is left out.
  const printAll = printOnly !== undefined
  // Feature-request board state (Feature Backlog page, page 6): the list of
  // requests fetched from the backend, the controlled form for submitting a
  // new one, and its submit/success UI flags.
  const [featureRequests, setFeatureRequests] = useState<FeatureRequest[]>([])
  const [reqForm, setReqForm] = useState({ title: '', description: '', category: '' })
  const [reqSubmitting, setReqSubmitting] = useState(false)
  const [reqDone, setReqDone] = useState(false)

  // Lazily load feature requests only when the Feature Backlog page (6) is
  // actually opened, rather than on every mount — avoids an unnecessary
  // network call for users who never visit that page. Re-runs on every
  // navigation to page 6 (not just the first), so the list stays fresh if
  // the user leaves and comes back after submitting a request elsewhere.
  // Errors are swallowed (`.catch(() => {})`) so a failed fetch just leaves
  // the list empty rather than crashing the guide.
  useEffect(() => {
    if (page === 6) {
      api.getFeatureRequests().then(setFeatureRequests).catch(() => {})
    }
  }, [page])

  /** The hero "Export as PDF" buttons: the whole guide. (Each page's own "Download as PDF" is in the tab bar.) */
  const handlePrint = () => onPrint?.('all')

  // Live counts interpolated into the guide's copy throughout (e.g. "an
  // {nodeCount}-node subsea network") so the marketing/product-facing text
  // never goes stale as the network grows. 'TERRESTRIAL' is a synthetic
  // system id used internally to group backhaul segments and is excluded
  // from the customer-facing system count.
  const nodeCount    = nodes.length
  const segmentCount = segments.length
  const systemCount  = systems.filter(s => s.id !== 'TERRESTRIAL').length

  // Full feature catalogue rendered on the Product Overview page (page 1).
  // Declared inside the component body (rather than as a module-level
  // constant like STEPS/ROADMAP) because several entries interpolate the
  // live nodeCount/segmentCount/systemCount values computed just above.
  const FEATURES = [
    { icon: '🗺', title: 'PoP Route Builder',
      desc: `Find optimal paths between any two nodes on our ${nodeCount}-node subsea network. Configure wet, full or terrestrial diversity, enforce via/avoid constraints on specific nodes, segments or cable systems, and see all viable paths ranked instantly. The live map uses colour and size to distinguish node types — large orange dots for CLS (Landing Stations), grading down through Primary, Secondary, Extension PoPs to small amber Branching Units. Place names read in English worldwide, including across Japan, Korea, China and Taiwan, so the map is presentable to a customer as it stands.` },
    { icon: '🔦', title: 'Route Glow & Segment Spotlight',
      desc: 'Select a route and every segment of it lights up on the map with a soft halo that pulses once a second — visible across a shared screen or a projector, where a slightly thicker line is not. Hover any row in a route\'s Segment Breakdown and that single segment is spotlit in vivid orange-red, so "which one is the Guam–Sydney leg?" is answered by moving the cursor rather than by tracing the line. The spotlight is purely visual and never steals a click from the segment underneath.' },
    { icon: '🤖', title: 'TSABuddy — Route Assistant',
      desc: 'Type your request in plain English: "Singapore to Tokyo with full diversity, avoiding China, sort by latency." TSABuddy understands it as you type — origin, destination, via / avoid for PoPs, cities, cable systems, segments and countries, diversity type, hop limits, optimise and sort — and fills the search form live; press Enter to search. It is rule-based (the same reading engine as the CRM import): no AI service is used.' },
    { icon: '🏙', title: 'City Pairs',
      desc: 'Explore city-to-city connectivity across our subsea network. Type to search cities by name or country — the live combobox filters as you type. See all viable system itineraries and key metrics without needing to know individual node IDs.' },
    { icon: '🌍', title: 'Country Viewer',
      desc: `Select any country from the searchable list to instantly highlight every subsea cable system landing there and all backhaul routes connecting those stations. Each system is rendered in a distinct vivid colour; backhaul appears in teal. The map auto-centres on the country. Use the Subsea Only and Backhaul Only toggles to reduce clutter.` },
    { icon: '📊', title: 'Country Node Diagram',
      desc: 'Opened from Country Viewer via the "View Node Diagram" button. Renders a schematic of every node in the selected country and the cable systems connecting them — laid out on a clean grid with colour-coded connections and subsea stubs. Click any cable line to highlight that system on the main map. Useful for topology briefings and country deep-dives.' },
    { icon: '💰', title: 'Margin Scoring',
      desc: 'Every route is automatically scored for commercial margin (1–10) based on cable system ownership, weighted by segment distance. Sort routes by margin to surface the most commercially attractive options first.' },
    { icon: '📡', title: 'Capacity Dashboard',
      desc: `A full-network capacity view across all ${segmentCount} segments, showing total and available capacity in terabits with utilisation colour-coding. Instantly identify where capacity is constrained.` },
    { icon: '🔀', title: 'On-Net / Off-Net Classification',
      desc: 'Routes are automatically classified as On-Net, Off-Net or Mixed based on network ownership. The on-net percentage is shown for blended routes, shaping the commercial narrative.' },
    { icon: '🌍', title: 'Country Constraints',
      desc: 'Avoid or require specific countries in Advanced Constraints. "Must Avoid" removes every node in the selected countries from the graph — no landing station there will appear on any result. "Must Include" requires at least one transit node per selected country. Fully understood by TSABuddy via natural language.' },
    { icon: '🔵🟢', title: 'Diversity Pairs & Worker / Protect Flip',
      desc: 'Diversity searches return matched Worker (blue) / Protect (green) pairs. Click ⇅ on any pair to swap roles — the full route data trades places so Worker 1 carries the protect path and vice versa. Use this to define which circuit actually takes live traffic vs failover.' },
    { icon: '🔵', title: 'Manual Route Builder',
      desc: 'Build a route hop-by-hop on the live map. Tap any node as the origin, then pick each next hop from a scored candidate list showing latency, length and ownership. Undo any hop, then finish to pin the complete route — useful for modelling non-standard paths or checking specific cable combinations the auto-solver might not return.' },
    { icon: '🌊', title: 'Cable System Viewer',
      desc: `Toggle any of the ${systemCount} cable systems on the live map to explore coverage, topology and branching unit structure — ideal for network briefings and customer conversations.` },
    { icon: '🔍', title: 'Node Lookup & Nearest-Node Search',
      desc: `Network Explorer → Nodes takes either kind of question. Type a node code you already know — SYD1, TUAS, PALI — and the map flies straight to it and opens it; half-remembered codes are offered as a tappable shortlist as you type. Type a customer address or a lat/lng pair instead and it finds the nearest landing stations and PoPs, showing owner, trading name, node type and straight-line distance. Either way, one click sets the node as Origin or Destination and you are in a route search.` },
    { icon: '⚠️', title: 'Network Hazards',
      desc: 'An optional overlay — off by default — showing live disasters that could take infrastructure down, merged from bushfire.io and USGS. Every event is matched against your own network server-side: the popup lists the nodes and segments within range, and Node and Segment Full View grow a "Hazards Nearby" card. Coverage is honest about its limits: bushfire.io serves Australia, North America and Europe only, USGS is worldwide but earthquakes only, and the map panel states this rather than letting a quiet map imply calm. Turn it on under Controls → Network Hazards.' },
    { icon: '🐋', title: 'Living World',
      desc: 'The ocean is not empty. With Living World on — it is, by default — 16-bit container ships, whales, dolphins, sailing yachts and cable-lay vessels drift across open water, with rarer sightings for the patient: a pirate ship, a submarine, a sea serpent, a kraken, and one thing that is not a boat at all. They draw beneath every cable and node, ignore clicks entirely, never appear on land and never sit on top of a site, so they cost you nothing if you ignore them. Turn it off under Controls → Living World.' },
    { icon: '⛶', title: 'Segment Full View',
      desc: 'The ⛶ on any Segment Breakdown row — or on any segment in a node\'s capacity list — opens a page for that one cable section: a stylised drawing of the segment with every waypoint in its true proportional place, both endpoints in full, the routing metrics, capacity, the RFS/EOL lifecycle resolved against the parent cable system, parallel segments, outages and solution notes. It also cross-checks the stored length against the path the waypoints actually describe and flags a disagreement over 10%. Endpoints open the node Full View and vice versa, so you can walk the network either way. Admins can edit the segment, waypoints included, in place.' },
    { icon: '⛶', title: 'Node Full View',
      desc: 'Click a node, then "Full View", for everything known about the site on one page: identity and owner, a site map, the product coverage matrix, every cable system present, live capacity on each segment leaving it, and any solution notes recorded against it — plus a fan-out diagram drawing every segment at its true compass bearing. Click a spoke to walk to the node at the other end and keep going, hop by hop, without returning to the map. Admins can correct the node in place. On a phone, tapping a node opens Full View directly as a full-screen sheet.' },
    { icon: '🔎', title: 'Asset Search — One Box for the Whole Network',
      desc: 'A single box at the top of the app that searches nodes, cities, cable systems, segments and countries at the same time, and takes you to whatever you pick. Type a code you know — SYD1, PALI — and it is the first result; type "cross" and Southern Cross NEXT appears; type "Singapore" and the city, the country and every Singapore node compete in one ranked list rather than sitting under headings you have to scan past. Ctrl+K (⌘K on a Mac) puts the cursor in it from anywhere. Choosing a result flies the map there and does the obvious thing for that kind of asset — a node opens, a city is fitted, a cable is spotlit, a system joins the highlight set, a country opens Country Viewer — and it never disturbs the route you were building.' },
    { icon: '📆', title: 'Current vs Planned — The Network on a Future Date',
      desc: 'Customers buy against a service date, not against today\'s network. The selector at the very top of the app switches the whole platform between Current — the network carrying traffic today — and Planned at a quarter you choose. Planned is cumulative: everything in service by the end of that quarter, today\'s live cables included, which is the honest answer to "what can I sell for delivery in Q2 2027?". It governs the map, route search, City Pairs and Country Viewer together, so no screen can disagree with another. A future view also drops cables that will have been decommissioned by then, so a date years out is not quietly padded with capacity that is being retired. An amber banner stays across the top for as long as a future date is active, and the app always reloads on Current.' },
    { icon: '📌', title: 'Pinned Routes & SLD Export',
      desc: 'Pin up to 5 routes for comparison, then export a straight-line diagram. Choose a version label (Proposal / Draft / Final) and export as PDF (branded, customer-ready cover page plus per-route diagrams with proportional segment layout) or DrawIO / Visio XML for collaborative editing.' },
    { icon: '✎', title: 'Visual Network Editor (admin)',
      desc: 'Fix the network on the map instead of in a form. A top-level mode, visible only to admins, with four tools: drag a node to its correct position, reshape a cable\'s path point by point, create new nodes and segments by clicking the map, and delete an asset with its dependent segments cascading cleanly. Every change is staged in your browser — nothing reaches the database until you press Save All, and everything is undoable until then. The editor is for geographic and minor edits; to create a whole new cable, use its New cable (wizard) button in the Create tool, which opens the Cable Wizard.' },
    { icon: '🗄', title: 'Ref Data Management',
      desc: 'Full CRUD for nodes, segments, systems, capacity, outages, planned events, interconnect rules and solution notes. Nodes carry city, address and description fields. Verification status (Draft / Under Verification / Verified) is tracked per node and segment — click the status badge in any row to change it without opening the full edit form. The Outages tab is split into two clearly separated sections, Active Outages and Planned Events. A Config tab lets admins switch the live map between the free tiles (Esri, no key required, English place labels) and Google Maps, with a live status light confirming the chosen provider is actually reachable. Cables carry the forecasting properties too: a Cable type badge (Available · Contracted or Leasable, Prospective, InfraDev NDA), design capacity per fibre pair, fibre pairs, consortium owners and, for people with InfraDev NDA, a confidential flag with a code name — and a Review action on each cable that opens the Cable Wizard. Bulk CSV import/export includes all fields.' },
    { icon: '🧰', title: 'Cable Wizard & Cable Review',
      desc: 'Build a whole new cable in four steps — Cable (type, identity, lifecycle, fibre pairs, design capacity), Nodes (landings and branch nodes: search the network or create new ones, in cable order), Segments (one per pair of neighbours; lengths estimated from the distance until you edit or confirm them) and Review (the server\'s checks: errors block publishing, warnings do not; each has a Fix in … button). Everything is saved as a draft as you go and nothing touches the network until Publish cable writes it in one all-or-nothing step. Cable Review opens the same steps on a cable the network already holds, with the warnings as a checklist of gaps and a final "mark verified". Open it from Reference Data → Systems (New cable wizard, or Review on a cable), from the Network Editor (New cable (wizard)) or from RouteForecaster → Cable wizard. Use Reference Data for a single value, the Network Editor for geography, the Cable Import Wizard (Controls → Cable Import) for a competitor cable sketched from a public map. See the Cables & Forecaster page.' },
    { icon: '🔐', title: 'Cable Types & InfraDev NDA',
      desc: 'Every cable is one of four types, derived from the rights on its segments: Available · contracted (we hold rights), Available · leasable (we could readily lease it), Prospective (publicly known, no rights of ours — formerly "Target Cable") and InfraDev NDA (a confidential project known by a code name). The main map\'s Cable Type filter uses the same four. An InfraDev NDA cable is never routed, and anyone without InfraDev NDA sees it only as "NDA cable N" — its demand still counts in every total. People with InfraDev NDA manage these cables on the InfraDev NDA Cables page of RouteForecaster, in Reference Data or in the Cable Wizard.' },
    { icon: '📈', title: 'RouteForecaster — Demand Forecasting',
      desc: 'A separate application in the RouteSuite (its own page, shared sign-in and reference data) that turns CRM opportunities and early signals into a forecast of demand on this network. Dashboard (RouteWise and SegmentWise tiles, bands, unmet demand, Top cables, city pairs, PoPs and customers), Map, Analytics (Demand with a Monte Carlo Projection, Pyramid, Segment use, Unmet demand, Cables, Map, Price, Market — filter first, then choose a view), a Deals list with # Sol. and Top systems columns, Enrichment queue, Pipeline, Signals & intel, Target Sites, InfraDev NDA Cables, the Cable wizard and a Master export. Its How it works button opens the Demand Logic page, which opens with a plain explanation of what RouteForecaster does; the Cables & Forecaster page maps the rest. In a deal, Describe a solution in plain words builds it live by rule, and the Option Finder finds circuit options in stages: subsea landing station to landing station first, then the primary PoP and backhaul, then Search deeper.' },
    { icon: '🛰', title: 'KML Library — Surveyed Cable Routes',
      desc: 'Upload a carrier\'s own KMZ/KML survey for a segment and it replaces the waypoint-drawn straight-line guess with the real route — versioned, so nothing is ever overwritten (roll back to any earlier upload with one click). Turn on KML Mode (Controls menu) and the map draws the surveyed path wherever one exists, weighted slightly heavier so a real survey and an approximation never look the same; selecting that segment from Asset Search spotlights and zooms to the real path too, not the straight line underneath it. The Library page (Controls → KML Library) tracks how much of the network is surveyed versus still approximate, with per-segment version history, bulk delete and multi-select for clearing out a batch at once. For a branching or messy cable where a file\'s own internal boundaries don\'t line up with where the network actually splits, Controls → KML Import opens Chop Import: every point is flattened into one continuous line by geometric proximity alone, plotted immediately, then chopped by clicking along it and assigning each piece to a segment (colour-coded the moment it exists, click a swatch to reassign its colour). One physical run can legitimately cover two segments at an unmodelled branch, and one segment can legitimately be built from two separate pieces with a real gap between them — the backend joins them nose-to-tail into a single geometry either way. Commit runs one segment at a time with a live pass/fail list.' },
    { icon: '⇄', title: 'Node Handoff Rules',
      desc: 'Four rule types per node — Disallowed Pair, Allowed Pair, No Handoff, and Restricted Handoff Segments. "No Handoff" prevents a node from being used as a circuit endpoint (e.g. where anticompetitive restrictions apply at a CLS). "Restricted Handoff Segments" limits which physical segments may terminate at a node — only those explicitly listed are permitted. All rules are hard constraints that remove non-compliant paths before any result is returned.' },
    { icon: '📋', title: 'Solution Notes — Knowledge Repository',
      desc: 'Capture local expertise, site-specific guidance and operational context against any node or segment in the network. Notes are permanent reference data — raised once, visible on every route that includes that asset. Each note carries a category (Site Access, Handoff Notes, Customs/Regulatory, SLA/Protection, IRU/Lease Terms and more), a severity (Info / Warning / Critical), a title and free-text body. Click the 📋 button on any route card to open the Solution Notes overlay — a metro map view on the left with severity indicators, and all notes in route order on the right. Click "+ Add Note" on any node or segment to jump directly to the Ref Data form pre-filled for that asset.' },
    { icon: '🚨', title: 'Live Outage Awareness',
      desc: 'Active segment outages appear on route cards, the segment breakdown and the diverse-route diagram with repair date estimates. Push outage-affected routes to the bottom with one click — keeping viable options front and centre during a network incident.' },
    { icon: '🗓️', title: 'Planned Events',
      desc: 'Future scheduled network works — a maintenance window, a firmware upgrade, planned civil works — captured the same way as outages but kept clearly distinct. A Planned Event never affects route search: it does not block a segment and is never pushed down by the outage-push sort, since the work has not happened yet. It shows everywhere an outage does — route card, segment breakdown, diverse-route diagram — but with a deliberately quieter amber treatment (no red pill, smaller icon) instead of the red "UNDER REPAIR" indicator, so you can see an upcoming risk to a customer\'s in-service date without it reading as a current problem. Also shown on the live map: toggle "Show Planned Events" (🗓️, its own control, separate from "Show All Outages") to see every upcoming work window on the network.' },
    { icon: '⚡', title: 'Outage Parser',
      desc: 'Paste a table (straight from a spreadsheet, an email or a report) or upload a CSV / XLSX of your current outage or planned-works tracker, and every row is read and matched to the correct segment — with no AI. Tables never agree on column names or order, so the parser finds the header row (even under a title or blank lines), maps each column to a field — fault ID, cable, segment, dates, description, service impact — first by its header ("Ref", "Ticket No", "ETR", "Expected restoration"…) and then, for a column with no recognisable header, by what is in it (dates, reference numbers, yes/no impact words, long text, cable and place names). The mapping is shown above the results with a dropdown on every column, plus the header row and the date order (12/10/2025 as 12 October or 10 December); change any of them and the table is read again. Dates are read in the usual forms (12th Oct 2025, 12-Oct-25, 2025-10-12, 12/10/2025, a range such as 12 Oct – 15 Oct, an Excel date); "TBC" is kept as TBC; a missing or "TBD" reference gets its own temporary ID. Each cable and segment description is matched on the cable named, the segment code ("Segment 3C", "2A1") and the endpoints (a node, city or country), and never invented: a segment is always a real one, or none. A segmented toggle picks Outages or Planned Events before reading, since the two use different date fields (repair window vs planned window). Every row gets a traffic-light status — green for a clear match, amber for a best guess with alternates offered, red for no match — and red rows are excluded until you pick a segment or delete them. Service Impact is set only from explicit wording ("service impacting", "no customer impact", a Yes/No column); where the table is silent you set it per row or for all unset rows at once. Full inline editing before you commit. "Accept All & Replace" is scoped to whichever type you read — replacing your Outages never touches your Planned Events, and vice versa. Screenshots cannot be read without AI: copy the cells instead. Open via the ⚡ Outage Parser button at the top of the Ref Data Outages tab (admin only).' },
    { icon: '📱', title: 'Mobile-First Design',
      desc: 'Full feature parity on phones and tablets — including Country Viewer, Manual Route Builder, City Pairs, Node Search and Outages. Demo routes, answer customer questions and build proposals from anywhere.' },
    { icon: '🎨', title: 'Theme Cycling',
      desc: 'Click the theme button in the top-right control bar to cycle through available colour themes. The theme applies globally — including map tiles, route cards, diagrams and all panels.' },
    { icon: '🔒', title: 'Admin Roles & Access Control',
      desc: 'Two selectable auth models, switched by one environment variable and never mixed. The default, admin_key model: when ADMIN_KEY is set on the backend, viewers can search, explore and export freely, and admins (who know the shared key) can also create, edit and delete ref data — the AdminBar at the bottom of the left panel shows current access mode, click it to enter the key and unlock edit access. Access fails CLOSED by design: if ADMIN_KEY is not configured, every write is refused rather than left open to anyone. An explicit ALLOW_OPEN_WRITES=true escape hatch exists for local development only and must never be set on a deployed environment. The okta model replaces this with real per-user Okta sign-in: the whole app, not just writes, requires a valid Okta session, and write access is decided by Okta group membership rather than a shared secret. See docs/okta-setup.md for the IT-facing setup checklist — the switch is a handful of non-secret values, no code changes.' },
    { icon: '🧪', title: 'Algorithm Evaluation',
      desc: `A built-in UAT test suite that exercises the routing algorithm against ${48} defined scenarios — endpoint connectivity, wet and full diversity, node/system/country constraints, latency budgets, and edge cases. Each test runs the live API, checks assertions, and shows a metro-map route visualisation. Known network limitations are flagged in amber so a "fail" result is always explained in context. Open via the 🧪 Algo Eval button in the control menu. Run history is stored in the browser for up to 20 runs.` },
  ]

  /**
   * Returns the theme-aware base inline-style object for a bordered "card"
   * container (background, border, radius, padding), reused across nearly
   * every guide page for visual consistency. `style` is shallow-merged on
   * top so callers can override/extend individual properties (e.g. adding
   * `borderLeft` for an accent stripe) without duplicating the base styles.
   */
  const card = (style?: Record<string, unknown>): Record<string, unknown> => ({
    background: t.bgCard,
    border: `1px solid ${t.border}`,
    borderRadius: 10,
    padding: '16px 18px',
    ...style,
  })

  /** Shared inline-style object for the small uppercase "eyebrow" label placed above each page section (e.g. "SYSTEM ARCHITECTURE"). */
  const sectionLabel: Record<string, unknown> = {
    fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase',
    color: t.blue, marginBottom: 14,
  }

  // ── Shared page helpers (used across normal + print-all rendering) ──────────
  // Everything below is a small presentational-only render helper: given
  // plain data (strings/arrays), it returns a styled JSX fragment. None of
  // them hold state or side effects — they exist purely to avoid repeating
  // the same inline-style JSX across the many guide pages below. The print
  // portal (see the end of this component) reuses these exact same page
  // consts (`overview`, `arch`, …) rather than re-rendering separately, which
  // is exactly why these helpers must render with no interaction required
  // (no hover-only or click-to-expand content) — see the file header docblock.

  /**
   * Renders one "tier" card — a large, icon-led block with a title, a
   * one-line sub-heading, a paragraph of detail and a row of small pill
   * badges. Used on pages that compare a small number of high-level options
   * side by side (e.g. auth models, deployment tiers).
   */
  const tier = (
    bg: string, border: string, icon: string,
    title: string, sub: string, badges: string[],
    detail: string,
  ) => (
    <div style={{ background: bg, border: `1px solid ${border}`, borderRadius: 12, padding: '20px 22px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, marginBottom: 12 }}>
        <span style={{ fontSize: 28, lineHeight: 1, flexShrink: 0 }}>{icon}</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: '#fff', marginBottom: 3 }}>{title}</div>
          <div style={{ fontSize: 11, color: 'rgba(200,220,255,0.75)', lineHeight: 1.5 }}>{sub}</div>
        </div>
      </div>
      <p style={{ fontSize: 11, color: 'rgba(185,210,255,0.85)', lineHeight: 1.7, margin: '0 0 14px' }}>{detail}</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {badges.map(b => (
          <span key={b} style={{ fontSize: 10, fontWeight: 700, padding: '3px 9px', borderRadius: 20, background: 'rgba(255,255,255,0.08)', color: 'rgba(210,230,255,0.9)', border: '1px solid rgba(255,255,255,0.12)', letterSpacing: '0.04em' }}>{b}</span>
        ))}
      </div>
    </div>
  )

  /**
   * Renders a numbered, vertically-connected step sequence inside a `card()`
   * with a coloured left accent border — a small flowchart for one process
   * (e.g. "how the search algorithm resolves a route"). The first step is
   * highlighted (filled circle); a connecting line is drawn between each
   * step except after the last one.
   */
  const flow = (num: string, color: string, title: string, steps: string[]) => (
    <div style={{ ...card() as React.CSSProperties, borderLeft: `4px solid ${color}`, paddingLeft: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
        <div style={{ width: 28, height: 28, borderRadius: '50%', flexShrink: 0, background: color + '22', border: `2px solid ${color}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800, color }}>{num}</div>
        <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>{title}</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        {steps.map((s, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ width: 20, height: 20, borderRadius: '50%', background: i === 0 ? color : t.bgDeep, border: `1px solid ${i === 0 ? color : t.border}`, fontSize: 9, fontWeight: 700, color: i === 0 ? '#fff' : t.textFaint, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</div>
              {i < steps.length - 1 && <div style={{ width: 1, height: 14, background: t.border, margin: '2px 0' }} />}
            </div>
            <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.5, paddingBottom: i < steps.length - 1 ? 4 : 0 }}>{s}</div>
          </div>
        ))}
      </div>
    </div>
  )

  /**
   * Renders one stage of a horizontal pipeline diagram — a numbered,
   * coloured box with an icon, title, short description and a prominent
   * count/result label at the bottom. Meant to be placed side-by-side with
   * `algoArrow` between instances to show a left-to-right data flow (e.g.
   * "N nodes → filter → M candidate routes").
   */
  const pipeBox = (num: string, color: string, icon: string, title: string, desc: string, countLabel: string) => (
    <div style={{ flex: 1, minWidth: 0, background: color + '14', border: `2px solid ${color}`, borderRadius: 12, padding: '16px 12px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 6 }}>
      <div style={{ width: 26, height: 26, borderRadius: '50%', background: color, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 800, flexShrink: 0 }}>{num}</div>
      <div style={{ fontSize: 20 }}>{icon}</div>
      <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>{title}</div>
      <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5, flex: 1 }}>{desc}</div>
      <div style={{ fontSize: 16, fontWeight: 800, color, marginTop: 4 }}>{countLabel}</div>
    </div>
  )

  /** A single "›" separator glyph dropped between `pipeBox` elements to imply left-to-right data flow in a pipeline diagram. Precomputed once (not a function) since it takes no parameters and never varies. */
  const algoArrow = <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', color: t.textFaint, fontSize: 20 }}>›</div>

  /**
   * Renders one row describing a single constraint/algorithm rule: an icon,
   * a name, a small coloured status/type badge, and a description line.
   * Used on the Search Algorithm page to list constraint types (via/avoid,
   * country, etc.) with their enforcement badge (e.g. "HARD").
   */
  const constraintRowAlgo = (icon: string, name: string, badge: string, badgeColor: string, desc: string) => (
    <div style={{ ...card() as React.CSSProperties, display: 'flex', alignItems: 'flex-start', gap: 12, padding: '12px 14px' }}>
      <span style={{ fontSize: 18, flexShrink: 0, lineHeight: 1.4 }}>{icon}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: t.text }}>{name}</span>
          <span style={{ fontSize: 9, fontWeight: 800, padding: '2px 6px', borderRadius: 4, background: badgeColor + '22', color: badgeColor, border: `1px solid ${badgeColor}55`, letterSpacing: '0.06em' }}>{badge}</span>
        </div>
        <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
      </div>
    </div>
  )

  /** Renders a small labelled chip (icon + bold label + muted sub-text) — a compact way to list independent "dimensions" or facts (e.g. sort dimensions, capability flags) in a grid. */
  const dimChip = (icon: string, label: string, sub: string) => (
    <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 8, padding: '10px 12px', display: 'flex', alignItems: 'flex-start', gap: 8 }}>
      <span style={{ fontSize: 15, flexShrink: 0, marginTop: 1 }}>{icon}</span>
      <div>
        <div style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{label}</div>
        <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.4 }}>{sub}</div>
      </div>
    </div>
  )

  /** Renders a small centered chip describing one route-list sort option: icon, the sort key's short label, its direction indicator, and a description. Mirrors the sort controls shown in the actual RouteFinder results UI. */
  const sortChip = (icon: string, key: string, dir: string, desc: string) => (
    <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 8, padding: '10px 12px', textAlign: 'center' }}>
      <div style={{ fontSize: 16, marginBottom: 4 }}>{icon}</div>
      <div style={{ fontSize: 11, fontWeight: 800, color: t.text, marginBottom: 2 }}>{key}</div>
      <div style={{ fontSize: 9, color: t.blue, fontWeight: 700, marginBottom: 5 }}>{dir}</div>
      <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.4 }}>{desc}</div>
    </div>
  )

  /**
   * Renders a data-model "entity" card for the Data Model page: a title with
   * a coloured left accent, followed by a mini field table (field name,
   * type, description) laid out as CSS-grid rows separated by top borders —
   * essentially a lightweight schema diagram for one database entity (e.g.
   * Node, Segment, CableSystem).
   */
  const entityCard = (
    icon: string, name: string, color: string,
    fields: { field: string; type: string; desc: string }[],
  ) => (
    <div style={{ ...card() as React.CSSProperties, borderLeft: `4px solid ${color}`, paddingLeft: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <span style={{ fontSize: 20 }}>{icon}</span>
        <span style={{ fontSize: 13, fontWeight: 800, color: t.text }}>{name}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
        {fields.map(({ field, type, desc }, i) => (
          <div key={field} style={{ display: 'grid', gridTemplateColumns: '110px 80px 1fr', gap: 8, padding: '6px 0', borderTop: i > 0 ? `1px solid ${t.border}` : 'none', alignItems: 'baseline' }}>
            <code style={{ fontSize: 10, fontWeight: 700, color, fontFamily: 'monospace' }}>{field}</code>
            <span style={{ fontSize: 9, color: t.textFaint, fontFamily: 'monospace' }}>{type}</span>
            <span style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</span>
          </div>
        ))}
      </div>
    </div>
  )

  /**
   * Renders a "TODAY vs TOMORROW" comparison row (used on the Current vs
   * Planned network-date feature explanation): a labelled, coloured field
   * name on the left and two side-by-side columns contrasting current
   * behaviour against the future/planned-date behaviour.
   */
  const todayTomorrowRow = (field: string, color: string, today: string, tomorrow: string) => (
    <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr 1fr', gap: 12, padding: '10px 12px', borderRadius: 6, background: t.bgCard, border: `1px solid ${t.border}`, alignItems: 'start' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <div style={{ width: 3, height: '100%', minHeight: 24, background: color, borderRadius: 2, flexShrink: 0 }} />
        <span style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{field}</span>
      </div>
      <div>
        <div style={{ fontSize: 8, fontWeight: 800, letterSpacing: '0.08em', color: t.orange, marginBottom: 3 }}>TODAY</div>
        <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{today}</div>
      </div>
      <div>
        <div style={{ fontSize: 8, fontWeight: 800, letterSpacing: '0.08em', color: t.green, marginBottom: 3 }}>TOMORROW</div>
        <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{tomorrow}</div>
      </div>
    </div>
  )

  // ── Page switcher tabs ─────────────────────────────────────────────────────
  /**
   * The pill-button navigation bar rendered at the top of every normal
   * (non print-all) guide page. Clicking a tab calls `setPage`, which drives
   * the `if (page === N) return <pageConst>` routing chain further down this
   * component. `[p, label]` tuples are typed as `[Page, string][]` so a typo
   * in a page number would be a compile error, not a silent no-op tab.
   * Intentionally omitted (via `{!printAll && pageTabs}`) from every page's
   * JSX when `printAll` is true, since page navigation is meaningless once
   * every page is being printed as one continuous document.
   */
  const pageTabs = (
    <div style={{
      // Wraps: at twelve pages the bar no longer fits one line on a laptop, and
      // an overflowing tab ends up under the modal's close button.
      display: 'flex', gap: 6, justifyContent: 'center', flexWrap: 'wrap',
      marginBottom: 32, paddingTop: 8, paddingRight: 48,
    }}>
      {([
        [1, '📖 Product Overview'],
        [2, '🏗 Architecture'],
        [3, '🔍 Search Algorithm'],
        [4, '🗄 Data Model'],
        [5, '📁 Solution Projects'],
        [6, '📋 Feature Backlog'],
        [7, '🔒 IT & Enterprise'],
        [8, '🧪 Algo Evaluation'],
        [9, '🕹 Product History'],
        [10, '🧭 Rebuild Guide'],
        [11, '🧬 Demand Logic'],
        [12, '🌊 Cables & Forecaster'],
        [13, '🎬 Demo walkthrough'],
      ] as [Page, string][]).map(([p, label]) => (
        <button
          key={p}
          onClick={() => setPage(p)}
          style={{
            padding: '8px 22px', borderRadius: 24, cursor: 'pointer',
            fontSize: 12, fontWeight: 700, letterSpacing: '0.02em',
            border: page === p ? `1px solid ${t.blue}` : `1px solid ${t.border}`,
            background: page === p ? t.blue : t.bgCard,
            color: page === p ? '#fff' : t.textMuted,
            transition: 'all 0.15s',
          }}
        >
          {label}
        </button>
      ))}
      {/* Every page can be downloaded as its own PDF — except the Feature Backlog, which is a live per-user form. */}
      {page !== 6 && (
        <button
          onClick={() => onPrint?.(page)}
          title="Save this page as an A4 PDF (opens the print dialog: choose “Save as PDF”)"
          style={{ padding: '8px 18px', borderRadius: 24, cursor: 'pointer', fontSize: 12, fontWeight: 700, letterSpacing: '0.02em', border: `1px solid ${t.green}`, background: t.green + '22', color: t.green }}
        >
          ↓ Download as PDF
        </button>
      )}
    </div>
  )


  // ── Architecture page (page 2) ─────────────────────────────────────────────
  // Static content page explaining the technical architecture (browser →
  // API backend → Postgres, plus the in-browser text reader). Built once per render as plain JSX
  // (not a component) purely so it can be reused verbatim both for normal
  // single-page display (`if (page === 2) return arch`, below) and for the
  // print-all portal at the end of this file, without re-running any logic.
  const arch = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

        {/* ── Hero ── */}
        <div style={{
          background: 'linear-gradient(135deg, #070d1f 0%, #0f1e3c 50%, #1a1040 100%)',
          borderRadius: 12, padding: '44px 40px 40px', marginBottom: 28,
          position: 'relative', overflow: 'hidden',
        }}>
          <div style={{ position: 'absolute', right: -60, top: -60, width: 280, height: 280, borderRadius: '50%', background: 'rgba(99,102,241,0.06)' }} />
          <div style={{ position: 'absolute', left: -30, bottom: -40, width: 200, height: 200, borderRadius: '50%', background: 'rgba(59,130,246,0.05)' }} />
          <div style={{ position: 'relative' }}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(147,197,253,0.7)', marginBottom: 10 }}>
              Technical Architecture
            </div>
            <div style={{ fontSize: 34, fontWeight: 800, color: '#fff', lineHeight: 1.1, marginBottom: 10 }}>
              How Route<span style={{ color: '#818cf8' }}>Builder</span> Works
            </div>
            <p style={{ fontSize: 13, color: 'rgba(160,190,240,0.85)', maxWidth: 560, lineHeight: 1.75, margin: 0 }}>
              RouteBuilder is a modern cloud-native application — a browser-based interface, a Python intelligence engine, a persistent database, and a rule-based text reader — each doing what it does best, working together in real time.
            </p>
          </div>
        </div>

        {/* ── Architecture diagram ── */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>System Architecture</div>

          {/* Diagram: three tiers connected with arrows */}
          <div style={{
            background: 'linear-gradient(160deg, #070d1f 0%, #0d1730 100%)',
            borderRadius: 12, padding: '28px 24px', border: '1px solid rgba(99,102,241,0.2)',
          }}>

            {/* Top tier: Browser */}
            <div style={{
              background: 'rgba(37,99,235,0.15)', border: '1px solid rgba(59,130,246,0.35)',
              borderRadius: 10, padding: '14px 20px',
              display: 'flex', alignItems: 'center', gap: 16,
            }}>
              <span style={{ fontSize: 26, flexShrink: 0 }}>🌐</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#93c5fd' }}>Your Browser</div>
                <div style={{ fontSize: 11, color: 'rgba(147,197,253,0.7)', marginTop: 2 }}>
                  The entire interface — map, route cards, search, dashboards — runs here as a React application, delivered globally via Vercel's CDN
                </div>
              </div>
              <div style={{
                fontSize: 9, fontWeight: 700, padding: '4px 10px', borderRadius: 20,
                background: 'rgba(37,99,235,0.3)', color: '#93c5fd',
                border: '1px solid rgba(59,130,246,0.4)', whiteSpace: 'nowrap',
              }}>React · Vercel</div>
            </div>

            {/* Arrow down */}
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, padding: '10px 0' }}>
              <div style={{ flex: 1, height: 1, background: 'rgba(99,102,241,0.2)', maxWidth: 100 }} />
              <div style={{ fontSize: 10, color: 'rgba(147,197,253,0.5)', fontWeight: 600, letterSpacing: '0.06em' }}>
                HTTPS · API calls
              </div>
              <div style={{ flex: 1, height: 1, background: 'rgba(99,102,241,0.2)', maxWidth: 100 }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 2 }}>
              <div style={{ fontSize: 16, color: 'rgba(99,102,241,0.6)' }}>⇅</div>
            </div>

            {/* Middle tier: Backend */}
            <div style={{
              background: 'rgba(99,102,241,0.12)', border: '1px solid rgba(99,102,241,0.35)',
              borderRadius: 10, padding: '14px 20px', marginTop: 4,
              display: 'flex', alignItems: 'center', gap: 16,
            }}>
              <span style={{ fontSize: 26, flexShrink: 0 }}>⚙️</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#a5b4fc' }}>API Backend</div>
                <div style={{ fontSize: 11, color: 'rgba(165,180,252,0.7)', marginTop: 2 }}>
                  The intelligence engine — finds optimal routes through the network graph, enforces diversity and constraints, computes margin, latency and availability, serves all data to the browser
                </div>
              </div>
              <div style={{
                fontSize: 9, fontWeight: 700, padding: '4px 10px', borderRadius: 20,
                background: 'rgba(99,102,241,0.25)', color: '#a5b4fc',
                border: '1px solid rgba(99,102,241,0.4)', whiteSpace: 'nowrap',
              }}>FastAPI · Railway</div>
            </div>

            {/* Arrow split down to two */}
            <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 0 4px' }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 60 }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                  <div style={{ fontSize: 14, color: 'rgba(34,197,94,0.5)' }}>⇣</div>
                  <div style={{ fontSize: 9, color: 'rgba(34,197,94,0.5)', fontWeight: 600, letterSpacing: '0.05em' }}>reads / writes</div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                  <div style={{ fontSize: 14, color: 'rgba(251,146,60,0.5)' }}>⇣</div>
                  <div style={{ fontSize: 9, color: 'rgba(251,146,60,0.5)', fontWeight: 600, letterSpacing: '0.05em' }}>network names</div>
                </div>
              </div>
            </div>

            {/* Bottom tier: DB + text reader side by side */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{
                background: 'rgba(22,163,74,0.12)', border: '1px solid rgba(34,197,94,0.3)',
                borderRadius: 10, padding: '14px 16px',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <span style={{ fontSize: 22 }}>🗄</span>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#86efac' }}>PostgreSQL Database</div>
                    <div style={{ fontSize: 9, fontWeight: 700, color: 'rgba(134,239,172,0.6)', marginTop: 1 }}>Railway · Persistent</div>
                  </div>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(134,239,172,0.7)', lineHeight: 1.6 }}>
                  All network data lives here — nodes, segments, systems, capacity, outages. Survives redeployments. Every GUI edit writes through immediately.
                </div>
              </div>
              <div style={{
                background: 'rgba(234,88,12,0.12)', border: '1px solid rgba(251,146,60,0.3)',
                borderRadius: 10, padding: '14px 16px',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <span style={{ fontSize: 22 }}>🤖</span>
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#fdba74' }}>Rule-based Text Reader</div>
                    <div style={{ fontSize: 9, fontWeight: 700, color: 'rgba(253,186,116,0.6)', marginTop: 1 }}>TSABuddy · Solution Parser · no AI service</div>
                  </div>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(253,186,116,0.7)', lineHeight: 1.6 }}>
                  Plain-English route requests and solutions are read in your browser by rules, using the network&apos;s own names (loaded from the backend) — no model and no external call. The reading fills the route search form, or builds a solution, as you type.
                </div>
              </div>
            </div>

            {/* Map tiles note */}
            <div style={{
              marginTop: 12, padding: '10px 16px', borderRadius: 8,
              background: 'rgba(255,255,255,0.03)', border: '1px dashed rgba(255,255,255,0.1)',
              display: 'flex', alignItems: 'center', gap: 10,
            }}>
              <span style={{ fontSize: 16 }}>🗺</span>
              <div style={{ fontSize: 10, color: 'rgba(180,200,255,0.5)', lineHeight: 1.5 }}>
                <strong style={{ color: 'rgba(180,200,255,0.7)' }}>Map tiles</strong> are fetched directly by the browser from Esri's global tile servers — the backend never handles map imagery, keeping it fast. Each theme draws two stacked layers: a plain base image with no text on it, and a transparent labels layer above it, which is how place names stay crisp at every zoom.
              </div>
            </div>
          </div>
        </div>

        {/* ── Map tiles: why Esri ── */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Map Imagery — Readable Everywhere</div>
          <div style={{ ...card() as React.CSSProperties, borderLeft: `4px solid ${t.blue}`, paddingLeft: 16 }}>
            <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 12px' }}>
              The live map is drawn on Esri's public basemaps. Two things follow from that, and both matter when you are presenting the map to a customer.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {[
                { icon: '🔤', title: 'Place names in English', color: t.blue,
                  desc: 'Esri renders East Asian cities — Tokyo, Busan, Shanghai, Taipei — in English rather than local script. On a network that lands across Japan, Korea, China and Taiwan, that is the difference between a map an account team can read aloud and one they cannot.' },
                { icon: '🔑', title: 'No key, no watermark', color: t.green,
                  desc: 'The previous tile provider (CARTO) began requiring an API key. It did not fail cleanly — it answered every tile request successfully while returning a watermarked "API key required" image, so the map looked broken while every automated check reported healthy. Esri serves these basemaps keyless, and the Maps status light now checks a real tile.' },
                { icon: '🗂', title: 'Two layers, not one', color: '#8b5cf6',
                  desc: 'The dark and light themes stack a blank base image under a transparent labels overlay; the street theme has its labels baked in and needs only one layer. This is why labels stay sharp over the route lines instead of disappearing beneath them.' },
                { icon: '🌐', title: 'Google Maps still available', color: t.orange,
                  desc: 'Admins can switch the base layer to Google Maps in Ref Data → Config. The status light in the footer confirms which provider is actually reachable before you rely on it in front of a customer.' },
              ].map(({ icon, title, color, desc }) => (
                <div key={title} style={{ background: t.bgBase, borderRadius: 8, padding: '10px 12px', border: `1px solid ${t.border}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 5 }}>
                    <span style={{ fontSize: 14 }}>{icon}</span>
                    <span style={{ fontSize: 11, fontWeight: 700, color }}>{title}</span>
                  </div>
                  <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.55 }}>{desc}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── Build provenance ── */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Knowing Which Version You Are Looking At</div>
          <div style={{ ...card() as React.CSSProperties, borderLeft: `4px solid ${t.green}`, paddingLeft: 16 }}>
            <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 12px' }}>
              The status strip at the bottom of the left panel carries a full build stamp, so "is my browser on the version with the fix?" is answered by reading one line instead of by guessing. Hover it for the same detail spelled out in full.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 }}>
              {[
                ['Build number', 'Increments with every change ever made — the simplest "am I newer than you?" comparison.'],
                ['Commit', 'The exact seven-character source revision this build came from. A trailing * means it was built with uncommitted local changes.'],
                ['Branch', 'Which line of development it came from — production, or a feature branch under review.'],
                ['Timestamp', 'Date and time to the minute, so two builds made on the same day are still distinguishable.'],
              ].map(([label, desc]) => (
                <div key={label} style={{ background: t.bgBase, borderRadius: 6, padding: '9px 11px', border: `1px solid ${t.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: t.green, marginBottom: 3, fontFamily: 'monospace' }}>{label}</div>
                  <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 10, fontSize: 10, color: t.textFaint, lineHeight: 1.5 }}>
              Alongside it sit nine live status dots — Frontend, Backend, Data, Database and Maps, plus the three external live-data feeds: Ship AIS (ShipTracker), Bushfire.io and USGS — each re-checked every 30 seconds. Grey means not configured; hover any dot for detail. Quote the build stamp whenever you raise an issue; it identifies the exact code you were running.
            </div>
          </div>
        </div>

        {/* ── Component deep-dives ── */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>The Four Layers</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>

            {tier(
              'linear-gradient(135deg, rgba(37,99,235,0.18) 0%, rgba(29,78,216,0.08) 100%)',
              'rgba(59,130,246,0.3)', '🌐',
              'Frontend — What You See',
              'React application · Deployed on Vercel',
              ['React 18', 'Vite', 'TypeScript', 'Leaflet Maps', 'Vercel CDN'],
              'Every screen you interact with — the map, the search form, route cards, the capacity dashboard, ref data tables — is a React application running entirely inside your browser. It\'s delivered from Vercel\'s global edge network, so it loads fast regardless of where you are. When you click "Find Routes", the browser sends a request to the backend and renders whatever comes back — it doesn\'t do the route calculation itself.',
            )}

            {tier(
              'linear-gradient(135deg, rgba(99,102,241,0.18) 0%, rgba(79,70,229,0.08) 100%)',
              'rgba(99,102,241,0.3)', '⚙️',
              'Backend — The Intelligence Engine',
              'FastAPI (Python) · Deployed on Railway',
              ['FastAPI', 'Python', 'NetworkX', 'Graph Algorithms', 'Railway'],
              'This is where the route-finding actually happens. The backend models the entire cable network as a mathematical graph — nodes connected by weighted edges — and uses graph traversal algorithms to discover all valid paths between any two points, respecting diversity constraints, via/avoid rules and ownership filters. It also calculates RTD, availability, margin scores and capacity at every step. All API calls from the browser flow through here.',
            )}

            {tier(
              'linear-gradient(135deg, rgba(22,163,74,0.18) 0%, rgba(21,128,61,0.08) 100%)',
              'rgba(34,197,94,0.3)', '🗄',
              'Database — Persistent Memory',
              'PostgreSQL · Hosted on Railway',
              ['PostgreSQL', 'Railway', 'Persistent', 'JSONB Storage'],
              `All reference data — the ${nodeCount} nodes, ${segmentCount} segments, ${systemCount} cable systems, capacity figures, outage records and interconnect rules — lives in a PostgreSQL database. Unlike a file on a server, this database is independent of the application itself. It survives redeployments, code updates and server restarts. Every edit made through the Ref Data panel writes directly and permanently to this store.`,
            )}

            {tier(
              'linear-gradient(135deg, rgba(234,88,12,0.18) 0%, rgba(194,65,12,0.08) 100%)',
              'rgba(251,146,60,0.3)', '🤖',
              'Understanding Layer — TSABuddy',
              'Rule-based text reader · runs in the browser · no AI service',
              ['Gazetteer', 'Cue words', 'Regular expressions', 'Live parsing', 'TSABuddy'],
              'TSABuddy reads a plain-English route request in the browser, on every keystroke, with no model and no network call. A gazetteer built from the network\'s own names (PoP codes and names, cities and common abbreviations, cable systems and segments, countries, and any aliases the CRM wizard has been taught) finds the places; cue words (via, avoid, not through …) turn them into constraints; regular expressions read diversity types, hop limits, objectives and sort. It is the same engine, and the same word lists, that the CRM import and the Solution Parser use on the server, and a shared test keeps the two identical. The result pre-fills the search form as you type.',
            )}

          </div>
        </div>

        {/* ── Data flows ── */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>How the Key Flows Work</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>

            {flow('A', t.blue, 'Searching for a Route', [
              'You enter an origin, destination and any constraints in the browser',
              'Browser sends the request to the FastAPI backend via HTTPS',
              'Backend loads the network graph and runs a modified Dijkstra / BFS traversal to find all valid paths',
              'Each result is scored for RTD, availability, margin and capacity',
              'Results are returned to the browser and rendered as route cards, with matching segments highlighted on the map',
            ])}

            {flow('B', '#a5b4fc', 'Using TSABuddy', [
              'You type a natural language request ("SIN to HKG on EAC, wet diversity")',
              'The browser reads it as you type — no request is sent anywhere',
              'A gazetteer of the network\'s own PoPs, cities, systems, segments and countries finds the places; cue words (via / avoid) and patterns find the constraints',
              'What it understands is shown live: from, to, via / avoid, diversity, limits, optimise and sort',
              'The search form is filled in as you type; press Enter and the search runs and the sort is applied',
            ])}

            {flow('C', '#86efac', 'Editing Reference Data', [
              'You add, update or delete a node, segment, system, outage or planned event via the Ref Data panel — or paste/upload a table into the Outage Parser for bulk entry',
              'Browser calls the appropriate REST API endpoint on the backend (POST, PUT or DELETE)',
              'Backend validates the change and writes it to PostgreSQL',
              'The database update is immediate and permanent — visible to all users on next page load',
              'The change flows into route calculations on the next search, with no restart required',
            ])}

            {flow('D', t.orange, 'Editing the Network Visually', [
              'An admin opens Network Editor and drags a node, reshapes a cable path, creates or deletes something on the live map',
              'Nothing is sent anywhere — each change is staged in the browser and listed in the pending panel, fully undoable',
              'On Save All the browser issues one request per staged change, in dependency order — creations first, deletions last',
              'Each request reports back as it runs, so the panel shows exactly which record is being written and whether it succeeded',
              'Anything written this way is marked Draft, so it is visibly unreviewed until someone verifies it',
            ])}

          </div>
        </div>

        {/* ── Tech stack ── */}
        <div style={{ marginBottom: 32 }}>
          <div style={sectionLabel}>Technology Stack</div>
          <div style={{ ...card() as React.CSSProperties }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
              {[
                { layer: 'Frontend', items: ['React 18', 'TypeScript', 'Vite', 'Leaflet / Esri'] },
                { layer: 'Backend', items: ['Python 3.11', 'FastAPI', 'NetworkX', 'Pydantic'] },
                { layer: 'Database', items: ['PostgreSQL', 'psycopg2', 'JSONB storage'] },
                { layer: 'Text reading', items: ['Rule engine (gazetteer + cue words)', 'Python and TypeScript, one vocabulary', 'No AI service'] },
                { layer: 'Hosting', items: ['Vercel (frontend)', 'Railway (backend + DB)'] },
                { layer: 'Map Tiles', items: ['Esri base + labels layers', 'Google Maps (optional)'] },
              ].map(({ layer, items }) => (
                <div key={layer}>
                  <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.blue, marginBottom: 6 }}>{layer}</div>
                  {items.map(item => (
                    <div key={item} style={{
                      fontSize: 11, color: t.textMuted, padding: '3px 0',
                      borderBottom: `1px solid ${t.border}`, lineHeight: 1.4,
                    }}>{item}</div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── Footer ── */}
        <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
          <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · Architecture Overview</div>
        </div>
    </div>
  )
  // Early-return page routing: while `page` is 2 and we are NOT in print-all
  // mode, short-circuit and render only the Architecture page. `printAll`
  // gates every one of these returns because in print-all mode every page
  // const still needs to be defined so the print portal at the end of this
  // function can stack all of them — an early return here would skip
  // defining the remaining pages (algo, dataModel, …) entirely.
  if (page === 2 && !printAll) return arch

  // ── Page 3: Search Algorithm ──────────────────────────────────────────────
  // Static content page walking through how route search actually works —
  // graph construction, diversity/constraint enforcement, scoring — using
  // the `flow` / `pipeBox` / `algoArrow` / `constraintRowAlgo` helpers above
  // to render step sequences and pipeline diagrams from plain data.
  const algo = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

        {/* Hero */}
        <div style={{
          background: 'linear-gradient(135deg, #0f1e3c 0%, #1a3a6e 60%, #1d4ed8 100%)',
          borderRadius: 16, padding: '32px 36px', marginBottom: 28, color: '#fff',
        }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: '#93c5fd', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 8 }}>ALGORITHM REFERENCE</div>
          <h1 style={{ margin: '0 0 12px', fontSize: 26, fontWeight: 900, lineHeight: 1.2 }}>How Routes Are Found & Ranked</h1>
          <p style={{ margin: 0, fontSize: 13, color: 'rgba(200,220,255,0.85)', lineHeight: 1.7, maxWidth: 580 }}>
            A four-stage pipeline turns your origin and destination into a ranked shortlist.
            Constraints are hard gates — applied before any route enters the pool.
            Pool filtering and display sorting are two separate, independent steps you control.
          </p>
        </div>

        {/* Pipeline */}
        <div style={{ ...card() as React.CSSProperties, marginBottom: 24, padding: '22px 20px' }}>
          <div style={sectionLabel as React.CSSProperties}>The Four-Stage Pipeline</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'stretch', marginBottom: 16 }}>
            {pipeBox('1', '#3b82f6', '🔍', 'Graph Search', 'NetworkX walks the cable network finding all valid shortest paths', 'up to 1 000')}
            {algoArrow}
            {pipeBox('2', '#f59e0b', '⚖️', 'Apply Constraints', 'Hard rules remove every path that breaks any active constraint', 'varies')}
            {algoArrow}
            {pipeBox('3', '#8b5cf6', '🎯', 'Select Pool', 'Best 50 chosen across 5 dimensions — or all 50 by one Optimise For metric', '50 kept')}
            {algoArrow}
            {pipeBox('4', '#10b981', '📊', 'Sort & Display', 'Pool sorted by chosen metric; use − / + stepper to show 1–10 results (default 5)', '1–10 shown')}
          </div>
          <div style={{
            padding: '12px 16px', borderRadius: 8,
            background: t.bgCard, border: `1px solid ${t.borderSubtle}`,
            fontSize: 11, color: t.textMuted, lineHeight: 1.65,
          }}>
            💡 <strong style={{ color: t.text }}>Key distinction:</strong> Constraints (Step 2) are permanent exclusions — a route that breaks one will never appear, even if it is shorter or cheaper. Pool selection (Step 3) and display sort (Step 4) are preferences — they control <em>which</em> valid routes you see, not which routes exist.
          </div>
        </div>

        {/* Service date gate */}
        <div style={{ ...card() as React.CSSProperties, marginBottom: 24, padding: '22px 20px', borderLeft: `4px solid ${t.orange}` }}>
          <div style={sectionLabel as React.CSSProperties}>Service Date — Step 0: Which Network Is Being Searched</div>
          <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.65, margin: '0 0 16px' }}>
            Before the graph is walked at all, it is built for a date. The <strong style={{ color: t.text }}>Current | Planned</strong> selector at the top of the app decides which one: today, the end of a quarter you choose, or no date at all. Set to <strong style={{ color: t.text }}>Current</strong> — the default — this changes nothing you would notice; set to a future quarter, the engine searches the network as it will be then. It is not a preference and not a sort: a cable that is not usable on that date does not exist for that search, exactly as if it had been listed in Must Avoid.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 14 }}>
            {constraintRowAlgo('🏗', 'Ready For Service (RFS)', 'NOT BUILT YET', t.orange, 'A segment is excluded when its RFS date falls after the service date. Its effective RFS is the LATER of its own and its parent cable system\'s — a segment cannot go live before the cable it belongs to, so the system acts as a floor.')}
            {constraintRowAlgo('🌅', 'End of Life (EOL)', 'ALREADY RETIRED', t.red, 'The exact mirror: a segment is excluded when its EOL date falls before the service date. Its effective EOL is the EARLIER of its own and its system\'s — a segment cannot outlive its cable, so here the system is a ceiling.')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 8, marginBottom: 14 }}>
            {[
              ['Both tests must pass', 'A segment is routable only if it is built by the service date AND not retired by it. Either one alone would let a route through a cable that cannot carry it.'],
              ['A quarter means the end of it', '"2027-Q2" resolves to 30 June 2027. RFS promises service by the end of a quarter, so resolving any earlier would over-promise; a cable retiring in that quarter is usable through 30 June and gone from 1 July.'],
              ['Planned is cumulative', 'Choosing a quarter means every cable in service by then — today\'s live network plus the new builds — not the new builds on their own.'],
              ['An unknown date is not a yes', 'A planned asset whose quarter is missing or unreadable is treated as never in service, and a retiring one the same way as already gone. Quoting over a cable whose dates nobody knows is worse than quoting one route fewer.'],
              ['"» All planned" applies no filter', 'Dates several years out are aspirational. This option searches everything and says so, rather than implying a precision the data does not have.'],
              ['Front end and engine agree', 'The map filters what it draws by the same two rules the routing engine applies to its graph, so the map can never show a cable the search refuses to use, or the reverse.'],
            ].map(([title, desc]) => (
              <div key={title} style={{ background: t.bgCard, borderRadius: 8, padding: '10px 12px', border: `1px solid ${t.border}` }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: t.text, marginBottom: 4 }}>{title}</div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{
            padding: '12px 16px', borderRadius: 8,
            background: t.bgDeep, border: `1px solid ${t.orange}33`,
            fontSize: 11, color: t.textMuted, lineHeight: 1.65,
          }}>
            ⚠ <strong style={{ color: t.text }}>Read the banner before you quote.</strong> A future-dated result set looks identical to a live one. While any date other than Current is active an amber strip across the top of the app names the quarter and offers one click back — it is there so nobody reads a Q4 2027 result as something they can sell for delivery next month.
          </div>
        </div>

        {/* Constraints */}
        <div style={{ ...card() as React.CSSProperties, marginBottom: 24, padding: '22px 20px' }}>
          <div style={sectionLabel as React.CSSProperties}>Constraints — Step 2: Hard Rules</div>
          <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.65, margin: '0 0 16px' }}>
            Set in <strong style={{ color: t.text }}>Advanced Constraints</strong>. Every active constraint is applied before routes enter the pool.
            A path that breaks any single constraint is removed entirely — it will not appear even if it is the shortest or best-margin route available.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {constraintRowAlgo('📍', 'Must Include Nodes', 'VIA', t.green, 'Route must pass through every selected node. Use for mandatory transit PoPs or landing stations.')}
            {constraintRowAlgo('🚫', 'Must Avoid Nodes', 'SKIP', t.red, 'Route may not transit any selected node. Use to exclude restricted or unavailable facilities.')}
            {constraintRowAlgo('🔗', 'Must Include Segments', 'VIA', t.green, 'Route must traverse every selected cable segment — e.g. to lock in a preferred submarine section.')}
            {constraintRowAlgo('✂️', 'Must Avoid Segments', 'SKIP', t.red, 'Route may not use any selected segment — e.g. segments under maintenance or at outage risk.')}
            {constraintRowAlgo('📡', 'Must Include Systems', 'VIA', t.green, 'Route must carry at least one segment from every selected cable system.')}
            {constraintRowAlgo('🛑', 'Must Avoid Systems', 'SKIP', t.red, 'Route may not use any segment from the selected systems — full system exclusion.')}
            {constraintRowAlgo('🌍', 'Must Include Countries', 'VIA', t.green, 'Route must transit at least one non-BU landing node in each selected country. Use for geographic landing requirements — e.g. "must land in Japan".')}
            {constraintRowAlgo('🌐', 'Must Avoid Countries', 'SKIP', t.red, 'Route may not pass through any landing node in selected countries. A hard geopolitical, licensing or security exclusion. If an endpoint is in an avoided country, the search returns no results.')}
            {constraintRowAlgo('🌊', 'Max Wet Hops', 'LIMIT', t.orange, 'Maximum submarine cable segments. Each subsea segment = 1 wet hop. Blank = no limit.')}
            {constraintRowAlgo('⛰️', 'Max Terrestrial Hops', 'LIMIT', t.orange, 'Maximum land cable segments. Each terrestrial segment = 1 land hop. Blank = no limit.')}
          </div>
          <div style={{ marginTop: 16, padding: '14px 16px', borderRadius: 8, background: t.bgDeep, border: `1px solid ${t.orange}33` }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: t.orange, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 8 }}>Node-Level Structural Rules (Ref Data)</div>
            <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.65, margin: '0 0 10px' }}>
              Beyond search-time constraints, <strong style={{ color: t.text }}>Interconnect Rules</strong> encode permanent structural restrictions about how specific nodes may be used.
              These are applied automatically on every route calculation — they cannot be overridden by a search.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {constraintRowAlgo('🚫', 'Disallowed Pair', 'BLOCK', t.red, 'Two named cable systems may not interconnect at this node. Prevents physically impossible or commercially prohibited connections.')}
              {constraintRowAlgo('✅', 'Allowed Pair', 'ALLOW', t.green, 'Only specifically listed system pairs may interconnect at this node — all other combinations are implicitly blocked.')}
              {constraintRowAlgo('🔒', 'No Handoff', 'ENDPOINT', t.red, 'This node cannot be the destination of any circuit. Use where anticompetitive restrictions or access agreements prevent the operator from terminating service at a CLS or PoP.')}
              {constraintRowAlgo('🔗', 'Restricted Handoff Segments', 'ENDPOINT', t.orange, 'Only specific physical segments (selected from a dropdown of all segments landing at this node) may be used as the final hop. Any other segment arriving at this node is blocked as an endpoint.')}
            </div>
          </div>
        </div>

        {/* Pool selection + Optimise For */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 24 }}>
          <div style={{ ...card() as React.CSSProperties, padding: '22px 20px' }}>
            <div style={sectionLabel as React.CSSProperties}>Default Weighting — Step 3 (Auto)</div>
            <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.65, margin: '0 0 16px' }}>
              When no Optimise For is set, the pool is built by taking the top routes from each of 5 dimensions, deduplicating, and filling remaining slots by shortest distance. This ensures the pool always contains strong candidates across every metric.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {dimChip('○', 'Hops', 'fewest segments')}
              {dimChip('↔', 'Distance', 'shortest km')}
              {dimChip('⚡', 'Latency', 'lowest delay')}
              {dimChip('◉', 'Ownership', 'most on-net')}
              {dimChip('◈', 'Capacity', 'highest bottleneck')}
            </div>
          </div>

          <div style={{ ...card() as React.CSSProperties, padding: '22px 20px' }}>
            <div style={sectionLabel as React.CSSProperties}>Optimise For — Step 3 (Override)</div>
            <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.65, margin: '0 0 14px' }}>
              Setting an Optimise For dimension replaces the multi-dimension pool entirely. All 50 slots are filled with the best routes for that single metric. Use when you have a clear commercial priority. "No Outages" only ever considers CURRENT live faults — a Planned Event (a future scheduled work window) never counts as an outage here and can never exclude a route; it is informational only, everywhere in the app.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {[
                ['○', 'Hops',      'Fill 50 with fewest-hop routes',       '↓ fewer is better'],
                ['↔', 'Distance',  'Fill 50 with shortest routes',          '↓ fewer km is better'],
                ['⚡', 'Latency',  'Fill 50 with lowest latency',           '↓ fewer ms is better'],
                ['◈', 'Capacity',  'Fill 50 with highest bottleneck Tbps',  '↑ more is better'],
                ['◉', 'Ownership', 'Fill 50 with most on-net routes',       '↑ more on-net is better'],
                ['🚢', 'No Outages', 'Exclude any route with active outage', '✓ all segments healthy'],
              ].map(([icon, label, desc, dir]) => (
                <div key={label} style={{
                  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px',
                  borderRadius: 8, background: t.bgCard, border: `1px solid ${t.border}`,
                }}>
                  <span style={{ fontSize: 13, width: 16, textAlign: 'center', flexShrink: 0 }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: t.text, minWidth: 72 }}>{label}</span>
                  <span style={{ fontSize: 10, color: t.textMuted, flex: 1 }}>{desc}</span>
                  <span style={{ fontSize: 9, color: t.blue, fontWeight: 700, flexShrink: 0 }}>{dir}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Diversity reference */}
        <div style={{ ...card() as React.CSSProperties, padding: '22px 20px', marginBottom: 24 }}>
          <div style={sectionLabel as React.CSSProperties}>Diversity Types</div>
          <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.65, margin: '0 0 14px' }}>
            When a diversity type is selected the backend finds matched Worker / Protect pairs. Each pair is guaranteed to share no segments (or nodes) at the level you chose.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
            {[
              { type: 'None',                  badge: 'NONE',     color: t.textFaint, desc: 'Single-path search. No diversity constraint applied.' },
              { type: 'Wet',                   badge: 'WET',      color: t.blue,      desc: 'No shared submarine segments. Terrestrial sections may overlap.' },
              { type: 'Full',                  badge: 'FULL',     color: t.blue,      desc: 'No shared segments of any type — submarine or terrestrial.' },
              { type: 'Full + Node Isolation', badge: 'FULL+',    color: '#8b5cf6',   desc: 'No shared segments AND no shared intermediate nodes.' },
              { type: 'Terrestrial — Origin',  badge: 'TERR-O',   color: t.orange,    desc: 'Different terrestrial segments at the origin end.' },
              { type: 'Terrestrial — Dest.',   badge: 'TERR-D',   color: t.orange,    desc: 'Different terrestrial segments at the destination end.' },
              { type: 'Terrestrial — Both',    badge: 'TERR-OD',  color: t.orange,    desc: 'Different terrestrial segments at both origin and destination.' },
            ].map(({ type, badge, color, desc }) => (
              <div key={type} style={{
                background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 8,
                padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{
                    fontSize: 9, fontWeight: 800, padding: '2px 7px', borderRadius: 4,
                    background: color + '22', color, border: `1px solid ${color}44`,
                    letterSpacing: '0.06em',
                  }}>{badge}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{type}</span>
                </div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Sort reference */}
        <div style={{ ...card() as React.CSSProperties, padding: '22px 20px', marginBottom: 24 }}>
          <div style={sectionLabel as React.CSSProperties}>Display Sort — Step 4</div>
          <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.65, margin: '0 0 16px' }}>
            Sort buttons reorder the routes shown from your 50-route pool. Click any button to activate it — the active sort is highlighted. Clicking the active button again <em>flips</em> the direction (e.g. fewest-first ↔ most-first).
            Sorting never removes routes — it only changes which are shown. Use the − / + stepper to control how many are displayed (default 5, up to 10). You can combine Optimise For (pool composition) with a different display sort.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
            {sortChip('⬡', 'HOPS',     '↑ fewest first',  'Fewest cable segment hops')}
            {sortChip('↔', 'DIST',     '↑ shortest first', 'Shortest total km')}
            {sortChip('⚡', 'RTD',      '↑ lowest first',  'Lowest round-trip delay')}
            {sortChip('🛡', 'AVAIL',   '↓ highest first', 'Best end-to-end availability')}
            {sortChip('$',  'MARGIN',  '↓ highest first', 'Best weighted margin score')}
            {sortChip('◈', 'CAPACITY', '↓ highest first', 'Highest bottleneck capacity')}
            {sortChip('◉', 'OWN',      '↑ most on-net',   'Highest on-net segment ratio')}
            {sortChip('🚢', 'UP',      '↓ outages last',  'Push routes under repair to bottom — current outages only, never a Planned Event')}
          </div>
        </div>

        {/* Summary strip */}
        <div style={{
          padding: '16px 20px', borderRadius: 12,
          background: 'linear-gradient(135deg, #1a2744 0%, #1e3a5f 100%)',
          border: `1px solid ${t.blue}44`, marginBottom: 24,
          display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap',
        }}>
          {[
            { num: '1 000', label: 'routes found',         color: '#3b82f6' },
            { num: '·',     label: '',                     color: t.textFaint },
            { num: '50',    label: 'filtered by pool',     color: '#8b5cf6' },
            { num: '·',     label: '',                     color: t.textFaint },
            { num: '1–10',  label: 'shown · sorted by',   color: '#10b981' },
          ].map((s, i) => (
            <span key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: s.num === '·' ? 18 : 22, fontWeight: 800, color: s.color }}>{s.num}</span>
              {s.label && <span style={{ fontSize: 11, color: 'rgba(200,220,255,0.7)' }}>{s.label}</span>}
            </span>
          ))}
        </div>

        {/* Footer */}
        <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
          <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · Search Algorithm Reference</div>
        </div>
    </div>
  )
  if (page === 3 && !printAll) return algo  // see the routing note above `if (page === 2 …)`

  // ── Page 4: Data Model ────────────────────────────────────────────────────
  // Static content page documenting the core data entities (Node, Segment,
  // CableSystem, etc.) via `entityCard()` — a readable schema reference for
  // engineers/AI tools working with the backend's data model.
  const dataModel = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

        {/* Hero */}
        <div style={{
          background: 'linear-gradient(135deg, #0f1e3c 0%, #0d2640 60%, #0c3a3a 100%)',
          borderRadius: 16, padding: '32px 36px', marginBottom: 28, color: '#fff',
        }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: '#6ee7b7', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 8 }}>DATA MODEL</div>
          <h1 style={{ margin: '0 0 12px', fontSize: 26, fontWeight: 900, lineHeight: 1.2 }}>The Network in Data</h1>
          <p style={{ margin: '0 0 16px', fontSize: 13, color: 'rgba(180,230,220,0.85)', lineHeight: 1.7, maxWidth: 580 }}>
            Every route calculation draws on a structured graph of {nodeCount} nodes, {segmentCount} segments and {systems.filter(s => s.id !== 'TERRESTRIAL').length} cable systems.
            Understanding the data model helps you build better constraints and interpret results with confidence.
          </p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {[
              { n: String(nodeCount),    l: 'Nodes' },
              { n: String(segmentCount), l: 'Segments' },
              { n: String(systems.filter(s => s.id !== 'TERRESTRIAL').length), l: 'Cable Systems' },
            ].map(({ n, l }) => (
              <div key={l} style={{
                background: 'rgba(255,255,255,0.07)', borderRadius: 8, padding: '8px 16px',
                border: '1px solid rgba(255,255,255,0.1)',
              }}>
                <div style={{ fontSize: 22, fontWeight: 800, color: '#6ee7b7', lineHeight: 1 }}>{n}</div>
                <div style={{ fontSize: 10, color: 'rgba(180,230,220,0.7)', marginTop: 2 }}>{l}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Core entities */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Core Entities</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {entityCard('📍', 'Node', t.blue, [
              { field: 'id',                  type: 'string',  desc: 'The node code (e.g. SIN3, HKG1, PALI) — the unique identifier. Two sites can share a city or a near-identical name, but never a code. Used in route paths and all node-level constraints.' },
              { field: 'name',                type: 'string',  desc: 'Human-readable name of the landing station or PoP. Data and reference views write the two together code-first — "PALI - Pali Cable Station" — so the identifier is always visible, never just the name.' },
              { field: 'country',             type: 'ISO-2',   desc: 'Country code — used for country-level hard constraints (must_avoid / must_include).' },
              { field: 'type',                type: 'enum',    desc: 'landing_station | primary_pop | secondary_pop | extension_pop | branching_unit. Drives map icon size and colour (CLS largest/orange → BU smallest/amber). BUs are traversed but never shown as endpoints.' },
              { field: 'lat / lng',           type: 'float',   desc: 'Coordinates for map rendering and nearest-node distance lookups. Accepts "lat, lng" paste directly into either field.' },
              { field: 'owner / trading_name',type: 'string',  desc: 'Infrastructure owner (e.g. Telstra, Equinix, PLDT) and commercial trading name shown in node info panels and Node Search results.' },
              { field: 'city / street_address',type: 'string', desc: 'Physical location fields — shown in the node info panel and included in bulk CSV export.' },
              { field: 'verification_status', type: 'enum',    desc: 'draft | under_verification | verified. Colour-coded badge on every node row. Click the badge to change status directly without opening the edit form.' },
            ])}
            {entityCard('🔗', 'Segment', '#8b5cf6', [
              { field: 'id',                  type: 'string',  desc: 'Unique segment ID (e.g. EAC-2B2). Used in must_include / must_avoid segment constraints.' },
              { field: 'system_id',           type: 'string',  desc: 'Parent cable system. Links to system-level constraints and commercial margin scoring.' },
              { field: 'type',                type: 'enum',    desc: 'wet | terrestrial. Wet hops and terrestrial hops are counted separately for diversity and hop limits.' },
              { field: 'length_km',           type: 'float',   desc: 'Physical distance used as primary graph edge weight and to compute total route km.' },
              { field: 'latency',             type: 'float ms',desc: 'One-way propagation delay. Summed across all route segments to compute end-to-end RTD.' },
              { field: 'reliability',         type: 'float',   desc: 'Segment availability (0–1). Multiplied across the path for end-to-end availability score.' },
              { field: 'ownership',           type: 'enum',    desc: 'owned | iru | consortium | integrated_lit_lease | offnet_resell | leasable | target. Drives commercial margin scoring and, per cable, the cable type. leasable = Available but not contracted. target = Prospective Cable: no rights held, excluded from route search unless asked, used for demand modelling.' },
              { field: 'design_capacity_per_fp_t', type: 'float Tbps', desc: 'Optional design capacity per fibre pair for this segment. Blank uses the cable system\'s value; it converts fibre pairs to Gbps and back in the demand views.' },
              { field: 'waypoints',           type: '[lat,lng][]', desc: 'Optional list of points the cable actually passes through. Without them a segment is drawn as a straight line between its two endpoints — fine for a subsea crossing, wrong for a cross-country backhaul, which is why Australia\'s long-haul terrestrial segments now follow their real highway corridors instead of cutting across the Great Australian Bight or the Gulf of Carpentaria.' },
              { field: 'rfs_status',          type: 'enum',    desc: 'in_service | planned. Whether the segment is live today or a future build. Everything in the dataset today is in_service.' },
              { field: 'rfs_quarter',         type: 'string',  desc: 'When a planned segment is expected to enter service, as a quarter ("2027-Q3"). Required when rfs_status is planned, and must be empty otherwise.' },
              { field: 'eol_status',          type: 'enum',    desc: 'active | eol. The mirror of rfs_status: whether the segment runs indefinitely, or is scheduled to be decommissioned. Everything in the dataset today is active.' },
              { field: 'eol_quarter',         type: 'string',  desc: 'The quarter a retiring segment is switched off, as "2029-Q1" — it stays usable to the last day of that quarter. Required when eol_status is eol, and empty otherwise.' },
              { field: 'verification_status', type: 'enum',    desc: 'draft | under_verification | verified. Click the badge in any segment row to update status directly.' },
            ])}
            {entityCard('🌊', 'Cable System', t.green, [
              { field: 'id',          type: 'string', desc: 'System identifier (e.g. EAC, AAG, C2C). Used in must_include / must_avoid systems constraints.' },
              { field: 'name',        type: 'string', desc: 'Display name shown in route cards, system viewer and constraint pickers.' },
              { field: 'margin',      type: 'float',  desc: 'Commercial margin score (1–10). Combined with per-segment ownership weight to rank route attractiveness.' },
              { field: 'rfs_status',  type: 'enum',   desc: 'in_service | planned — the same Ready for Service status a segment carries, at whole-system level for a cable still under construction.' },
              { field: 'rfs_quarter', type: 'string', desc: 'Target service quarter for a planned system ("2027-Q3"). Shown as an "RFS" badge against the system wherever it appears, including a node\'s Full View.' },
              { field: 'eol_status',  type: 'enum',   desc: 'active | eol — whether the whole cable is scheduled for decommissioning. It acts as a ceiling on every segment it owns: no segment outlives its cable.' },
              { field: 'eol_quarter', type: 'string', desc: 'The quarter the system is retired ("2029-Q1"). Every segment on the cable becomes unroutable for any service date after the last day of that quarter.' },
              { field: 'fiber_pair_count', type: 'int', desc: 'Fibre pairs on the cable. With design_capacity_per_fp_t (Tbps per pair) it lets demand in fibre pairs and in Gbps be compared. consortium_owners is a list of names.' },
              { field: 'confidential', type: 'bool', desc: 'InfraDev NDA: a confidential cable is hidden from everyone without InfraDev NDA and known by its code_name. Only InfraDev NDA can set them. The cable type itself is not stored — it is derived from the segments\' ownership.' },
            ])}
          </div>
        </div>

        {/* Ready for Service */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Service Life — Ready for Service & End of Life</div>
          <div style={{ ...card() as React.CSSProperties, borderLeft: `4px solid ${t.orange}`, paddingLeft: 16 }}>
            <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 14px' }}>
              Customers buy against a service date, not against today's network. A deal signed this quarter for a circuit in service eighteen months' time can legitimately ride a cable that has not been laid yet — and must not ride one that is being switched off before then. Every cable system and every segment therefore carries both ends of its own life: when it enters service, and when it leaves.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
              {[
                { badge: 'IN SERVICE', color: t.green, title: 'Live today',
                  desc: 'The default, and what everything in the dataset is today. The asset is commissioned and carrying traffic — a route across it can be sold for delivery now.' },
                { badge: 'PLANNED', color: t.orange, title: 'Future build',
                  desc: 'Recorded against a target quarter — 2027-Q3 and the like. The quarter is mandatory for a planned asset and must be blank for a live one, so "planned, date unknown" can never be entered by accident.' },
                { badge: 'ACTIVE', color: t.green, title: 'No retirement date',
                  desc: 'The End of Life default. The asset runs indefinitely as far as the data knows, and no future date will ever remove it from a search.' },
                { badge: 'EOL', color: t.red, title: 'Scheduled for retirement',
                  desc: 'Recorded against the quarter the cable is switched off. It stays fully usable to the last day of that quarter and disappears from every view dated after it.' },
              ].map(({ badge, color, title, desc }) => (
                <div key={badge} style={{ background: t.bgBase, borderRadius: 8, padding: '12px 14px', border: `1px solid ${color}44` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 9, fontWeight: 800, padding: '2px 7px', borderRadius: 4, background: color + '22', color, border: `1px solid ${color}55`, letterSpacing: '0.06em' }}>{badge}</span>
                    <span style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{title}</span>
                  </div>
                  <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.55 }}>{desc}</div>
                </div>
              ))}
            </div>
            <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.6, marginBottom: 12 }}>
              Set it in Ref Data on the segment and cable system forms, or on a segment you create in the Network Editor. A planned system shows an amber <strong style={{ color: t.text }}>RFS</strong> badge with its quarter wherever the system is listed, including in a node's Full View.
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: t.bgDeep, border: `1px solid ${t.orange}33`, marginBottom: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: t.orange, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 6 }}>How the four fields resolve to one answer</div>
              <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.65, marginBottom: 8 }}>
                Both dates live on the segment and on its parent cable system, and the two are combined before anything is filtered — a segment is never judged on its own row alone.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {[
                  ['Effective RFS = the LATER of the two', 'The system is a floor. A segment cannot enter service before the cable it belongs to, so a 2027-Q1 segment on a 2028-Q2 system is available from 2028-Q2.'],
                  ['Effective EOL = the EARLIER of the two', 'The system is a ceiling. A segment cannot outlive its cable, so a segment with no retirement date on a system retiring in 2029-Q1 goes with it.'],
                  ['A quarter resolves to its LAST day', '"2027-Q2" is 30 June 2027 for both dates. RFS promises service by the end of a quarter; a cable retiring in a quarter is usable to the end of it.'],
                  ['Routable = built AND not retired', 'Both tests are applied, everywhere. A segment that fails either one is absent from the map, from route search, from City Pairs and from Country Viewer alike.'],
                  ['A date nobody knows is not a yes', 'A planned row with a missing or malformed quarter is treated as never in service; an EOL row the same way is treated as already gone. If we cannot tell when a cable is usable, we do not offer it.'],
                ].map(([title, desc]) => (
                  <div key={title} style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.55 }}>
                    <strong style={{ color: t.text }}>{title}</strong> — {desc}
                  </div>
                ))}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 8, background: t.bgDeep, border: `1px solid ${t.blue}33` }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: t.blue, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 6 }}>Where you use it — the Current vs Planned selector</div>
              <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.65 }}>
                These fields are not just reference data: they are what the <strong style={{ color: t.text }}>Current | Planned</strong> control at the top of the app acts on. Current means today; Planned takes one of the next eight quarters and shows everything in service by the end of it, today's live cables included; "»" applies no date filter at all. The choice governs the map, route search, City Pairs and Country Viewer together, and an amber banner names the active quarter until you go back to Current. The routing engine and the browser apply identical rules to identical fields, so the map can never draw a cable the search will not use.
              </div>
            </div>
          </div>
        </div>

        {/* Supporting tables */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Supporting Data Tables</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[
              { icon: '◈', name: 'Capacity', color: t.blue,
                fields: 'segment_id · total_capacity_t · available_capacity_t (Free) · reserved_capacity_t — Used = Total − Free − Reserved',
                role: 'Powers the capacity dashboard. Available Tbps at the bottleneck segment sets the est. capacity shown on each route card.' },
              { icon: '🚨', name: 'Outages', color: t.red,
                fields: 'segment_id · fault_id · fault_date · repair_start · estimated_repair_date · description · event_type',
                role: 'Flags affected segments on route cards with repair estimates. Drives the "UP" outage-push sort button. Shares its table with Planned Events below, distinguished by event_type — outages avoid route search, planned events never do.' },
              { icon: '🗓️', name: 'Planned Events', color: t.orange,
                fields: 'segment_id · fault_id · fault_date · planned_start · planned_end · description · event_type',
                role: 'Same table and fields as Outages (event_type=\'planned_event\'), with planned_start/planned_end in place of the repair window. Shown everywhere an outage is, with a quieter amber treatment — never affects route search, sorting or filtering.' },
              { icon: '⇄', name: 'Interconnect Rules', color: t.orange,
                fields: 'node_id · disallowed_pairs · allowed_pairs · no_handoff · allowed_handoff_segments',
                role: 'Four rule types per node: Disallowed Pair (two systems may not interconnect), Allowed Pair (only these systems may interconnect), No Handoff (node cannot be a circuit endpoint), Restricted Handoff Segments (only specific segments may terminate here). All are hard constraints applied before any route is returned.' },
              { icon: '📋', name: 'Solution Notes', color: '#89b4fa',
                fields: 'id · node_id | segment_id · category_id · title · text · severity · created_at',
                role: 'Persistent advisory notes raised against a specific node or segment — not project-specific. Captured once, visible on every route that includes that node or segment. Severity: Info / Warning / Critical.' },
              { icon: '🏷', name: 'Note Categories', color: '#a6e3a1',
                fields: 'id · label · applies_to (node|segment) · order',
                role: 'Configurable category taxonomy for Solution Notes. Separate category lists for nodes (e.g. Site Access, Handoff Notes, Customs/Regulatory) and segments (e.g. Landing Information, SLA/Protection, IRU/Lease Terms). Fully editable via Ref Data → Notes → Categories.' },
            ].map(({ icon, name, color, fields, role }) => (
              <div key={name} style={{
                ...card() as React.CSSProperties,
                display: 'grid', gridTemplateColumns: '140px 1fr 1fr', gap: 12,
                alignItems: 'start', padding: '12px 16px',
                borderLeft: `4px solid ${color}`,
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 16 }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: t.text }}>{name}</span>
                </div>
                <div style={{ fontSize: 10, color, fontFamily: 'monospace', lineHeight: 1.6 }}>{fields}</div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{role}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Solution Notes deep-dive */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Solution Notes — Knowledge Repository</div>
          <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.65, margin: '0 0 14px' }}>
            Solution Notes capture local expertise and operational context about specific nodes and segments — the kind of knowledge that lives in engineers' heads and gets lost when people move on. Notes are permanent reference data stored in the database, not linked to any project or circuit. They are raised once and automatically surfaced on every route that includes the relevant asset.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { title: 'Per-Node Note Categories', color: '#89b4fa', items: ['Site Access', 'Access Requirements', 'Meet Me Room', 'Colocation Terms', 'Equipment Notes', 'Backhaul Options', 'Commercial Guidance', 'Environmental Risk', 'Handoff Notes', 'Landing Party / CLS Op.', 'Power / Space', 'Competitor Presence', 'Floor / Rack', 'Legal / Import Duties', 'Other Operator Notes', 'SLA / Protection', 'Customs / Regulatory', 'Security Requirements', 'Monitoring / Alarms', 'Cross-Connect Info', 'Fibre Management', 'Key Contacts', 'Site Experts', 'Lead Time / Ordering', 'Lifespan Notes', 'Commissioning Notes', 'Cease / Exit Notes', 'Other'] },
              { title: 'Per-Segment Note Categories', color: '#a6e3a1', items: ['Fibre Pair Info', 'System Age / RFS', 'Landing Information', 'Ownership / Consortium', 'Route Notes', 'Commercial Terms', 'Capacity Notes', 'Restoration / Spares', 'Performance Notes', 'Regulatory / Licences', 'Fibre Operator', 'Burial / Route Protection', 'Maintenance Windows', 'Significant Faults', 'Known Issues', 'System Design', 'SLA / Protection', 'Diversity Notes', 'Latency Variance', 'IRU / Lease Terms', 'Repair History', 'Lifespan Notes', 'Cease / Exit Notes', 'Handback Conditions', 'Environmental Notes', 'Billing Notes', 'Other'] },
            ].map(({ title, color, items }) => (
              <div key={title} style={{ ...card() as React.CSSProperties, borderTop: `3px solid ${color}` }}>
                <div style={{ fontSize: 11, fontWeight: 700, color, marginBottom: 8 }}>{title}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {items.map(i => (
                    <span key={i} style={{ fontSize: 9, padding: '2px 6px', borderRadius: 10, background: color + '18', color, border: `1px solid ${color}33` }}>{i}</span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 10 }}>
            {[
              { sev: 'Info', color: '#89b4fa', desc: 'Background context, helpful tips, or general guidance that the architect should be aware of.' },
              { sev: 'Warning', color: '#fab387', desc: 'Something that requires attention — a process step, a restriction, or a cost/lead-time consideration.' },
              { sev: 'Critical', color: '#f38ba8', desc: 'A hard constraint or known issue that could block the deal — must be resolved before submission.' },
            ].map(({ sev, color, desc }) => (
              <div key={sev} style={{ ...card() as React.CSSProperties, borderLeft: `3px solid ${color}` }}>
                <div style={{ fontSize: 11, fontWeight: 700, color, marginBottom: 4 }}>{sev}</div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ ...card() as React.CSSProperties, background: t.bgDeep, padding: '14px 16px' }}>
            <div style={{ fontSize: 10, fontWeight: 700, color: t.blue, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 8 }}>Workflow</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {[
                ['1', 'Add a note', 'Go to Ref Data → Notes → Add note. Select whether it applies to a node or segment, pick the target from the dropdown, choose a category and severity, enter a title and description.'],
                ['2', 'Or add from a route', 'Open any route\'s Solution Notes overlay (📋 button on the route card). Click "+ Add Note" next to any node or segment — the Ref Data form opens pre-filled with that asset selected.'],
                ['3', 'Check your route', 'After a route search, look for the 📋 button on each route card. A blue illuminated badge means notes exist for at least one node or segment on that route. Click to open the full overlay.'],
                ['4', 'Review in route order', 'The overlay shows a metro-map of the route on the left with colour-coded severity indicators, and all notes listed in sequence on the right. Long notes collapse to 160 characters — click "Show more" to expand.'],
              ].map(([num, title, desc]) => (
                <div key={num} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <div style={{ width: 20, height: 20, borderRadius: '50%', background: t.blue, color: '#fff', fontSize: 10, fontWeight: 800, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{num}</div>
                  <div>
                    <span style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{title} — </span>
                    <span style={{ fontSize: 11, color: t.textMuted }}>{desc}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Today vs Tomorrow */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>Today vs Tomorrow — Data Sources</div>
          <div style={{ marginBottom: 10, fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>
            RouteBuilder already delivers commercial value from static, manually-curated data.
            The roadmap connects each field to the live operational system that will replace it.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {/* column headers */}
            <div style={{
              display: 'grid', gridTemplateColumns: '140px 1fr 1fr',
              gap: 12, padding: '6px 12px',
            }}>
              <div />
              <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: '0.1em', color: t.orange }}>TODAY — STATIC</div>
              <div style={{ fontSize: 9, fontWeight: 800, letterSpacing: '0.1em', color: t.green }}>TOMORROW — LIVE</div>
            </div>
            {todayTomorrowRow('Network Capacity', t.green,
              'Static table maintained manually — updated from network planning spreadsheets when capacity changes.',
              'Veritas inventory feed — total and available capacity per segment updated automatically as circuits are provisioned and released.')}
            {todayTomorrowRow('Segment Outages', t.red,
              'Entered in Ref Data by network ops when a fault is raised or repaired — either by hand, or in bulk via the Outage Parser (paste/upload the team\'s tracker; every row is matched to a segment for review).',
              'Telstra Service Management (TSM, powered by ServiceNow) — fault records pushed to RouteBuilder automatically on creation and status change.')}
            {todayTomorrowRow('Planned Events', t.orange,
              'Same Ref Data panel and Outage Parser as outages (a mode toggle picks Planned Events), kept structurally distinct — never affects route search, only ever informational.',
              'Same TSM feed, distinguished by record type — a scheduled change record flows in as a Planned Event rather than a live fault.')}
            {todayTomorrowRow('Latency / RTD', t.blue,
              'Static values from completed engineering RTD tests — the current distance-based propagation estimate is a temporary placeholder.',
              'NMS (Network Management System) — measured round-trip delay per segment in real time, reflecting actual fibre path and amplifier latency.')}
            {todayTomorrowRow('Node & Segment IDs', '#8b5cf6',
              'Sourced primarily from the Global PoP List with supplementary engineering data — maintained in PostgreSQL and updated when topology changes.',
              'Network inventory database remains the source of truth; future integration auto-syncs new nodes and segments on commissioning.')}
            {todayTomorrowRow('Margin Scores', t.orange,
              'Manual commercial weights set by the commercial team — reviewed periodically.',
              'Pricing engine integration — margin auto-derived from live IRU/lease cost data and commercial agreements.')}
          </div>
        </div>

        {/* Pipeline */}
        <div style={{ marginBottom: 28 }}>
          <div style={sectionLabel}>How It All Comes Together</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {[
              { icon: '🏗', color: t.blue,     title: 'Graph Build',            desc: 'On startup, the backend loads all Nodes and Segments from PostgreSQL and builds a weighted NetworkX graph. Edge weights incorporate length, latency, reliability and ownership.' },
              { icon: '⚖️', color: t.orange,   title: 'Constraint Resolution',  desc: 'When a search request arrives, must_include / must_avoid IDs (nodes, segments, systems, countries) are resolved against the live node and segment dataset.' },
              { icon: '◈',  color: t.green,    title: 'Capacity Overlay',        desc: 'Each segment\'s capacity splits into Free, Reserved (held for a customer, project or restoration but not carrying traffic) and Used, adding up to Total. Route search, capacity sorting and the low-capacity filter use Free only; cable views show the full split.' },
              { icon: '🚨', color: t.red,      title: 'Outage Flagging',         desc: 'Each path is checked against the Outages table. Affected routes receive an outage badge and can be pushed to the bottom of results by the UP sort. Planned Events are checked and shown the same way, with a quieter amber badge — but never filtered, sorted or excluded, since the work has not happened yet.' },
              { icon: '$',  color: '#8b5cf6',  title: 'Margin Scoring',          desc: 'Each segment\'s ownership type and its parent system\'s margin score are combined to compute a weighted route margin (1–10) — the commercial attractiveness indicator.' },
            ].map(({ icon, color, title, desc }) => (
              <div key={title} style={{
                ...card() as React.CSSProperties,
                display: 'flex', gap: 12, alignItems: 'flex-start',
                padding: '12px 14px', borderLeft: `4px solid ${color}`,
              }}>
                <span style={{ fontSize: 18, flexShrink: 0, marginTop: 1 }}>{icon}</span>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: t.text, marginBottom: 4 }}>{title}</div>
                  <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>{desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
          <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · Data Model</div>
        </div>
    </div>
  )
  if (page === 4 && !printAll) return dataModel

  // ── Page 5: Customer Solution Projects ────────────────────────────────────
  // Static content page walking through the customer-solution-project
  // workflow (circuits, A/Z-end enrichment, SLD export).
  const projectsGuide = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

      {/* Hero */}
      <div style={{
        background: 'linear-gradient(135deg, #0c1a35 0%, #0e3052 60%, #0a4a6e 100%)',
        borderRadius: 16, padding: '40px 36px', marginBottom: 28, color: '#fff',
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -50, top: -50, width: 240, height: 240, borderRadius: '50%', background: 'rgba(14,165,233,0.06)' }} />
        <div style={{ fontSize: 10, fontWeight: 700, color: 'rgba(125,211,252,0.8)', letterSpacing: '0.12em', textTransform: 'uppercase' as const, marginBottom: 8 }}>
          CUSTOMER SOLUTION PROJECTS
        </div>
        <h1 style={{ margin: '0 0 12px', fontSize: 28, fontWeight: 900, lineHeight: 1.1 }}>
          From Route Design to<br />Customer-Ready Delivery
        </h1>
        <p style={{ margin: '0 0 20px', fontSize: 13, color: 'rgba(186,230,255,0.85)', lineHeight: 1.7, maxWidth: 580 }}>
          Customer Solution Projects turn one or more route designs into a complete, enriched solution package — ready for a technical handoff, formal quotation, or straight-line diagram delivery to the customer.
        </p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' as const }}>
          {[
            { icon: '📁', label: 'Project Management' },
            { icon: '📡', label: 'Circuit Enrichment' },
            { icon: '📄', label: 'Customer SLD Export' },
            { icon: '🔒', label: 'Confidential by Default' },
          ].map(({ icon, label }) => (
            <div key={label} style={{ background: 'rgba(255,255,255,0.07)', borderRadius: 8, padding: '7px 14px', border: '1px solid rgba(255,255,255,0.1)', fontSize: 11, color: 'rgba(210,240,255,0.9)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{icon}</span>{label}
            </div>
          ))}
        </div>
      </div>

      {/* User Journey scenario */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>Example User Journey</div>
        <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 12, padding: '20px 22px', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <div style={{ width: 32, height: 32, borderRadius: '50%', background: '#0ea5e9', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15 }}>🏢</div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 800, color: t.text }}>Scenario: Nvidia Japan–Taiwan Protected EPL</div>
              <div style={{ fontSize: 10, color: t.textMuted }}>TSA receives a customer brief for a protected 100G EPL between Tokyo and Taipei</div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
            {([
              { phase: 'Day 1 — Intake', color: '#8b5cf6', steps: [
                'Account Manager shares opportunity brief: Nvidia, 100G EPL, Tokyo ↔ Taipei, 1+1 protected, low latency priority.',
                'TSA opens RouteBuilder and clicks the Mode banner → "Open a Project" → creates "Nvidia_JP-TW_EPL" with the customer and opportunity details.',
                'Project mode activates. The mode banner shows the project name at the top of every session.',
              ]},
              { phase: 'Day 1 — Route Design', color: t.blue, steps: [
                'TSA searches PoP Route Builder: Origin = TYO-EQX (Equinix TY4), Destination = TPE-CHT (Chief Telecom LY).',
                'Enables Diversity mode and sorts by Latency. Two route cards appear — worker via EAC, protect via APG.',
                'Clicks "Add Pair" → enters circuit label "NWD_Nvidia_100G_EPL_JPN-TWN". Both routes are saved to the project and auto-pinned — worker as "(Worker)", protect as "(Protect)".',
              ]},
              { phase: 'Day 2 — Enrichment', color: '#0ea5e9', steps: [
                'TSA opens the Enrich panel on the worker circuit. The traffic-light dot is red — nothing filled yet.',
                'Fills in: Service Type = "Ethernet Private Line (EPL)", Bandwidth = "100G LAN PHY (OTU4 – Layer 1)", Protection = "Unprotected (1+0)" (worker leg), Frame Size = "9200 bytes", L1 = "MACSec Transparent, LLF Enable".',
                'For A-End: Customer Site = "Equinix TY4", Address = "1-9-5 Otemachi…", Access Type = "X-Connect", Supplier = "Equinix", Arranged By = "Nvidia".',
                'For Z-End: Customer Site = "Chief Telecom LY Building", Address = "No. 250 Yangguang St…", Access Type = "X-Connect", Supplier = "Chief Telecom", Arranged By = "Nvidia".',
                'Traffic light turns green. Repeats for the protect circuit.',
              ]},
              { phase: 'Day 2 — Delivery', color: '#10b981', steps: [
                'TSA clicks ⬡ SLD → selects "Proposal" version → "Export PDF".',
                'A2 landscape PDF is generated: cover page with customer and opportunity metadata, then one page per circuit showing the node diagram, A/Z-End panels, and the full service + endpoint tables.',
                'TSA also clicks "Export DrawIO" for the Network Design team to customise icons and annotations in DrawIO/Visio before final delivery.',
                'PDF is attached to the Salesforce opportunity and sent to the AM for customer review.',
              ]},
            ] as { phase: string; color: string; steps: string[] }[]).map(({ phase, color, steps }) => (
              <div key={phase} style={{ borderLeft: `3px solid ${color}`, paddingLeft: 14 }}>
                <div style={{ fontSize: 10, fontWeight: 800, color, textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: 6 }}>{phase}</div>
                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 5 }}>
                  {steps.map((s, i) => (
                    <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                      <span style={{ fontSize: 9, fontWeight: 700, color, background: color + '22', borderRadius: 3, padding: '1px 5px', flexShrink: 0, marginTop: 1 }}>{i + 1}</span>
                      <span style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>{s}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Two-tier concept */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>Two Levels of SLD Output</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          {[
            {
              icon: '⚡',
              title: 'Quick SLD',
              sub: 'Built from route data only',
              color: t.blue,
              bullets: [
                'Generated instantly from any pinned route — no project needed',
                'Shows cable systems, nodes, segment lengths and latency',
                'Proportional segment layout, RTD arrow, node icons',
                'One page per pinned circuit — cover page with route summary',
                'Use for internal design reviews and feasibility checks',
              ],
              tag: 'Always Available',
            },
            {
              icon: '🎯',
              title: 'Customer SLD',
              sub: 'Enriched, branded, customer-ready',
              color: '#0ea5e9',
              bullets: [
                'Requires a Customer Solution Project with enriched circuits',
                'Adds A-End / Z-End site info, access type and supplier details',
                'Shows service type, bandwidth, protection and L1 settings',
                'Cover page includes customer name, opportunity ID, account manager',
                'Export as PDF (for delivery) or DrawIO XML (for custom editing)',
              ],
              tag: 'Requires Project',
            },
          ].map(({ icon, title, sub, color, bullets, tag }) => (
            <div key={title} style={{ background: t.bgCard, border: `2px solid ${color}`, borderRadius: 12, padding: '20px 20px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontSize: 22 }}>{icon}</span>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: t.text }}>{title}</div>
                    <div style={{ fontSize: 10, color: t.textMuted }}>{sub}</div>
                  </div>
                </div>
                <span style={{ fontSize: 9, fontWeight: 700, padding: '3px 8px', borderRadius: 10, background: color + '22', color, border: `1px solid ${color}55` }}>{tag}</span>
              </div>
              <ul style={{ margin: 0, paddingLeft: 16, listStyle: 'none', display: 'flex', flexDirection: 'column' as const, gap: 5 }}>
                {bullets.map((b, i) => (
                  <li key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                    <span style={{ color, flexShrink: 0, marginTop: 1 }}>›</span>{b}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      {/* Workflow */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>Step-by-Step Workflow</div>
        <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 0, position: 'relative' as const }}>
          <div style={{ position: 'absolute' as const, left: 13, top: 28, bottom: 28, width: 2, background: `linear-gradient(to bottom, #8b5cf6, ${t.blue}, #0ea5e9, #10b981)`, borderRadius: 1 }} />
          {([
            { num: '1', color: '#8b5cf6', icon: '📁', title: 'Create or Open a Project',
              desc: 'Click the Mode banner at the top of the left panel → "Open a Project". Create a new project with the customer name, opportunity ID, and account manager details, or select an existing one. The mode banner will show the project name for the rest of your session.' },
            { num: '2', color: t.blue, icon: '🔍', title: 'Search & Identify Routes',
              desc: 'Use PoP Route Builder or City Pairs to find the best worker and (if protected) protect routes. Enable Diversity mode for 1+1 protection. Sort by Latency, Hops, or Ownership as required. Use constraints to force or avoid specific nodes, segments and systems.' },
            { num: '3', color: t.blue, icon: '📌', title: 'Add Routes to the Project',
              desc: 'Click the 📁 "Add to Project" button on any route card, or "📁 Add Pair" on a diverse pair card. Enter a circuit label (e.g. "NWD_Nvidia_100G_EPL_JPN-TWN"). Both worker and protect routes are saved as a single circuit and auto-pinned — worker as "(Worker)", protect as "(Protect)".' },
            { num: '4', color: '#0ea5e9', icon: '✏️', title: 'Enrich Each Circuit',
              desc: 'Click the Enrich button (●) on a pinned circuit card. The traffic-light dot shows Red (nothing filled), Amber (some fields), or Green (complete). Fill in: Service Type, Bandwidth, Protection, Frame Size, L1 Settings. For each end: Customer Site name and address, Access Type (X-Connect, Local Loop, or Direct), Supplier, Arranged By, Interface type, and endpoint Protection scheme.' },
            { num: '5', color: '#10b981', icon: '📄', title: 'Export the Customer SLD',
              desc: 'When all circuits are green (fully enriched), click ⬡ SLD in the route card toolbar. Choose a version label (Proposal / Draft / Final). Click "Export PDF" for a customer-ready PDF, or "Export DrawIO" for an editable DrawIO / Visio XML file. The PDF includes a cover page and one diagram page per circuit, with full endpoint and service details.' },
          ] as { num: string; color: string; icon: string; title: string; desc: string }[]).map(({ num, color, icon, title, desc }, i) => (
            <div key={num} style={{ display: 'flex', gap: 16, paddingBottom: i < 4 ? 20 : 0, paddingLeft: 4 }}>
              <div style={{ width: 26, height: 26, borderRadius: '50%', flexShrink: 0, background: color, border: `2px solid ${color}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 800, color: '#fff', zIndex: 1 }}>{num}</div>
              <div style={{ ...card() as React.CSSProperties, flex: 1, padding: '12px 14px', marginBottom: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                  <span style={{ fontSize: 15 }}>{icon}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: t.text }}>{title}</span>
                </div>
                <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>{desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Tips & best practices */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>Tips & Best Practices</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          {([
            { icon: '🏷️', tip: 'Use consistent circuit label naming', detail: 'Follow the NWD format: NWD_<Customer>_<BW>_<ServiceType>_<AEnd>-<ZEnd>. This ensures the label flows cleanly into the SLD cover page and opportunity records.' },
            { icon: '🟢', tip: 'Aim for green before exporting', detail: 'The enrichment traffic light (Red/Amber/Green) on each pinned card tells you if the circuit is ready for customer delivery. Only circuits with all endpoint and service fields filled will show a complete Customer SLD.' },
            { icon: '🔄', tip: 'Projects persist between sessions', detail: 'Your project and all its circuits (including route snapshots) are saved to the database. Switch away and return anytime — circuits are auto-pinned when you re-enter project mode.' },
            { icon: '📋', tip: 'Export DrawIO for collaborative editing', detail: 'Use "Export DrawIO" when the network design team needs to annotate the SLD, adjust layouts, or add custom icons before final customer delivery. DrawIO files can also be opened in Visio.' },
            { icon: '⚡', tip: 'Use Quick SLD during feasibility', detail: 'Before a project is ready, use ⬡ SLD directly from the pin bar (without a project) for fast internal route diagrams during pre-sales or feasibility reviews.' },
            { icon: '🗂️', tip: 'One project per opportunity', detail: 'Create a separate project for each Salesforce opportunity. This keeps circuits, enrichment data, and SLD exports cleanly scoped to a single customer engagement.' },
          ] as { icon: string; tip: string; detail: string }[]).map(({ icon, tip, detail }) => (
            <div key={tip} style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, padding: '12px 14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 6 }}>
                <span style={{ fontSize: 14 }}>{icon}</span>
                <span style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{tip}</span>
              </div>
              <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{detail}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Project data model */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>What a Project Contains</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: t.text, marginBottom: 10 }}>Project Fields</div>
            {[
              ['Customer Name',       'The end customer for the solution'],
              ['Opportunity ID',      'CRM/Salesforce opportunity reference'],
              ['Opportunity Name',    'Brief description of the deal'],
              ['Account Manager',     'The relationship owner for this customer'],
              ['Solution Architect',  'Technical owner composing the solution'],
              ['Date Prepared',       'Solution package date for the cover page'],
              ['Visibility',         'Confidential (default) or Public'],
            ].map(([field, desc]) => (
              <div key={field as string} style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 8, padding: '6px 0', borderTop: `1px solid ${t.border}`, alignItems: 'baseline' }}>
                <code style={{ fontSize: 10, fontWeight: 700, color: t.blue, fontFamily: 'monospace' }}>{field}</code>
                <span style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</span>
              </div>
            ))}
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: t.text, marginBottom: 10 }}>Per-Circuit Fields</div>
            {[
              ['Service Type',   'EPL, EVPL, IPT, IPVPN, Wavelength…'],
              ['Bandwidth',      'Contracted bandwidth (e.g. 100G)'],
              ['Protection',     'Unprotected (1+0), Protected (1+1)…'],
              ['Frame Size',     'End-to-end MTU (e.g. 9200 bytes)'],
              ['L1 Settings',    'MACSec, LLF, OTN framing, etc.'],
              ['A-End / Z-End',  'Site, access type, supplier, interface'],
              ['Route Snapshot', 'Path captured at time of adding to project'],
            ].map(([field, desc]) => (
              <div key={field as string} style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 8, padding: '6px 0', borderTop: `1px solid ${t.border}`, alignItems: 'baseline' }}>
                <code style={{ fontSize: 10, fontWeight: 700, color: '#0ea5e9', fontFamily: 'monospace' }}>{field}</code>
                <span style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Endpoint enrichment */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>A-End / Z-End Technical Enrichment</div>
        <div style={{ ...card() as React.CSSProperties, padding: '20px 20px' }}>
          <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: '0 0 16px' }}>
            Each circuit endpoint captures the customer handoff details required to order and provision the physical access. These fields drive the A-End / Z-End information blocks on the Customer SLD.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
            {[
              { icon: '🔌', label: 'X-Connect',   desc: 'Cross-connect within a colocation facility. Records supplier and who arranges it (Customer or Telstra).' },
              { icon: '🏠', label: 'Local Loop',   desc: 'Last-mile access circuit to the customer premises. Records supplier and who is responsible for ordering.' },
              { icon: '⚡', label: 'Direct',       desc: 'Customer directly connected — no access component required.' },
              { icon: '🖥', label: 'Interface',    desc: 'Physical port type (e.g. 100GBase-LR4, SMF LC). Selected from the configurable interface reference table.' },
              { icon: '📍', label: 'Site Address', desc: 'Full customer premises address — appears on the SLD and used for local loop ordering.' },
              { icon: '🛡', label: 'Protection',   desc: 'End-point protection scheme — Unprotected (1+0), Protected (1+1), or Dual.' },
            ].map(({ icon, label, desc }) => (
              <div key={label} style={{ background: t.bgBase, borderRadius: 8, padding: '10px 12px', border: `1px solid ${t.border}` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                  <span style={{ fontSize: 14 }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: t.text }}>{label}</span>
                </div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* SLD config */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>SLD Display Configuration</div>
        <div style={{ ...card() as React.CSSProperties, padding: '18px 20px' }}>
          <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: '0 0 14px' }}>
            Each project has configurable SLD display settings. Defaults apply to all circuits; individual circuits can override these settings independently.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {[
              ['Round-Trip Delay',    'End-to-end RTD on diagram header'],
              ['Total Latency',       'One-way latency in summary bar'],
              ['Segment Latency',     'Per-segment latency labels'],
              ['Distance',           'Segment and total distances'],
              ['Ownership',          'Ownership badges on segments'],
              ['Availability',       'Segment and end-to-end availability'],
            ].map(([label, desc]) => (
              <div key={label as string} style={{ background: t.bgBase, borderRadius: 6, padding: '8px 10px', border: `1px solid ${t.border}` }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: t.green, marginBottom: 3 }}>{label}</div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.4 }}>{desc}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Footer */}
      <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · Customer Solution Projects</div>
      </div>
    </div>
  )
  if (page === 5 && !printAll) return projectsGuide

  // ── Page 6: Feature Backlog ────────────────────────────────────────────────
  // Unlike the other pages, this one is NOT purely static: it combines
  // hard-coded shipped/in-progress/backlog data (the three arrays just below)
  // with live, user-submitted feature requests fetched from the backend (see
  // the `page === 6` useEffect near the top of this component) and lets the
  // current user submit a new request via the controlled form further down
  // (`reqForm` state + `submitFeatureRequest`).

  /** Fixed list of categories offered in the feature-request form's dropdown; also used to group/label entries in the completed/in-development/backlog arrays below. */
  const FEATURE_CATEGORIES = [
    'Route Search & Discovery',
    'Manual Route Builder',
    'Country Explorer',
    'Network Visualization',
    'Data Management',
    'Customer Solutions & SLD',
    'Text Reading & Intelligence',
    'Integration & Data Feeds',
    'Reporting & Export',
    'UI/UX & Design',
    'Security & Access',
  ]

  /**
   * Hand-maintained catalogue of shipped features, one row per feature, each
   * tagged with a `category` from `FEATURE_CATEGORIES`. This is manually
   * kept in sync with reality (not derived from anything at build/runtime)
   * — rendered via `featureCard(..., 'completed', 'done')` further down.
   */
  const COMPLETED_FEATURES: { title: string; category: string; desc: string }[] = [
    { title: 'PoP Route Builder',             category: 'Route Search & Discovery',  desc: 'Graph-based engine finding optimal paths between any two network nodes, ranked by latency, hops, margin or capacity.' },
    { title: 'Diversity Pairs — Worker/Protect',category: 'Route Search & Discovery', desc: '1+1 diversity search returning matched worker/protect pairs with full flip capability.' },
    { title: 'Country & Node Constraints',    category: 'Route Search & Discovery',  desc: 'Must-avoid and must-include filtering on nodes, segments, systems and countries — hard exclusions from the graph.' },
    { title: 'On-Net/Off-Net Classification', category: 'Route Search & Discovery',  desc: 'Automatic ownership classification of routes with on-net percentage badge on every result card.' },
    { title: 'Margin Scoring',                category: 'Route Search & Discovery',  desc: 'Weighted commercial margin score (1–10) on every route based on segment ownership and cable system margin weights.' },
    { title: 'Sequential Segment Breakdown',  category: 'Route Search & Discovery',  desc: 'Segment breakdown rows ordered A→B→C along the route direction, matching the actual path traversal.' },
    { title: 'TSABuddy Route Assistant',      category: 'Text Reading & Intelligence', desc: 'Natural language route design, rule-based and live as you type (no AI service) — nodes, cities, systems, segments, countries, via / avoid, diversity, hop limits, optimise and sort.' },
    { title: 'Manual Route Builder',          category: 'Manual Route Builder',      desc: 'Expert hop-by-hop route construction on the live map with per-hop latency, distance and margin stats.' },
    { title: 'Node Code Search in RouteManual',category: 'Manual Route Builder',     desc: 'Search and display nodes by their canonical 4-char code (e.g. SGCH) throughout the manual builder interface.' },
    { title: 'Country Viewer',                category: 'Country Explorer',          desc: 'Highlight all cable systems and backhaul routes for any country on the live map with subsea/backhaul filter toggles.' },
    { title: 'Country Node Diagram',          category: 'Country Explorer',          desc: 'Schematic SVG topology diagram with orthogonal routing, colour-coded cables and 45° subsea stubs.' },
    { title: 'Node/Segment Info Panel',       category: 'Country Explorer',          desc: 'Click any node or segment in the diagram to open a detail panel with ID, type, ownership, latency and capacity.' },
    { title: 'City Pairs',                    category: 'Network Visualization',     desc: 'Fast subsea system itineraries between any two cities without a full route search.' },
    { title: 'Cable System Viewer',           category: 'Network Visualization',     desc: 'Toggle individual cable systems on the live map to inspect their routes and node coverage.' },
    { title: 'Node Search',                   category: 'Network Visualization',     desc: 'Find nodes by name, address or coordinates — with one-click set as origin or destination.' },
    { title: 'Segment Labels Toggle',         category: 'Network Visualization',     desc: 'Show segment IDs directly on the map for active and highlighted routes.' },
    { title: 'Capacity Dashboard',            category: 'Data Management',           desc: 'Full-network capacity view across all segments with utilisation colour-coding.' },
    { title: 'Live Outage Awareness',         category: 'Data Management',           desc: 'Active outage flagging on route cards with repair date estimates and outage-push sort.' },
    { title: 'Ref Data Management',           category: 'Data Management',           desc: 'Full CRUD for nodes, segments, systems, capacity, outages, interconnect rules and solution notes.' },
    { title: 'Bulk CSV Import/Export',        category: 'Data Management',           desc: 'Bulk import and export of all ref data entities via CSV including all fields.' },
    { title: 'Verification Status Badges',    category: 'Data Management',           desc: 'Draft / Under Verification / Verified status per node and segment — click badge to update inline.' },
    { title: 'Node Handoff Rules',            category: 'Data Management',           desc: 'Four hard-constraint rule types per node — Disallowed Pair, Allowed Pair, No Handoff, and Restricted Handoff Segments — applied as pre-filters before any route is returned.' },
    { title: 'Solution Notes — Knowledge Repository', category: 'Data Management',  desc: 'Permanent notes (site access, customs, SLA, IRU terms, handoff guidance, lifespan and more) attached to any node or segment, visible in a metro-map overlay on every route that includes that asset.' },
    { title: 'Planned Events',                category: 'Data Management',           desc: 'Future scheduled network works, captured alongside outages but kept structurally and visually distinct — never affects route search, sorting or filtering. Shown on route cards, segment breakdown, the diverse-route diagram and the live map (its own "Show Planned Events" toggle) with a deliberately quieter amber treatment than a current outage.' },
    { title: 'Outage Parser',              category: 'Data Management',           desc: 'Paste or upload an outage or planned-events table (text, CSV or XLSX — no AI) and every row is read by rule: the columns are mapped by header or by content (with a dropdown to correct any of them), dates, references and service impact are read from the cells, and each cable and segment description is matched to a real segment by cable, segment code and endpoint geography, then proposed for review with a green/amber/red confidence status. A mode toggle switches between Outages and Planned Events; "Accept All & Replace" is scoped to whichever type you read, so one never overwrites the other.' },
    { title: 'KML/KMZ Survey Import & Library',category: 'Data Management',           desc: 'Upload a carrier survey to replace a segment\'s waypoint-drawn guess with its real route, versioned with one-click rollback. KML Mode draws the surveyed path in place of the straight line; the Library tracks coverage with bulk delete and multi-select.' },
    { title: 'Flatten-and-Chop KML Import',   category: 'Data Management',           desc: 'For branching or messy cable files whose own placemark boundaries don\'t match where the network splits: flattens every point into one line by geometric proximity, plots it immediately, then chops it by clicking along it. Handles one physical run covering two segments and one segment built from two separate pieces.' },
    { title: 'RouteForecaster',               category: 'Customer Solutions & SLD',  desc: 'A separate application in the RouteSuite that turns CRM opportunities and early signals into a forecast of demand on this network: Dashboard, Map and Analytics, a Deals list with # Sol. and Top systems, and solutions with circuit options on real cables. See Demand Logic and Cables & Forecaster.' },
    { title: 'Staged Option Finder',          category: 'Customer Solutions & SLD',  desc: 'Finds circuit options for a solution without asking for a PoP: subsea landing station to landing station first, then the primary PoP and backhaul, then Search deeper on request, across Available, Prospective and InfraDev NDA tabs searched in the background. Options are different wet cores.' },
    { title: 'Solution Parser',               category: 'Text Reading & Intelligence', desc: 'Type a solution in plain words — places, size, protection, Lease or IRU, quarter, via / avoid — and see it built live. Rule-based, in the browser; a city ends at a landing station.' },
    { title: 'Cable Wizard & Cable Review',   category: 'Data Management',           desc: 'Four steps — Cable, Landings, Segments, Review — to build a new cable or review an existing one, saved as a draft, with estimated numbers flagged, server checks and one all-or-nothing publish. Opened from Reference Data, the Network Editor or RouteForecaster.' },
    { title: 'Cable Types & InfraDev NDA',    category: 'Security & Access',         desc: 'Every cable is Available · contracted, Available · leasable, Prospective (formerly Target Cable) or InfraDev NDA. Confidential cables and landings are hidden from everyone without InfraDev NDA, but their demand still counts.' },
    { title: 'Okta SSO (OIDC + PKCE)',        category: 'Security & Access',         desc: 'A second, complete authentication model selectable by one environment variable alongside the default shared admin key. Individual per-user sign-in via Okta\'s own hosted login; write access decided by Okta group membership, not a password anyone could leak. See docs/okta-setup.md.' },
    { title: 'Entra ID SSO (OIDC + PKCE)',    category: 'Security & Access',         desc: 'A third authentication model, alongside Okta and the default shared admin key — pick whichever your organisation already runs. Individual per-user sign-in via Microsoft Entra ID\'s own hosted login; write access decided by an Entra App Role, not a password anyone could leak. See docs/entra-setup.md.' },
    { title: 'Customer Solution Projects',    category: 'Customer Solutions & SLD',  desc: 'Full project management for customer solutions — circuits, enrichment, SLD export in one workflow.' },
    { title: 'A-End/Z-End Circuit Enrichment',category: 'Customer Solutions & SLD', desc: 'Per-endpoint technical detail including access type, supplier, interface and protection scheme.' },
    { title: 'Quick SLD Export',              category: 'Reporting & Export',        desc: 'Instant branded straight-line diagram from any pinned routes — choose version label (Proposal / Draft / Final) then export as PDF or DrawIO / Visio XML.' },
    { title: 'Customer SLD Export',           category: 'Reporting & Export',        desc: 'Customer-ready enriched SLD PDF with cover page, A/Z-End panels and DrawIO XML export option.' },
    { title: 'Theme Cycling',                 category: 'UI/UX & Design',            desc: 'Cycle through available colour themes (dark, light, and variants) via the top-right control button — map tiles update automatically.' },
    { title: 'Dark / Light Theme',            category: 'UI/UX & Design',            desc: 'Full dark and light theme support throughout the entire application.' },
    { title: 'Mobile-First Design',           category: 'UI/UX & Design',            desc: 'Full feature parity on phones and tablets — demo routes and answer customer questions from anywhere.' },
    { title: 'White Node Diagram Panel',      category: 'UI/UX & Design',            desc: 'Clean all-white panel for the country node diagram — no dark bands, muted professional colour palette.' },
    { title: 'Google Maps / Free Maps Toggle', category: 'UI/UX & Design',       desc: 'Admins can switch the live map\'s base layer between the free tiles (Esri, no key required) and Google Maps from Ref Data → Config, with a live status light confirming the chosen provider is actually reachable before you rely on it.' },
  ]

  /** Features currently being actively built. Rendered via `featureCard(..., 'in_development', 'dev')`. */
  const IN_DEV_FEATURES: { title: string; category: string; desc: string }[] = [
    { title: 'Feature Backlog & Requests', category: 'UI/UX & Design', desc: 'This page — product backlog visibility and user feature request submission.' },
  ]

  /** Hand-curated backlog items not yet started. Rendered via `featureCard(..., 'backlog', 'bl')`, alongside live user-submitted `featureRequests` rendered the same way (see the `if (page === 6)` JSX further down). */
  const BACKLOG_FEATURES: { title: string; category: string; desc: string }[] = [
    { title: 'Real-Time Capacity from Inventory',  category: 'Integration & Data Feeds', desc: 'Live capacity feed from Veritas inventory — total and available per segment updated as circuits are provisioned.' },
    { title: 'Automatic Outage Feed from TSM',     category: 'Integration & Data Feeds', desc: 'Fault records pushed automatically from Telstra Service Management (ServiceNow) on creation and status change.' },
    { title: 'Live Latency from NMS',              category: 'Integration & Data Feeds', desc: 'Real-time measured round-trip delay per segment from the Network Management System.' },
    { title: 'Live CRM Sync',                      category: 'Integration & Data Feeds', desc: 'RouteForecaster reads a weekly CRM export today. Still to build: a live sync, and linking route designs back to the CRM records.' },
    { title: 'Inventory Sync (Node/Segment IDs)',  category: 'Integration & Data Feeds', desc: 'Auto-sync new nodes and segments from the network inventory database on commissioning.' },
    { title: 'Quoting & Pricing Integration',      category: 'Customer Solutions & SLD', desc: 'Bridge margin scores to actual pricing outputs — indicative quotes directly from a route design.' },
    { title: 'Proactive Recommendations',          category: 'Text Reading & Intelligence', desc: 'TSABuddy and RouteForecaster proactively surface market intelligence and suggest better routes and cables — rule-based, no AI service.' },
    { title: 'Customer-Facing Self-Serve Portal',  category: 'UI/UX & Design',            desc: 'Enterprise customers explore routes, model options and initiate enquiries independently.' },
    { title: 'Network Health Dashboard',           category: 'Network Visualization',     desc: 'Real-time health view across the network with fault, utilisation and latency indicators.' },
    { title: 'Visio VSDX Export',               category: 'Reporting & Export',        desc: 'Export enriched SLDs directly as Visio VSDX files in addition to DrawIO XML — for teams working primarily in Visio.' },
    { title: 'Route Versioning & History',         category: 'Customer Solutions & SLD',  desc: 'Track changes to routes and circuits over time — compare versions and restore previous designs.' },
    { title: 'Pricing Engine Integration',         category: 'Route Search & Discovery',  desc: 'Auto-derive margin from live IRU/lease cost data and commercial agreements.' },
  ]

  /**
   * Submits the current `reqForm` (title/description/category) as a new
   * feature request via the backend API, on the Feature Backlog page.
   *
   * Flow:
   *  1. Client-side guard — bails silently if title is blank/whitespace-only
   *     or no category was chosen (the submit button is also disabled in
   *     that case, so this is a defence-in-depth check, not the primary UX).
   *  2. Sets `reqSubmitting` so the button can show a "Submitting…" state.
   *  3. POSTs the form via `api.createFeatureRequest`, and on success:
   *     appends the server's returned record (with its assigned id) to the
   *     local `featureRequests` list so it appears immediately without a
   *     refetch, clears the form, and flips `reqDone` on for a transient
   *     success message that auto-hides itself after 4 seconds.
   *  4. On failure, the error is deliberately swallowed (`catch { /* ignore
   *     *\/ }`) — the form simply stays filled in and not marked done, so
   *     the user can see nothing happened and retry; there's no error UI.
   *  `setReqSubmitting(false)` runs unconditionally after the try/catch so
   *  the button unlocks whether the request succeeded or failed.
   */
  async function submitFeatureRequest() {
    if (!reqForm.title.trim() || !reqForm.category) return
    setReqSubmitting(true)
    try {
      const created = await api.createFeatureRequest(reqForm)
      setFeatureRequests(prev => [...prev, created])
      setReqForm({ title: '', description: '', category: '' })
      setReqDone(true)
      setTimeout(() => setReqDone(false), 4000)
    } catch { /* ignore */ }
    setReqSubmitting(false)
  }

  /** Theme colour keyed by feature status, used for the status badge background/text in `featureCard`. */
  const statusColor = { backlog: t.textFaint, in_development: t.orange, completed: t.green }

  /**
   * Renders one feature-catalogue card (title, category badge coloured by
   * `status`, description). `extra` is appended to `title` to form the React
   * `key` — needed because the same feature title could theoretically repeat
   * across different source arrays/status buckets, and a user-submitted
   * `FeatureRequest`'s `id` is passed as `extra` to guarantee uniqueness for
   * those entries specifically.
   */
  const featureCard = (title: string, category: string, desc: string, status: 'completed' | 'in_development' | 'backlog', extra?: string) => (
    <div key={title + extra} style={{
      background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 8,
      padding: '11px 13px', display: 'flex', flexDirection: 'column' as const, gap: 5,
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: t.text, lineHeight: 1.3, flex: 1 }}>{title}</div>
        <span style={{
          fontSize: 8, fontWeight: 800, padding: '2px 6px', borderRadius: 3, flexShrink: 0,
          background: statusColor[status] + '22', color: statusColor[status],
          border: `1px solid ${statusColor[status]}44`, letterSpacing: '0.06em', textTransform: 'uppercase' as const,
        }}>{category}</span>
      </div>
      <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
    </div>
  )

  // The Feature Backlog page itself (page 6): completed / in-development /
  // backlog feature lists (from the arrays above) plus the live
  // `featureRequests` fetched from the backend, all rendered through
  // `featureCard`, and the controlled feature-request submission form
  // wired to `reqForm` state and `submitFeatureRequest`.
  const backlogPage = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

      {/* Hero */}
      <div style={{
        background: 'linear-gradient(135deg, #0c1a35 0%, #1a2e5a 60%, #1e3a6e 100%)',
        borderRadius: 12, padding: '36px 36px 32px', marginBottom: 28,
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -40, top: -40, width: 200, height: 200, borderRadius: '50%', background: 'rgba(99,102,241,0.07)' }} />
        <div style={{ fontSize: 10, fontWeight: 700, color: 'rgba(147,197,253,0.8)', letterSpacing: '0.12em', textTransform: 'uppercase' as const, marginBottom: 8 }}>PRODUCT ROADMAP</div>
        <div style={{ fontSize: 30, fontWeight: 800, color: '#fff', lineHeight: 1.1, marginBottom: 10 }}>
          Feature Backlog
        </div>
        <p style={{ fontSize: 13, color: 'rgba(160,190,240,0.85)', maxWidth: 540, lineHeight: 1.7, margin: '0 0 20px' }}>
          Everything we have built, what is in progress, and what is planned next.
          Use the form below to submit a feature request — it will appear in the backlog immediately.
        </p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' as const }}>
          {[
            { num: COMPLETED_FEATURES.length, label: 'Completed', color: t.green },
            { num: IN_DEV_FEATURES.length,    label: 'In Development', color: t.orange },
            { num: BACKLOG_FEATURES.length + featureRequests.length, label: 'In Backlog', color: '#6366f1' },
          ].map(({ num, label, color }) => (
            <div key={label} style={{ background: 'rgba(255,255,255,0.07)', borderRadius: 8, padding: '8px 16px', border: '1px solid rgba(255,255,255,0.1)' }}>
              <div style={{ fontSize: 22, fontWeight: 800, color, lineHeight: 1 }}>{num}</div>
              <div style={{ fontSize: 10, color: 'rgba(200,220,255,0.75)', marginTop: 2 }}>{label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* ── In Development ── */}
      <div style={{ marginBottom: 28 }}>
        <div style={{ ...sectionLabel, color: t.orange } as React.CSSProperties}>
          In Development ({IN_DEV_FEATURES.length})
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8 }}>
          {IN_DEV_FEATURES.map(f => featureCard(f.title, f.category, f.desc, 'in_development', 'dev'))}
        </div>
      </div>

      {/* ── Backlog ── */}
      <div style={{ marginBottom: 28 }}>
        <div style={{ ...sectionLabel, color: '#6366f1' } as React.CSSProperties}>
          Backlog ({BACKLOG_FEATURES.length + featureRequests.length})
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8 }}>
          {BACKLOG_FEATURES.map(f => featureCard(f.title, f.category, f.desc, 'backlog', 'bl'))}
          {featureRequests.map(r => featureCard(r.title, r.category, r.description, 'backlog', r.id))}
        </div>
      </div>

      {/* ── Request a Feature ── */}
      <div style={{ marginBottom: 28 }}>
        <div style={sectionLabel as React.CSSProperties}>Request a Feature</div>
        <div style={{
          ...card() as React.CSSProperties,
          borderLeft: `4px solid ${t.blue}`, paddingLeft: 16,
        }}>
          <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: '0 0 16px' }}>
            Have an idea? Tell us what you need. Submitted requests go straight to the backlog above.
          </p>
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, color: t.textFaint, letterSpacing: '0.08em', textTransform: 'uppercase' as const, marginBottom: 5 }}>Title *</div>
                <input
                  value={reqForm.title}
                  onChange={e => setReqForm(p => ({ ...p, title: e.target.value }))}
                  placeholder="e.g. Export route to CSV"
                  style={{
                    width: '100%', boxSizing: 'border-box' as const,
                    background: t.bgBase, border: `1px solid ${t.border}`, borderRadius: 6,
                    color: t.text, fontSize: 12, padding: '7px 10px', outline: 'none', fontFamily: 'inherit',
                  }}
                />
              </div>
              <div>
                <div style={{ fontSize: 9, fontWeight: 700, color: t.textFaint, letterSpacing: '0.08em', textTransform: 'uppercase' as const, marginBottom: 5 }}>Category *</div>
                <select
                  value={reqForm.category}
                  onChange={e => setReqForm(p => ({ ...p, category: e.target.value }))}
                  style={{
                    width: '100%', boxSizing: 'border-box' as const,
                    background: t.bgBase, border: `1px solid ${t.border}`, borderRadius: 6,
                    color: reqForm.category ? t.text : t.textFaint, fontSize: 12, padding: '7px 10px', fontFamily: 'inherit',
                  }}
                >
                  <option value="">Select a category…</option>
                  {FEATURE_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>
            <div>
              <div style={{ fontSize: 9, fontWeight: 700, color: t.textFaint, letterSpacing: '0.08em', textTransform: 'uppercase' as const, marginBottom: 5 }}>Description</div>
              <textarea
                value={reqForm.description}
                onChange={e => setReqForm(p => ({ ...p, description: e.target.value }))}
                placeholder="What would this feature do? Who would use it and why?"
                rows={3}
                style={{
                  width: '100%', boxSizing: 'border-box' as const, resize: 'vertical' as const,
                  background: t.bgBase, border: `1px solid ${t.border}`, borderRadius: 6,
                  color: t.text, fontSize: 12, padding: '7px 10px', outline: 'none', fontFamily: 'inherit', lineHeight: 1.5,
                }}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              {/* Button is disabled while a submit is in flight OR the
                  required fields (title, category) aren't filled — mirroring
                  the same guard at the top of submitFeatureRequest() as a
                  belt-and-braces UX affordance. The grey/blue styling below
                  intentionally re-checks only the required-fields part (not
                  reqSubmitting) so the button still looks "active" (blue)
                  while a valid submission is in progress, just unclickable. */}
              <button
                onClick={submitFeatureRequest}
                disabled={reqSubmitting || !reqForm.title.trim() || !reqForm.category}
                style={{
                  padding: '8px 20px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 700,
                  background: (!reqForm.title.trim() || !reqForm.category) ? t.border : t.blue,
                  color: (!reqForm.title.trim() || !reqForm.category) ? t.textFaint : '#fff',
                  border: 'none', transition: 'all 0.15s', fontFamily: 'inherit',
                }}
              >
                {reqSubmitting ? 'Submitting…' : 'Submit Request'}
              </button>
              {/* Transient success confirmation — shown while reqDone is true, which
                  submitFeatureRequest() sets on success and clears again after 4s. */}
              {reqDone && (
                <span style={{ fontSize: 11, color: t.green, fontWeight: 600 }}>
                  ✓ Request added to backlog
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Completed ── */}
      <div style={{ marginBottom: 28 }}>
        <div style={{ ...sectionLabel, color: t.green } as React.CSSProperties}>
          Completed ({COMPLETED_FEATURES.length})
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8 }}>
          {COMPLETED_FEATURES.map(f => featureCard(f.title, f.category, f.desc, 'completed', 'done'))}
        </div>
      </div>

      {/* Footer */}
      <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · Feature Backlog</div>
      </div>
    </div>
  )
  if (page === 6 && !printAll) return backlogPage

  // ── Page 7: IT & Enterprise Readiness ─────────────────────────────────────
  // Static content page for IT/security stakeholders — deployment stack,
  // dependency list, auth model comparison, and a compliance-style
  // control-status table.
  const itPage = (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '0 16px 60px', fontFamily: 'system-ui, sans-serif', color: t.text }}>
      {!printAll && pageTabs}

      {/* Hero */}
      <div style={{
        background: 'linear-gradient(135deg, #0f1e3c 0%, #1e3a5f 60%, #1a4731 100%)',
        borderRadius: 12, padding: '44px 40px 40px', marginBottom: 28,
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -40, top: -40, width: 220, height: 220, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
        <div style={{ position: 'relative' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(134,239,172,0.8)', marginBottom: 10 }}>
            Internal IT · Productionisation Guide
          </div>
          <div style={{ fontSize: 36, fontWeight: 800, color: '#fff', lineHeight: 1.1, marginBottom: 8 }}>
            Route<span style={{ color: '#4ade80' }}>Builder</span> <span style={{ color: 'rgba(255,255,255,0.6)', fontWeight: 400 }}>for IT Teams</span>
          </div>
          <p style={{ fontSize: 14, color: 'rgba(185,245,210,0.85)', lineHeight: 1.7, maxWidth: 620, margin: '0 0 24px' }}>
            Everything you need to take RouteBuilder from prototype to a production-grade enterprise application —
            architecture, dependencies, security posture, hosting options, auth integration, and compliance alignment.
          </p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {['React 18 + TypeScript', 'FastAPI (Python)', 'PostgreSQL', 'Railway / Vercel', 'ISO 27001 Aligned'].map(b => (
              <span key={b} style={{ fontSize: 11, fontWeight: 700, padding: '5px 12px', borderRadius: 20, background: 'rgba(255,255,255,0.1)', color: 'rgba(220,255,235,0.9)', border: '1px solid rgba(255,255,255,0.15)', letterSpacing: '0.04em' }}>{b}</span>
            ))}
          </div>
        </div>
      </div>

      {/* Package inventories */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Software Bill of Materials</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>

          {/* Frontend */}
          <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, padding: '18px 20px' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 14 }}>Frontend (npm)</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${t.border}` }}>
                  <th style={{ textAlign: 'left', padding: '4px 6px', color: t.textFaint, fontWeight: 600 }}>Package</th>
                  <th style={{ textAlign: 'left', padding: '4px 6px', color: t.textFaint, fontWeight: 600 }}>Version</th>
                  <th style={{ textAlign: 'left', padding: '4px 6px', color: t.textFaint, fontWeight: 600 }}>Purpose</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['react', '18.x', 'UI framework'],
                  ['react-dom', '18.x', 'DOM renderer'],
                  ['typescript', '5.x', 'Type safety'],
                  ['vite', '5.x', 'Build tool / dev server'],
                  ['leaflet', '1.x', 'Interactive maps'],
                  ['react-leaflet', '4.x', 'React map bindings'],
                  ['@dnd-kit/core', '6.x', 'Drag-and-drop'],
                  ['file-saver', '2.x', 'Client-side file export'],
                  ['html2canvas', '1.x', 'PDF screenshot capture'],
                  ['jspdf', '2.x', 'PDF generation'],
                  ['papaparse', '5.x', 'CSV parsing'],
                ].map(([pkg, ver, purpose]) => (
                  <tr key={pkg} style={{ borderBottom: `1px solid ${t.border}22` }}>
                    <td style={{ padding: '5px 6px', fontFamily: 'monospace', color: t.blue }}>{pkg}</td>
                    <td style={{ padding: '5px 6px', color: t.textFaint }}>{ver}</td>
                    <td style={{ padding: '5px 6px', color: t.textMuted }}>{purpose}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Backend */}
          <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, padding: '18px 20px' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 14 }}>Backend (Python / pip)</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
              <thead>
                <tr style={{ borderBottom: `1px solid ${t.border}` }}>
                  <th style={{ textAlign: 'left', padding: '4px 6px', color: t.textFaint, fontWeight: 600 }}>Package</th>
                  <th style={{ textAlign: 'left', padding: '4px 6px', color: t.textFaint, fontWeight: 600 }}>Version</th>
                  <th style={{ textAlign: 'left', padding: '4px 6px', color: t.textFaint, fontWeight: 600 }}>Purpose</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['fastapi', '0.110+', 'REST API framework'],
                  ['uvicorn', '0.29+', 'ASGI server'],
                  ['pydantic', '2.x', 'Data validation / serialisation'],
                  ['psycopg2-binary', '2.9+', 'PostgreSQL driver'],
                  ['python-dotenv', '1.x', 'Env var loading'],
                  ['anthropic', '0.x (opt)', 'Retired: TSABuddy no longer calls an LLM'],
                  ['openai', '1.x (opt)', 'Retired with the old NLP endpoint'],
                  ['networkx', '3.x', 'Graph routing algorithms'],
                  ['shapely', '2.x', 'Geospatial geometry'],
                  ['pyproj', '3.x', 'Coordinate transforms'],
                  ['python-multipart', '0.0.9+', 'File upload support'],
                ].map(([pkg, ver, purpose]) => (
                  <tr key={pkg} style={{ borderBottom: `1px solid ${t.border}22` }}>
                    <td style={{ padding: '5px 6px', fontFamily: 'monospace', color: '#a78bfa' }}>{pkg}</td>
                    <td style={{ padding: '5px 6px', color: t.textFaint }}>{ver}</td>
                    <td style={{ padding: '5px 6px', color: t.textMuted }}>{purpose}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* External services */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>External Service Dependencies</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
          {[
            { icon: '🗄', name: 'PostgreSQL', tier: 'Required', color: '#3b82f6', desc: 'Primary data store. Falls back to JSON files if DATABASE_URL is absent (dev only — not suitable for production multi-user use).' },
            { icon: '🤖', name: 'No AI service needed', tier: 'None', color: '#8b5cf6', desc: 'TSABuddy and the Solution Parser are rule-based and run in the browser — no LLM, API key or external call. (The old NLP_ENABLED / API-key settings are no longer used.)' },
            { icon: '🔑', name: 'Okta / Microsoft Entra ID', tier: 'Recommended', color: '#f59e0b', desc: 'SSO / OIDC. Both built and selectable via AUTH_MODE — see the integration guide below. The default remains a single shared admin key (ADMIN_KEY): fail-closed, viewer vs admin, no per-user identity. Turn on either SSO mode before production launch for individual accountability.' },
            { icon: '📦', name: 'CDN / Static Hosting', tier: 'Required', color: '#10b981', desc: 'Frontend build artefacts are static files. Serve via Vercel, S3+CloudFront, or Nginx. No server-side rendering required.' },
          ].map(svc => (
            <div key={svc.name} style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, padding: '16px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <span style={{ fontSize: 20 }}>{svc.icon}</span>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>{svc.name}</div>
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: `${svc.color}22`, color: svc.color, border: `1px solid ${svc.color}44` }}>{svc.tier}</span>
                </div>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{svc.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Security posture */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Security Posture</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div style={{ background: '#1c1c2e', border: '1px solid #f38ba844', borderRadius: 10, padding: '18px 20px' }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#f38ba8', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Current State (Hardened Prototype)</div>
            {[
              ['✅', 'Fail-closed admin auth — writes are refused (503) if ADMIN_KEY is unset, never silently left open'],
              ['✅', 'Constant-time token comparison on admin auth — no timing side-channel'],
              ['✅', 'CORS correctly ordered as the outermost middleware — every response, including a blocked/erroring write, carries proper headers instead of surfacing as an opaque browser network error'],
              ['✅', 'Per-IP rate limiting on every public endpoint, with a bounded, self-cleaning bucket store'],
              ['✅', 'Request body cap enforced on bytes actually received — not spoofable via chunked transfer encoding'],
              ['✅', 'Content-Security-Policy + standard hardening headers (X-Frame-Options, X-Content-Type-Options, HSTS) on every response'],
              ['✅', 'SQL identifier allowlisting on every dynamically-built query, values always parameterised'],
              ['✅', 'Docker images run as non-root, minimal build context — no test suite, .env or dev scripts shipped in the image'],
              ['✅', 'Dependencies patched — fastapi/starlette/pydantic upgraded, pip-audit clean, zero known CVEs'],
              ['✅', 'SonarQube max-pedantic scan (1,566 rules — 283 more than the tool\'s own default profile): Security A, Reliability A, 0 bugs, 0 vulnerabilities'],
              ['✅', 'Okta SSO (OIDC + PKCE) built and selectable via one env var, alongside the default API-key auth — see Auth Integration below and docs/okta-setup.md'],
              ['✅', 'Entra ID SSO (OIDC + PKCE) built as a third selectable mode, sharing its backend JWT verification with Okta — see Auth Integration below and docs/entra-setup.md'],
              ['⚠️', 'Both SSO modes verified by unit test against synthetic provider-shaped tokens, not yet against a live Okta org or Entra tenant — that first real login is IT\'s own step (docs/okta-setup.md §5 / docs/entra-setup.md §6)'],
              ['⚠️', 'Structured per-request access logging is in place (correlation ID, method/path/status/duration); a full before/after change-audit trail is not yet built'],
              ['⚠️', 'API keys in environment variables — adequate at current scale; a secrets manager is the target-state upgrade'],
              ['✅', 'HTTPS enforced on Railway / Vercel'],
              ['✅', 'No PII in the data model — customer name/contact fields removed entirely; only opportunity IDs and technical site data are retained'],
              ['✅', 'Input validation via Pydantic on all endpoints'],
            ].map(([icon, text]) => (
              <div key={text} style={{ display: 'flex', gap: 8, marginBottom: 6, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                <span>{icon}</span><span>{text}</span>
              </div>
            ))}
          </div>
          <div style={{ background: '#0f2018', border: '1px solid #a6e3a144', borderRadius: 10, padding: '18px 20px' }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#a6e3a1', marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Target State (Production)</div>
            {[
              ['✅', 'SSO via Entra ID / Okta (OIDC)'],
              ['✅', 'Role-based access: Viewer / Editor / Admin'],
              ['✅', 'Immutable audit log (who changed what, when — before/after values)'],
              ['✅', 'API keys stored in secrets manager (AWS Secrets Manager / Azure Key Vault)'],
              ['✅', 'WAF on public endpoints (rate limiting is already live in the app itself)'],
              ['✅', 'CORS locked to corporate domain only'],
              ['✅', 'CI-integrated quality gate — the SonarQube max-pedantic profile run automatically on every PR, not just on demand'],
              ['✅', 'Automated Dependabot / Snyk scanning in CI'],
              ['✅', 'Data classification label: Commercial Confidential'],
              ['✅', 'Penetration test prior to external exposure'],
              ['✅', 'Disaster recovery: DB snapshot + RTO < 4 h'],
            ].map(([icon, text]) => (
              <div key={text} style={{ display: 'flex', gap: 8, marginBottom: 6, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                <span>{icon}</span><span>{text}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Hosting options */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Hosting Options</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
          {[
            {
              icon: '🚀', label: 'Option A', title: 'Railway + Vercel', color: '#3b82f6',
              effort: 'Low', cost: '$20–$100/mo', time: '1–2 days',
              desc: 'Current setup. Railway hosts the FastAPI backend + Postgres; Vercel serves the static frontend. Zero-ops, auto-deploy on git push. Ideal for continued rapid iteration.',
              pros: ['Zero infrastructure management', 'Auto TLS, auto-scale', 'Deploy in minutes', 'Free tier for low traffic'],
              cons: ['Data leaves on-prem', 'Limited compliance controls', 'Vendor lock-in'],
            },
            {
              icon: '☁️', label: 'Option B (Recommended)', title: 'AWS (ECS + RDS)', color: '#f59e0b',
              effort: 'Medium', cost: '$150–$400/mo', time: '2–4 weeks',
              desc: 'Container on ECS Fargate + RDS PostgreSQL in your AWS account. Full control over VPC, IAM, KMS, CloudTrail. Supports enterprise security requirements and ISO 27001 evidence.',
              pros: ['Data stays in your AWS account', 'Full IAM / KMS / CloudTrail', 'WAF + Shield available', 'VPC isolation', 'SOC 2 / ISO 27001 AWS services'],
              cons: ['Requires AWS expertise', 'More setup time', 'Higher baseline cost'],
            },
            {
              icon: '🏢', label: 'Option C', title: 'On-Premises / Private Cloud', color: '#8b5cf6',
              effort: 'High', cost: 'Infra cost + ops', time: '4–8 weeks',
              desc: 'Deploy on internal Kubernetes or VM fleet. Maximum data sovereignty. Suitable if data classification prohibits any cloud hosting or if integrating with internal network inventory systems.',
              pros: ['Full data sovereignty', 'No external dependencies', 'Integrate with internal APIs', 'Custom network controls'],
              cons: ['Full ops burden on IT', 'Slower to iterate', 'Requires container expertise'],
            },
          ].map(opt => (
            <div key={opt.title} style={{ background: t.bgCard, border: `1px solid ${opt.color}44`, borderRadius: 10, padding: '18px 20px' }}>
              <div style={{ fontSize: 10, fontWeight: 700, color: opt.color, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 4 }}>{opt.label}</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: t.text, marginBottom: 6 }}>{opt.icon} {opt.title}</div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: '0 0 12px' }}>{opt.desc}</p>
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                {[['Effort', opt.effort], ['Est. Cost', opt.cost], ['Setup', opt.time]].map(([k, v]) => (
                  <div key={k} style={{ background: `${opt.color}11`, border: `1px solid ${opt.color}33`, borderRadius: 6, padding: '4px 10px', fontSize: 10 }}>
                    <span style={{ color: t.textFaint }}>{k}: </span><span style={{ color: opt.color, fontWeight: 700 }}>{v}</span>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 10, color: t.textFaint, marginBottom: 4, fontWeight: 600 }}>PROS</div>
              {opt.pros.map(p => <div key={p} style={{ fontSize: 10, color: t.textMuted, marginBottom: 2 }}>✓ {p}</div>)}
              <div style={{ fontSize: 10, color: t.textFaint, marginBottom: 4, fontWeight: 600, marginTop: 8 }}>CONS</div>
              {opt.cons.map(c => <div key={c} style={{ fontSize: 10, color: t.textMuted, marginBottom: 2 }}>· {c}</div>)}
            </div>
          ))}
        </div>
      </div>

      {/* Auth integration */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Authentication Integration Guide</div>
        <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, padding: '18px 20px', marginBottom: 12, fontSize: 11, color: t.textMuted, lineHeight: 1.7 }}>
          RouteBuilder supports three auth models today, switched by one environment variable and never mixed:
          the default shared API key (<code>ADMIN_KEY</code>), real per-user Okta sign-in (<code>AUTH_MODE=okta</code>), or
          real per-user Microsoft Entra ID sign-in (<code>AUTH_MODE=entra</code>) — all three already built, not a
          recipe to follow. Pick whichever identity provider your organisation already runs; only one is ever
          active per deployment.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div style={{ background: '#0f2018', border: '1px solid #a6e3a166', borderRadius: 10, padding: '18px 20px' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 4 }}>🔐 Okta — built, not a recipe</div>
            <div style={{ fontSize: 10, fontWeight: 700, color: '#a6e3a1', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 14 }}>✅ Available now via AUTH_MODE=okta</div>
            {[
              'Standard OIDC Authorization Code + PKCE — no client secret ever exists (Okta app type: Single-Page Application)',
              'Backend independently verifies every request\'s token against Okta\'s own published signing keys — algorithm pinned, never trusts the frontend\'s word for who\'s signed in',
              'Write access decided by Okta group membership (OKTA_ADMIN_GROUP), fails closed if unset — never defaults to "everyone is admin"',
              '17 unit tests + a pedantic security scan (docs/okta-security-scan.md) — the one thing not yet done is a real login against a live Okta org, deliberately left to IT rather than pasting org credentials into a build session',
              'What IT actually does: docs/okta-setup.md — create one Okta app, add a groups claim, paste 6 non-secret values into 2 places, redeploy. No code.',
            ].map((step, i) => (
              <div key={i} style={{ display: 'flex', gap: 10, marginBottom: 8, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                <span style={{ width: 18, height: 18, borderRadius: '50%', background: '#a6e3a122', color: '#a6e3a1', fontSize: 10, fontWeight: 700, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✓</span>
                <span>{step}</span>
              </div>
            ))}
          </div>
          <div style={{ background: t.bgCard, border: '1px solid #0078d444', borderRadius: 10, padding: '18px 20px' }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 4 }}>🔷 Microsoft Entra ID — built, not a recipe</div>
            <div style={{ fontSize: 10, fontWeight: 700, color: '#0078d4', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 14 }}>✅ Available now via AUTH_MODE=entra</div>
            {[
              'Standard OIDC Authorization Code + PKCE — no client secret ever exists (Entra app registration platform: Single-page application)',
              'Backend independently verifies every request\'s token against Microsoft\'s own published signing keys — the SAME verification code Okta uses (app/auth/oidc.py), algorithm pinned, never trusts the frontend\'s word for who\'s signed in',
              'Write access decided by an Entra App Role (ENTRA_ADMIN_ROLE), fails closed if unset — never defaults to "everyone is admin". Uses App Roles rather than raw group membership on purpose: avoids Entra\'s 200-group "overage" limit, where a user in that many groups gets no usable groups claim at all',
              'Unit tests for the shared verifier plus Entra-specific settings loading, plus a pedantic security scan (docs/entra-security-scan.md) — the one thing not yet done is a real login against a live Entra tenant, deliberately left to IT rather than pasting org credentials into a build session',
              'What IT actually does: docs/entra-setup.md — register one app, expose an API scope, create an App Role, paste a handful of non-secret values into 2 places, redeploy. No code.',
            ].map((step, i) => (
              <div key={i} style={{ display: 'flex', gap: 10, marginBottom: 8, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                <span style={{ width: 18, height: 18, borderRadius: '50%', background: '#0078d422', color: '#0078d4', fontSize: 10, fontWeight: 700, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✓</span>
                <span>{step}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ISO 27001 */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>ISO 27001 Control Alignment</div>
        <div style={{ background: t.bgCard, border: `1px solid ${t.border}`, borderRadius: 10, overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
            <thead>
              <tr style={{ background: t.bgDeep }}>
                {['Control Domain', 'Control', 'Current Status', 'Action Required'].map(h => (
                  <th key={h} style={{ padding: '10px 14px', textAlign: 'left', color: t.textFaint, fontWeight: 700, fontSize: 10, letterSpacing: '0.06em', textTransform: 'uppercase' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[
                ['A.5 Policies', 'Information security policy', '⚠️ Partial', 'Add data classification policy covering RouteBuilder'],
                ['A.6 Org Controls', 'Roles and responsibilities', '⚠️ Partial', 'Define Owner, Admin, Editor, Viewer roles in RBAC'],
                ['A.8 Asset Mgmt', 'Inventory of assets', '✅ Done', 'SBOM captured in this guide — register in asset register'],
                ['A.9 Access Control', 'User access management', '⚠️ Partial', 'Okta and Entra ID SSO both built (AUTH_MODE=okta/entra) — individually-attributed sign-in and group/role-based write access are available; turning either on for real users is docs/okta-setup.md or docs/entra-setup.md, IT\'s own step'],
                ['A.9 Access Control', 'Privileged access', '⚠️ Partial', 'Okta/Entra mode ties write access to a named person via their Okta group or Entra App Role, not a shared secret — a per-change audit trail (who changed what, when) is still not built'],
                ['A.10 Cryptography', 'Encryption in transit', '✅ Done', 'HTTPS enforced on all current hosting tiers'],
                ['A.10 Cryptography', 'Encryption at rest', '⚠️ Partial', 'Enable RDS/Postgres encrypted storage (AWS option)'],
                ['A.12 Operations', 'Monitoring & logging', '❌ Missing', 'Implement structured API logging + alerting'],
                ['A.12 Operations', 'Vulnerability management', '⚠️ Partial', 'Enable Dependabot + schedule quarterly pen test'],
                ['A.12 Operations', 'Backup & recovery', '⚠️ Partial', 'Enable automated DB snapshots, test restore procedure'],
                ['A.13 Comms Security', 'Network access controls', '⚠️ Partial', 'Lock CORS to corporate domains; add WAF in production'],
                ['A.14 Dev Security', 'Secure development', '✅ Done', 'Pydantic validation on all inputs; no raw SQL'],
                ['A.16 Incident Mgmt', 'Incident response', '❌ Missing', 'Register app in incident response runbook'],
                ['A.18 Compliance', 'Privacy & data protection', '✅ Done', 'No PII in data model (network topology only)'],
              ].map(([domain, ctrl, status, action], i) => (
                <tr key={i} style={{ borderTop: `1px solid ${t.border}` }}>
                  <td style={{ padding: '9px 14px', color: t.textFaint, fontWeight: 600 }}>{domain}</td>
                  <td style={{ padding: '9px 14px', color: t.textMuted }}>{ctrl}</td>
                  <td style={{ padding: '9px 14px', color: status.includes('✅') ? '#a6e3a1' : status.includes('❌') ? '#f38ba8' : '#f9e2af' }}>{status}</td>
                  <td style={{ padding: '9px 14px', color: t.textMuted, fontSize: 10 }}>{action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 6-step productionisation process */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>6-Step Productionisation Roadmap</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
          {[
            { step: '01', title: 'Auth & Access Control', time: 'Okta or Entra: hours, not weeks', color: '#f38ba8',
              items: ['Okta AND Entra ID OIDC integrations already built — set AUTH_MODE=okta or AUTH_MODE=entra and follow the matching setup doc (docs/okta-setup.md / docs/entra-setup.md); pick whichever your org already runs', 'Viewer / Admin roles live today via Okta group membership or an Entra App Role; a third Editor tier would be new work', 'API endpoints already gated by auth_guard on every request in either SSO mode, not just writes', 'Both share the same backend JWT verification code (app/auth/oidc.py) — adding a third provider later would follow the same shape of work again'] },
            { step: '02', title: 'Hosting & Infrastructure', time: '1–2 weeks', color: '#f9e2af',
              items: ['Select hosting tier (Railway / AWS / On-prem)', 'Configure PostgreSQL with automated backups', 'Set up CI/CD pipeline (GitHub Actions)', 'Lock environment variables in secrets manager'] },
            { step: '03', title: 'Security Hardening', time: '1 week', color: '#fab387',
              items: ['Lock CORS to corporate domains', 'Add rate limiting to API', 'Enable Dependabot scanning', 'Review and rotate all API keys'] },
            { step: '04', title: 'Observability', time: '3–5 days', color: '#a6e3a1',
              items: ['Structured JSON logging on all API requests', 'Uptime monitoring (Uptime Robot / Datadog)', 'Error alerting to Slack / PagerDuty', 'DB slow-query monitoring'] },
            { step: '05', title: 'Testing & Validation', time: '1 week', color: '#89dceb',
              items: ['User acceptance testing with TSA team', 'Load test with k6 / Locust (target: 50 concurrent users)', 'Penetration test (internal or third party)', 'DR drill: restore from DB snapshot'] },
            { step: '06', title: 'Documentation & Handover', time: '3–5 days', color: '#b4befe',
              items: ['Register in asset inventory + CMDB', 'Runbook: startup, shutdown, disaster recovery', 'Onboarding guide for new editors', 'Schedule quarterly security review'] },
          ].map(s => (
            <div key={s.step} style={{ background: t.bgCard, border: `1px solid ${s.color}44`, borderRadius: 10, padding: '16px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <div style={{ width: 32, height: 32, borderRadius: '50%', background: `${s.color}22`, border: `2px solid ${s.color}66`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800, color: s.color, flexShrink: 0 }}>{s.step}</div>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>{s.title}</div>
                  <div style={{ fontSize: 10, color: t.textFaint }}>Est. {s.time}</div>
                </div>
              </div>
              {s.items.map(item => (
                <div key={item} style={{ display: 'flex', gap: 7, marginBottom: 5, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                  <span style={{ color: s.color, flexShrink: 0 }}>→</span><span>{item}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Footer */}
      <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · IT &amp; Enterprise Readiness</div>
      </div>
    </div>
  )
  if (page === 7 && !printAll) return itPage

  // ── Page 8: Algorithm Evaluation ──────────────────────────────────────────
  // Static content page documenting the built-in UAT test suite (the actual
  // suite/runner lives elsewhere in the app, opened via the "🧪 Algo Eval"
  // control-menu button) — what it tests, how to read results, and where run
  // history is stored (client-side, in the browser, per the copy below).
  const algoEvalPage = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

      {/* Hero */}
      <div style={{
        background: 'linear-gradient(135deg, #0d1f12 0%, #1a3a22 60%, #166534 100%)',
        borderRadius: 12, padding: '44px 40px 40px', marginBottom: 28,
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -40, top: -40, width: 200, height: 200, borderRadius: '50%', background: 'rgba(255,255,255,0.03)' }} />
        <div style={{ position: 'relative' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(134,239,172,0.8)', marginBottom: 10 }}>
            Internal QA — Not Customer Facing
          </div>
          <div style={{ fontSize: 32, fontWeight: 800, color: '#fff', lineHeight: 1.1, marginBottom: 8 }}>
            🧪 Algorithm Evaluation
          </div>
          <div style={{ fontSize: 15, color: 'rgba(187,247,208,0.9)', fontWeight: 500, marginBottom: 16, maxWidth: 520, lineHeight: 1.5 }}>
            A built-in UAT test suite that exercises the routing engine against defined scenarios — giving you a verifiable signal on algorithm correctness before demos, customer meetings, or data updates.
          </div>
          <p style={{ fontSize: 12, color: 'rgba(160,220,180,0.85)', maxWidth: 560, lineHeight: 1.7, margin: 0 }}>
            Open Algo Evaluation from the <strong style={{ color: '#86efac' }}>🧪 Algo Eval</strong> button in the top-right control menu.
            Press <strong style={{ color: '#86efac' }}>▶ Run All Tests</strong> to execute the full suite against the live API.
            Results persist in the browser across sessions — use the history dropdown to compare runs over time.
          </p>
        </div>
      </div>

      {/* What it tests */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>What It Tests</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
          {[
            { icon: '🔵', color: '#89b4fa', cat: 'Endpoint', desc: 'Basic A→B connectivity across all key corridors — Trans-Pacific, intra-Asia, AU domestic. A failure here is a fundamental data or graph connectivity issue.' },
            { icon: '🟢', color: '#a6e3a1', cat: 'Diversity', desc: 'Wet, full and terrestrial diversity checks. Verifies the diversity algorithm correctly separates routes at the submarine, segment and node levels.' },
            { icon: '🟡', color: '#f9e2af', cat: 'Constraint', desc: 'System include/exclude, node include/exclude, country exclusion, and forced waypoints. Validates every constraint type the UI exposes.' },
            { icon: '🟠', color: '#fab387', cat: 'Preference', desc: 'Latency budgets and wet-hop limits. Sanity-checks the latency model against known physical cable distances.' },
            { icon: '🟣', color: '#cba6f7', cat: 'Edge Case', desc: 'Impossible constraints, contradictory parameters, zero-hop limits. Verifies graceful error handling — no crashes, no infinite loops.' },
          ].map(({ icon, color, cat, desc }) => (
            <div key={cat} style={{ ...card() as object, borderLeft: `4px solid ${color}`, paddingLeft: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span style={{ fontSize: 16 }}>{icon}</span>
                <span style={{ fontSize: 13, fontWeight: 700, color }}>{cat}</span>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* How to interpret results */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Reading the Results</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
          {[
            { badge: '✅ PASS', color: '#a6e3a1', bg: '#0f2018', desc: 'All assertions for this test case passed. The algorithm returned the expected number of routes, respecting all constraints, within the specified bounds.' },
            { badge: '❌ FAIL', color: '#f38ba8', bg: '#2a0c0c', desc: 'One or more assertions failed. Check the assertion detail panel for the specific failure message. May indicate a data issue, a graph connectivity gap, or an algorithm regression.' },
            { badge: '⚠️ KNOWN LIMIT', color: '#f9e2af', bg: '#251a00', desc: 'The test failed, but the failure is a documented network topology constraint — not a bug. The amber callout card explains what the limitation is and what the correct commercial response is.' },
          ].map(({ badge, color, bg, desc }) => (
            <div key={badge} style={{ background: bg, border: `1px solid ${color}44`, borderRadius: 10, padding: '16px 18px' }}>
              <div style={{ fontSize: 13, fontWeight: 800, color, marginBottom: 10 }}>{badge}</div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Step-by-step */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>How to Run a Test</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {[
            { n: '1', title: 'Open Algo Evaluation', desc: 'Click the 🧪 Algo Eval button in the top-right control menu. The full-screen panel opens over the map.' },
            { n: '2', title: 'Browse the test list', desc: 'The left panel organises all tests by category. Each test shows its ID, name, tags, and (after a run) a colour indicator: green = pass, amber = known limitation, red = fail.' },
            { n: '3', title: 'Click a test to preview it', desc: 'The right panel shows the test description, request parameters, and all assertions that will be checked — before you run anything.' },
            { n: '4', title: 'Press ▶ Run All Tests', desc: 'The suite runs sequentially. A spinning indicator tracks the current test. Each test makes a live API call so results reflect the actual current state of the backend and data.' },
            { n: '5', title: 'Inspect assertion results', desc: 'For each test, the right panel shows per-assertion pass/fail and the exact message (e.g. "2 routes returned", "EAC excluded from all routes ✓"). Known limitations show an amber callout card with business context.' },
            { n: '6', title: 'Review route visualisations', desc: 'For tests that return routes, a metro-map visualisation shows the full node path — green dot for origin, red for destination, coloured lines for wet (blue), backhaul (amber) and terrestrial (grey) segments.' },
            { n: '7', title: 'Compare across runs', desc: 'Use the history dropdown at the top to switch between previous runs. Up to 20 runs are stored in browser local storage. Compare pass/fail counts after data updates or algorithm changes.' },
          ].map(({ n, title, desc }) => (
            <div key={n} style={{ display: 'flex', gap: 14, alignItems: 'flex-start', ...card() as object }}>
              <div style={{ width: 26, height: 26, borderRadius: '50%', background: `${t.blue}22`, border: `2px solid ${t.blue}66`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 800, color: t.blue, flexShrink: 0, marginTop: 1 }}>{n}</div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 3 }}>{title}</div>
                <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>{desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Known limitations philosophy */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Understanding Known Limitations</div>
        <div style={{ background: '#1e1400', border: '1px solid #f9e2af44', borderRadius: 10, padding: '20px 24px', marginBottom: 14 }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
            <span style={{ fontSize: 24, flexShrink: 0 }}>⚠️</span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#f9e2af', marginBottom: 8 }}>Not every failure is a bug</div>
              <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: '0 0 12px' }}>
                The subsea network has real physical constraints that prevent certain theoretical diversity guarantees from being met end-to-end.
                When a test fails for a <em>known network reason</em> rather than an algorithm defect, it is flagged amber with a full explanation —
                not red as a regression.
              </p>
              <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: 0 }}>
                Examples include: multiple Trans-Pacific cables sharing a common landing station; terrestrial backhaul between
                a cable landing and the nearest PoP being the same physical fibre for all cables in that country; or a third cable system
                between two cities simply not existing in the current dataset.
                These are <strong style={{ color: t.text }}>commercial disclosures</strong>, not software bugs.
              </p>
            </div>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          {[
            { title: 'When to raise a bug', items: ['An assertion fails and no Known Limitation is shown', 'The API returns an error (5xx) rather than 0 routes', 'A route includes a node/system that was explicitly excluded', 'Distance or latency is wildly out of range (e.g. 500 km for a Trans-Pacific)'] },
            { title: 'When to update the test', items: ['New cable data is added that fills a gap (e.g. a missing Hawaii node)', 'A known limitation is resolved (terrestrial backhaul mapped)', 'The assertion threshold was too tight for the modelled data', 'The test no longer matches the commercial offering'] },
          ].map(({ title, items }) => (
            <div key={title} style={{ ...card() as object }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: t.text, marginBottom: 10 }}>{title}</div>
              {items.map(item => (
                <div key={item} style={{ display: 'flex', gap: 8, marginBottom: 6, fontSize: 11, color: t.textMuted, lineHeight: 1.5 }}>
                  <span style={{ color: t.blue, flexShrink: 0 }}>→</span><span>{item}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Test case summary table */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>Test Case Index</div>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
            <thead>
              <tr style={{ background: t.bgPanel }}>
                {['ID', 'Name', 'Category', 'Tags', 'Known Limit?'].map(h => (
                  <th key={h} style={{ padding: '8px 12px', textAlign: 'left', fontWeight: 700, color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[
                { id: 'EP-001', name: 'Sydney → Los Angeles', cat: 'Endpoint', tags: 'trans-pacific, AU, US', lim: '' },
                { id: 'EP-002', name: 'Singapore → New York', cat: 'Endpoint', tags: 'trans-pacific, SG, US', lim: '' },
                { id: 'EP-003', name: 'Singapore → Hong Kong', cat: 'Endpoint', tags: 'intra-asia, SG, HK', lim: '' },
                { id: 'EP-004', name: 'Hong Kong → Tokyo', cat: 'Endpoint', tags: 'intra-asia, HK, JP', lim: '' },
                { id: 'EP-005', name: 'Singapore → Tokyo', cat: 'Endpoint', tags: 'intra-asia, SG, JP', lim: '' },
                { id: 'EP-006', name: 'Alt SG Landing → Hong Kong', cat: 'Endpoint', tags: 'intra-asia, SG, HK', lim: '⚠️' },
                { id: 'EP-007', name: 'Hong Kong → Osaka', cat: 'Endpoint', tags: 'intra-asia, HK, JP', lim: '' },
                { id: 'EP-008', name: 'Singapore → Osaka', cat: 'Endpoint', tags: 'intra-asia, SG, JP', lim: '' },
                { id: 'EP-009', name: 'Melbourne → Los Angeles', cat: 'Endpoint', tags: 'trans-pacific, AU, US', lim: '⚠️' },
                { id: 'EP-010', name: 'Hong Kong → Los Angeles', cat: 'Endpoint', tags: 'trans-pacific, HK, US', lim: '' },
                { id: 'DV-001', name: 'SYD → LAX: Wet Diversity', cat: 'Diversity', tags: 'trans-pacific, wet-diversity', lim: '' },
                { id: 'DV-002', name: 'SIN → LAX: Full Diversity', cat: 'Diversity', tags: 'trans-pacific, full-diversity', lim: '⚠️' },
                { id: 'DV-003', name: 'SIN → HKG: Wet Diversity', cat: 'Diversity', tags: 'intra-asia, wet-diversity', lim: '' },
                { id: 'DV-004', name: 'SYD → LAX: Terrestrial Origin', cat: 'Diversity', tags: 'trans-pacific, terrestrial', lim: '⚠️' },
                { id: 'DV-005', name: 'HKG → TYO: Wet Diversity', cat: 'Diversity', tags: 'intra-asia, wet-diversity', lim: '⚠️' },
                { id: 'DV-006', name: 'SIN → TYO: Wet Diversity', cat: 'Diversity', tags: 'intra-asia, wet-diversity', lim: '⚠️' },
                { id: 'DV-007', name: 'SIN → HKG: Full Diversity', cat: 'Diversity', tags: 'intra-asia, full-diversity', lim: '⚠️' },
                { id: 'CN-001', name: 'SYD → LAX via Tokyo', cat: 'Constraint', tags: 'trans-pacific, waypoint', lim: '' },
                { id: 'CN-002', name: 'SIN → LAX (avoid Japan)', cat: 'Constraint', tags: 'trans-pacific, country-excl', lim: '' },
                { id: 'CN-003', name: 'SIN → HKG (avoid EAC)', cat: 'Constraint', tags: 'intra-asia, system-excl', lim: '' },
                { id: 'CN-004', name: 'SYD → LAX via TOPAZ', cat: 'Constraint', tags: 'trans-pacific, system-incl', lim: '' },
                { id: 'CN-005', name: 'SIN → TYO (avoid OSA1)', cat: 'Constraint', tags: 'intra-asia, node-excl', lim: '' },
                { id: 'CN-006', name: 'SIN → HKG (avoid C2C)', cat: 'Constraint', tags: 'intra-asia, system-excl', lim: '' },
                { id: 'CN-007', name: 'SIN → HKG (avoid EAC + C2C)', cat: 'Constraint', tags: 'intra-asia, dual-excl', lim: '⚠️' },
                { id: 'CN-008', name: 'SIN → TYO via HKCC', cat: 'Constraint', tags: 'intra-asia, waypoint', lim: '' },
                { id: 'CN-009', name: 'HKG → TYO via OSA1', cat: 'Constraint', tags: 'intra-asia, waypoint', lim: '' },
                { id: 'CN-010', name: 'SYD → LAX (avoid Japan)', cat: 'Constraint', tags: 'trans-pacific, country-excl', lim: '⚠️' },
                { id: 'PR-001', name: 'SIN → LAX (max 3 wet hops)', cat: 'Preference', tags: 'trans-pacific, hop-limit', lim: '' },
                { id: 'PR-002', name: 'SIN → HKG (<35 ms)', cat: 'Preference', tags: 'intra-asia, latency', lim: '' },
                { id: 'PR-003', name: 'HKG → TYO (<40 ms)', cat: 'Preference', tags: 'intra-asia, latency', lim: '' },
                { id: 'PR-004', name: 'SYD → LAX (<85 ms)', cat: 'Preference', tags: 'trans-pacific, latency', lim: '⚠️' },
                { id: 'EP-011', name: 'Alt SG Landing (SGCL) → Tokyo', cat: 'Endpoint', tags: 'intra-asia, SG, JP', lim: '⚠️' },
                { id: 'EP-012', name: 'Hong Kong (HKG1) → Tokyo', cat: 'Endpoint', tags: 'intra-asia, HK, JP', lim: '⚠️' },
                { id: 'EP-013', name: 'Singapore → JUNO (alt Japan landing)', cat: 'Endpoint', tags: 'intra-asia, SG, JP', lim: '' },
                { id: 'DV-008', name: 'HKG → OSA: Wet Diversity', cat: 'Diversity', tags: 'intra-asia, wet-diversity', lim: '⚠️' },
                { id: 'DV-009', name: 'SIN → OSA: Wet Diversity', cat: 'Diversity', tags: 'intra-asia, wet-diversity', lim: '⚠️' },
                { id: 'DV-010', name: 'SIN → HKG: Wet Diversity (alt SG landing)', cat: 'Diversity', tags: 'intra-asia, wet-diversity', lim: '⚠️' },
                { id: 'CN-011', name: 'SIN → TYO via HKG1 (alt HK waypoint)', cat: 'Constraint', tags: 'intra-asia, waypoint', lim: '⚠️' },
                { id: 'CN-012', name: 'HKG → TYO (avoid Osaka)', cat: 'Constraint', tags: 'intra-asia, node-excl', lim: '' },
                { id: 'CN-013', name: 'SIN → HKG (force EAC)', cat: 'Constraint', tags: 'intra-asia, system-incl', lim: '' },
                { id: 'CN-014', name: 'SIN → TYO (avoid Hong Kong)', cat: 'Constraint', tags: 'intra-asia, country-excl', lim: '⚠️' },
                { id: 'CN-015', name: 'SIN → TYO via HKCC + OSA1 (chained)', cat: 'Constraint', tags: 'intra-asia, waypoint', lim: '' },
                { id: 'PR-005', name: 'SIN → OSA (<50 ms)', cat: 'Preference', tags: 'intra-asia, latency', lim: '' },
                { id: 'PR-006', name: 'SIN → TYO (max 2 wet hops)', cat: 'Preference', tags: 'intra-asia, hop-limit', lim: '' },
                { id: 'EX-001', name: 'Impossible Hop Limit (0)', cat: 'Edge Case', tags: 'edge-case, trans-pacific', lim: '' },
                { id: 'EX-002', name: 'Contradictory Constraints', cat: 'Edge Case', tags: 'edge-case, intra-asia', lim: '⚠️' },
                { id: 'EX-003', name: 'Single Wet Hop SIN → TYO', cat: 'Edge Case', tags: 'edge-case, hop-limit', lim: '⚠️' },
                { id: 'EX-004', name: 'Node Excl. SIN→HKG (avoid HKG1)', cat: 'Edge Case', tags: 'edge-case, node-excl', lim: '' },
                { id: 'EX-005', name: 'SIN → HKG max 1 wet hop (should pass)', cat: 'Edge Case', tags: 'edge-case, hop-limit', lim: '' },
                { id: 'EX-006', name: 'Reverse Intra-Asia TYO → SIN', cat: 'Edge Case', tags: 'edge-case, intra-asia', lim: '' },
              ].map((row, i) => (
                <tr key={row.id} style={{ background: i % 2 === 0 ? 'transparent' : `${t.bgPanel}44` }}>
                  <td style={{ padding: '7px 12px', fontFamily: 'monospace', color: t.blue, fontSize: 10, whiteSpace: 'nowrap', borderBottom: `1px solid ${t.border}22` }}>{row.id}</td>
                  <td style={{ padding: '7px 12px', color: t.text, borderBottom: `1px solid ${t.border}22` }}>{row.name}</td>
                  <td style={{ padding: '7px 12px', color: t.textMuted, borderBottom: `1px solid ${t.border}22`, whiteSpace: 'nowrap' }}>{row.cat}</td>
                  <td style={{ padding: '7px 12px', color: t.textFaint, fontSize: 10, borderBottom: `1px solid ${t.border}22` }}>{row.tags}</td>
                  <td style={{ padding: '7px 12px', textAlign: 'center', borderBottom: `1px solid ${t.border}22` }}>{row.lim}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* When to re-run */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel as React.CSSProperties}>When to Re-Run the Suite</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
          {[
            { icon: '🗄', title: 'After a data import', desc: 'Any bulk CSV import or direct database edit could break graph connectivity. Re-run to catch issues before the next customer meeting.' },
            { icon: '🚨', title: 'After an outage change', desc: 'Marking a segment as out-of-service removes it from the routing graph. Re-run to verify affected test corridors respond correctly.' },
            { icon: '🔧', title: 'After a backend deploy', desc: 'Algorithm changes, dependency upgrades, or infrastructure migrations can introduce subtle regressions. Run as a smoke test post-deploy.' },
            { icon: '📊', title: 'Before a demo', desc: 'Run the suite 30 minutes before a customer demo to confirm the key showcase corridors (SYD→LAX, SIN→HKG diversity) are working correctly.' },
            { icon: '📝', title: 'After adding new nodes', desc: 'New landing stations or PoPs need connectivity testing. Run endpoint tests to confirm the new nodes participate correctly in routing.' },
          ].map(({ icon, title, desc }) => (
            <div key={title} style={{ ...card() as object, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 18 }}>{icon}</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: t.text }}>{title}</span>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Footer */}
      <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 11, color: t.textFaint }}>International Telco · RouteBuilder · Algorithm Evaluation</div>
      </div>
    </div>
  )
  if (page === 8 && !printAll) return algoEvalPage

  // ── Product History page ───────────────────────────────────────────────────
  // The metro map lives in its own component; this just frames it with the
  // shared page tabs. `printMode` drops the animation and opens every station,
  // so the printed/PDF version reads as a complete document.
  const historyPage = (
    <div style={{ fontFamily: 'system-ui, sans-serif', color: t.text, paddingBottom: 20 }}>
      {!printAll && pageTabs}
      <ProductHistory printMode={printAll} />
    </div>
  )

  if (page === 9 && !printAll) return historyPage

  // ── Page 10: Post-August Rebuild Guide ─────────────────────────────────────
  // Internal IT reference: a condensed index into the standalone "RouteBuilder
  // Post-August Feature Rebuild Guide" PDF (prepared separately and handed to
  // IT directly — a 68-page document with full design overviews, solution
  // approaches, and all 33 agentic GitHub Copilot prompts, one far too long to
  // reproduce verbatim in this in-app guide). This page exists so the priority
  // tiers, their twelve subsystems, and the prompting methodology are still
  // discoverable from inside the app itself, without requiring the separate
  // PDF to be open.
  //
  // The tier/subsystem grouping below is NOT the original dependency-only
  // ordering — it was set through a live stakeholder interview (see the PDF's
  // own "How priority was set" section for the full reasoning trail) that:
  //   (a) pulled Authentication & Identity out of the Copilot-prompt sequence
  //       entirely (IT builds it directly against the real tenant — see the
  //       standalone note below the hero), and
  //   (b) split several subsystems that were originally written as ONE
  //       amalgamated section into two separately-prioritised pieces once one
  //       half was confirmed critical and the other confirmed deferrable
  //       (Map Style/Accessibility stayed whole — both halves turned out
  //       critical — Network Editor split into Full View + topology editing,
  //       and both halves are now P0: Full View was elevated first, and
  //       topology/waypoint editing itself was confirmed equally critical in
  //       a later pass, reversing its original P1 placement — Motion split
  //       into live-feedback animations + ambient/controls polish, and KML's
  //       submarinecablemap.com sync split out from the rest of that pipeline
  //       over an added integration-risk/security review).
  // Keep REBUILD_TIERS in sync with the PDF's own Appendix table if either
  // document's tier/subsystem grouping ever changes again.
  const REBUILD_TIERS = [
    { n: '0', title: 'P0 — Critical', color: '#f38ba8', bg: '#2a0c15',
      desc: 'Data-correctness-blocking, confirmed live-operational priority, and the specific usability-critical surfaces named directly in the interview.',
      items: ['Core Reference Data Integrity', 'Outage & Planned-Event Management + Service Impact', 'Asset Search & Asset Filter', 'Map Style & Visual Accessibility', 'Node & Segment Full View', 'Live-Network Feedback Animations (traveling light, outage alerts)', 'Network Editor (topology editing & waypoint management)'] },
    { n: '1', title: 'P1 — Medium', color: '#34d399', bg: '#0c2419',
      desc: 'Real operational value, but none of these block anything else and none were flagged as urgent.',
      items: ['Network Hazards', 'KML Cable Geometry Pipeline (core upload/library/chop/export)'] },
    { n: '2', title: 'P2 — Lower / Deferred', color: '#f9e2af', bg: '#2a2309',
      desc: 'Explicitly deferred (integration risk pending IT approval, or lower-leverage polish/platform-reach work) with no functional risk if delayed.',
      items: ['submarinecablemap.com sync (split from the KML pipeline — integration risk)', 'Cable Import Wizard (incl. AI research pre-fill — integration risk)', 'Mobile & Square-Display Adaptation', 'Controls Navigation & Ambient Polish (incl. Living World ambient ocean)'] },
  ]
  const rebuildGuidePage = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

      {/* Hero */}
      <div style={{
        background: 'linear-gradient(135deg, #150b2e 0%, #2a1a5c 55%, #1e2d5f 100%)',
        borderRadius: 12, padding: '44px 40px 40px', marginBottom: 28,
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -40, top: -40, width: 220, height: 220, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
        <div style={{ position: 'relative' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(196,181,253,0.85)', marginBottom: 10 }}>
            Enterprise IT · GitHub Copilot Handoff
          </div>
          <div style={{ fontSize: 32, fontWeight: 800, color: '#fff', lineHeight: 1.15, marginBottom: 8 }}>
            🧭 Post-August Feature Rebuild Guide
          </div>
          <p style={{ fontSize: 14, color: 'rgba(221,214,254,0.9)', lineHeight: 1.7, maxWidth: 620, margin: '0 0 16px' }}>
            Enterprise IT hardened and restructured RouteBuilder from the 1 August codebase. Every feature built on
            top of that baseline since then — twelve Copilot-prompted subsystems, roughly 140 commits of work — needs
            to be re-implemented on the new, hardened foundation using GitHub Copilot inside the IDE, rather than
            carried over file-for-file from the old codebase.
          </p>
          <p style={{ fontSize: 12, color: 'rgba(196,181,253,0.8)', maxWidth: 620, lineHeight: 1.6, margin: 0 }}>
            The full reference — design overviews, solution approaches, and all <strong style={{ color: '#c4b5fd' }}>33 agentic Copilot prompts</strong> —
            is prepared as a standalone PDF handed directly to IT. This page is a condensed index into that document, kept
            inside the app so the build plan stays discoverable without it open.
          </p>
        </div>
      </div>

      {/* Auth excluded */}
      <div style={{ ...card({ borderLeft: `4px solid ${t.blue}`, paddingLeft: 14 }), marginBottom: 32 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: t.blue, marginBottom: 8 }}>Authentication & Identity Is Built Directly by IT</div>
        <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: 0 }}>
          Identity and authentication will be rebuilt directly by Enterprise IT's own engineers against the
          organisation's real Okta/Entra tenant — not prompted through Copilot like the subsystems below. The
          original design overview and solution approach are kept as reference material in the PDF's Appendix A, not
          as a Copilot-prompt target. Every tier below assumes authentication already exists.
        </p>
      </div>

      {/* Why spec-first */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Written Spec-First and Clean-Room, On Purpose</div>
        <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: 0 }}>
          Every section describes <em>what</em> a feature does and <em>why</em>, never <em>which file to copy from</em>.
          The restructured codebase may organise its backend, its data layer, its component boundaries, or its auth
          model differently from the original — a prompt that says "add a field to a specific file at a specific line"
          is worthless the moment the file layout changes, but a prompt that says "extend the outage record with a
          required three-state classification field, validated at save time, with these exact business rules" survives
          any amount of restructuring. Each design overview is the source of truth for behaviour; each prompt is a
          starting instruction to an AI pair programmer, not a literal patch.
        </p>
      </div>

      {/* The priority tiers */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Build Priority, Set Through a Stakeholder Interview</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
          {REBUILD_TIERS.map(({ n, title, color, bg, desc, items }) => (
            <div key={n} style={{ background: bg, border: `1px solid ${color}33`, borderRadius: 10, padding: '16px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <span style={{
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: 20, height: 20, borderRadius: '50%', background: color, color: '#1a1a2e',
                  fontSize: 11, fontWeight: 800, flexShrink: 0,
                }}>{n}</span>
                <span style={{ fontSize: 13, fontWeight: 700, color }}>{title}</span>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: '0 0 10px' }}>{desc}</p>
              <ul style={{ margin: 0, paddingLeft: 16 }}>
                {items.map(it => (
                  <li key={it} style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, marginBottom: 2 }}>{it}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      {/* How each subsystem section is structured */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Each Subsystem Section Has Three Parts</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {[
            { n: '1', title: 'Design Overview', desc: 'What the feature is, who uses it, and the user-facing behaviour in plain language.' },
            { n: '2', title: 'Solution Approach', desc: 'The data model, business rules, edge cases, and the key design decisions worth preserving — and why, since Copilot will make reasonable but different choices unless told what tradeoff was already made and why it matters.' },
            { n: '3', title: 'Agentic Copilot Prompts', desc: 'A numbered, dependency-ordered sequence. Each prompt is self-contained: paste it into Copilot Chat/Edit (agent mode) as-is, let it propose a multi-file change, review the diff against the listed acceptance criteria, then move to the next prompt.' },
          ].map(({ n, title, desc }) => (
            <div key={n} style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
              <span style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                width: 26, height: 26, borderRadius: '50%', background: t.blue, color: '#fff',
                fontSize: 12, fontWeight: 800,
              }}>{n}</span>
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: t.text, marginBottom: 2 }}>{title}</div>
                <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{desc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* House rules */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>House Rules for Every Prompt in the Document</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {[
            'Review every diff before accepting — agentic Copilot will confidently restructure files it did not need to touch if left unchecked.',
            'Run the acceptance criteria as literal checks, not vibes — several are precise enough to turn directly into a unit test.',
            'When a prompt says "ask me if ambiguous," actually stop and answer before letting Copilot proceed.',
            'Prompts within a subsystem are sequenced on purpose — a later prompt usually assumes an earlier one’s data model or API surface already exists. Do not start a lower-priority tier before every tier above it is functionally complete.',
          ].map(rule => (
            <div key={rule} style={{ ...card(), fontSize: 12, color: t.textMuted, lineHeight: 1.6 }}>{rule}</div>
          ))}
        </div>
      </div>

      {/* Scope note */}
      <div style={{ ...card({ borderLeft: `4px solid ${t.orange}`, paddingLeft: 14 }) }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: t.orange, marginBottom: 8 }}>Deliberately Out of Scope</div>
        <p style={{ fontSize: 12, color: t.textMuted, lineHeight: 1.7, margin: 0 }}>
          Any security- or hardening-flavoured work is out of scope for this document as a standing principle, not a
          one-off exclusion — it happens through Enterprise IT's own procedures, confirmed explicitly in the
          stakeholder interview. Concretely, the document does not cover the large volume of SonarQube/security-
          remediation work also built since 1 August (hardened Docker builds, rate limiting, CSP headers, dependency
          CVE fixes, and similar) — Enterprise IT's own hardening and restructuring effort supersedes that work
          directly, and their hardened baseline may already exceed what's described here. This same principle is why
          Authentication & Identity is reference-only, built directly by IT rather than Copilot-prompted.
        </p>
      </div>
    </div>
  )
  if (page === 10 && !printAll) return rebuildGuidePage

  // ── Page 11: Demand Logic ─────────────────────────────────────────────────
  // Diagram-first explanation of how RouteForecaster works (DemandLogicGuide.tsx): the pipeline, CRM →
  // enrichment, pre-opportunity types, weighting, aggregation and drill-down, serviceability, and the
  // real / target / future statuses of sites and cables, the four cable types, the staged Option Finder
  // and the Solution Parser.
  const demandLogicPage = (
    <div style={{ fontFamily: 'system-ui, sans-serif', color: t.text, paddingBottom: 20 }}>
      {!printAll && pageTabs}
      <DemandLogicGuide printMode={printAll} />
    </div>
  )

  if (page === 11 && !printAll) return demandLogicPage

  // ── Page 12: Cables & Forecaster ──────────────────────────────────────────
  // The practical companion to page 11 (CablesGuide.tsx): which tool for which cable job, the Cable Wizard and
  // Cable Review, Reference Data, the Network Editor, the Outage Parser, InfraDev NDA basics and the RouteForecaster pages.
  const cablesPage = (
    <div style={{ fontFamily: 'system-ui, sans-serif', color: t.text, paddingBottom: 20 }}>
      {!printAll && pageTabs}
      <CablesGuide />
    </div>
  )

  if (page === 12 && !printAll) return cablesPage

  // ── Page 13: Demo walkthrough ──────────────────────────────────────────────
  // A storyboard for a live demonstration of RouteForecaster (DemoWalkthrough.tsx): a user story, a screenshot of simulated demand, what to point at and
  // a line to say for each step. Screenshots live in public/guide/demo/.
  const demoPage = (
    <div style={{ fontFamily: 'system-ui, sans-serif', color: t.text, paddingBottom: 20 }}>
      {!printAll && pageTabs}
      <DemoWalkthrough />
    </div>
  )

  if (page === 13 && !printAll) return demoPage

  // ── Page 1: Product Overview ───────────────────────────────────────────────
  // The default/landing page (see the unconditional `return overview` at the
  // very end of this component, which serves as the implicit "page === 1"
  // branch — page 1 has no explicit `if (page === 1) return overview` guard
  // because it's simply what falls through once no other page/printAll
  // branch above has already returned). Marketing-style hero, feature
  // catalogue (`FEATURES`, defined near the top of this component), the
  // step-by-step how-to (`STEPS`) and the `ROADMAP` teaser.
  const overview = (
    <div style={{
      maxWidth: 860, margin: '0 auto', padding: '0 16px 60px',
      fontFamily: 'system-ui, sans-serif', color: t.text,
    }}>
      {!printAll && pageTabs}

      {/* ── Hero ── */}
      <div style={{
        background: `linear-gradient(135deg, #0f1e3c 0%, #1a3a6e 60%, #1d4ed8 100%)`,
        borderRadius: 12, padding: '44px 40px 40px', marginBottom: 28,
        position: 'relative', overflow: 'hidden',
      }}>
        <div style={{ position: 'absolute', right: -40, top: -40, width: 220, height: 220, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
        <div style={{ position: 'absolute', right: 40, bottom: -60, width: 160, height: 160, borderRadius: '50%', background: 'rgba(255,255,255,0.03)' }} />

        <div style={{ position: 'relative' }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(147,197,253,0.8)', marginBottom: 10 }}>
            International Telco
          </div>
          <div style={{ fontSize: 36, fontWeight: 800, color: '#fff', lineHeight: 1.1, marginBottom: 8 }}>
            Route<span style={{ color: '#60a5fa' }}>Builder</span>
          </div>
          <div style={{ fontSize: 16, color: 'rgba(186,220,255,0.9)', fontWeight: 500, marginBottom: 20, maxWidth: 520, lineHeight: 1.5 }}>
            The fastest way to design, price and sell a subsea route.
          </div>
          <p style={{ fontSize: 13, color: 'rgba(160,190,240,0.85)', maxWidth: 560, lineHeight: 1.7, margin: 0 }}>
            RouteBuilder replaces spreadsheets and tribal knowledge with a fast, visual, commercially-aware platform.
            Any sales or network engineer can identify optimal routes in seconds, assess margin at a glance,
            validate diversity, and deliver a customer-ready straight-line diagram — all from one interface.
          </p>
          <button
            onClick={handlePrint}
            style={{
              marginTop: 24, padding: '10px 22px', borderRadius: 8,
              background: '#2563eb', border: '1px solid rgba(255,255,255,0.2)',
              color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer',
              letterSpacing: '0.02em',
            }}
          >
            ↓ Export as PDF
          </button>
        </div>
      </div>

      {/* ── Stats strip ── */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 28 }}>
        {[
          [String(nodeCount),    'Nodes',         'Landing stations, terrestrial PoPs & branching units'],
          [String(segmentCount), 'Segments',       `Wet & backhaul across ${systemCount} cable systems`],
          [String(systemCount),  'Cable Systems',  'Contracted, leasable & prospective cables'],
        ].map(([num, label, sub]) => (
          <div key={label} style={{ ...card(), textAlign: 'center', padding: '18px 12px' }}>
            <div style={{ fontSize: 32, fontWeight: 800, color: t.blue, lineHeight: 1 }}>{num}</div>
            <div style={{ fontSize: 12, fontWeight: 700, color: t.text, marginTop: 4 }}>{label}</div>
            <div style={{ fontSize: 10, color: t.textFaint, marginTop: 3, lineHeight: 1.4 }}>{sub}</div>
          </div>
        ))}
      </div>

      {/* ── Two primary modes ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Two Ways to Build a Route</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
          {/* RouteBuilder group */}
          <div style={{ background: t.bgCard, border: `2px solid ${t.blue}`, borderRadius: 12, padding: '20px 20px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <div style={{ width: 32, height: 32, borderRadius: 8, background: `${t.blue}22`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={t.blue} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h18M3 6l9-3 9 3M3 18l9 3 9-3"/></svg>
              </div>
              <div>
                <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>RouteBuilder</div>
                <div style={{ fontSize: 10, color: t.textMuted }}>Left panel top-level tab</div>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
              <div style={{ background: t.bgBase, borderRadius: 8, padding: '12px 14px', border: `1px solid ${t.blue}44` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: t.blue, marginBottom: 4 }}>RouteFinder (automated)</div>
                <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>
                  The graph-based pathfinding engine. Describe a route — by nodes, systems, countries, or in plain English via TSABuddy — and the engine finds all viable paths ranked by your chosen metric. Supports diversity, constraints, and real-time capacity weighting. Best for exploring options quickly.
                </div>
              </div>
              <div style={{ background: t.bgBase, borderRadius: 8, padding: '12px 14px', border: `1px solid #f59e0b44` }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: '#f59e0b', marginBottom: 4 }}>RouteManual (DIY)</div>
                <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>
                  Expert manual mode. Click an origin node on the map, then pick each next hop one at a time from a list of directly-connected nodes — with per-hop stats (km, ms, margin, ownership) shown to guide your choice. Undo any step. When you reach your destination, double-click to finish and the assembled path becomes a standard route card with full statistics.
                </div>
              </div>
            </div>
          </div>

          {/* NetworkExplorer group */}
          <div style={{ background: t.bgCard, border: `2px solid ${t.border}`, borderRadius: 12, padding: '20px 20px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <div style={{ width: 32, height: 32, borderRadius: 8, background: `${t.green}22`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={t.green} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
              </div>
              <div>
                <div style={{ fontSize: 14, fontWeight: 800, color: t.text }}>NetworkExplorer</div>
                <div style={{ fontSize: 10, color: t.textMuted }}>Left panel top-level tab — "look, don't build"</div>
              </div>
            </div>
            <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, marginBottom: 10 }}>
              Exploratory tools for understanding the network — not for building routes. Use these to brief yourself on topology, capacity, and health before entering a design session.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 6 }}>
              {[
                { label: '🌍 Country Viewer', desc: 'All cables serving a country — subsea systems coloured by system, terrestrial backhaul overlaid.' },
                { label: '🏙 City Pairs', desc: 'Fast subsea system itineraries between two cities without a full route search.' },
                { label: '🌊 Subsea Systems', desc: 'Highlight one or more cable systems on the map to inspect their routes and node coverage.' },
                { label: '🔍 Node Search', desc: 'Find a specific node by name, pin it on the map, and use it as a jump-off for route searches.' },
              ].map(({ label, desc }) => (
                <div key={label} style={{ background: t.bgBase, borderRadius: 6, padding: '8px 10px', border: `1px solid ${t.border}` }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: t.text, marginBottom: 2 }}>{label}</div>
                  <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.4 }}>{desc}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div style={{ background: `${t.blue}11`, border: `1px solid ${t.blue}33`, borderRadius: 8, padding: '10px 14px', fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>
          <strong style={{ color: t.blue }}>Tip:</strong> RouteFinder and RouteManual both produce the same output — a route card with full statistics that can be pinned, compared, added to a project, and exported as an SLD. The difference is how you get there: automated vs. expert-controlled.
        </div>
      </div>

      {/* ── Asset Search ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Asset Search — One Box for the Whole Network</div>
        <div style={{ ...card(), borderLeft: `4px solid ${t.blue}`, paddingLeft: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ fontSize: 22 }}>🔎</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: t.text }}>Know what you are looking for? Type it and go.</div>
              <div style={{ fontSize: 11, color: t.textMuted, marginTop: 2 }}>
                The search box at the top of the app, on desktop and phone. Press <strong style={{ color: t.text }}>Ctrl+K</strong> (⌘K on a Mac) from anywhere to jump into it.
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 14px' }}>
            Five kinds of thing — nodes, cities, cable systems, segments and countries — are searched at once and compete in a single ranked list, not in separate sections you have to scan past. Typing an exact code puts that asset first; typing part of a name finds it wherever the words fall, so "C2C S5" reaches C2C Segment S5 and "cross" reaches Southern Cross NEXT. A small coloured chip on each row says which kind of asset it is. This is the "take me there" path — use RouteFinder to build a route, and Node Search when you have an address rather than a name.
          </p>
          <div style={{ fontSize: 10, fontWeight: 800, color: t.blue, letterSpacing: '0.08em', textTransform: 'uppercase' as const, marginBottom: 8 }}>What happens when you pick a result</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8 }}>
            {[
              { chip: 'NODE', color: t.blue, desc: 'The map flies to the site and its info panel opens — from there it is one click to set it as Origin or Destination, or to open Full View.' },
              { chip: 'CITY', color: '#8b5cf6', desc: 'The map fits every site in that city at once, so a market with four landing stations is shown as a market rather than as one dot.' },
              { chip: 'SYSTEM', color: t.green, desc: 'The cable is added to the highlight set and the map fits its whole run. Searching a second cable adds it alongside the first, so two systems can be compared.' },
              { chip: 'SEGMENT', color: t.orange, desc: 'The map fits that one section of cable and spotlights it in orange-red — the same spotlight the Segment Breakdown uses, so it is unmistakable on a busy map.' },
              { chip: 'COUNTRY', color: '#f472b6', desc: 'Country Viewer opens on that country with every landing system and backhaul route already highlighted.' },
            ].map(({ chip, color, desc }) => (
              <div key={chip} style={{ background: t.bgBase, borderRadius: 7, padding: '10px 12px', border: `1px solid ${t.border}` }}>
                <span style={{ fontSize: 9, fontWeight: 800, padding: '2px 7px', borderRadius: 4, background: color + '22', color, border: `1px solid ${color}55`, letterSpacing: '0.06em' }}>{chip}</span>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.55, marginTop: 6 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12, fontSize: 10, color: t.textFaint, lineHeight: 1.6 }}>
            Nothing you have set up is thrown away: searching for a node halfway through configuring a route leaves the search form, the pinned routes and the constraints exactly as they were. Nodes are written code-first throughout — "PALI - Pali Cable Station" — because the code is the only part guaranteed to be unique.
          </div>
        </div>
      </div>

      {/* ── Current vs Planned ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Current vs Planned — Selling Against a Service Date</div>
        <div style={{ ...card(), background: '#1a1206', border: `1px solid ${t.orange}66` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ fontSize: 22 }}>📆</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Look at the network as it will be on the day the circuit goes live</div>
              <div style={{ fontSize: 11, color: 'rgba(253,200,150,0.85)', marginTop: 2 }}>
                The Current | Planned control at the very top of the app, above the mode tabs.
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'rgba(245,215,180,0.85)', lineHeight: 1.7, margin: '0 0 16px' }}>
            A deal signed this quarter for a circuit in service eighteen months out can legitimately ride a cable that has not been laid yet — and must not ride one that is being switched off before then. Set the selector to the customer's in-service quarter and the entire platform answers as at that date: the map, route search, City Pairs and Country Viewer all move together, so no two screens can tell you different things.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { badge: 'CURRENT', color: t.green, title: 'Today\'s network', desc: 'The default, and where every reload lands — a future view is deliberately never remembered, so a fresh tab can never quietly be a future one.' },
              { badge: 'PLANNED', color: t.orange, title: 'A chosen quarter', desc: 'The next eight quarters are offered. Cumulative: everything in service by the end of that quarter, today\'s live cables included — not just the new builds.' },
              { badge: '» ALL PLANNED', color: '#8b5cf6', title: 'No date filter', desc: 'Every planned system, whenever it lands. Offered because RFS dates years out are aspirational, so "show me everything" is more honest than pretending to a date.' },
            ].map(({ badge, color, title, desc }) => (
              <div key={badge} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '11px 13px', border: `1px solid ${color}55` }}>
                <span style={{ fontSize: 9, fontWeight: 800, padding: '2px 7px', borderRadius: 4, background: color + '22', color, border: `1px solid ${color}66`, letterSpacing: '0.06em' }}>{badge}</span>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#ffd9a8', margin: '7px 0 4px' }}>{title}</div>
                <div style={{ fontSize: 10, color: 'rgba(240,210,175,0.8)', lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
            <div style={{ flex: 1, minWidth: 230, background: 'rgba(250,179,135,0.1)', border: '1px solid rgba(250,179,135,0.35)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fab387', marginBottom: 4 }}>⚠ You are told, constantly, that it is not today</div>
              <div style={{ fontSize: 10, color: 'rgba(250,210,180,0.85)', lineHeight: 1.55 }}>
                While any future date is active an amber banner sits across the top reading "Viewing network as at Q2 2027", with a "Back to Current" button on it. It cannot be dismissed — the only way to clear it is to actually return to the live network. A future view looks exactly like a live one otherwise, and quoting a cable that does not exist yet is the one mistake this feature could cause.
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 230, background: 'rgba(137,180,250,0.1)', border: '1px solid rgba(137,180,250,0.35)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#89b4fa', marginBottom: 4 }}>Built by then — and not yet retired</div>
              <div style={{ fontSize: 10, color: 'rgba(200,220,255,0.85)', lineHeight: 1.55 }}>
                Two dates decide whether a cable can carry the circuit: its Ready for Service date must have passed, and its End of Life date must not have. A future view therefore adds the cables that will exist and removes the ones that will have gone — which is what makes it a picture of that quarter rather than of today plus everything ever announced.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Features ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Key Features</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
          {FEATURES.map(f => (
            <div key={f.title} style={card({ display: 'flex', flexDirection: 'column', gap: 8 })}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 22, lineHeight: 1 }}>{f.icon}</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: t.text, lineHeight: 1.3 }}>{f.title}</span>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{f.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── How to use ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Building Your First Route</div>
        <div style={{ ...card(), display: 'flex', flexDirection: 'column', gap: 0 }}>
          {STEPS.map((s, i) => (
            <div key={s.title} style={{
              display: 'flex', gap: 14, alignItems: 'flex-start',
              paddingBottom: i < STEPS.length - 1 ? 14 : 0,
              marginBottom: i < STEPS.length - 1 ? 14 : 0,
              borderBottom: i < STEPS.length - 1 ? `1px solid ${t.border}` : 'none',
            }}>
              <div style={{
                width: 26, height: 26, borderRadius: '50%', background: t.blue,
                color: '#fff', fontSize: 11, fontWeight: 800, flexShrink: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                {i + 1}
              </div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: t.text, marginBottom: 3 }}>{s.title}</div>
                <div style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6 }}>{s.desc}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── TSABuddy ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Using TSABuddy</div>
        <div style={{ ...card(), background: '#0f1e3c', border: '1px solid #1d4ed8' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ fontSize: 22 }}>🤖</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>TSABuddy — Natural Language Route Design</div>
              <div style={{ fontSize: 11, color: 'rgba(160,190,255,0.8)', marginTop: 2 }}>
                Type a route request in plain English. TSABuddy understands it as you type and fills the search form live; press Enter to run it.
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {[
              { text: 'Singapore to Hong Kong with wet diversity', tag: 'Diversity' },
              { text: 'Sydney to Tokyo avoiding AAG, sort by latency', tag: 'Avoid system' },
              { text: 'Perth to Singapore via SIN3 on Indigo, full diversity', tag: 'Via node + system' },
              { text: 'Singapore to Tokyo avoiding China and Taiwan', tag: 'Country constraints' },
              { text: 'London to Singapore must land in India, full diversity', tag: 'Must include country' },
              { text: 'SIN3 to TKO1 on EAC, optimise for margin', tag: 'Pool selection' },
            ].map(({ text, tag }) => (
              <div key={text} style={{
                display: 'flex', alignItems: 'flex-start', gap: 10,
                background: 'rgba(255,255,255,0.05)', borderRadius: 6,
                padding: '7px 12px', borderLeft: '3px solid #3b82f6',
              }}>
                <div style={{ fontSize: 11, color: '#93c5fd', fontStyle: 'italic', flex: 1 }}>"{text}"</div>
                <div style={{
                  fontSize: 9, fontWeight: 700, color: '#60a5fa', flexShrink: 0,
                  background: 'rgba(59,130,246,0.15)', borderRadius: 4, padding: '2px 6px',
                  letterSpacing: '0.04em', whiteSpace: 'nowrap',
                }}>{tag}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12, fontSize: 10, color: 'rgba(147,197,253,0.7)', lineHeight: 1.5 }}>
            High and medium confidence results trigger an automatic search. Low confidence shows a "Search anyway" option with full parameter preview. Country constraints are expressed as ISO codes (e.g. CN, TW) — never as individual node IDs.
          </div>
        </div>
      </div>

      {/* ── Diversity Types ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Diversity Types</div>
        <div style={{ ...card() }}>
          <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 14px' }}>
            Diversity ensures two routes share no common point of failure. Choose the level that matches your resilience requirement.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 8 }}>
            {[
              { type: 'None',                   color: t.textFaint, desc: 'Single best-path search. No diversity requirement — returns a ranked list of standalone routes.' },
              { type: 'Wet',                    color: t.blue,      desc: 'Routes must share no submarine cable segments. Terrestrial (backhaul) sections may be shared.' },
              { type: 'Full',                   color: t.blue,      desc: 'Routes share no segments of any type — submarine or terrestrial. The strongest practical standard for most circuits.' },
              { type: 'Full + Node Isolation',  color: '#8b5cf6',   desc: 'As Full, plus no intermediate transit nodes may be shared. The highest level of physical separation.' },
              { type: 'Terrestrial — Origin',   color: t.orange,    desc: 'Routes must use different terrestrial (backhaul) segments at the origin end. Submarine sections may overlap.' },
              { type: 'Terrestrial — Dest.',    color: t.orange,    desc: 'Routes must use different terrestrial segments at the destination end. Submarine sections may overlap.' },
              { type: 'Terrestrial — Both',     color: t.orange,    desc: 'Routes must use different terrestrial segments at both the origin and destination ends simultaneously.' },
            ].map(({ type, color, desc }) => (
              <div key={type} style={{ background: t.bgBase, borderRadius: 6, padding: '10px 12px', border: `1px solid ${t.border}` }}>
                <div style={{ fontSize: 10, fontWeight: 800, color, marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{type}</div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Worker / Protect Pairs ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Diversity Pairs — Worker & Protect</div>
        <div style={{ ...card(), background: '#0d1a2e', border: `1px solid ${t.blue}44` }}>
          <div style={{ display: 'flex', gap: 16, marginBottom: 14, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#93c5fd', marginBottom: 6 }}>🔵 Worker (blue)</div>
              <div style={{ fontSize: 11, color: 'rgba(160,190,255,0.8)', lineHeight: 1.6 }}>
                The primary circuit — carries live traffic under normal conditions. Shown in blue on the map and in the route card.
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: '#86efac', marginBottom: 6 }}>🟢 Protect (green)</div>
              <div style={{ fontSize: 11, color: 'rgba(160,240,190,0.8)', lineHeight: 1.6 }}>
                The failover circuit — stands by to take traffic if the worker fails. Shown in green. Guaranteed to share no segments (or nodes) with the worker, per your diversity setting.
              </div>
            </div>
          </div>
          <div style={{
            background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '12px 14px',
            border: '1px solid rgba(255,255,255,0.08)',
          }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#f9e2af', marginBottom: 6 }}>⇅ Pair Flip</div>
            <div style={{ fontSize: 11, color: 'rgba(200,210,230,0.8)', lineHeight: 1.65 }}>
              Click ⇅ on any diversity pair to swap Worker and Protect roles. This is a full data swap — the map redraws each route under its new colour, the route stats update to reflect the new assignment, and the sort order recalculates using the new worker's metrics. Use this when you want a specific physical path to carry live traffic rather than act as failover — an important technical distinction for circuit provisioning.
            </div>
          </div>
          <div style={{ marginTop: 10, fontSize: 10, color: 'rgba(147,197,253,0.6)', lineHeight: 1.5 }}>
            The ⇅ button appears at the top of each pair card. An orange highlight indicates the pair is currently flipped. Flip state clears automatically when you run a new search.
          </div>
        </div>
      </div>

      {/* ── Country Viewer ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Using Country Viewer</div>
        <div style={{ ...card(), background: '#071a1a', border: `1px solid #0e7490` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>🌍</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Country Viewer — Network at a Glance</div>
              <div style={{ fontSize: 11, color: 'rgba(160,220,230,0.8)', marginTop: 2 }}>
                Instantly see every cable system and backhaul route serving any country.
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[
              { step: '1', color: '#0e7490', title: 'Select a country', desc: 'Open the 🌍 Country Viewer tab and type in the search box. The list filters instantly by country name. Click any entry to activate.' },
              { step: '2', color: '#0e7490', title: 'Read the map', desc: 'Each subsea cable system landing in that country is highlighted in a distinct vivid colour. Terrestrial backhaul connecting those stations appears in deep teal. All other segments dim out.' },
              { step: '3', color: '#0e7490', title: 'Filter clutter', desc: 'Use the Subsea Only toggle (top-right) to hide backhaul and see only wet systems. Use Backhaul Only to focus on terrestrial routes. The toggles are mutually exclusive.' },
              { step: '4', color: '#0e7490', title: 'Read system + node counts', desc: 'The panel shows how many cable systems land in the country and how many PoPs / landing stations are present — useful for briefings.' },
              { step: '5', color: '#0e7490', title: 'Open the Node Diagram', desc: 'Click the "View Node Diagram" button (bottom-left of the map while Country Viewer is active) to open a schematic showing every node in the country and the cable systems interconnecting them. Each node is a labelled box; each cable system a colour-coded line with subsea stubs extending to the ocean. Click any line to highlight that system on the main map.' },
            ].map(({ step, color, title, desc }) => (
              <div key={step} style={{
                display: 'flex', gap: 12, alignItems: 'flex-start',
                background: 'rgba(255,255,255,0.03)', borderRadius: 7, padding: '10px 12px',
              }}>
                <div style={{
                  width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                  background: color + '33', border: `2px solid ${color}`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 10, fontWeight: 800, color,
                }}>{step}</div>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#cce8ec', marginBottom: 3 }}>{title}</div>
                  <div style={{ fontSize: 11, color: 'rgba(160,215,225,0.75)', lineHeight: 1.6 }}>{desc}</div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12, fontSize: 10, color: 'rgba(100,190,210,0.7)', lineHeight: 1.5 }}>
            Seg Labels are automatically enabled when Country Viewer is activated so you can read segment IDs directly on the highlighted routes.
          </div>
        </div>
      </div>

      {/* ── Country Node Diagram ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Country Node Diagram</div>
        <div style={{ ...card(), background: '#071624', border: `1px solid #1e4070` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>📊</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Schematic Node Diagram — Topology at a Glance</div>
              <div style={{ fontSize: 11, color: 'rgba(160,210,255,0.8)', marginTop: 2 }}>
                Available in Country Viewer. Click "View Node Diagram" on the map to open.
              </div>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { icon: '⬡', label: 'Nodes as boxes', desc: 'Every landing station and PoP in the country is drawn as a labelled rectangle. Box colour reflects node type — orange for landing stations, blue for primary PoPs, etc.' },
              { icon: '━', label: 'Colour-coded cables', desc: 'Each cable system is assigned a distinct colour. Lines connect nodes that share a segment on that system, with orthogonal routing to keep the layout readable.' },
              { icon: '╮', label: 'Subsea stubs', desc: 'Where a cable continues outside the country (e.g. an onward submarine leg), a 45° diagonal stub extends from the edge node to indicate the outbound direction.' },
              { icon: '🖱', label: 'Click to highlight', desc: 'Click any cable line in the diagram to highlight that cable system on the main map — instantly cross-referencing the schematic with the geographic view.' },
            ].map(({ icon, label, desc }) => (
              <div key={label} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                  <span style={{ fontSize: 14, color: '#60a5fa' }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#cce4ff' }}>{label}</span>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(160,205,255,0.75)', lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 10, color: 'rgba(100,175,230,0.7)', lineHeight: 1.5 }}>
            The diagram scales to fit all nodes and is fully contained within the panel — no scrolling needed. It is regenerated each time you select a different country.
          </div>
        </div>
      </div>

      {/* ── Node Full View ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Node Full View — Everything About a Site</div>
        <div style={{ ...card(), background: '#0a1626', border: `1px solid #2a4a7a` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>⛶</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>One page per site — identity, coverage, capacity and local knowledge</div>
              <div style={{ fontSize: 11, color: 'rgba(170,205,255,0.8)', marginTop: 2 }}>
                Click any node on the map, then "⛶ Full View" on the card that appears.
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'rgba(175,205,245,0.85)', lineHeight: 1.7, margin: '0 0 14px' }}>
            The small card on the map answers "what is this?". Full View answers "tell me everything" — the page you want open when a customer asks about a site on a call, rather than four tabs and a spreadsheet.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { icon: '🪪', label: 'Identity & site map', desc: 'Owner, trading name, node type, city and full street address, alongside a live map of the building itself — so you can see what is actually at the address.' },
              { icon: '🧭', label: 'Segment fan-out diagram', desc: 'Every cable touching the node drawn as a spoke at its true compass bearing. Submarine legs are wavy blue, terrestrial legs straight orange — two different shapes, not just two colours, so the distinction survives a black-and-white print. Spoke length is deliberately uniform; direction is the real data.' },
              { icon: '🖱', label: 'Walk the network', desc: 'Click any spoke to jump to the node at the far end and redraw the whole page there, hop by hop, with a back stack behind you. No returning to the map to hunt for the next site.' },
              { icon: '▦', label: 'Product coverage', desc: 'The coverage matrix for the site — which backbone, underlay and colocation products can actually be delivered there.' },
              { icon: '🌊', label: 'Systems & capacity', desc: 'Every cable system present at the node, and available capacity on each segment leaving it as a utilisation bar — the bottleneck question answered before you promise a bandwidth.' },
              { icon: '📋', label: 'Solution notes', desc: 'The site knowledge already recorded against the node — access requirements, handoff restrictions, lead times, known issues — in the same place as everything else.' },
            ].map(({ icon, label, desc }) => (
              <div key={label} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                  <span style={{ fontSize: 14, color: '#60a5fa' }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#cce4ff' }}>{label}</span>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(165,205,250,0.78)', lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
            <div style={{ flex: 1, minWidth: 220, background: 'rgba(251,146,60,0.08)', border: '1px solid rgba(251,146,60,0.3)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fdba74', marginBottom: 4 }}>✏️ Admins can correct it here</div>
              <div style={{ fontSize: 10, color: 'rgba(253,200,150,0.8)', lineHeight: 1.55 }}>
                The Edit button turns the identity block into the same form the Reference Data node tab uses, and saves straight through. Spot a wrong address mid-conversation and fix it without leaving the page — every other screen picks the change up immediately.
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 220, background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.3)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#86efac', marginBottom: 4 }}>📱 On a phone it is the default</div>
              <div style={{ fontSize: 10, color: 'rgba(160,240,190,0.8)', lineHeight: 1.55 }}>
                Tapping a node on a phone opens Full View directly as a full-screen sheet — there is no fiddly floating card to hit, and the layout restacks so labels sit above their values rather than being squeezed beside them.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Segment Full View ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Segment Full View — Everything About One Cable Section</div>
        <div style={{ ...card(), background: '#0a1626', border: `1px solid #2a4a7a` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>⛶</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>The twin of Node Full View, for the cable between two sites</div>
              <div style={{ fontSize: 11, color: 'rgba(170,205,255,0.8)', marginTop: 2 }}>
                The ⛶ on any row of a route's Segment Breakdown — or on any segment in a node's capacity list.
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'rgba(175,205,245,0.85)', lineHeight: 1.7, margin: '0 0 14px' }}>
            The Segment Breakdown answers "what is this hop?" in four lines. Full View answers "tell me everything about this cable section" — the endpoints in full, the path it actually takes, what it carries, and when it is usable.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { icon: '〰', label: 'Stylised segment diagram', desc: 'Both end nodes drawn as the map\'s own icons with the cable between them — wavy blue for submarine, straight orange for terrestrial, the same two shapes the node fan-out uses. Every waypoint is marked in its true proportional position along the run, and the true compass bearing is written above the line.' },
              { icon: '📍', label: 'Endpoints in full', desc: 'A-end and Z-end code-first, with node type, city, country, coordinates and owner. One click opens either node\'s own Full View on top — and picking a segment from there brings you back here on that segment.' },
              { icon: '📐', label: 'Path geometry cross-check', desc: 'Every waypoint listed, plus the stored length against the great-circle length of the path those waypoints actually describe. Disagree by more than 10% and it says so — the cheapest way to catch a cable whose path was redrawn without its length being updated.' },
              { icon: '⚡', label: 'Routing metrics & capacity', desc: 'The four figures the pathfinder actually routes on — length, latency, availability and cost weight — and the total, available and used capacity as a utilisation bar.' },
              { icon: '📅', label: 'Lifecycle, resolved', desc: 'RFS and EOL for the segment AND for the cable system it belongs to, plus the effective dates the router uses: the later of the two RFS, the earlier of the two EOL. When a segment is not usable today, this is the card that says why.' },
              { icon: '🔀', label: 'Parallel segments, outages & notes', desc: 'Any other segment joining the same two nodes (the diversity question), every live fault and planned work window on this one, and the solution notes recorded against it.' },
            ].map(({ icon, label, desc }) => (
              <div key={label} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                  <span style={{ fontSize: 14, color: '#60a5fa' }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#cce4ff' }}>{label}</span>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(165,205,250,0.78)', lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
            <div style={{ flex: 1, minWidth: 220, background: 'rgba(251,146,60,0.08)', border: '1px solid rgba(251,146,60,0.3)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fdba74', marginBottom: 4 }}>✏️ Admins can correct it here too</div>
              <div style={{ fontSize: 10, color: 'rgba(253,200,150,0.8)', lineHeight: 1.55 }}>
                Edit turns the key information into the same form the Reference Data segment tab uses — including the waypoint list, where you can add, reorder, retype and delete points, and paste "lat, lng" to fill both boxes at once. Saving a planned segment with no RFS quarter is refused, because the router treats that as never usable and the cable would quietly vanish from every search.
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 220, background: 'rgba(34,197,94,0.08)', border: '1px solid rgba(34,197,94,0.3)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#86efac', marginBottom: 4 }}>📱 Works on a phone</div>
              <div style={{ fontSize: 10, color: 'rgba(160,240,190,0.8)', lineHeight: 1.55 }}>
                Tap the segment toggle on a route card to open the breakdown, then ⛶ on the hop you want. It opens as a full-screen sheet with labels above their values, and the diagram switches to a narrower drawing so its text stays readable rather than shrinking with the page.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Network Hazards ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Network Hazards — Live Disasters Against Your Network</div>
        <div style={{ ...card(), background: '#1a1206', border: `1px solid ${t.orange}66` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>⚠️</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Which of my sites and cables is something happening near?</div>
              <div style={{ fontSize: 11, color: 'rgba(253,200,150,0.85)', marginTop: 2 }}>
                Off by default · Controls → ⚠️ Network Hazards
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'rgba(245,215,180,0.85)', lineHeight: 1.7, margin: '0 0 14px' }}>
            A fire in Oregon is news. A fire four kilometres from a terrestrial segment is a problem. This overlay draws current fires, floods, storms, cyclones, earthquakes and tsunamis, and — the part that matters — works out server-side which of your own nodes and cables each one is within range of.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { icon: '🛰', label: 'Two feeds, one shape', desc: 'Bushfire.io for emergency-services detail (fires, floods, storms with real perimeters) and USGS for worldwide earthquakes. Both are normalised to one severity ladder and one set of eleven hazard kinds, so a single legend describes both.' },
              { icon: '📏', label: 'Matched to your assets', desc: 'Every event is tested against every node and every cable path — segments are walked end to end, not just at their endpoints, so a quake mid-Pacific still finds the cable it sits on. Nodes and terrestrial segments use a 25 km radius, wet segments 100 km, because seabed disturbance travels further than a grass fire.' },
              { icon: '🔦', label: 'Three ways to see it', desc: 'A Network Assets control in the hazard panel: All draws the network as normal with hazards on top; In range — the default — highlights just the nodes and cables within reach of a hazard in that hazard\'s severity colour and fades everything else back; Hidden drops the network entirely so you can read the hazard picture alone. The choice is remembered on this browser.' },
              { icon: '🔺', label: 'Triangles, never circles', desc: 'Hazards draw as warning triangles — the universal alert shape, and the one shape nothing else on this map uses, so they are never mistaken for the circular node markers. Events near your network get a solid outline; everything else is dashed and muted. Only classifications that can credibly take infrastructure down are carried, and only Watch and above.' },
              { icon: '🔒', label: 'The key stays on the server', desc: 'The browser never talks to either feed. The backend holds the bushfire.io credential, caches the assembled result, and serves every open tab from one upstream fetch per ten minutes.' },
              { icon: '⚡', label: 'Ready before you ask', desc: 'The backend builds its cache at startup and the browser quietly prefetches once the app has settled, so turning the layer on draws immediately instead of making you wait. It only polls for updates while it is switched on, and skips the prefetch entirely on a metered or data-saver connection.' },
            ].map(({ icon, label, desc }) => (
              <div key={label} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                  <span style={{ fontSize: 14 }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#fdba74' }}>{label}</span>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(245,215,180,0.78)', lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
            <div style={{ flex: 1, minWidth: 240, background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.35)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fca5a5', marginBottom: 4 }}>⚠ An empty map is NOT an all-clear</div>
              <div style={{ fontSize: 10, color: 'rgba(254,190,190,0.85)', lineHeight: 1.55 }}>
                This is the one thing to understand before trusting the layer. Bushfire.io covers <strong>Australia, North America and Europe only</strong> — its Asian region returns nothing at all, and Africa and South America are unavailable. USGS covers the whole planet but <strong>earthquakes only</strong>. So a clear map over Tokyo means "no earthquake this week", not "nothing is wrong in Japan". The status panel on the map states what each source is reporting and whether either is down, every time — never a green light.
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 240, background: 'rgba(96,165,250,0.1)', border: '1px solid rgba(96,165,250,0.35)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#93c5fd', marginBottom: 4 }}>🔎 Where it shows up</div>
              <div style={{ fontSize: 10, color: 'rgba(190,215,250,0.85)', lineHeight: 1.55 }}>
                On the map, drawn above the cables so you can see an event overlapping a route, and below the node markers so a site is never hidden. Click any event for its detail, its issuing agency and the list of assets in range. Node and Segment Full View each grow a <strong>Hazards Nearby</strong> card listing what is close and how far — and show nothing at all when nothing is reported.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Living World ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Living World — The Ocean Is Not Empty</div>
        <div style={{ ...card(), background: '#07202a', border: '1px solid #1d5f6e' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>🐋</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Pixel-art sightings on open water</div>
              <div style={{ fontSize: 11, color: 'rgba(160,225,235,0.8)', marginTop: 2 }}>
                On by default · Controls → 🐋 Living World to switch it off
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'rgba(175,225,235,0.85)', lineHeight: 1.7, margin: '0 0 14px' }}>
            Watch the map for a while and things start happening on it. A container ship crosses the Coral Sea. A whale surfaces off Guam with a spout. A cable-lay vessel pays cable off its stern. Stay long enough and something with tentacles comes up in the middle of the Pacific.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[
              { icon: '🚢', label: 'Common sightings', desc: 'Container ships, sailing yachts, humpback whales and leaping dolphins — the everyday traffic. Icebergs, but only in the Southern Ocean and the Labrador Sea.' },
              { icon: '🦈', label: 'Rarer ones', desc: 'A cable-lay vessel, a submarine, a pirate ship under full sail, and a shark taking an interest in the armouring — which is a real thing that happens to real cables.' },
              { icon: '🐙', label: 'If you are patient', desc: 'A sea serpent. A kraken. And one sighting logged only as "Unidentified", which is not a boat and has no business being over the Pacific.' },
              { icon: '🚫', label: 'It stays out of your way', desc: 'Sprites draw in their own map layer BENEATH every cable and node, ignore mouse clicks entirely, never appear over land, and are refused a spot within 44px of a site. Nothing you can do to the map is affected by them.' },
            ].map(({ icon, label, desc }) => (
              <div key={label} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 4 }}>
                  <span style={{ fontSize: 14 }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#bfeaf2' }}>{label}</span>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(165,215,230,0.78)', lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
            <div style={{ flex: 1, minWidth: 220, background: 'rgba(148,163,184,0.1)', border: '1px solid rgba(148,163,184,0.3)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#cbd5e1', marginBottom: 4 }}>🔕 Turning it off</div>
              <div style={{ fontSize: 10, color: 'rgba(203,213,225,0.8)', lineHeight: 1.55 }}>
                Controls → 🐋 Living World. Everything on screen disappears at once and the layer is removed entirely. The choice is remembered on this browser, so it stays off until you turn it back on. It is also off automatically inside the Network Editor, where precise work should not have a whale drifting through it, and it respects your system's "reduce motion" setting: sprites still appear and fade, they just stop drifting.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── Visual Network Editor ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Visual Network Editor — Admin Only</div>
        <div style={{ ...card(), background: '#1a1206', border: `1px solid ${t.orange}66` }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 22 }}>✎</span>
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>Correct the network on the map, not in a spreadsheet</div>
              <div style={{ fontSize: 11, color: 'rgba(253,200,150,0.85)', marginTop: 2 }}>
                A top-level tab beside RouteBuilder and NetworkExplorer — shown only when you are signed in as an admin.
              </div>
            </div>
          </div>
          <p style={{ fontSize: 11, color: 'rgba(245,215,180,0.85)', lineHeight: 1.7, margin: '0 0 16px' }}>
            A node in the wrong place or a cable drawn through the wrong ocean is obvious on a map and invisible in a table. The Network Editor lets whoever spots it fix it there and then — drag the node, redraw the path — while keeping every change reviewable and reversible before anything is committed.
          </p>

          {/* Four sub-modes */}
          <div style={{ fontSize: 10, fontWeight: 800, color: t.orange, letterSpacing: '0.08em', textTransform: 'uppercase' as const, marginBottom: 8 }}>Four Tools</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
            {[
              { icon: '✥', name: 'Move', desc: 'Drag a node to where it really is. When you need survey precision rather than a steady hand, type the exact latitude and longitude into the panel instead.' },
              { icon: '〰', name: 'Waypoints', desc: 'Click a segment to pick up its path, then add, drag or remove the points it bends through. This is how a cable stops cutting across a landmass or an ocean it never touches — the same technique that put Australia\'s cross-country backhauls onto their real highway corridors instead of straight across the Great Australian Bight.' },
              { icon: '+', name: 'Create', desc: 'Click two nodes to run a new segment between them — or click empty water or ground to drop an entirely new node first. Sensible defaults are proposed for length, latency and ID from the geography you drew, and you fill in the rest, including initial capacity and Ready for Service.' },
              { icon: '🗑', name: 'Delete', desc: 'Remove a node or a segment. Deleting a node offers to take its dependent segments with it, so the graph is never left with a cable running to nowhere. Every deletion asks first.' },
            ].map(({ icon, name, desc }) => (
              <div key={name} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 7, padding: '11px 13px', border: `1px solid ${t.orange}33` }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
                  <span style={{ fontSize: 15, color: t.orange, width: 18, textAlign: 'center' as const }}>{icon}</span>
                  <span style={{ fontSize: 11, fontWeight: 800, color: '#ffd9a8' }}>{name}</span>
                </div>
                <div style={{ fontSize: 10, color: 'rgba(240,210,175,0.8)', lineHeight: 1.55 }}>{desc}</div>
              </div>
            ))}
          </div>

          {/* Staging model */}
          <div style={{ fontSize: 10, fontWeight: 800, color: t.orange, letterSpacing: '0.08em', textTransform: 'uppercase' as const, marginBottom: 8 }}>Nothing Is Written Until You Say So</div>
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 8, marginBottom: 16 }}>
            {[
              ['1', 'Every edit is staged, not saved', 'Each change lands as a line in the pending panel beside the map — "Moved SYD1 → -33.8688, 151.2093", "Edited path — Guam–Sydney (6 waypoints)". The map redraws immediately so you can see the result, but the database has not been touched.'],
              ['2', 'Undo and redo the whole session', 'Ctrl+Z steps back through the list, Ctrl+Shift+Z forward again; any single line can be discarded on its own without disturbing the others, and Discard All abandons the lot.'],
              ['3', 'Save All writes, and narrates', 'Each staged change gets a traffic light as it is written — grey queued, amber in flight, green written, red failed — with the record being written named alongside it. A failure stops nothing else: the rest still go through, the failed item stays in the list with its error, and you fix it and retry.'],
              ['4', 'An expandable log of every step', 'The full running commentary is one click away under the progress list, so a batch that took a while can be read back afterwards line by line.'],
              ['5', 'Leaving with unsaved work asks first', 'Switching away from the editor with changes still staged pops a confirmation rather than silently binning them.'],
            ].map(([num, title, desc]) => (
              <div key={num} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <div style={{ width: 20, height: 20, borderRadius: '50%', background: t.orange, color: '#1a1206', fontSize: 10, fontWeight: 800, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{num}</div>
                <div>
                  <span style={{ fontSize: 11, fontWeight: 700, color: '#ffd9a8' }}>{title} — </span>
                  <span style={{ fontSize: 11, color: 'rgba(240,210,175,0.8)', lineHeight: 1.6 }}>{desc}</span>
                </div>
              </div>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' as const }}>
            <div style={{ flex: 1, minWidth: 230, background: 'rgba(250,179,135,0.1)', border: '1px solid rgba(250,179,135,0.35)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#fab387', marginBottom: 4 }}>Everything it writes is marked Draft</div>
              <div style={{ fontSize: 10, color: 'rgba(250,210,180,0.85)', lineHeight: 1.55 }}>
                Every record the editor saves comes back with verification status Draft, whatever it was before — so map-drawn data is visibly unreviewed in Ref Data until someone checks it and promotes it to Verified. Fast correction and data quality are not in tension.
              </div>
            </div>
            <div style={{ flex: 1, minWidth: 230, background: 'rgba(137,180,250,0.1)', border: '1px solid rgba(137,180,250,0.35)', borderRadius: 7, padding: '10px 12px' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#89b4fa', marginBottom: 4 }}>Clear the clutter while you work</div>
              <div style={{ fontSize: 10, color: 'rgba(200,220,255,0.85)', lineHeight: 1.55 }}>
                The editor reuses the Country Viewer and Cable System filters, so you can dim the network down to the one country or the one system you are fixing before you start dragging anything.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ── UI Navigation ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Navigating the Interface</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
          {[
            {
              icon: '‹›',
              title: 'Panel Drawer Toggle',
              desc: 'The arrow button on the left edge of the map collapses the entire left + middle panel (960 px) to give you a full-screen map view. Click again to restore. Great for map presentations and screenshares.',
            },
            {
              icon: '🌊 / 🏗',
              title: 'Subsea Only & Backhaul Only',
              desc: 'Two filter toggles in the top-right control bar. Active only when Country Viewer is running. Subsea Only hides terrestrial routes; Backhaul Only hides subsea. Activating one clears the other.',
            },
            {
              icon: '⚠️',
              title: 'Network Hazards',
              desc: 'OFF by default. Draws live fires, floods, storms, earthquakes and tsunamis from two third-party feeds, and flags which of your nodes and segments each one is near — by default highlighting just those and fading the rest, though you can show the whole network or hide it entirely. The feed loads quietly in the background when the app starts, so switching the layer on is instant — except on a metered connection, where it waits until you ask. Coverage is NOT worldwide: the status panel on the map says what each source can speak for, because an empty map is not an all-clear.',
            },
            {
              icon: '🐋',
              title: 'Living World',
              desc: 'On by default. Every so often a pixel-art ship, whale or something stranger drifts across the open ocean. Purely decorative: the sprites sit in their own map layer UNDER every cable and node, they cannot be clicked, and they never appear on land or on top of a site. Switch it off in the Controls menu — the choice is remembered on this browser.',
            },
            {
              icon: '🏷',
              title: 'Seg Labels Toggle',
              desc: 'Shows segment IDs directly on the map for active and highlighted routes. Automatically enabled when you switch to Country Viewer. Can be toggled manually via the top-right controls.',
            },
            {
              icon: '↔ 🏙 🌊 🌍 🔍 📖',
              title: 'Mode Tabs',
              desc: 'Two top-level tabs — RouteBuilder (RouteFinder + RouteManual sub-tabs) and NetworkExplorer (Country, City Pairs, Systems, Node Search). Each tab clears unrelated highlights so the map stays uncluttered.',
            },
            {
              icon: '🎨',
              title: 'Theme Cycling',
              desc: 'The theme button in the top-right control bar cycles through available colour themes (dark, light, and variants). The theme applies globally — map tiles change automatically to match.',
            },
            {
              icon: '🔎',
              title: 'Asset Search & Ctrl+K',
              desc: 'The box at the top of the app searches nodes, cities, cable systems, segments and countries together. Ctrl+K (⌘K on a Mac) focuses it from anywhere; ↑ / ↓ move through the results, Enter picks one, Escape closes. On a phone it collapses to a magnifier that expands over the header.',
            },
            {
              icon: '📆',
              title: 'Current | Planned Selector',
              desc: 'Above the mode tabs. Current is today\'s live network and the default; Planned takes a quarter from the next eight, or "»" for every planned system with no date filter. Whatever is chosen governs the map, route search, City Pairs and Country Viewer at once, and an amber banner names it until you return to Current.',
            },
            {
              icon: '✓',
              title: 'In-App Confirmations',
              desc: 'Anything destructive or lossy — deleting a node, discarding staged editor changes, leaving a mode with unsaved work — asks in a themed dialog inside the app rather than in the browser\'s grey system box. It reads in the current theme, names the record it is about, colours the button red when the action cannot be undone, and takes Enter to confirm or Escape to cancel.',
            },
          ].map(f => (
            <div key={f.title} style={card({ display: 'flex', flexDirection: 'column', gap: 8 })}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 18, lineHeight: 1, letterSpacing: '-0.02em' }}>{f.icon}</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: t.text, lineHeight: 1.3 }}>{f.title}</span>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{f.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Reading route cards ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Reading Route Cards</div>
        <div style={{ ...card() }}>
          <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.7, margin: '0 0 14px' }}>
            Each result card contains everything you need to evaluate a route commercially and technically.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
            {[
              ['ON-NET / OFF-NET / MIXED', 'Ownership classification. Mixed shows the % of route on our infrastructure.'],
              ['MARGIN X.X', 'Weighted average commercial margin score. Green ≥7.5, amber ≥4.5, red below 4.5.'],
              ['⚠ Repair Date', 'One or more segments on this route have an active outage. Shows estimated repair date.'],
              ['🗓️ Planned Work', 'One or more segments have a scheduled future work window — shown in amber, deliberately quieter than the red outage badge. Shows the earliest planned start date; never affects search or sort.'],
              ['Hops', 'Number of segments. Branching unit nodes are hidden from the path display for readability.'],
              ['RTD', 'Round-trip delay in milliseconds. Calculated from total route distance at fibre speed.'],
              ['Avail', 'End-to-end reliability as a percentage — product of all segment reliability scores.'],
              ['◈ Est. Capacity', 'Available terabits at the bottleneck segment — the limiting factor for the route.'],
            ].map(([badge, desc]) => (
              <div key={badge} style={{ background: t.bgBase, borderRadius: 6, padding: '10px 12px', border: `1px solid ${t.border}` }}>
                <div style={{ fontSize: 10, fontWeight: 700, color: t.blue, marginBottom: 4, fontFamily: 'monospace' }}>{badge}</div>
                <div style={{ fontSize: 10, color: t.textMuted, lineHeight: 1.5 }}>{desc}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ── Roadmap ── */}
      <div style={{ marginBottom: 32 }}>
        <div style={sectionLabel}>Vision & Roadmap</div>
        <div style={{
          background: 'linear-gradient(135deg, #0f1e3c 0%, #1a3a6e 100%)',
          borderRadius: 10, padding: '24px 24px 20px', marginBottom: 14,
        }}>
          <p style={{ fontSize: 15, fontWeight: 700, color: '#fff', margin: '0 0 10px', lineHeight: 1.4 }}>
            RouteBuilder is the foundation for a fully integrated commercial network intelligence platform.
          </p>
          <p style={{ fontSize: 12, color: 'rgba(160,190,255,0.85)', margin: 0, lineHeight: 1.6 }}>
            The network knowledge that today lives in the heads of experienced staff will become a scalable,
            accessible capability available to every person in the business — and, ultimately,
            to our customers themselves.
          </p>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
          {ROADMAP.map(r => (
            <div key={r.title} style={{ ...card(), borderLeft: `4px solid ${r.color}`, paddingLeft: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 18 }}>{r.icon}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: t.text }}>{r.title}</span>
                </div>
                <span style={{
                  fontSize: 9, fontWeight: 700, padding: '2px 7px', borderRadius: 10,
                  background: r.color + '22', color: r.color, border: `1px solid ${r.color}55`,
                  whiteSpace: 'nowrap', letterSpacing: '0.04em',
                }}>{r.tag}</span>
              </div>
              <p style={{ fontSize: 11, color: t.textMuted, lineHeight: 1.6, margin: 0 }}>{r.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Footer ── */}
      <div style={{ textAlign: 'center', padding: '20px 0 0', borderTop: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 11, color: t.textFaint, marginBottom: 8 }}>International Telco · RouteBuilder</div>
        <button
          onClick={handlePrint}
          style={{
            padding: '9px 20px', borderRadius: 7,
            background: t.blue, border: 'none',
            color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer',
          }}
        >
          ↓ Export Guide as PDF
        </button>
      </div>
    </div>
  )
  // ── Print copy ────────────────────────────────────────────────────────────
  // In the print copy (`printOnly` set) none of the `if (page === N && !printAll)` guards above fired, so execution falls through
  // to here with every page const already built. Return just the requested page, or all of them (the Feature Backlog, a live
  // per-user form, is left out of the whole-guide document) with a sheet break between pages.
  if (printAll) {
    const byPage: Record<Page, React.ReactNode> = {
      1: overview, 2: arch, 3: algo, 4: dataModel, 5: projectsGuide, 6: backlogPage, 7: itPage, 8: algoEvalPage, 9: historyPage, 10: rebuildGuidePage, 11: demandLogicPage, 12: cablesPage, 13: demoPage,
    }
    if (printOnly !== 'all') return <div>{byPage[printOnly]}</div>
    const order: Page[] = [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13]
    return (
      <div>
        {order.map((p, i) => <div key={p} style={i < order.length - 1 ? { pageBreakAfter: 'always', breakAfter: 'page' } : undefined}>{byPage[p]}</div>)}
      </div>
    )
  }

  // Default / fallback render path: reached only when printAll is false and
  // page is 1 (no earlier `if (page === N && !printAll)` branch matched).
  // This is effectively the implicit "page === 1" case — see the comment on
  // `overview` above for why there's no explicit `if (page === 1)` guard.

  return overview
}

const PAGE_TITLE: Record<Page, string> = {
  1: 'Product Overview', 2: 'Architecture', 3: 'Search Algorithm', 4: 'Data Model', 5: 'Solution Projects', 6: 'Feature Backlog', 7: 'IT & Enterprise',
  8: 'Algo Evaluation', 9: 'Product History', 10: 'Rebuild Guide', 11: 'Demand Logic', 12: 'Cables & Forecaster', 13: 'Demo walkthrough',
}

/** What the print dialog should lay out: A4, margins, light paper, and nothing cut through a diagram or a table. */
const PRINT_CSS = `
  @media print {
    body > *:not(#rb-guide-print-portal) { display: none !important; }
    :root { color-scheme: light !important; }
    html, body { overflow: visible !important; background: #ffffff !important; }
    #rb-guide-print-portal {
      display: block !important; position: static !important; left: auto !important; top: auto !important; width: 100% !important;
      -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; background: #ffffff !important;
    }
    #rb-guide-print-portal figure, #rb-guide-print-portal svg, #rb-guide-print-portal table, #rb-guide-print-portal tr,
    #rb-guide-print-portal li, #rb-guide-print-portal pre { break-inside: avoid; page-break-inside: avoid; }
    #rb-guide-print-portal h1, #rb-guide-print-portal h2, #rb-guide-print-portal h3 { break-after: avoid; page-break-after: avoid; }
    #rb-guide-print-portal button { display: none !important; }
    @page { size: A4; margin: 14mm 12mm 16mm; background: #ffffff; @bottom-center { content: counter(page) " / " counter(pages); font-size: 9pt; color: #6b7280; } }
  }
`

/**
 * UserGuide — the in-app guide. The interactive guide (`UserGuideBody`) is shown on screen. "Download as PDF" (one page, from the tab bar) and
 * "Export as PDF" (the whole guide) render a second copy of it, in the LIGHT theme, into a print portal directly under <body> and open the
 * print dialog; the injected print stylesheet hides everything else and sets A4, margins and page breaks. The window title is set while
 * printing so the saved file is named after the page.
 */
export function UserGuide(props: Props) {
  const [job, setJob] = useState<'all' | Page | null>(null)
  useEffect(() => {
    if (!job) return
    const style = document.createElement('style')
    style.id = 'rb-print-style'
    style.textContent = PRINT_CSS
    document.head.appendChild(style)
    const title = document.title
    document.title = job === 'all' ? 'RouteBuilder guide' : 'RouteBuilder — ' + PAGE_TITLE[job]
    const done = () => { setJob(null) }
    window.addEventListener('afterprint', done)
    // Let React commit the print copy and the browser paint it before the dialog opens.
    const timer = setTimeout(() => window.print(), 400)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('afterprint', done)
      document.getElementById('rb-print-style')?.remove()
      document.title = title
    }
  }, [job])
  return (
    <>
      <UserGuideBody {...props} onPrint={setJob} />
      {job && createPortal(
        <div id="rb-guide-print-portal" style={{ position: 'fixed', top: 0, left: '-200vw', width: '100vw', background: '#ffffff', WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' } as React.CSSProperties}>
          <ThemeContext.Provider value={lightTheme}>
            <UserGuideBody nodes={props.nodes} segments={props.segments} systems={props.systems} printOnly={job} />
          </ThemeContext.Provider>
        </div>,
        document.body,
      )}
    </>
  )
}
