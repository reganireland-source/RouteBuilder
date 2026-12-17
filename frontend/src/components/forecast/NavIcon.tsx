// Used by: the navigation rail in DemandShell, the Analytics view switcher and the Demand Logic
// guide.
// No state and no fetching. The one idea: all icons are drawn in one style, on one 16 by 16 grid, so they match.
/** The navigation rail's icons — one drawn set (16px, 1.6 stroke, round caps) instead of emoji and symbols. */
// One entry per icon id, as SVG shapes drawn on a 16 by 16 grid. The ids are the names the
// navigation and the Analytics view list use. Drawn by hand in one style, so they sit together
// and take the text colour (stroke is currentColor).
const PATHS: Record<string, React.ReactNode> = {
  dashboard: <><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></>,
  map: <><path d="M1.5 3.5 5.5 2l5 2 4-1.5v10l-4 1.5-5-2-4 1.5z" /><path d="M5.5 2v10M10.5 4v10" /></>,
  analytics: <><path d="M2 2v12h12" /><path d="M5.5 11V8M8.5 11V5M11.5 11V7" /></>,
  deals: <path d="M2 4h12M2 8h12M2 12h8" />,
  queue: <><circle cx="8" cy="8" r="6" /><path d="m5.3 8.2 2 2 3.5-4" /></>,
  // Auto-enrichment: a gauge — a dial with its needle part-way round, the work in progress.
  enrichment: <><path d="M2.5 11.5a5.5 5.5 0 1 1 11 0" /><path d="M8 11.5 10.7 7.2" /><circle cx="8" cy="11.5" r="1" /></>,
  pipeline: <path d="M2 3h12l-4.5 5.5V13l-3-1.5V8.5z" />,
  linked: <><path d="M6.8 9.2a2.4 2.4 0 0 0 3.4 0l2.3-2.3a2.4 2.4 0 0 0-3.4-3.4l-.7.7" /><path d="M9.2 6.8a2.4 2.4 0 0 0-3.4 0L3.5 9.1a2.4 2.4 0 0 0 3.4 3.4l.7-.7" /></>,
  leads: <><circle cx="8" cy="8" r="1.4" /><path d="M4.6 4.6a4.8 4.8 0 0 0 0 6.8M11.4 4.6a4.8 4.8 0 0 1 0 6.8" /></>,
  sites: <><path d="M8 14s4.5-4 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 10 8 14 8 14z" /><circle cx="8" cy="6.5" r="1.5" /></>,
  // InfraDev NDA Cables: a cable run ending at a padlock — a confidential cable.
  nda: <><path d="M1.5 12.5c2.3 0 2.3-8.5 4.7-8.5" /><rect x="7.5" y="8" width="7" height="5.5" rx="1.2" /><path d="M9.3 8V6.6a1.7 1.7 0 0 1 3.4 0V8" /></>,
  cables: <><path d="M2 12c3 0 3-8 6-8s3 8 6 8" /><circle cx="2" cy="12" r="1" /><circle cx="14" cy="12" r="1" /></>,
  export: <><path d="M8 2.5V11M4.8 8 8 11.2 11.2 8" /><path d="M2.5 11.5v2h11v-2" /></>,
  import: <><path d="M8 11V2.5M4.8 5.5 8 2.3l3.2 3.2" /><path d="M2.5 10.5v3h11v-3" /></>,
  // Unmapped Node Codes: angle brackets round a dot — a code that points at nothing yet.
  codes: <><path d="M5.5 3 2.5 8l3 5M10.5 3l3 5-3 5" /><circle cx="8" cy="8" r="1" /></>,
  // Dashboard sections and panels
  // PoP / facility: a building with windows and a door.
  facility: <><rect x="3" y="2" width="10" height="12.5" rx="1" /><path d="M6 5h1M9 5h1M6 8h1M9 8h1" /><path d="M7 14.5v-3h2v3" /></>,
  // Handoff: a circuit arriving at a box (the customer's handoff).
  handoff: <><path d="M1.5 8H8M5.3 5.2 8.1 8l-2.8 2.8" /><rect x="9" y="4" width="5.5" height="8" rx="1" /></>,
  // Transiting: a line running straight through a PoP.
  transit: <><circle cx="8" cy="8" r="2.4" /><path d="M1.5 8h4.1M10.4 8h4.1M12.8 5.8 14.5 8l-1.7 2.2" /></>,
  // Network demand: three linked nodes.
  network: <><circle cx="3.5" cy="12" r="1.6" /><circle cx="12.5" cy="12" r="1.6" /><circle cx="8" cy="3.8" r="1.6" /><path d="M5 11.9h6M4.3 10.5 7.2 5.2M11.7 10.5 8.8 5.2" /></>,
  // A segment: one hop between two landings.
  segment: <><circle cx="3" cy="8" r="1.6" /><circle cx="13" cy="8" r="1.6" /><path d="M4.6 8h6.8" /></>,
  // Aggregate demand: stacked layers, getting wider.
  aggregate: <><path d="M8 2.2 14 5 8 7.8 2 5z" /><path d="m2 8 6 2.8L14 8M2 11l6 2.8 6-2.8" /></>,
  // Country pair: a flag.
  flag: <><path d="M3.5 14V2.5" /><path d="M3.5 3h8l-1.8 2.7 1.8 2.8h-8" /></>,
  // City pair: a skyline.
  city: <><path d="M1.5 14h13" /><rect x="2.5" y="7" width="3.5" height="7" /><rect x="7" y="3" width="3.5" height="11" /><rect x="11.4" y="9" width="2.4" height="5" /></>,
  // Customers: two people.
  customers: <><circle cx="6" cy="5.2" r="2.2" /><path d="M1.8 13.5c0-2.4 1.9-4 4.2-4s4.2 1.6 4.2 4" /><circle cx="11.4" cy="6" r="1.7" /><path d="M11.6 9.6c1.7 0 2.9 1.2 2.9 3.2" /></>,
  // Analytics views
  demandbars: <><rect x="2.5" y="9" width="3" height="5" rx=".6" /><rect x="6.5" y="5" width="3" height="9" rx=".6" /><path d="M6.5 9h3" /><rect x="10.5" y="2" width="3" height="12" rx=".6" /><path d="M10.5 6h3M10.5 10h3" /></>,
  // Terrestrial: a road running away, with its dashed centre line.
  terrestrial: <><path d="M5 14.5 6.6 1.5M11 14.5 9.4 1.5" /><path d="M8 3v1.8M8 7v1.8M8 11v1.8" /></>,
  pyramid: <><path d="M8 2 14.5 14h-13z" /><path d="M5.6 6.5h4.8M3.7 10.2h8.6" /></>,
  // Segment use: one segment between two landings, with the circuits that use it arcing over.
  segmentuse: <><circle cx="3" cy="11.5" r="1.4" /><circle cx="13" cy="11.5" r="1.4" /><path d="M4.4 11.5h7.2" /><path d="M3 10C3 3.5 13 3.5 13 10" /><path d="M8 5.4v3" /></>,
  // Affinity relations: in series = a chain; same routes = two paths that cross; protect pair = a shield.
  inseries: <><rect x="1.5" y="6" width="5" height="4" rx="2" /><rect x="9.5" y="6" width="5" height="4" rx="2" /><path d="M6.5 8h3" /></>,
  sameroutes: <><path d="M2 4.5h3c3 0 3 7 6 7h3M2 11.5h3c3 0 3-7 6-7h3" /><path d="m12.5 2.5 1.8 2-1.8 2M12.5 9.5l1.8 2-1.8 2" /></>,
  protect: <><path d="M8 1.8 13.5 4v4c0 3.2-2.4 5.4-5.5 6.4C4.9 13.4 2.5 11.2 2.5 8V4z" /><path d="m5.7 8.1 1.7 1.7 3-3.4" /></>,
  // Network value: a network of nodes with a coin-like ring on the longest link, the value that rides on capacity.
  networkvalue: <><circle cx="3" cy="12.5" r="1.4" /><circle cx="13" cy="12.5" r="1.4" /><path d="M4.4 12.5h7.2" /><circle cx="8" cy="5.2" r="3.2" /><path d="M8 3.6v3.2M6.9 4.6c.3-.5 1.9-.5 2.2 0s-.4 1-1.1 1.1-1.4.6-1.1 1.1 1.9.5 2.2 0" /></>,
  // Segment affinity: three segments linked by their shared demand, the nearest two bound tightest.
  affinity: <><circle cx="3" cy="12" r="1.5" /><circle cx="8" cy="4" r="1.5" /><circle cx="13" cy="12" r="1.5" /><path d="M4 10.6 7 5.5" strokeWidth="2.6" /><path d="M4.5 12h7M9 5.5l3 5.1" strokeDasharray="1.6 1.6" /></>,
  // Unmet demand: demand bars running past a dashed capacity line.
  unmet: <><path d="M1.5 8h13" strokeDasharray="2 1.6" /><rect x="3" y="2.5" width="4" height="11.5" rx=".8" /><rect x="9.5" y="10" width="4" height="4" rx=".8" /></>,
  price: <><path d="M2.5 2.5h5.2l6 6-5.2 5.2-6-6z" /><circle cx="5.4" cy="5.4" r="1" /></>,
  market: <><circle cx="8" cy="8" r="6" /><path d="M2 8h12M8 2c2.6 2.6 2.6 9.4 0 12M8 2c-2.6 2.6-2.6 9.4 0 12" /></>,
  // settings (below) currently uses this same drawing as filters.
  filters: <><path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7" /><circle cx="10.5" cy="4.5" r="1.5" /><circle cx="5.5" cy="11.5" r="1.5" /></>,
  // Ref data: a database cylinder — the network's reference tables.
  refdata: <><ellipse cx="8" cy="4" rx="5" ry="2" /><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" /></>,
  settings: <><path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7" /><circle cx="10.5" cy="4.5" r="1.5" /><circle cx="5.5" cy="11.5" r="1.5" /></>,
}

// An id with no drawing above renders an empty icon, not an error.
export function NavIcon({ id, size = 16 }: { id: string; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
      {PATHS[id] ?? null}
    </svg>
  )
}
