/**
 * ============================================================================
 * types/index.ts — Shared TypeScript types for the RouteBuilder frontend
 * ============================================================================
 *
 * This file is the single source of truth for every data shape that moves
 * between the React frontend and the FastAPI backend, plus a handful of
 * purely client-side UI types. Almost every component imports from here.
 *
 * Domain glossary (used throughout the app):
 *   - "system"        = a named submarine cable (e.g. EAC, C2C, SJC).
 *   - "wet segment"   = a section of submarine cable under the sea.
 *   - CLS             = Cable Landing Station, where a submarine cable
 *                       comes ashore (NodeType 'landing_station').
 *   - "diversity"     = a physically separate backup path for a route.
 *   - SLD             = Straight Line Diagram, the exported circuit schematic.
 *   - "pinned route"  = a search result the user keeps visible on the map.
 *   - "project"       = a saved customer solution containing one or more
 *                       circuits (each circuit snapshots a route).
 *
 * Persistence note: the reference data (nodes/segments/systems/etc.) lives in
 * normal backend tables, but Project and ProjectCircuit are persisted as
 * whole JSONB documents by the backend — the frontend sends/receives the
 * entire nested object graph (circuits, route snapshots, endpoint configs)
 * in one payload rather than as separate rows.
 */

// ── Core enumerations ─────────────────────────────────────────────────────────
// String-literal unions used across the whole app. They mirror the values the
// backend stores, so changing one here requires a matching backend change.

/**
 * Classification of a network node, which drives map icon styling and routing:
 *  - 'landing_station': a CLS where a submarine cable comes ashore.
 *  - 'primary_pop' / 'secondary_pop' / 'extension_pop': on-net Points of
 *    Presence of decreasing importance.
 *  - 'branching_unit': an undersea splitter on a cable (no buildings/ports).
 *  - 'off_net': a third-party site we can reach but do not operate.
 */
export type NodeType = 'landing_station' | 'primary_pop' | 'secondary_pop' | 'extension_pop' | 'branching_unit' | 'off_net'
/** Whether a node is on the operator's own network ('on_net') or third-party ('off_net'). */
export type OnNet = 'on_net' | 'off_net'
/** Data-quality workflow state for reference data records (nodes/segments). */
export type VerificationStatus = 'draft' | 'under_verification' | 'verified'
/**
 * Ready for Service — whether a CableSystem/CableSegment is already live
 * ('in_service', the default — everything in the dataset is) or a future
 * build not yet commissioned ('planned', paired with an rfs_quarter like
 * "2027-Q3"). Not yet a route-search constraint — just recorded for now.
 */
export type RfsStatus = 'in_service' | 'planned'
/** End of Life — the mirror of RfsStatus. 'active' never retires; 'eol' retires
 *  at the end of its `eol_quarter`. See utils/serviceDate.ts. */
export type EolStatus = 'active' | 'eol'
/** Segment medium: 'wet' = submarine cable section, 'terrestrial' = land fibre. */
export type SegmentType = 'wet' | 'terrestrial'
/**
 * Commercial ownership model of a segment. Used to decide whether a route is
 * "on-net" (see AppConfig.on_net_ownership) and shown in SLD exports:
 * owned outright, IRU (long-term lease), consortium share, integrated lit
 * lease, or off-net resell.
 */
/** 'leasable' = Available but not contracted (likely leasable from an existing partner). 'target' = Prospective Cable: no rights held; modelled for demand only and
 *  excluded from route search unless include_target_cables is set. */
export type Ownership = 'owned' | 'iru' | 'consortium' | 'integrated_lit_lease' | 'offnet_resell' | 'leasable' | 'target'
/**
 * Diversity requirement passed to the route search (RouteRequest.diversity).
 * Controls how physically separate the backup path must be from the primary:
 *  - 'none': no diverse path requested.
 *  - 'terrestrial_origin'/'terrestrial_destination'/'terrestrial_both':
 *    land portions at one/both ends must differ.
 *  - 'wet': the submarine (wet) portions must use different cables.
 *  - 'full': no shared segments at all.
 *  - 'full_nodes': no shared segments AND no shared intermediate nodes.
 */
export type DiversityType = 'none' | 'terrestrial_origin' | 'terrestrial_destination' | 'terrestrial_both' | 'wet' | 'full' | 'full_nodes'
/**
 * Top-level UI mode selected in App.tsx's mode switcher (and mirrored in
 * MobileLayout). Each mode swaps the left-hand panel and changes what the
 * map displays:
 *  - 'routebuilder': constraint-based A→Z route search (SearchForm/RouteList).
 *  - 'routemanual':  hand-build a route hop by hop (RouteManual).
 *  - 'systemviewer': highlight whole cable systems on the map (SystemViewer).
 *  - 'nodefinder':   filter/locate nodes by capability (NodeFinder).
 *  - 'citypair':     city-to-city path summary view (CityPairPanel).
 *  - 'countryviewer': show all systems/nodes touching a country (CountryViewer).
 *  - 'outageviewer': show active cable faults/outages (OutagePanel).
 *  - 'networkeditor': admin-only visual editor — move nodes, edit segment
 *    waypoints and create nodes/segments+capacity directly on the map
 *    (NetworkEditor). Desktop only; hidden from non-admins entirely.
 */
export type AppMode = 'routebuilder' | 'routemanual' | 'systemviewer' | 'nodefinder' | 'citypair' | 'countryviewer' | 'outageviewer' | 'networkeditor'

/**
 * Global app configuration served by GET /api/config and editable by admins.
 * - on_net_ownership: which Ownership values count as "on-net" when the UI
 *   labels a route/segment as on-net vs off-net.
 * - maps_provider: which base map Map.tsx renders — 'google' uses the
 *   GoogleMutant layer, 'osm' (default) uses CARTO tiles.
 */
export interface AppConfig {
  on_net_ownership: string[]
  /** Whose sites are ours for assumed local loops (spec §32): a node whose owner starts with one of these. Default Telstra. */
  our_owners?: string[]
  maps_provider?: 'osm' | 'google'
}

/** Ethernet port speeds available at a node (used inside NodeCapabilities). */
export type PortSpeed = '1G' | '10G' | '100G' | '400G'

/**
 * Optional service capabilities of a node, shown in NodeInfoPanel and used by
 * NodeFinder's capability filters:
 * - backbone: port speeds available per backbone product (IPT = IP Transit,
 *   EPL = Ethernet Private Line, EVPL = Ethernet Virtual Private Line).
 * - underlay: port speeds per underlay product (GID, IPVPN).
 * - colocation: data-centre colocation tier (1 = best) if colo is offered.
 * All sections are optional — an absent section means "not offered here".
 */
export interface NodeCapabilities {
  backbone?: {
    ipt?:  PortSpeed[]
    epl?:  PortSpeed[]
    evpl?: PortSpeed[]
  }
  underlay?: {
    gid?:   PortSpeed[]
    ipvpn?: PortSpeed[]
  }
  colocation?: {
    category: 1 | 2 | 3 | 4 | 5
  }
}

/**
 * A physical network location — CLS, PoP, branching unit or off-net site.
 * This is the vertex type of the routing graph. Fetched via GET /api/nodes,
 * rendered as markers by Map.tsx (styling keyed off `type` and `on_net`),
 * edited in RefDataModal, and referenced everywhere by its `id`.
 * lat/lng are WGS84 degrees; Map.tsx normalises lng for the Pacific-centred
 * view. `verification_status` tracks data quality; `capabilities` powers
 * NodeFinder filtering.
 */
/** POST /api/nodes/{id}/rename — change a node's code and keep every link (dry_run first, then false to make the change). */
export interface NodeCodeChangeRequest { new_id: string; dry_run: boolean; keep_old_as_alias: boolean }
export interface NodeCodeChangeResult {
  old_id: string; new_id: string; node_name: string; applied: boolean; alias_added: boolean
  changes: { label: string; documents: number; references: number }[]
  documents: number; references: number
}

export interface CableNode {
  id: string
  name: string
  lat: number
  lng: number
  type: NodeType
  country: string
  owner?: string
  trading_name?: string
  /** The market its demand is grouped under (Greater Tokyo, US West Coast North…); blank = the city. */
  market?: string | null
  city?: string
  street_address?: string
  description?: string
  capabilities?: NodeCapabilities
  verification_status?: VerificationStatus
  last_verified_date?: string
  on_net?: OnNet
  /** An InfraDev NDA landing: hidden from everyone without InfraDev NDA (spec §32). */
  confidential?: boolean
}

/**
 * A named submarine cable system (e.g. "EAC", "C2C") that groups segments
 * via CableSegment.system_id. Fetched via GET /api/systems; SystemViewer
 * lets users highlight one on the map; `margin` is an optional commercial
 * margin figure used for margin/cost-based route sorting.
 */
export interface CableSystem {
  id: string
  name: string
  description: string
  margin?: number | null
  rfs_status?: RfsStatus
  eol_status?: EolStatus
  eol_quarter?: string | null
  rfs_quarter?: string | null
  fiber_pair_count?: number | null
  consortium_owners?: string[] | null
  /** Demand Forecasting: lit Tbps one fibre pair is designed to carry. */
  design_capacity_per_fp_t?: number | null
  /** An InfraDev NDA cable (spec §32): confidential, known by `code_name`, always 'no rights held'. */
  confidential?: boolean
  code_name?: string | null
}

/**
 * An edge of the routing graph: one section of cable between two nodes.
 * `type` says whether it is a wet (submarine) or terrestrial section, and
 * `system_id` links wet segments to their parent CableSystem. The metric
 * fields (length_km, latency, reliability, cost_weight) feed the backend
 * path-finding algorithm and the totals shown per route. `waypoints` is an
 * optional polyline of [lat, lng] pairs Map.tsx uses to draw the real cable
 * path (smoothed with a Catmull-Rom spline) instead of a straight line.
 * Fetched via GET /api/segments, edited in RefDataModal.
 */
export interface CableSegment {
  id: string
  name: string
  system_id: string
  start_node_id: string
  end_node_id: string
  type: SegmentType
  length_km: number
  reliability: number
  cost_weight: number
  ownership: Ownership
  /** Overrides the system's design capacity per fibre pair (Tbps). */
  design_capacity_per_fp_t?: number | null
  latency: number
  waypoints?: [number, number][]
  verification_status?: VerificationStatus
  last_verified_date?: string
  rfs_status?: RfsStatus
  eol_status?: EolStatus
  eol_quarter?: string | null
  rfs_quarter?: string | null
}

/**
 * Per-hop detail embedded in a Route result — a denormalised snapshot of the
 * CableSegment fields that mattered at search time (so a saved/pinned route
 * still renders correctly even if reference data changes later).
 */
export interface RouteSegmentDetail {
  segment_id: string
  system_id: string
  start_node_id: string
  end_node_id: string
  type: SegmentType
  length_km: number
  reliability: number
  cost_weight: number
  ownership: Ownership
  latency: number
}

/**
 * One candidate path returned by the route search (POST /api/routes).
 * `nodes` is the ordered list of node ids from A-end to Z-end and `segments`
 * the hops between them. The totals are pre-computed by the backend.
 * `diversity_group` pairs a primary route with its diverse partner: routes
 * sharing a group number form a primary+backup pair in the results list.
 * Routes get pinned to the map (PinnedRoute) and snapshotted into project
 * circuits (ProjectCircuit.route_snapshot).
 */
export interface Route {
  id: string
  nodes: string[]
  segments: RouteSegmentDetail[]
  total_cost: number
  total_length_km: number
  total_latency: number
  end_to_end_reliability: number
  diversity_group: number
}

/**
 * The search constraints sent to POST /api/routes. Built interactively by
 * SearchForm (or auto-filled from natural language via NlpChat/NlpParseResponse).
 * All the must_include_/must_avoid_ arrays hold ids (nodes/segments/systems)
 * or ISO country codes; `diversity` requests a physically separate backup
 * path (see DiversityType); the hop caps bound path length; `optimise_for`
 * picks the backend cost function (e.g. latency vs distance).
 */
export interface RouteRequest {
  start_node_id: string
  end_node_id: string
  must_include_nodes: string[]
  must_avoid_nodes: string[]
  must_avoid_segments: string[]
  must_include_segments: string[]
  must_include_systems: string[]
  must_avoid_systems: string[]
  must_include_countries?: string[]
  must_avoid_countries?: string[]
  diversity: DiversityType
  max_wet_hops?: number
  max_terrestrial_hops?: number
  optimise_for?: string
  /**
   * "Only route over what is in service on this date" — an ISO YYYY-MM-DD.
   *
   * The UI sends today's date by default, so a normal search can never quote a
   * route over a cable that has not been commissioned yet; pushing the date
   * forward is how you plan against a future network. Omitting it entirely
   * means no RFS filtering at all, which is what every existing API client
   * gets.
   *
   * Backend resolution (backend/app/rfs.py): a segment is excluded when the
   * LATER of its own and its owning system's RFS date falls after this date,
   * with "YYYY-Qn" resolving to the last day of that quarter.
   */
  service_date?: string
  /** Demand Forecasting: also route over Prospective Cables (cables we hold no
   *  rights on). Off by default. */
  include_target_cables?: boolean
  /** Also route over InfraDev NDA cables — honoured by the server only for a viewer who holds InfraDev NDA. */
  include_nda_cables?: boolean
  /** Forecasting: assume a local loop from a leased cable's partner landing to our site in the same city. Virtual, never owned. */
  include_assumed_loops?: boolean
  /** Leave every terrestrial segment (and assumed loop) out: landing station to landing station. */
  subsea_only?: boolean
  candidate_pool?: number
}

/**
 * Result envelope of POST /api/routes. `routes` is the flat list;
 * `primary_routes`/`diverse_routes` split them when a diversity option was
 * requested (matched up via Route.diversity_group). App.tsx stores this as
 * `response` and RouteList renders it.
 */
export interface RouteResponse {
  routes: Route[]
  primary_routes: Route[]
  diverse_routes: Route[]
  total_found: number
}

/**
 * Capacity record for one segment (GET /api/capacity), in terabits.
 * Shown in CapacityDashboard and used by capacity-based route sorting.
 */
/** A segment's capacity, in Tbps. Total = Free + Reserved + Used:
 *  - available_capacity_t: Free / spare — what route search and every "can I
 *    sell this" view use;
 *  - reserved_capacity_t: held back (committed to a customer or project, or
 *    kept for restoration) but not yet carrying traffic. Older records and
 *    backends may omit it: treat missing as 0 (see utils/capacity.ts);
 *  - Used is derived: total − free − reserved. */
export interface SegmentCapacity {
  segment_id: string
  total_capacity_t: number
  available_capacity_t: number
  reserved_capacity_t?: number
}

/** A scheduled capacity upgrade on one segment (Tbps): extra capacity that does not exist yet, part of which may be reserved. Kept apart from
 *  SegmentCapacity because it comes from a different source. `timeframe` is a quarter (2027-Q3) or a month (2027-05); `status` is "due" once its
 *  quarter has passed (it then stops adding supply and should be in the capacity file). Backend: app/future_builds.py. */
export interface FutureBuild {
  id: string
  segment_id: string
  build_capacity_t: number
  reserved_capacity_t: number
  timeframe: string
  quarter: string
  status: 'scheduled' | 'due'
  /** Build less reserved: what the build adds that can be sold. */
  sellable_t: number
  updated_by?: string | null
  updated_at?: string | null
}
export type FutureBuildInput = { segment_id: string; build_capacity_t: number; reserved_capacity_t: number; timeframe: string }
export interface FutureBuildImportResult { added: number; updated: number; skipped: { line: number; reason: string }[]; skipped_count: number }

/**
 * Which of the two outage record kinds a SegmentOutage/ParsedOutage row is:
 *  - 'outage': a CURRENT live fault on the network (the original/default kind
 *    — legacy rows with no event_type stored are treated as this).
 *  - 'planned_event': a FUTURE scheduled network work (e.g. a maintenance
 *    window) that MAY take the segment down later. Never counts as a live
 *    outage for map "down" styling or route outage warnings.
 */
export type OutageEventType = 'outage' | 'planned_event'

/**
 * An active/historical cable fault OR a future planned network event on a
 * segment (GET /api/outages). Drives the 'outageviewer' mode (OutagePanel)
 * and outage warnings/sorting in route results. Dates are ISO strings;
 * repair fields are null while unknown.
 *
 * `event_type` distinguishes the two kinds this record can represent
 * (defaults to 'outage' when absent, so legacy rows are unaffected):
 *  - 'outage' rows use fault_date/repair_start/estimated_repair_date as
 *    before.
 *  - 'planned_event' rows leave repair_start/estimated_repair_date null and
 *    instead carry planned_start/planned_end — the maintenance window to
 *    show. fault_date still means "date this record was logged/raised" for
 *    both kinds.
 */
/** How materially a real outage (event_type "outage" only — Planned Events
 *  don't carry this) affects customer traffic. See
 *  utils/outageImpact.ts for the colour/label/resolution logic built on
 *  this type; `null` there means "not yet classified" (a legacy row, or an
 *  parsed row whose table never said — the Outage Parser only reads
 *  explicit wording and never guesses; see outage_reader/rows.py). */
export type ServiceImpact = 'impacting' | 'partial_impacting' | 'non_impacting'

export interface SegmentOutage {
  segment_id: string
  fault_id: string
  fault_date: string
  repair_start?: string | null
  estimated_repair_date?: string | null
  description: string
  event_type?: OutageEventType
  planned_start?: string | null
  planned_end?: string | null
  /** Real outages only; null/absent means not yet classified — see
   *  {@link ServiceImpact}'s own doc comment. */
  service_impact?: ServiceImpact | null
}

/** One tracked cable repair ship's most recent AIS position — null fields
 *  mean nothing has been received for this ship yet (not transmitting since
 *  the backend started, or live tracking isn't configured at all). */
export interface TrackedShipLive {
  lat: number | null
  lon: number | null
  sog: number | null          // speed over ground, knots
  cog: number | null          // course over ground, degrees
  true_heading: number | null // degrees; null when AIS itself reported "not available"
  nav_status: number | null   // raw AIS navigational-status code
  last_seen_utc: string | null
  /** Which provider supplied this fix, e.g. "aisstream" — see ShipSource. */
  source?: string | null
}

/** One AIS position provider, as GET /api/ships/sources reports it. */
export interface ShipSource {
  id: string
  label: string
  kind: 'stream' | 'poll'
  /** Env var holding the provider's API key — keys are never sent to the browser. */
  env_key: string
  coverage: string
  pricing: string
  configured: boolean
  /** Usable at no cost, within its free limits. */
  free: boolean
  /** The provider's free-tier limits (polled sources only). */
  free_limits: ShipSourceLimits | null
  /** Share mode: stream = always listening; rotation = steady hourly checks
   *  through the ships; midpoint = monthly-allowance top-ups halfway between.
   *  Other modes: primary = first in the order; always = asked about every
   *  ship. fallback = fills gaps (either mode). */
  role: 'stream' | 'rotation' | 'midpoint' | 'primary' | 'fallback' | 'always' | 'unused'
  status: 'ok' | 'error' | 'checking' | 'disabled'
  detail: string
  ships_located: number
  ships_tracked: number
  /** Polled sources only: this month's / this hour's calls, limits and the
   *  next time the scheduler will let it call. */
  usage: {
    calls_this_month: number; calls_last_hour: number
    per_month: number | null; per_hour: number | null
    next_call_utc: string | null
  } | null
}

/** Call limits for one polled source; null = no limit of that kind. */
export interface ShipSourceLimits { per_month: number | null; per_hour: number | null }

/** Busy hours: local hours start–end at a whole-hour UTC offset, during which
 *  monthly allowances are spent `weight` times faster. */
export interface ShipBusyHours { start_hour: number; end_hour: number; utc_offset: number; weight: number }

export interface ShipTrackingSettings {
  /** Sources in priority order (free first by default). */
  order: string[]
  /** share: free sources take turns, each ship refreshed as often as their
   *  combined free limits allow, paid ones fill gaps; fallback: each later
   *  source only asked about ships no earlier one has located within
   *  stale_minutes; always: all run, freshest wins. */
  mode: 'share' | 'fallback' | 'always'
  /** Sources without limits: check interval in busy hours (×weight otherwise). */
  poll_minutes: number
  stale_minutes: number
  limits: Record<string, ShipSourceLimits>
  peak: ShipBusyHours
}

/** Share mode's polling plan for the current ship count. */
export interface ShipPollingPlan {
  ships: number
  /** Steady sources (hourly limit) rotating through every ship. */
  rotation: { sources: string[]; hours_per_ship: number } | null
  /** Monthly-allowance sources adding a check at the midpoint of a ship's
   *  rotation gap; typical hours between top-ups for any one ship. */
  topups: { label: string; busy_hours_per_ship: number | null; quiet_hours_per_ship: number | null }[]
  /** Sources without limits, used only for ships nothing else located. */
  gap_fillers: string[]
  upcoming: { at: string; source: string; mmsi: string; kind: 'rotation' | 'midpoint' | 'oldest' }[]
}

/** GET /api/ships/sources. `plan` is null outside share mode. */
export interface ShipSourcesResponse {
  settings: ShipTrackingSettings
  sources: ShipSource[]
  plan: ShipPollingPlan | null
  busy_now: boolean
}

/** A cable repair ship RouteBuilder is tracking for mobilisation planning,
 *  with its live position merged in by GET /api/ships. Keyed by MMSI, not
 *  MarineTraffic's own shipid — see ShipTrackerDialog.tsx's header comment. */
export interface TrackedShip {
  mmsi: string
  name: string
  imo?: string | null
  added_at: string
  /** Slug into /ships/<sprite>.png (public/ships/), e.g. "teneo". "generic"
   *  is the fallback for any ship added without a custom sprite. */
  sprite: string
  /** Most recent fix ever received, persisted so it survives restarts. */
  last_known?: TrackedShipLive | null
  /** Fix received since the backend started, else last_known. Judge its age
   *  from last_seen_utc (see utils/shipFixAge.ts) — it may be hours old. */
  live: TrackedShipLive | null
}

/** A pair of cable systems that must NOT interconnect at a node (see InterconnectRule). */
// ── Outage Parser ─────────────────────────────────────────────────────────────
// A single proposed outage returned by POST /api/outages/parse (a rule-based table reader — no AI). The first
// fields are the SegmentOutage shape that gets saved; the rest are review-only metadata driving the
// traffic-light UI (green/amber/red), the segment picker and the "why this segment" tooltip.
export interface ParsedOutage {
  segment_id: string
  fault_id: string
  fault_date: string
  repair_start: string | null
  estimated_repair_date: string | null
  description: string
  matched: boolean                       // was it matched to a real segment_id?
  confidence: 'high' | 'low' | 'none'    // green / amber / red
  candidates: string[]                   // other plausible segment_ids (for amber)
  raw_cable: string                      // cable name as written in the source
  raw_segment: string                    // segment text as written in the source
  event_type?: OutageEventType           // 'outage' (default) or 'planned_event' — mirrors SegmentOutage
  planned_start?: string | null          // Planned Events only: ISO window start date
  planned_end?: string | null            // Planned Events only: ISO window end date
  // Outage mode only (mirrors SegmentOutage.service_impact); null means the
  // model wasn't confident enough to resolve it — OutageParserModal blocks
  // "Accept All & Replace" until every matched outage row has one set.
  service_impact?: ServiceImpact | null
  match_reason?: string                  // what the segment was matched on ("system C2C, segment 3C, KR, JP")
  source?: number                        // which table of the input the row came from
  source_row?: number                    // its line within that table
}

/** One column of a table the Outage Parser read, and the field it was taken to be. */
export interface OutageColumn {
  index: number
  header: string
  field: string | null                   // a key of OutageParseResponse.fields, or null when ignored
  how: 'header' | 'content' | 'you' | 'note' | ''
  sample: string[]
}

/** How one table was read — shown so the person can correct the column mapping. */
export interface OutageSource {
  name: string
  format: string                         // tab | comma | semicolon | pipe | spaces | lines | xlsx
  rows: number
  header_row: number                     // -1 = no header row
  day_first: boolean
  day_first_certain: boolean
  columns: OutageColumn[]
  preview: string[][]
}

/** The person's corrections for one table, sent back to read it again. */
export interface OutageMapping {
  header_row?: number
  columns?: Record<string, string>       // column index → field key, '' to ignore
  day_first?: boolean
}

export interface OutageParseResponse {
  proposals: ParsedOutage[]
  existing_count: number                 // how many outages the replace would overwrite
  sources: OutageSource[]
  warnings: string[]
  fields: Record<string, string>         // field key → label, for the mapping dropdowns
}

export interface DisallowedPair {
  system_a: string
  system_b: string
  reason: string
}

/** A pair of cable systems explicitly allowed to interconnect at a node (see InterconnectRule). */
export interface AllowedPair {
  system_a: string
  system_b: string
  reason: string
}

/** A specific segment allowed as a hand-off at a node that otherwise has no_handoff set. */
export interface AllowedHandoffSegment {
  segment_id: string
  reason: string
}

/**
 * Per-node interconnect policy consumed by the backend route search
 * (GET/POST /api/rules, managed in RefDataModal). Encodes physical/commercial
 * reality at a site: which cable systems can(not) hand traffic to each other
 * there, or `no_handoff` to forbid all transit through the node except via
 * `allowed_handoff_segments`.
 */
export interface InterconnectRule {
  node_id: string
  disallowed_pairs: DisallowedPair[]
  allowed_pairs: AllowedPair[]
  no_handoff?: boolean
  allowed_handoff_segments?: AllowedHandoffSegment[]
}

/**
 * Client-side only: a cable system the user highlighted in SystemViewer mode,
 * plus the display colour assigned to it. Held in App.tsx state and passed to
 * Map.tsx for rendering.
 */
export interface SelectedSystem {
  systemId: string
  color: string
}

/**
 * Client-side only: a route the user has "pinned" so it stays drawn on the
 * map after new searches. `pinId` is a locally generated unique id, `color`
 * the assigned display colour and `searchLabel` a human summary of the search
 * that produced it (e.g. "HKG → SIN"). When the pin came from opening a saved
 * project, projectId/circuitId/circuitLabel link it back to that circuit.
 * Held in App.tsx state (`pinnedRoutes`) and rendered by Map.tsx/RouteList.
 */
export interface PinnedRoute {
  pinId: string
  route: Route
  color: string
  searchLabel: string
  projectId?: string
  circuitId?: string
  circuitLabel?: string
}

/**
 * A city and the node ids located in it, from GET /api/city-pairs/cities.
 * Populates the origin/destination pickers in CityPairPanel.
 */
export interface CityInfo {
  name: string
  node_ids: string[]
  country: string
}

/** An intermediate CLS a city-pair route passes through (id + display name). */
export interface CityPairIntermediateNode {
  node_id: string
  name: string
}

/**
 * One high-level city-to-city path from POST /api/city-pairs/search.
 * Unlike Route, this is summarised at cable-system level: which systems the
 * path rides, which CLS nodes it lands at, and headline latency/length/
 * reliability figures. Rendered by CityPairPanel in 'citypair' mode.
 */
export interface CityPairRoute {
  id: string
  systems: string[]
  system_names: string[]
  nodes: string[]
  cls_nodes: string[]
  intermediate_cls: CityPairIntermediateNode[]
  total_latency_ms: number
  total_length_km: number
  end_to_end_reliability: number
  hop_count: number
}

/** Result envelope of POST /api/city-pairs/search: the echoed city names plus candidate routes. */
export interface CityPairResponse {
  origin_city: string
  destination_city: string
  routes: CityPairRoute[]
}

/**
 * Sort orders the NLP assistant can request for route results
 * (NlpParseResponse.sort_mode), applied by RouteList. Several values are
 * aliases so the language model can use natural wording.
 */
export type NlpSortMode =
  | 'hops'                             // hop count
  | 'distance' | 'length'             // total km (length is alias)
  | 'latency'                          // round-trip delay
  | 'availability' | 'reliability'     // end-to-end availability
  | 'margin' | 'cost'                  // route margin
  | 'capacity'                         // available capacity
  | 'ownership'                        // on-net ownership
  | 'outages'                          // push outage routes down

/**
 * Client-side only: everything Map.tsx needs to spotlight one country in
 * 'countryviewer' mode — which systems touch it (with per-system colours),
 * which terrestrial segments and nodes belong to it, plus a centroid and
 * lat/lng bounding box for zooming. Built by CountryViewer, held in App.tsx.
 * Note it uses Set/Map so it is not JSON-serialisable (never persisted).
 */
export interface CountryHighlight {
  countryCode: string
  countryName: string
  systemIds: Set<string>
  systemColors: Map<string, string>
  terrestrialSegIds: Set<string>
  nodeIds: Set<string>
  centroid: [number, number]
  boundsLL: [[number, number], [number, number]]
}

/**
 * Client-side only: the outcome of the top-of-map Asset Filter bar's active
 * badge selection — which nodes/segments currently pass every selected
 * filter category. `active` is false whenever no badge is selected at all,
 * which Map.tsx reads as "don't dim anything" rather than "match nothing".
 * Built by AssetFilterBar, held in App.tsx (and threaded through to
 * MobileLayout), same shape/lifecycle as CountryHighlight above.
 */
export interface AssetFilterMatch {
  active: boolean
  nodeIds: Set<string>
  segmentIds: Set<string>
}

// ── Interface Types ───────────────────────────────────────────────────────────

/**
 * A physical hand-off interface type (e.g. "10GBASE-LR") from
 * GET /api/interfaces. Referenced by EndpointConfig.interface_id and managed
 * in RefDataModal; shown on SLD exports.
 */
export interface InterfaceType {
  id: string
  name: string
  description?: string
}

// ── Customer Solution Projects ────────────────────────────────────────────────

/**
 * Toggles controlling which figures appear on a project's exported SLD
 * (Straight Line Diagram) — per-route latency, per-segment latency, distance,
 * ownership labels, reliability and RTD (round-trip delay). Stored on the
 * Project (and optionally overridden per circuit via sld_config_override);
 * consumed by utils/generateDiagram.ts.
 */
export interface SldConfig {
  show_latency: boolean
  show_segment_latency: boolean
  show_distance: boolean
  show_ownership: boolean
  show_reliability: boolean
  show_rtd: boolean
}

/** Default SLD toggles applied to newly created projects (reliability off, everything else on). */
export const DEFAULT_SLD_CONFIG: SldConfig = {
  show_latency: true,
  show_segment_latency: true,
  show_distance: true,
  show_ownership: true,
  show_reliability: false,
  show_rtd: true,
}

/**
 * Customer-facing details for one end (A-end or Z-end) of a circuit: the
 * customer site, local access arrangements (CC = cross connect, LL = local
 * loop, each with supplier and who arranges it), hand-off interface,
 * bandwidth and protection. Filled in via TechEnrichmentPanel and printed on
 * SLD exports. Persisted as part of the ProjectCircuit JSONB document.
 */
export interface EndpointConfig {
  customer_site_name?: string
  customer_site_address?: string
  access_type?: string
  cc_supplier?: string
  cc_arranged_by?: string
  ll_supplier?: string
  ll_arranged_by?: string
  interface_id?: string
  bandwidth?: string
  protection?: string
}

/**
 * One circuit inside a saved Project. It freezes the chosen route as
 * `route_snapshot` (plus `protect_route_snapshot` when a diverse/protected
 * pair was selected) so the design survives later reference-data edits, and
 * carries the technical enrichment (service type, bandwidth, protection,
 * frame size, L1 settings) and per-end customer details (a_end/z_end).
 * `pin_color`/`search_label` restore the map pin when the project is opened.
 * Persisted inside the Project JSONB document via the /api/projects endpoints.
 */
export interface ProjectCircuit {
  circuit_id: string
  label?: string
  order: number
  route_snapshot: Route
  search_label: string
  pin_color: string
  // optional second route for diverse/protected circuits
  protect_route_snapshot?: Route
  protect_search_label?: string
  circuit_description?: string
  service_type?: string
  bandwidth?: string
  protection?: string
  frame_size?: string
  l1_settings?: string
  a_end: EndpointConfig
  z_end: EndpointConfig
  sld_config_override?: Partial<SldConfig>
  /** Demand Forecasting: this circuit is a circuit option of that solution. */
  solution_id?: string | null
  /** Overridden option share (0–1); otherwise an even split. */
  share?: number | null
  share_overridden?: boolean
}

/**
 * A saved customer solution: opportunity metadata (account manager, solution
 * architect, opportunity id/name), visibility, SLD display settings and the
 * list of circuits. The whole object — circuits and route snapshots included —
 * is persisted by the backend as a single JSONB document via the
 * /api/projects endpoints; there are no separate circuit rows. Managed in
 * ProjectsModal; SLD/DrawIO/Visio exports are generated from it by
 * utils/generateDiagram.ts.
 */
export interface Project {
  id: string
  name: string
  account_manager?: string
  solution_architect?: string
  opportunity_id?: string
  opportunity_name?: string
  description?: string
  date_prepared?: string
  visibility: 'public' | 'confidential'
  sld_config: SldConfig
  circuits: ProjectCircuit[]
  created_at?: string
  updated_at?: string
}

/**
 * Structured route-search intent extracted from a natural-language sentence
 * by POST /api/nlp/parse (used by NlpChat). Mirrors RouteRequest field-for-
 * field (nullable where the sentence didn't specify), plus the model's
 * `explanation`, a `confidence` grade, any `ambiguities` it wants the user to
 * resolve, and an optional result `sort_mode`. App.tsx converts this into a
 * RouteRequest and runs the search.
 */
export interface NlpParseResponse {
  start_node_id: string | null
  end_node_id: string | null
  must_include_nodes: string[]
  must_avoid_nodes: string[]
  must_include_segments: string[]
  must_avoid_segments: string[]
  must_include_systems: string[]
  must_avoid_systems: string[]
  must_include_countries: string[]
  must_avoid_countries: string[]
  diversity: DiversityType
  max_wet_hops?: number | null
  max_terrestrial_hops?: number | null
  optimise_for?: string | null
  sort_mode: NlpSortMode | null
  explanation: string
  confidence: 'high' | 'medium' | 'low'
  ambiguities: string[]
}

/**
 * One PROPOSED landing station from POST /api/cableimport/research — never
 * a real Node, just what the Cable Import wizard's step 2 pre-fills a row
 * with. lat/lng are rough city-centre approximations at best.
 */
export interface ResearchedLandingStation {
  name: string
  city: string | null
  country: string | null
  lat: number | null
  lng: number | null
}

/**
 * Result of POST /api/cableimport/research — aggregated, LLM-extracted facts
 * about a named submarine cable this org does not own, for the Cable Import
 * wizard's step 1 to pre-fill. Every field is a PROPOSAL the reviewer can
 * freely edit or discard, never written to the database by this call alone.
 * `sources_used` is `["wikipedia"]` and/or `["model_knowledge"]` (the latter
 * always present as the fallback of last resort); `confidence`/`notes` say
 * how much to trust the rest.
 */
export interface CableResearchResult {
  cable_name: string
  description: string
  consortium_owners: string[]
  fiber_pair_count: number | null
  rfs_status: RfsStatus
  rfs_quarter: string | null
  landing_stations: ResearchedLandingStation[]
  sources_used: string[]
  confidence: 'high' | 'medium' | 'low'
  notes: string
}

// ── Technical Enrichment Lookups ─────────────────────────────────────────────

/**
 * One entry of an admin-editable dropdown list (service types, bandwidths,
 * protection modes, ...) served by /api/tech-lookups/{table}. `order`
 * controls dropdown ordering. Managed in RefDataModal, consumed by
 * TechEnrichmentPanel when enriching project circuits.
 */
export interface TechLookupItem {
  id: string
  label: string
  order: number
  description?: string
}

/** The set of lookup table names accepted by the /api/tech-lookups/{table} endpoints. */
export type TechLookupTable =
  | 'tech_service_types'
  | 'tech_bandwidths'
  | 'tech_protections'
  | 'tech_frame_sizes'
  | 'tech_access_types'
  | 'tech_arranged_by'
  | 'tech_l1_settings'

/** Human-readable titles for each tech lookup table, used in admin UI headings. */
export const TECH_LOOKUP_LABELS: Record<TechLookupTable, string> = {
  tech_service_types: 'Service Types',
  tech_bandwidths:    'Bandwidths',
  tech_protections:   'Protection Modes',
  tech_frame_sizes:   'Frame Sizes (MTU)',
  tech_access_types:  'Access Types',
  tech_arranged_by:   'Arranged By',
  tech_l1_settings:   'L1 / Optical Settings',
}

// ── Solution Notes ────────────────────────────────────────────────────────────

/** Severity of a SolutionNote, used for badge colouring (info/warning/critical). */
export type NoteSeverity = 'info' | 'warning' | 'critical'
/** Whether a NoteCategory attaches its notes to nodes or to segments. */
export type NoteAppliesTo = 'node' | 'segment'

/**
 * An engineering/commercial annotation pinned to a node OR a segment
 * (exactly one of node_id/segment_id is set), e.g. "permit required at this
 * CLS". CRUD via /api/solution-notes; surfaced by SolutionNotesOverlay when
 * a route touches the annotated asset.
 */
export interface SolutionNote {
  id: string
  node_id?: string
  segment_id?: string
  category_id: string
  title: string
  text: string
  severity: NoteSeverity
  created_at?: string
}

/**
 * Grouping bucket for solution notes (from /api/note-categories); applies_to
 * says whether its notes attach to nodes or segments, `order` sorts display.
 */
export interface NoteCategory {
  id: string
  label: string
  applies_to: NoteAppliesTo
  order: number
}

/**
 * A user-submitted feature request with a simple kanban status, created from
 * the UserGuide screen via POST /api/feature-requests.
 */
export interface FeatureRequest {
  id: string
  title: string
  description: string
  category: string
  status: 'backlog' | 'in_development' | 'completed'
  created_at: string
}


// ── Hazards (the optional "Network Hazards" overlay) ────────────────────────
//
// Live disaster events from two third-party feeds — bushfire.io and USGS —
// normalised by the backend into one shape (see backend/app/hazards/). The
// browser never talks to either upstream: the bushfire.io API key lives on the
// server, and one cached backend fetch serves every open tab.
//
// COVERAGE IS NOT GLOBAL and the UI has to say so. bushfire.io serves Australia,
// North America and Europe only; USGS covers the whole planet but only
// earthquakes. Hence `HazardSourceStatus.coverage`: an empty map over Tokyo
// means "no earthquake this week", not "nothing is wrong".

/** What physically happened. Deliberately coarse — 11 kinds, not the feed's 46. */
export type HazardKind =
  | 'fire' | 'flood' | 'storm' | 'cyclone' | 'earthquake' | 'tsunami'
  | 'landslide' | 'marine' | 'power' | 'hazmat' | 'other'

/** Ascending. Both feeds are mapped onto this one ladder. */
export type HazardSeverity = 'advisory' | 'watch' | 'warning' | 'emergency'

/** One of OUR assets that falls within range of a hazard. */
export interface HazardAsset {
  id: string
  kind: 'node' | 'segment'
  label: string
  /** Great-circle km from the hazard centroid. */
  distance_km: number
}

export interface Hazard {
  /** Source-prefixed, e.g. "usgs:7000thl5" — ids from two feeds cannot collide. */
  id: string
  source: string
  source_label: string
  kind: HazardKind
  severity: HazardSeverity
  title: string
  /** Plain text. Never HTML — render as a text node. */
  detail: string
  url?: string | null
  /** The issuing agency, e.g. "Geoscience Australia". */
  attribution: string
  lat: number
  lng: number
  /** GeoJSON, already simplified server-side. Null when the source gave a point. */
  geometry?: Record<string, unknown> | null
  reported_at?: string | null
  updated_at?: string | null
  /** Our nodes and segments within range, nearest first. */
  affected: HazardAsset[]
}

export interface HazardSourceStatus {
  source: string
  label: string
  ok: boolean
  count: number
  /** Why it failed. Safe to display — never contains the API key. */
  error?: string | null
  /** What this source can actually speak for. Shown so an empty map is not
   *  misread as "all clear". */
  coverage: string
}

/**
 * How much of OUR network to draw while the hazard layer is on.
 *
 *   all     — the map as normal; hazards sit on top of the full network.
 *   inRange — assets within range of a hazard are highlighted in that hazard's
 *             severity colour and everything else fades back. The default,
 *             because the question this layer answers is "what of mine is at
 *             risk", and a full network drawn at equal weight buries the answer.
 *   none    — the network is hidden entirely, leaving basemap and hazards. For
 *             reading the hazard picture without our own cables over it.
 */
export type HazardAssetView = 'all' | 'inRange' | 'none'

/**
 * WHICH in-range assets the "in range" view highlights — a second filter that
 * only means anything while HazardAssetView is 'inRange'.
 *
 *   onNet — only nodes and segments on our own network. The default: the layer
 *           exists to answer "what of MINE is at risk", and a third-party site
 *           near a fire is someone else's incident.
 *   all   — every in-range asset, ours or not. For when the exposure that
 *           matters is a supplier's, e.g. an off-net tail you rely on.
 *
 * Off-net assets are not hidden by 'onNet' — they fade back like any other
 * asset out of range, so the surrounding network stays legible as context.
 * See utils/onNet.ts for how on-net is decided (it is not symmetrical between
 * nodes and segments, and most nodes do not state it).
 */
export type HazardOwnerView = 'onNet' | 'all'

export interface HazardFeed {
  hazards: Hazard[]
  sources: HazardSourceStatus[]
  fetched_at: string
  /** True when at least one source failed — drives the degraded banner. */
  degraded: boolean
}

/**
 * ── KML / KMZ cable route geometry ──────────────────────────────────────────
 *
 * A segment's path as surveyed, uploaded from a KMZ/KML, replacing the
 * hand-placed `waypoints` approximation where one exists.
 *
 * TWO RESOLUTIONS, AND THE SPLIT IS THE WHOLE DESIGN. The app fetches every
 * segment at boot; that payload is ~180KB today because waypoints are a median
 * of two points per segment. A surveyed route carries thousands of points for
 * ONE segment, so shipping full resolution for all 322 would be ~39MB per page
 * load to draw detail finer than a pixel. So `display_path` (simplified to 150
 * points, measured at 0.16px of error at world zoom) rides along for the
 * overview, and the full path is fetched per segment on demand.
 */
/**
 * Where a segment's KML geometry came from. 'upload' is a KMZ/KML someone
 * attached — potentially a real carrier survey. 'submarinecablemap' is fetched
 * from submarinecablemap.com's public map data: real geometry, but a
 * simplified public trace rather than an as-laid route, and never labelled
 * "surveyed" anywhere in this app — see backend/app/db.py's m062 migration and
 * utils/generateKml.ts.
 */
export type KmlSource = 'upload' | 'submarinecablemap'

export interface KmlPathInfo {
  link_id: string
  version: number
  /** Simplified path, [[lat, lng], ...] — what the overview map draws. */
  display_path: [number, number][]
  /** Length measured along the FULL path, not this simplified one. */
  length_km: number | null
  /** Points in the full path — how much detail is waiting behind the on-demand fetch. */
  point_count: number
  /** How far each end sits from its node. A KML legitimately stops at the beach
   *  manhole rather than inside the station, so a few km is normal. */
  a_end_gap_km: number | null
  z_end_gap_km: number | null
  /** The file was drawn Z→A and was turned round on import. */
  reversed: boolean
  /** Placemark points carried by the file (BMH, repeaters). Stored, not drawn. */
  point_markers: number
  source: KmlSource
}

/** GET /api/kml/paths — every segment's simplified path, keyed by segment id. */
export interface KmlPathsResponse {
  paths: Record<string, KmlPathInfo>
  count: number
  display_point_budget: number
}

/** GET /api/kml/paths/{id} — one segment's full-resolution path. */
export interface KmlFullPath {
  segment_id: string
  link_id: string
  version: number
  full_path: [number, number][]
  points: { name: string; lat: number; lng: number; folder: string | null }[]
  length_km: number | null
  point_count: number
  a_end_gap_km: number | null
  z_end_gap_km: number | null
  reversed: boolean
  source: KmlSource
}

/** What POST /api/kml/upload reports back about one attached file. */
export interface KmlUploadResult {
  segment_id: string
  link_id: string
  version: number
  placemark_name: string
  length_km: number | null
  /** The segment's stored length_km, for the data-quality comparison. Routing
   *  keeps using the stored value — the KML never changes it. */
  stored_length_km: number
  point_count: number
  display_point_count: number
  a_end_gap_km: number | null
  z_end_gap_km: number | null
  reversed: boolean
  needs_review: boolean
  points_stored: number
  paths_in_file: number
}

/**
 * One place suggest_cuts() (backend/app/kml/flatten.py) thinks a declared
 * segment's own two endpoints sit along a Chain — a hint, never a gate. See
 * KmlChopImport.tsx, which seeds its editable cut/assignment state from these
 * on a fresh flatten() but never re-applies them afterward.
 */
export interface KmlSuggestedCut {
  segment_id: string
  start_idx: number
  end_idx: number
  a_gap_km: number
  z_gap_km: number
}

/**
 * One re-chopped ordering of an import's own points, from POST
 * /api/kml/flatten — see backend/app/kml/flatten.py's module docstring for
 * why this exists instead of trusting the file's own placemark boundaries.
 * `coords` is FULL resolution: one import at a time is small enough that
 * simplifying it, unlike the whole-network /api/kml/paths payload, buys
 * nothing and would cost precision when clicking to place a cut.
 */
export interface KmlChain {
  index: number
  coords: [number, number][]
  point_count: number
  /** How many of the import's original LineStrings joined into this chain —
   *  1 means it arrived whole. */
  fragment_count: number
  /** Interior vertices where the re-chopping walk turned sharply enough to
   *  be worth a second look — a bad fragment join, or a real branch a linear
   *  chain cannot represent. Not an error, a flag. */
  kink_indices: number[]
  suggested_cuts: KmlSuggestedCut[]
}

/** POST /api/kml/flatten — parsed/fetched and re-chopped, nothing written yet. */
export interface KmlFlattenResponse {
  file_ids: string[]
  source: KmlSource
  /** Only set when the source was a submarinecablemap.com sync. */
  cable_name: string | null
  rejected: { filename: string; reason: string }[]
  chains: KmlChain[]
}

/** POST /api/kml/commit-chop — what actually landed. One row per SEGMENT,
 *  not per cut: cuts sharing a segment_id (a real gap or an unmodelled
 *  branch with no shared branching-unit node) are joined nose-to-tail into
 *  one geometry server-side before storing, never linked as competing
 *  versions — see commit-chop's own docstring. */
export interface KmlChopCommitResponse {
  linked: {
    segment_id: string
    chain_indices: number[]
    stretches_joined: number
    link_id: string
    version: number
    length_km: number | null
    stored_length_km: number
    point_count: number
    needs_review: boolean
    source: KmlSource
  }[]
  failed: { chain_index: number | null; segment_id: string | null; reason: string }[]
  summary: { linked: number; failed: number }
}

/**
 * One line drawn on the map while reviewing an import. Purely transient — it
 * exists between choosing a file and attaching it, and is never stored.
 */
export interface KmlPreviewLine {
  label: string
  coords: [number, number][]
  color: string
  /** Where this piece begins, when it is a slice of a longer trace. Drawn as a
   *  marker so the cut itself is visible, not just the pieces either side. */
  cutAt?: [number, number]
  cutLabel?: string
}

/** One segment that has a route on file — not necessarily surveyed, see `source`. */
export interface KmlLibraryLinked {
  segment_id: string
  name: string
  system_id: string
  type: SegmentType
  link_id: string
  version: number
  kml_length_km: number | null
  /** The segment's own length_km. Routing uses THIS, not the measured one. */
  stored_length_km: number
  point_count: number
  a_end_gap_km: number | null
  z_end_gap_km: number | null
  created_at: string | null
  source: KmlSource
}

/** A segment with no surveyed route — what the map is still approximating. */
export interface KmlLibraryGap {
  segment_id: string
  name: string
  system_id: string
  type: SegmentType
  waypoint_count: number
}

/** GET /api/kml/library. `orphans` are links whose segment no longer exists —
 *  renamed or deleted after the KML was attached. */
export interface KmlLibrary {
  linked: KmlLibraryLinked[]
  gaps: KmlLibraryGap[]
  orphans: { segment_id: string; link_id: string; version: number }[]
  summary: { segments_total: number; linked: number; gaps: number; orphans: number }
}

/** One upload in a segment's history. Exactly one per segment is `active`. */
export interface KmlVersion {
  id: string
  segment_id: string
  file_id: string
  version: number
  active: boolean
  placemark_name: string
  length_km: number | null
  a_end_gap_km: number | null
  z_end_gap_km: number | null
  reversed: boolean
  point_count: number
  source: KmlSource
  created_at: string | null
  created_by: string | null
  filename: string
  size_bytes: number
}

/** One cable submarinecablemap.com knows about — the sync picker's data. */
export interface ScmCable {
  id: string
  name: string
}

/** GET /api/kml/scm/cables?q= */
export interface ScmCablesResponse {
  cables: ScmCable[]
}

/** GET /api/kml/unused-files — blobs left behind by abandoned reviews. */
export interface KmlUnusedFiles {
  files: { id: string; filename: string; size_bytes: number; uploaded_at: string | null; uploaded_by: string | null; sha256: string }[]
  count: number
  total_bytes: number
}


// ── Demand Forecasting (docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md) ──

export type ForecastRole = 'sales' | 'forecasting' | 'infradev_nda'

/** GET /api/forecast/me — who the server thinks you are. */
export interface ForecastViewer {
  user: string
  display: string
  roles: ForecastRole[]
  mode: 'sso' | 'admin_key'
  app_admin: boolean
  /** admin-key mode with no name entered yet: ask for one before saving. */
  needs_name: boolean
}

/** One end of a solution: a PoP, a Target Site, or just a city (all valid). */
export interface ForecastEndpoint {
  level: 'pop' | 'target_site' | 'city'
  node_id?: string | null
  target_site_id?: string | null
  city?: string | null
  country?: string | null
}

/** The technical routing a solution must respect — the constraints RouteBuilder's route search takes. */
export interface RouteConstraints {
  must_include_nodes: string[]; must_avoid_nodes: string[]
  must_include_segments: string[]; must_avoid_segments: string[]
  must_include_systems: string[]; must_avoid_systems: string[]
  must_include_countries: string[]; must_avoid_countries: string[]
  /** null = the default: full diversity if the solution is protected, none if not. */
  diversity: DiversityType | null
  max_wet_hops: number | null; max_terrestrial_hops: number | null
  optimise_for: 'hops' | 'distance' | 'latency' | 'ownership' | 'capacity' | null
  service_date: string | null
  include_target_cables: boolean
}

export const NO_ROUTING: RouteConstraints = {
  must_include_nodes: [], must_avoid_nodes: [], must_include_segments: [], must_avoid_segments: [], must_include_systems: [],
  must_avoid_systems: [], must_include_countries: [], must_avoid_countries: [], diversity: null, max_wet_hops: null,
  max_terrestrial_hops: null, optimise_for: null, service_date: null, include_target_cables: false,
}

export interface ForecastSolution {
  solution_id: string
  /** Technical constraints applied when circuit options are generated (absent on older solutions). */
  routing?: RouteConstraints
  name: string
  a_end: ForecastEndpoint | null
  z_end: ForecastEndpoint | null
  /** lit = capacity (bandwidth_gbps per circuit); fibre = a dark fibre pair;
   *  spectrum = spectrum_fraction of a fibre pair (0.25 = quarter). */
  service_type: ForecastServiceType
  bandwidth_gbps: number | null
  spectrum_fraction?: number | null
  quantity: number
  protected: boolean
  /** A lease is paid monthly (the default); an IRU — indefeasible right of use — is paid up front. */
  commercial: 'lease' | 'iru'
  rfs_quarter: string | null
  probability: number
  channel: 'direct' | 'indirect'
  channel_partner?: string | null
  channel_share: number
  /** Customer's target price / agreed win price per circuit (settings currency). */
  target_price?: number | null
  win_price?: number | null
  price_basis: 'monthly' | 'one_off'
  /** Linked deals: "<opportunity id>/<solution id>" this indirect solution duplicates. */
  duplicates_solution?: string | null
  /** verified = entered/confirmed by a person; auto_* = read from CRM text.
   *  Only verified and auto_high count in the forecast. */
  enrichment: SolutionEnrichment
  auto_confidence?: Record<string, string>
  auto_source?: string | null
  verified_by?: string | null
  verified_at?: string | null
}

export type SolutionEnrichment = 'verified' | 'auto_high' | 'auto_low'
export type EnrichmentLevel = 'unenriched' | 'auto_low' | 'auto_high' | 'verified'

export interface ForecastCoverage {
  levels: Record<EnrichmentLevel, { deals: number; gbps: number; fp: number }>
  deals: number
  counted: { gbps: number; fp: number }
  excluded_low: { gbps: number; fp: number; solutions: number }
  verified_share: number | null
}

export type ForecastServiceType = 'lit' | 'fibre' | 'spectrum'

export type ForecastSolutionInput = Omit<ForecastSolution, 'solution_id' | 'duplicates_solution' | 'enrichment' | 'auto_confidence' | 'auto_source' | 'verified_by' | 'verified_at'>

/** Probability and weighted demand per solution/option (spec ALG-01). */
export interface ForecastSummary {
  probability: number
  weighted_gbps: number
  /** Fibre pairs: dark fibre (1 per circuit) + spectrum fractions. */
  weighted_fp: number
  solutions: Record<string, {
    weighted_gbps: number
    weighted_fp: number
    has_options: boolean
    options?: Record<string, { share: number; weighted_gbps: number; weighted_fp: number }>
  }>
}

/** An opportunity = a Project with forecasting added. `redacted` = an NDA
 *  deal seen without InfraDev NDA: names, customer, notes and people are
 *  removed by the server and `id` is an opaque token. */
/** One Engineering feasibility on a CRM opportunity: its PoP node codes and cable path as imported, and whether they were all resolved. */
export interface OpportunityFeasibility {
  number: string
  created?: string | null
  a_code?: string | null
  z_code?: string | null
  path_text?: string | null
  a_info?: string | null
  z_info?: string | null
  resolved?: boolean
  notes?: string | null
}

export interface ForecastOpportunity {
  id: string
  name: string
  redacted: boolean
  /** Where the deal is in the three-stage pipe (derived by the server); absent on a server that predates the feasibility import. */
  pipe_stage?: PipeStage
  /** Engineering feasibilities that came with the CRM opportunity (raw, as imported). */
  feasibilities?: OpportunityFeasibility[]
  can_edit: boolean
  in_forecast: boolean
  source: 'crm' | 'pre_opportunity'
  pre_opportunity_id?: string | null
  opportunity_id?: string | null
  opportunity_name?: string | null
  customer?: string | null
  owner?: string | null
  account_manager?: string | null
  solution_architect?: string | null
  close_quarter?: string | null
  crm_probability?: number | null
  probability_override?: number | null
  probability_override_reason?: string | null
  crm_stage?: string | null
  crm_commit_status?: string | null
  segment?: string | null
  vertical?: string | null
  description?: string | null
  status: 'open' | 'won' | 'lost' | 'absent' | 'merged' | 'retired'
  nda: boolean
  notes?: string | null
  lead_family?: string | null
  lead_type?: string | null
  evidence?: LeadEvidence | null
  evidence_source?: string | null
  heard_on?: string | null
  date_basis?: DateBasis | null
  decision_date?: string | null
  need_by_date?: string | null
  competitors?: string[]
  source_intel_id?: string | null
  retired_reason?: string | null
  retired_on?: string | null
  crm_fields?: Record<string, string>
  crm_lines?: Record<string, string>[]
  crm_last_seen?: string | null
  linked_group_id?: string | null
  solutions: ForecastSolution[]
  circuits: ProjectCircuit[]
  summary: ForecastSummary
  enrichment_status: EnrichmentLevel
  routing_status: 'none' | 'partial' | 'complete'
  created_at?: string | null
  updated_at?: string | null
}

export interface ForecastOpportunityInput {
  name?: string
  customer?: string | null
  close_quarter?: string | null
  crm_probability?: number | null
  probability_override?: number | null
  probability_override_reason?: string | null
  notes?: string | null
  nda?: boolean
  status?: Exclude<ForecastOpportunity['status'], 'merged' | 'retired'>
  in_forecast?: boolean
  lead_type?: string | null
  evidence?: LeadEvidence | null
  evidence_source?: string | null
  heard_on?: string | null
  date_basis?: DateBasis | null
  decision_date?: string | null
  need_by_date?: string | null
  competitors?: string[]
  account_manager?: string | null
  solution_architect?: string | null
  opportunity_id?: string | null
  owner?: string | null
  segment?: string | null
  vertical?: string | null
}

export interface ForecastOptionInput {
  label?: string | null
  search_label: string
  route_snapshot: Route
  protect_route_snapshot?: Route | null
  share?: number | null
  share_overridden: boolean
}

/** A location where we have no presence but see demand. `id` is its
 *  temporary code, TGT-<CC>-<CITY>-<NNN>. */
export interface TargetSite {
  id: string
  name: string
  facility?: string | null
  operator?: string | null
  city: string
  country: string
  lat: number
  lng: number
  notes?: string | null
  created_by?: string | null
  created_at?: string | null
  promoted_to_node_id?: string | null
  nearest_on_net?: NearestOnNet | null
}

export type TargetSiteInput = Omit<TargetSite, 'id' | 'created_by' | 'created_at' | 'nearest_on_net' | 'promoted_to_node_id'>

export interface NearestOnNet { node_id: string; name: string; city?: string | null; distance_km: number }

export interface TargetSiteCheck {
  duplicates: { site: TargetSite; distance_km: number; reason: string }[]
  nearest_on_net: NearestOnNet | null
}

// ── Demand Forecasting Phases 2–4 ──

export interface ForecastSettings {
  id?: string
  band_firm: number
  band_likely: number
  horizon_quarters: number
  currency: string
  stale_days?: number
  auto_enrich_routes?: boolean
  crm_columns: Record<string, string[]>
  won_stages: string[]
  lost_stages: string[]
  /** The Projection overlay (Monte Carlo): outcomes simulated, chance a winning deal slips, and the band's percentiles. */
  projection_runs?: number
  projection_slip?: number
  projection_low?: number
  projection_high?: number
  /** Show Annual Sales Value (12 x market MRC) beside RouteWise capacity. Off hides it everywhere. */
  show_asv?: boolean
  /** A solution with no route and a city at an end is assumed to have one backhaul leg there, to our primary PoP (BR-97). On by default. */
  assume_fuzzy_backhaul?: boolean
  /** Network Value levers (backend forecast/network_value.py): the market share the Perfect case may sell, the circuit size prices are quoted at, what a protected
   *  circuit is worth against an unprotected one (it takes twice the capacity; 0 turns protection off), routes tried per pair, and the longest detour allowed. */
  nv_market_share?: number
  nv_reference_gbps?: number
  nv_protection_multiplier?: number
  nv_routes_per_pair?: number
  nv_max_detour?: number
  nv_max_circuity?: number
}

export interface ImportDealRef { id: string; name: string; customer?: string | null; nda: boolean }

/** The three stages of the pipe: derived by the server, never typed (docs/routeforecaster/feasibility-import.md §1). */
export type PipeStage = 'pre_opportunity' | 'opp_no_feasibility' | 'opp_with_feasibility'

/** What the feasibility profile adds to the preview (present only when `profile` is "feasibility"). */
export interface FeasibilityPreviewParts {
  /** Incoming opportunities per stage. */
  stages: Record<PipeStage, number>
  feasibilities: { rows: number; with_path: number; with_both_pops: number; empty: number }
  codes: { distinct: number; mapped: number; unmapped: { code: string; uses: number }[] }
  paths: { plain: number; sequence: number; alternates: number; node_level: number; resolved: number; unresolved: number }
  bandwidth: { readable: number; unknown: number }
  status: { open: number; won: number; lost: number }
  /** Order types: those counted as new demand, and those imported but not counted (Renewal, Reconfiguration, Commercial Change, Relocation …). */
  order_types?: { counted: Record<string, number>; not_counted: Record<string, number> }
}

export interface ImportPreview extends Partial<FeasibilityPreviewParts> {
  /** "feasibility" for the EPL Opportunities flat file (header has Feasibility Number); absent or "crm" for the weekly CRM export. */
  profile?: 'crm' | 'feasibility'
  filename: string
  rows: number
  opportunities: number
  mapping: Record<string, string>
  unmapped: string[]
  errors: string[]
  counts: { new: number; changed: number; unchanged: number; absent: number; reappeared: number; matches: number }
  new: {
    crm_id: string; name: string; customer?: string | null; crm_stage?: string | null; status: string
    crm_probability?: number | null; close_quarter?: string | null; owner?: string | null
    crm_commit_status?: string | null; nda: boolean; lines: number
    match?: ImportDealRef & { pre_opportunity_id?: string | null; why: string; explicit: boolean }
  }[]
  changed: (ImportDealRef & { crm_id: string; diffs: { field: string; before: unknown; after: unknown }[]; details_hidden: boolean })[]
  absent: (ImportDealRef & { crm_id: string })[]
  reappeared: (ImportDealRef & { crm_id: string })[]
}

/** A large apply runs in the background: POST /import/apply answers with the job's id. */
export interface ImportJobStart { job_id: string }

export interface ImportJob {
  state: 'running' | 'done' | 'failed'
  stage: string
  done: number
  total: number
  result?: Partial<ImportBatch> | null
  error?: string | null
}

export interface ImportBatch {
  id: string; uploaded_by: string; uploaded_at: string; filename: string; row_count: number; opportunities: number
  added: string[]; changed: string[]; absent: string[]; reappeared: string[]; merged: string[]; errors: string[]
  auto_enriched?: Partial<Record<EnrichmentLevel | 'kept_verified', number>>
  /** Flat import: opportunities now waiting for auto-enrichment (`enrich_status` "pending"). */
  queued_for_enrichment?: number
  /** Flat import: opportunities that need no reading, by reason ("closed lost": 12). */
  skipped?: Record<string, number>
}

// ── Unmapped Node Codes (feasibility import, docs/routeforecaster/feasibility-import.md §6–7) ──

export type UnmappedCodeStatus = 'open' | 'target_site' | 'mapped' | 'error'

export interface UnmappedCodeResolution {
  action: 'target_site' | 'map' | 'error'
  node_id?: string | null
  target_site_id?: string | null
  by: string
  at: string
  note?: string | null
}

export interface UnmappedCode {
  code: string
  status: UnmappedCodeStatus
  /** Feasibility rows that use the code. */
  uses: number
  opportunity_count: number
  /** Up to five of the opportunities that use it. */
  opportunities: { id: string; name: string }[]
  first_seen: string
  last_seen: string
  resolution: UnmappedCodeResolution | null
}

export interface UnmappedCodesResult {
  items: UnmappedCode[]
  counts: Record<UnmappedCodeStatus, number>
}

export interface ResolveCodeInput {
  action: 'target_site' | 'map' | 'error' | 'reopen'
  target_site_id?: string
  new_target_site?: { name: string; city: string; country: string; lat: number; lng: number }
  node_id?: string
  note?: string
}

/** `requeued` = opportunities marked pending again for auto-enrichment (the resolve no longer re-reads at once). */
export interface ResolveCodeResult { code: string; status: UnmappedCodeStatus; requeued: number }
/** What a reload of the Unmapped Node Codes did: how many open codes it checked, which now resolve (and were closed), how many opportunities were re-queued, and the run started for just them. */
export interface ReloadCodesResult { checked: number; closed: string[]; requeued: number; run: EnrichRun | null; blocked: boolean }

// ── Auto-enrichment (docs/routeforecaster/feasibility-import.md §9) ──

/** Where an opportunity is in auto-enrichment (`Project.enrich_status`); absent on a server that predates it. */
export type EnrichStatus = 'pending' | 'done' | 'skipped' | 'failed'

export type EnrichRunState = 'running' | 'paused' | 'done' | 'cancelled' | 'failed' | 'interrupted'

/** Which opportunities a run reads: the pending ones, the failed ones, every unverified one, or the given ids. */
export type EnrichScope = 'pending' | 'failed' | 'all_unverified' | 'ids'

export interface EnrichOutcomes {
  auto_high: number; auto_low: number; unenriched: number; kept_verified: number; skipped: number; failed: number
}

export interface EnrichRunError {
  opportunity_id: string
  message: string
  /** The opportunity's name, when the server sends it. */
  name?: string | null
}

export interface EnrichRun {
  id: string
  started_by: string
  started_at: string
  finished_at?: string | null
  state: EnrichRunState
  scope: EnrichScope
  total: number
  done: number
  outcomes: EnrichOutcomes
  /** Name of the opportunity being read right now. */
  current?: string | null
  /** A capped list. */
  errors: EnrichRunError[]
  batch_size: number
}

export interface EnrichmentStatus {
  counts: { pending: number; done: number; skipped: number; failed: number; verified: number; total_open: number }
  /** The running run, else the latest one. */
  run: EnrichRun | null
  /** The last ten runs, newest first. */
  history: EnrichRun[]
  by_stage: Record<PipeStage, { pending: number; done: number }>
}

export interface StartEnrichmentInput {
  scope: EnrichScope
  ids?: string[]
  /** Only the top N by priority (ASV x urgency x probability). */
  limit?: number
  min_asv?: number
}

export type WizardConfidence = 'alias' | 'exact' | 'fuzzy' | 'guessed' | 'missing'

export interface WizardEnd { endpoint: ForecastEndpoint | null; label: string | null; confidence: WizardConfidence; matched: string | null }

export interface WizardOption {
  label: string; search_label: string; route_snapshot: Route; protect_route_snapshot: Route | null; length_km: number
}

export interface WizardProposal {
  name: string; source_text: string; pairing: string
  a_end: WizardEnd; z_end: WizardEnd
  service_type: ForecastServiceType; bandwidth_gbps: number | null; spectrum_fraction: number | null; quantity: number
  protected: boolean; commercial: 'lease' | 'iru' | 'unknown'; term: string | null; rfs_quarter: string | null
  systems_hint: string[]; target_price: number | null
  level: 'auto_high' | 'auto_low'
  confidence: Record<string, WizardConfidence>
  options: WizardOption[]
  /** Technical constraints read from the text, how to show them, and what could not be used. */
  routing?: RouteConstraints
  routing_read?: ReadChip[]
  unresolved?: string[]
}

/** One thing the parser read: a via / avoid constraint, or a diversity / limit / objective / date / Prospective Cable setting. */
export interface ReadChip {
  polarity: 'include' | 'avoid' | 'info'
  what: 'node' | 'city' | 'segment' | 'system' | 'country' | 'diversity' | 'limit' | 'objective' | 'date' | 'target' | 'landing'
  id: string; ids?: string[]; label: string; matched: string
}

/** A typed solution, read by the rule-based parser (no AI): the proposals, plus any lines that gave nothing. */
export interface ParsedSolution extends WizardProposal { source_line: string }
export interface SolutionParseResult { proposals: ParsedSolution[]; unread: string[] }

export interface AliasRule {
  id: string; pattern: string; kind: 'endpoint' | 'system' | 'ignore'
  endpoint?: ForecastEndpoint | null; system_id?: string | null; created_by?: string | null; created_at?: string | null
}

export type DemandGrouping = 'system' | 'segment' | 'city_pair' | 'country_pair' | 'subregion_pair' | 'site' | 'pop' | 'pop_route' | 'reason' | 'customer'
  | 'customer_segment' | 'vertical' | 'owner' | 'architect' | 'terrestrial_country'
export type DemandBand = 'firm' | 'likely' | 'speculative' | 'won' | 'watchlist'
/** gbps / fp / eq_* / unconv_* / asv* / unpriced_gbps are RouteWise (asv* are USD a year, the rest of the money lives in `Asv.tsx`) (the end-to-end circuit, counted once — what we SELL); sw_* are SegmentWise
 *  (every segment the circuit uses, summed — what we BUILD and PLAN). See the spec §30. */
export type DemandMetric = 'gbps' | 'fp' | 'eq_gbps' | 'eq_fp' | 'unconv_gbps' | 'unconv_fp' | 'asv' | 'asv_est' | 'asv_thin' | 'unpriced_gbps'
  | 'sw_gbps' | 'sw_fp' | 'sw_eq_gbps' | 'sw_eq_fp' | 'sw_fuzzy_gbps'
export type SegmentMetric = 'sw_gbps' | 'sw_fp' | 'sw_eq_gbps' | 'sw_eq_fp'
/** SegmentWise at the end of the window, by medium. */
export type SegmentSplit = Record<'wet' | 'terrestrial', Record<SegmentMetric, number>>
/** series[metric][band][quarter index] */
export type DemandSeries = Record<DemandMetric, Record<DemandBand, number[]>>

export interface DemandGroup {
  key: string
  label: string
  /** The group this one is listed under: a city pair or country pair carries its sub-region pair ("East Asia ↔ Oceania"). Empty for the other groupings. */
  parent?: string
  deals: number
  total: Record<DemandMetric, number>
  carried_in: Record<DemandMetric, Record<DemandBand, number>>
  series: { new: DemandSeries; cumulative: DemandSeries }
  /** SegmentWise by medium (wet / terrestrial) at the end of the window. */
  segment_split: SegmentSplit
  // segment grouping
  ownership?: string | null
  system_id?: string | null
  design_t?: number | null
  free_gbps?: number | null
  /** Segment grouping: the capacity (Gbps) that could be sold by the end of each quarter, today's Free plus the sellable part of scheduled builds. */
  free_gbps_by_quarter?: (number | null)[]
  /** Segment grouping: this segment's scheduled capacity upgrades. */
  builds?: { timeframe: string; quarter: string; status: 'scheduled' | 'due'; build_gbps: number; reserved_gbps: number }[]
  reserved_gbps?: number | null
  total_gbps?: number | null
  excess_gbps?: number[]
  // site grouping
  lat?: number; lng?: number; target_site?: boolean
}

/** How one segment is consumed (backend forecast/segment_use.py): which of the demand on it is for the segment itself (end to end), onward from one of
 *  its ends, or passing through, and the end-to-end pairs that consume it at three levels. */
export type SegmentUseClass = 'end_to_end' | 'one_end' | 'through'
export interface SegmentUseRow { key: string; label: string; value: number; deals: number; class: SegmentUseClass; share: number }
/** One segment's cumulative demand against its capacity over time (backend /forecast/demand/segment-supply), all in Gbps. `supply_gbps` is
 *  today's Free plus the sellable part of each scheduled build due by the end of that quarter. */
export interface SegmentSupply {
  segment: { id: string; name: string; system: string }
  quarters: string[]
  now: string
  has_capacity: boolean
  demand: { firm: number[]; likely: number[]; speculative: number[]; total: number[] }
  supply: { quarter: string; free_gbps: number; build_gbps: number; reserved_build_gbps: number; supply_gbps: number }[]
  runs_short_from: string | null
  builds: { id: string; timeframe: string; quarter: string; status: 'scheduled' | 'due'; build_gbps: number; reserved_gbps: number }[]
}

export interface SegmentUse {
  segment: { id: string; name: string; system_id: string; system: string; kind: 'wet' | 'terrestrial'; start: { node: string; place: string }; end: { node: string; place: string } }
  metric: string
  quarters: string[]
  total: number
  deals: number
  classes: Record<SegmentUseClass, number>
  levels: { city_pair: SegmentUseRow[]; country_pair: SegmentUseRow[]; subregion_pair: SegmentUseRow[] }
}
/** Segments consumed together: the demand they share, each one's share of the other (the part stranded if the other is not there), and why. */
export interface AffinitySegment { id: string; name: string; system: string; total: number }
export interface AffinityPair {
  a: AffinitySegment
  b: AffinitySegment
  shared: number
  share_a: number
  share_b: number
  jaccard: number
  deals: number
  relation: 'in series' | 'protect pair' | 'same routes'
  why: { label: string; value: number }[]
}
export interface SegmentAffinity { metric: string; wet_only: boolean; segment: string | null; sort?: "shared" | "tied"; pairs: AffinityPair[]; count: number }

/** The TeleGeography market data (backend forecast/market.py): what is loaded, and our lit demand beside its used capacity per sub-region pair. */
/** What an upload did with the file, shown as the import table (backend `import_report`): the steps, the counts, and how the first lines were read. */
export interface ImportReport {
  stages: string[]
  read: number
  used: number
  skipped: Record<string, number>
  columns: string[]
  rows: (string | number | null)[][]
}

export interface MarketStatus {
  loaded: boolean
  import_report?: ImportReport | null
  source?: string
  report?: string | null
  filename?: string | null
  uploaded_by?: string | null
  uploaded_at?: string | null
  years?: number[]
  rows?: number
  subregions?: string[]
  notes?: string | null
  /** Countries whose sub-region is a judgement (TeleGeography's own country lists are not in the file). */
  uncertain_countries: Record<string, string>
  regions: Record<string, string>
}
export interface MarketRow {
  key: string
  label: string
  sub1: string | null
  sub2: string | null
  region1: string | null
  region2: string | null
  /** TeleGeography used Gbps at the end of the year before the period and at the end of its last year; their difference is the growth. */
  market_start_gbps: number | null
  market_end_gbps: number | null
  market_growth_gbps: number | null
  market_cagr: number | null
  /** Our NEW lit demand landing in the period (probability-weighted), and its share of the market's growth. */
  ours_new_gbps: number
  deals: number
  share: number | null
}
export interface MarketShare {
  from_year: number
  to_year: number
  rows: MarketRow[]
  source: string
  unit: string
  totals: { market_growth_gbps: number; ours_new_gbps: number; share: number | null; pairs: number }
  ours_total_new_gbps: number
  domestic_left_out_gbps: number
  unassigned_countries: string[]
}

/** The Demand Pyramid (backend forecast/pyramid.py): total → country pair → city pair → wet segments + country backhaul. */
export interface PyramidBlock { key: string; label: string; parent: string | null; value: number; deals: number; kind?: 'wet' | 'backhaul' | 'none' }
export interface DemandPyramid {
  metric: DemandMetric
  quarters: string[]
  total: { value: number; deals: number }
  /** The two TeleGeography sub-regions a circuit's ends are in; each country pair's `parent` is its sub-region pair. */
  subregions: PyramidBlock[]
  countries: PyramidBlock[]
  cities: PyramidBlock[]
  /** Wet segments and one backhaul block per country, under their city pair. These overlap in RouteWise (a circuit shows under every block it uses). */
  blocks: PyramidBlock[]
}

/** The Projection overlay: a Monte Carlo of deal win / lose and quarter slip (backend forecast/projection.py). */
export interface ProjectionBand { low: number[]; mean: number[]; median: number[]; high: number[] }
export interface DemandProjection {
  quarters: string[]
  /** Simulated outcomes per quarter, the chance a winning deal slips, and the percentiles that edge the band. */
  runs: number
  slip: number
  low: number
  high: number
  series: Record<string, { new: ProjectionBand; cumulative: ProjectionBand }>
}

export interface DemandView {
  group_by: DemandGrouping
  quarters: string[]
  bands: DemandBand[]
  currency: string
  band_thresholds: { firm: number; likely: number }
  groups: DemandGroup[]
  group_count: number
  overall: Record<DemandMetric, number>
  overall_split: SegmentSplit
  /** Demand with no route yet: it has RouteWise but cannot have SegmentWise until it is routed. */
  unrouted: Record<DemandMetric, number> | null
  basis: 'route' | 'segment'
  deals: number
  coverage: ForecastCoverage
}

export interface DrilldownRow {
  id?: string; name?: string; customer?: string | null; nda?: boolean; redacted?: boolean; status?: string
  close_quarter?: string | null; owner?: string | null; code?: string | null
  values: Record<DemandMetric, number>; bands: DemandBand[]; quarters: string[]; lines: string[]
}

export interface Drilldown {
  group_by: DemandGrouping; key: string; label: string; quarter: string; mode: 'cumulative' | 'new'
  total: Record<DemandMetric, number>
  contributors: DrilldownRow[]
  others: { count: number; values: Record<DemandMetric, number> }
  deals: number
}

export interface UnmetRanking {
  id: string; label: string; deals: number; values: Record<DemandMetric, number>
  lat?: number | null; lng?: number | null; city?: string | null; country?: string | null
  nearest_on_net?: NearestOnNet | null; segments?: string[]
}

export interface UnmetView {
  quarters: string[]
  bands: DemandBand[]
  by_reason: Record<string, { total: Record<DemandMetric, number>; series: { new: DemandSeries; cumulative: DemandSeries }; deals: number }>
  baseline_by_reason?: Record<string, { total: Record<DemandMetric, number> }>
  target_sites: UnmetRanking[]
  target_cables: UnmetRanking[]
  full_segments: { segment_id: string; label: string; system_id: string | null; free_gbps: number | null; excess_gbps: number[]; max_excess_gbps: number; first_full: string | null }[]
  assumed: { sites: string[]; cables: string[] }
}

/** The three kinds of cable system (spec §32). A system's type is derived from the rights held on its segments. */
export type CableType = 'available' | 'prospective' | 'nda'
export type ExposureKind = 'locked' | 'locked_single' | 'fungible' | 'fungible_late'

export interface CableExposureRow {
  id: string
  name: string
  type: CableType
  state: 'contracted' | 'leasable' | null
  label: string
  mixed: boolean
  rfs_status: string | null
  rfs_quarter: string | null
  deals: number
  solutions: number
  /** Demand on options that run over this cable, in every metric (RouteWise and SegmentWise)… */
  exposed: Record<DemandMetric, number>
  /** …split: no option avoids it (locked), only one option was modelled, another option exists (fungible), or that other option is late. */
  locked: Record<DemandMetric, number>
  locked_single: Record<DemandMetric, number>
  fungible: Record<DemandMetric, number>
  fungible_late: Record<DemandMetric, number>
  /** locked + locked_single: the demand that disappears if the cable is not built (or not ours). */
  at_risk: Record<DemandMetric, number>
}

export type CableTypeKey = 'available_contracted' | 'available_leasable' | 'prospective' | 'nda'

export interface CableExposure {
  quarters: string[]
  cables: CableExposureRow[]
  by_type: Record<CableTypeKey, { cables: number; exposed: Record<DemandMetric, number> } & Record<ExposureKind, Record<DemandMetric, number>>>
  type_labels: Record<CableType, string>
}

export interface PricePoint {
  price: number; quantity: number; cumulative: number; band: DemandBand; label: string; lines: string; status: string; id: string | null
}

export interface PriceCurve {
  group_by: DemandGrouping; key: string; label: string; unit: 'gbps' | 'fp' | 'lit' | 'fibre'; basis: 'monthly' | 'one_off'
  currency: string; points: PricePoint[]; unpriced: { count: number; eq_gbps: number }
  /** How many solutions are priced the other way (one-off IRU prices) and so are not on this curve. */
  other_basis?: number; nda_hidden: number; supply: number | null
}

export interface LinkedMemberView {
  opportunity_id: string; role: 'direct' | 'indirect'; partner?: string | null; name: string; customer?: string | null
  nda: boolean; redacted: boolean; status: string; code?: string | null
  solutions: {
    solution_id: string; key: string | null; name: string; service_type: ForecastServiceType; channel: string
    channel_share: number; duplicates_solution: string | null; weighted_gbps: number; weighted_fp: number
  }[]
}

export interface LinkedGroupView {
  id: string; name: string; notes?: string | null; created_by?: string | null; created_at?: string | null
  members: LinkedMemberView[]; errors: string[]; weighted_gbps: number
}

export interface LinkedGroupInput {
  name: string; notes?: string | null
  members: { opportunity_id: string; role: 'direct' | 'indirect'; partner?: string | null }[]
}

export interface ForecastAuditEvent { id: string; at: string; user: string; entity: string; entity_id: string; field: string; before: unknown; after: unknown }

export interface ForecastRoleRecord { user: string; roles: ForecastRole[] }

export interface SampleDataJob {
  state: 'idle' | 'running' | 'done' | 'error'
  stage: string
  route_searches: number
  seconds: number | null
  result: { crm_deals: number; pre_opportunities: number; target_sites: number; notes: string[]; by_enrichment: Record<string, number> } | null
  error: string | null
}

export interface SampleDataStatus {
  loaded: boolean
  crm_deals?: number
  pre_opportunities?: number
  by_enrichment?: Record<string, number>
  job: SampleDataJob
}

// ── Demand Forecasting at scale: searching and filtering deals ──

export type FacetDim = 'segment' | 'vertical' | 'owner' | 'architect' | 'stage' | 'commit' | 'status' | 'level' | 'source' | 'quarter' | 'service'
  | 'lead_family' | 'lead_type' | 'evidence' | 'customer' | 'city_pair' | 'country_pair' | 'subregion_pair' | 'pop' | 'pop_route' | 'pipe' | 'enrich'
/** `label` is set where the value alone reads badly (a PoP's node id comes with its name: "SGCH · Singapore Changi"). */
export interface FacetValue { value: string; count: number; label?: string }

/** One row of the deal list: slim (no circuits or route snapshots). An NDA
 *  deal seen without InfraDev NDA arrives with only the open fields. */
/** A cable system a deal drives: its id, name and how many of the deal's circuits go over it. */
export interface DealSystem { id: string; name: string; circuits: number }

export interface DealRow {
  id: string
  /** The commercial constructs of the deal's solutions: 'lease' and / or 'iru' (a deal can hold both). */
  commercials?: ('lease' | 'iru')[]
  redacted: boolean
  nda: boolean
  name: string
  headline: string
  source: 'crm' | 'pre_opportunity'
  /** Where the deal is in the pipe (derived by the server); absent on a server that predates the feasibility import. */
  pipe_stage?: PipeStage
  /** Auto-enrichment state: "pending" is waiting for the run, "failed" could not be read; absent on an older server. */
  enrich_status?: EnrichStatus | null
  /** Annual Sales Value from the CRM (New ASV), used to prioritise enrichment; null when the CRM gave none. */
  asv?: number | null
  asv_currency?: string | null
  /** Why the deal is imported but adds no demand (e.g. "Not counted: renewal"); null / absent when it counts. */
  not_counted_reason?: string | null
  status: ForecastOpportunity['status']
  in_forecast: boolean
  close_quarter?: string | null
  probability: number
  weighted_gbps: number
  weighted_fp: number
  enrichment_status: EnrichmentLevel
  routing_status: 'none' | 'partial' | 'complete'
  solution_count: number
  /** The (up to three) cable systems the deal's circuit options use most; empty until it has routed options. */
  top_systems?: DealSystem[]
  service_types: ForecastServiceType[]
  protected: boolean
  updated_at?: string | null
  can_edit: boolean
  /** An open manual signal kept out of the firm forecast. */
  /** The CRM's own figure, and an architect's override of it (what in-place editing needs). */
  crm_probability?: number | null
  probability_override?: number | null
  watchlist?: boolean
  /** A manual signal nobody has touched for the stale threshold. */
  stale?: boolean
  days_idle?: number | null
  lead_family?: string | null
  lead_type?: string | null
  evidence?: LeadEvidence | null
  decision_date?: string | null
  customer?: string | null
  owner?: string | null
  architect?: string | null
  stage?: string | null
  commit_status?: string | null
  segment?: string | null
  vertical?: string | null
  code?: string | null
  pre_opportunity_id?: string | null
  opportunity_id?: string | null
  linked?: boolean
}

export interface DealTotals {
  deals: number
  by_level: Record<EnrichmentLevel, number>
  weighted_gbps: number
  weighted_fp: number
  counted_gbps: number
  counted_fp: number
}

export interface DealSearch {
  total: number
  offset: number
  limit: number
  items: DealRow[]
  totals: DealTotals
  facets?: Record<FacetDim, FacetValue[]>
  facet_blank?: Record<FacetDim, number>
}

/** A tri-state filter: any (''), yes or no. */
export type YesNoAny = '' | 'yes' | 'no'

/** The filters shared by the Deals list and the Analytics slice. */
export interface DealFilters {
  q: string
  scope: 'mine' | 'all'
  owner: string[]; architect: string[]; stage: string[]; commit: string[]; status: string[]; level: string[]
  source: string[]; segment: string[]; vertical: string[]; quarter: string[]; service: string[]
  probMin: string; probMax: string
  nda: YesNoAny; linked: YesNoAny; inForecast: YesNoAny; protectedOnly: YesNoAny
  leadFamily: string[]; leadType: string[]; evidence: string[]
  watchlist: YesNoAny; stale: YesNoAny
  /** Deals with a circuit option over these cable segments / cable systems (carried over from the map). */
  onSegment: string[]; onSystem: string[]
  /** Picked from the smart search: customers, and cities / countries a deal goes to or passes. */
  customer: string[]; place: string[]
  /** The city pair / country pair a solution runs between, either way round ("Perth ↔ Singapore"). */
  cityPair: string[]; countryPair: string[]
  /** ... or between two TeleGeography sub-regions ("East Asia ↔ Oceania"). */
  subregionPair: string[]
  /** Handoff PoPs: node ids a solution's circuits terminate at — single-ended, not a pair (the customer demand signal). */
  pop: string[]
  /** Handoff or transit PoPs: node ids a circuit's route (primary or protect) ends at or passes through. */
  popRoute: string[]
  /** Pipe stages (`pipe_stage`): pre_opportunity, opp_no_feasibility, opp_with_feasibility. */
  pipe: string[]
  /** Auto-enrichment state: pending (queued) | done | skipped | failed. */
  enrich: string[]
}

// ── Architect enrichment work queue (spec §25) ──

export type QueueState = 'not_started' | 'needs_completing' | 'ready'

export interface QueueItem extends DealRow {
  state: QueueState
  state_label: string
  next_action: 'Start' | 'Complete' | 'Verify'
  /** Plain-words reasons the deal is not verified / not counted yet. */
  reasons: string[]
  priority: number
  /** Every unverified solution can be confirmed as it stands. */
  ready: boolean
  architect?: string | null
}

export interface QueueResult {
  architect: string | null
  unassigned: boolean
  total: number
  offset: number
  limit: number
  items: QueueItem[]
  counts: Record<QueueState, number>
  progress: { verified: number; open_deals: number; verified_last_7_days: number; share: number | null }
  pending: { gbps: number; fp: number }
  ready_ids: string[]
}

export interface ArchitectLoad {
  architect: string | null
  open_deals: number
  verified: number
  not_started: number
  needs_completing: number
  ready: number
  waiting: number
  pending_gbps: number
  pending_fp: number
  earliest_close: string | null
  verified_last_7_days: number
  urgent: number
  share: number | null
}

export interface WorkloadResult {
  architects: ArchitectLoad[]
  totals: { open_deals: number; verified: number; not_started: number; needs_completing: number; ready: number; waiting: number }
}

export interface BulkVerifyResult { verified: string[]; skipped: { id: string; reason: string }[] }

// ── Global enrichment pipeline view (spec §26) ──

export type PipelineGroupBy = 'segment' | 'vertical' | 'close' | 'stage' | 'source' | 'owner' | 'architect'
export type LevelCounts = Record<EnrichmentLevel, number>

export interface PipelineGroup {
  key: string
  label: string
  /** The value to filter the Deals list by; null when it cannot be (blank, NDA bucket). */
  value: string | null
  deals: number
  by_level: LevelCounts
  verified_share: number | null
  not_complete: number
  waiting_gbps: number
  waiting_fp: number
  urgent_incomplete: number
  earliest_close: string | null
}

export interface PipelineResult {
  group_by: PipelineGroupBy
  totals: {
    deals: number; by_level: LevelCounts; verified_share: number | null; not_complete: number
    waiting_gbps: number; waiting_fp: number; counted_gbps: number; counted_fp: number; urgent_incomplete: number
  }
  groups: PipelineGroup[]
  weekly: { week: string; verified: number }[]
  top_incomplete: (DealRow & { priority: number; state: QueueState; reasons: string[] })[]
  as_of: string
}

// ── Lead classification, watchlist, conversion and market intel (spec §27) ──

export type LeadEvidence = 'confirmed_written' | 'confirmed_verbal' | 'third_party' | 'inference' | 'rumour'
export type DateBasis = 'hard' | 'customer_quarter' | 'estimate' | 'placeholder'
export type IntelImpact = 'more_demand' | 'less_demand' | 'price_pressure' | 'threat' | 'opportunity' | 'neutral'

export interface LeadType {
  code: string; label: string; kind: 'demand' | 'intel' | 'both'; description: string
  typical_prob: [number, number]; requires: string[]; watchlist: boolean
}
export interface LeadFamily { code: string; label: string; description: string; types: LeadType[] }

export interface ClassStats {
  signals: number; open: number; retired: number; lost: number; won_direct: number
  converted: number; converted_won: number; converted_lost: number; converted_in_progress: number
  reasons: Record<string, number>
  wins: number; losses: number; resolved: number; n_win: number; enough_for_guidance: boolean
  conversion_rate: number | null; win_rate: number | null; avg_days_to_convert: number | null
}

export interface LeadCatalogue {
  families: LeadFamily[]
  evidence: { code: LeadEvidence; label: string; rank: number; description: string }[]
  date_basis: { code: DateBasis; label: string; description: string }[]
  retire_reasons: { code: string; label: string }[]
  intel_impact: { code: IntelImpact; label: string }[]
  stats: { types: Record<string, ClassStats>; families: Record<string, ClassStats>; min_sample: number }
  stale_days: number
}

export interface MarketIntel {
  id: string; title: string; family: string; type: string; summary?: string | null
  evidence: LeadEvidence; evidence_source?: string | null; heard_on?: string | null
  effective_date?: string | null; date_basis?: DateBasis | null; impact: IntelImpact
  competitors: string[]; customers: string[]; places: ForecastEndpoint[]; system_ids: string[]
  status: 'open' | 'actioned' | 'expired'; spawned_ids: string[]; nda: boolean
  created_by?: string | null; created_at?: string | null; updated_at?: string | null
  can_edit?: boolean; why?: string[]
}
export type MarketIntelInput = Pick<MarketIntel, 'title' | 'type' | 'evidence' | 'impact' | 'competitors' | 'customers' | 'places' | 'system_ids' | 'status' | 'nda'>
  & { summary?: string | null; evidence_source?: string | null; heard_on?: string | null; effective_date?: string | null; date_basis?: DateBasis | null }

export interface IntelList { total: number; offset: number; limit: number; families: Record<string, number>; items: MarketIntel[] }

interface LeadSlice { code: string; label: string; deals: number; gbps: number; fp: number; watchlist?: number; family?: string }

export interface LeadAnalytics {
  open_signals: number; unclassified: number; stale_days: number
  families: LeadSlice[]; types: LeadSlice[]; evidence: LeadSlice[]; date_basis: LeadSlice[]
  untrusted_dates: { deals: number; gbps: number; fp: number }
  watchlist: { deals: number; gbps: number; fp: number; by_family: Record<string, number> }
  stale: { deals: number; items: DealRow[] }
  conversion: { types: Record<string, ClassStats>; families: Record<string, ClassStats>; min_sample: number }
}

// ── Cable Wizard (backend app/api/cable_wizard.py; spec "Cable Wizard") ─────────────────────────

/** The four cable types the wizard offers on step 1; each sets the default ownership of the cable's segments. */
export type WizardCableType = 'contracted' | 'leasable' | 'prospective' | 'nda'
export type WizardMode = 'new' | 'review'
export type WizardStepId = 'cable' | 'landings' | 'segments' | 'review'

export interface WizardSystem {
  id: string
  name: string
  code_name: string | null
  description: string
  cable_type: WizardCableType
  default_ownership: Ownership
  rfs_status: RfsStatus
  rfs_quarter: string | null
  eol_status: EolStatus
  eol_quarter: string | null
  fiber_pair_count: number | null
  design_capacity_per_fp_t: number | null
  consortium_owners: string[]
  margin: number | null
}

/** A landing: an existing node (`ref` = its id) or a new one (`ref` = a temporary id, `id` = the id it will get). */
export interface WizardNode {
  ref: string
  existing: boolean
  id: string
  name: string
  type: NodeType
  country: string
  city: string | null
  lat: number
  lng: number
  owner: string
  on_net: OnNet | null
  confidential: boolean
  description: string | null
}

export interface WizardSegment {
  id: string
  name: string
  /** Node refs (see WizardNode.ref). */
  start: string
  end: string
  type: SegmentType
  /** null = the cable's default_ownership. */
  ownership: Ownership | null
  length_km: number
  latency: number | null
  cost_weight: number
  reliability: number
  waypoints: [number, number][] | null
  rfs_status: RfsStatus
  rfs_quarter: string | null
  eol_status: EolStatus
  eol_quarter: string | null
  /** null = the cable's design capacity per fibre pair. */
  design_capacity_per_fp_t: number | null
  /** The numbers are the wizard's estimate, not confirmed. */
  estimated: boolean
}

export interface WizardDoc {
  mode: WizardMode
  system: WizardSystem
  nodes: WizardNode[]
  segments: WizardSegment[]
  /** Publishing also marks the touched nodes and segments verified. */
  verify: boolean
}

export interface Issue {
  step: WizardStepId
  field: string | null
  ref: string | null
  message: string
}

export interface CheckResult { errors: Issue[]; warnings: Issue[] }

export interface DraftSummary {
  id: string
  title: string
  mode: WizardMode
  cable_type: WizardCableType
  system_id: string | null
  author: string | null
  updated_at: string
  step: WizardStepId
  errors: number
  warnings: number
}

export interface Draft extends DraftSummary { doc: WizardDoc }

export interface PublishResult {
  system: CableSystem
  created_nodes: string[]
  updated_nodes: string[]
  created_segments: string[]
  updated_segments: string[]
  warnings: Issue[]
}

export interface Estimate { length_km: number; latency: number; cost_weight: number; reliability: number }


/** The TeleGeography wavelength price file behind ASV (backend forecast/prices.py). Anyone signed in gets `enabled` and `visible`;
 *  only Forecasting / InfraDev NDA get the rest. */
/** What "Fill target prices" did: counts only, never deal detail. */
export interface FillTargetPricesResult {
  filled: number; replaced: number; kept: number; no_price: number; nda_skipped: number
  higher: number; around: number; lower: number; deals: number; currency: string
}

export interface PriceStatus {
  enabled: boolean
  /** ASV shows for this viewer: allowed, switched on in Settings, and a price file is loaded. */
  visible: boolean
  loaded?: boolean
  source?: string
  unit?: string
  filename?: string | null
  uploaded_by?: string | null
  uploaded_at?: string | null
  latest_quarter?: string | null
  quarters?: number
  country_pairs?: number
  prices?: number
  /** Country names in the file that could not be matched to one of our country codes. */
  unmatched?: string[]
  import_report?: ImportReport | null
}

/** Network Value (backend /forecast/network-value, BR-101): the best way to consume the capacity we hold, against the demand we have. USD a year, Gbps. */
export interface NvRouteSeg { id: string; name: string; system: string; kind: string | null }
/** One route an allocation uses for a country pair: where the circuits run, the segments in order and the cables (wet systems) they are on. A protected circuit
 *  also has `protect_segments`, its second, fully diverse route. */
export interface NvRoute {
  a_market: string; z_market: string; a_label: string; z_label: string
  segments: NvRouteSeg[]; protect_segments: NvRouteSeg[] | null; systems: string[]
  km: number; protect_km: number | null; gbps: number; value: number
}
export interface NvCase { gbps: number; protected_gbps: number; value: number; routes: NvRoute[] }
export interface NvPair {
  /** True when the price is an estimate: the region-pair average, an older quarter or a scaled size, not this pair's own latest quote. */
  price_estimated?: boolean
  /** What the price file says one circuit of the reference size costs a month, USD. */
  price_monthly?: number | null
  /** How many routes the pair could use (0 means no on-net route between its two countries within the detour limit). */
  routes_available?: number
  pair: string; label: string; value_per_gbps: number; region_pair: string | null; market_cap_gbps?: number | null
  perfect: NvCase; demand: NvCase; pipeline_gbps: number; pipeline_protected_gbps: number
  /** Perfect less Demand profile: where there is capacity that the demand we have does not use. */
  gap_gbps: number; gap_value: number
}
export interface NvSegCase { used: number; stranded: number; shadow: number; min_strand_used: number }
export interface NvSegment { id: string; name: string; system: string; system_id: string | null; kind: string | null; capacity_gbps: number; perfect: NvSegCase; demand: NvSegCase }
export interface NvStrand { value: number; carried_gbps: number; stranded_gbps: number; stranded_segments: number }
export interface NvStranding { max_value: NvStrand; min_stranded: NvStrand; cost_of_avoiding_stranding: number; status: { best: string; min_strand: string } }
export interface NetworkValue {
  ready: boolean
  needs?: string
  message?: string
  quarter?: string
  pairs: NvPair[]
  segments: NvSegment[]
  stranding: { perfect: NvStranding; demand: NvStranding }
  routes_considered: number
  options_considered: number
  pipeline_unpriced_gbps: number
  /** The pipeline left out of the allocation, pair by pair, biggest first, with why. */
  pipeline_unpriced: { pair: string; label: string; gbps: number; reason: string }[]
  /** Pairs whose price is so far out of line with the rest that it is treated as a mistake in the price file and left out. */
  suspect_prices?: { pair: string; label: string; value_per_gbps: number; price_monthly: number; estimated: boolean; pipeline_gbps: number }[]
  notes: string[]
  currency?: string
  params: { market_share: number; reference_gbps: number; protection_multiplier: number; routes_per_pair: number; max_detour: number; market_loaded: boolean }
}

/** What POST /api/nodes/fill-countries returns: the two-letter codes it can work out by rule (and why), and the nodes it cannot. */
export interface NodeCountryFill {
  applied: boolean
  fixes: { id: string; name: string; city: string; current: string; proposed: string; how: string }[]
  unresolved: { id: string; name: string; city: string; current: string }[]
}

/** What POST /api/capacity/limit-free returns: the segments whose Free capacity is above the ceiling and what it becomes (Tbps). */
export interface LimitFreeResult {
  applied: boolean
  system_id: string
  max_t: number
  changes: { segment_id: string; name: string; free_t: number; new_free_t: number }[]
  unchanged: number
}
