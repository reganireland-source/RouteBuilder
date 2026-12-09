# RouteBuilder — Engineering Backlog

Everything known-but-not-done, as of 2026-12-05 (the sections below were last
fully reviewed 2026-09-14; the 2026-12-05 status block and section 5 are
current). Ordered by kind.

**Status 2026-12-05.** What shipped since 2026-09-15, at headline level (the
detail is in [`docs/routeforecaster/changelog.md`](docs/routeforecaster/changelog.md)
and [`docs/platform/core-changes.md`](docs/platform/core-changes.md)):

  * **ShipTracker** (2026-10-07/08): cable-repair ships with live AIS positions,
    selectable sources with paced allowances, persisted last-known positions.
  * **Outage service impact** (2026-09-29) and **Reserved capacity**
    (2026-11-18: Total = Free + Reserved + Used).
  * **RouteSuite is now three parts.** **RouteForecaster** (from 2026-12-01):
    opportunities (CRM import and pre-opportunities), solutions and circuit
    options on real paths, Target Sites, enrichment levels and the architect
    queue, demand views (RouteWise and SegmentWise, units, price curve, unmet
    demand, Dashboard, Map, Master Export), linked deals, lead classification
    and market intel, scale (server-side search for ~3,000 deals), and the
    InfraDev NDA regime (redaction, NDA cables page).
  * **Cable types** (Available contracted / leasable, Prospective, InfraDev NDA),
    locked vs fungible demand, assumed local loops for leased landings, a Cable
    Type filter on the main map.
  * **Option Finder**: quick select, full select, **staged search** (subsea
    first, then backhaul, then deeper) with `subsea_only` and `candidate_pool`
    on the route search.
  * **No AI in the parsers**: the Outage Parser, the Solution Parser, TSABuddy
    and the Enrichment Wizard are rule-based (`app/outage_reader/`,
    `frontend/src/utils/solutionText.ts`).
  * **Cable Wizard and Cable Review** (2026-12-05): a new cable (or a review of
    a live one) as a draft outside the network, published in one all-or-nothing
    write; **NDA hardening** of the bulk CSV tools and segment writes; bulk CSV
    gained the lifecycle, design-capacity and NDA columns; the Reference Data
    editor shows and edits the forecast cable properties.
  * **NDA write guards** (2026-12-05): deleting a confidential cable or landing
    and every capacity write on a confidential cable's segment answer 404 to a
    viewer without InfraDev NDA; a route over a confidential cable saved into a
    Project is 403 (and flags the project `nda` when InfraDev NDA saves it);
    `PUT` re-validates the merged record; every segment of a confidential cable
    must be ownership `target` (API, wizard, bulk); the pathfinder's ownership
    ranking works; city-pair search leaves out Prospective cables.
  * **Documentation restructure**: `docs/README.md` map, `docs/platform/` and
    `docs/routeforecaster/` (rebuild-oriented), original spec archived.

**Known gaps, 2026-12-05** (the full list, with fixes, is section 5):
the security gaps G1–G14 in [`docs/platform/security-and-nda.md`](docs/platform/security-and-nda.md#known-gaps)
(the NDA cable's real ids
leak through forecast views; several endpoints are not NDA-filtered; the bulk
download cannot send identity headers; a redacted deal still shows end points,
routing constraints and `auto_confidence`); plus the deferred items in 5.2. G2 and G8 were closed on 2026-12-05; G14 is new.

**Status 2026-09-15 (later).** Segment Full View shipped, and with it the
shared `fullViewChrome.tsx` both Full Views now draw their shell from. The
coverage/bulk import data loss (2.1, 2.6) and the colocation category (2.3) are
fixed and live-verified; the solution-notes theming (2.2) and the
verification-write error handling (2.4) are done. `App.tsx` lint is down from 14
to 2 and `SolutionNotesOverlay` from 9 to 3. Outstanding: `Map.tsx` lint (4.3),
the fan-diagram label crowding (2.5) and the platform gaps in section 4.

**Status 2026-09-15.** RFS is now DONE end to end — backend constraint, client
mirror, Current/Planned selector, future-network banner — and EOL has shipped
as its exact reverse (see 1.3).

**Status 2026-09-14.** A session rate limit stopped five parallel workstreams
partway, so several items below are genuinely half-done rather than merely
planned. What actually landed: the RFS routing constraint backend (1.1, DONE
and live-verified), `generateUserGuide.ts` deleted (3.2, DONE), route-path
chains confirmed names-only (1.2, CLOSED), and lint cleared in two of four
files (4.3, PARTIAL). What was cut off mid-flight: the guide update (3.1,
PARTIAL), the RFS badge on route cards (1.1, NOT STARTED) and the coverage
import fix (2.1, NOT STARTED — no code was written for either).

This is the *engineering* backlog. Product ideas from users live in the app's
own Feature Backlog page (Guide → 📋 Feature Backlog, `/api/feature-requests`),
and the forward-looking product roadmap lives on the Product Overview page.

---

## 1. Deferred on purpose

### 1.1 RFS as a routing constraint
**BACKEND DONE. UI REMAINING.** `backend/app/rfs.py` resolves the dates and
`build_graph` drops out-of-service segments before they become edges; backend
tests went 29 to 80. Live-verified at the quarter boundary.

Still to do:
  * The search form does not yet send `service_date`, so nothing filters in the
    app. The frontend `RouteRequest` type carries the field; SearchForm needs a
    date input defaulting to today, and App.tsx/MobileLayout need to thread it.
  * **The RFS badge on route cards is NOT STARTED.** When a future date is set
    and a returned route uses a planned segment, the card should badge the
    LATEST RFS quarter on that path (a route is only usable once its last
    planned piece is in service), in `t.orange`, with a tooltip naming the
    segments holding it up. A planned segment with a missing quarter should
    still badge, reading `RFS unknown`. Only render it when a planned segment
    is actually present, so a normal search is visually unchanged.

Agreed design: a **service date on the search, defaulting to today**, so the
common case is "only what is in service right now" and you can never quote a
route over a cable that does not exist yet. Pushing the date forward is how you
plan against future capacity.

Resolution rules: a segment is unavailable when its effective RFS date is after
the service date; the effective date is the **later** of the segment's own and
its owning system's, because a segment cannot be in service before its cable;
`YYYY-Qn` resolves to the **last** day of that quarter, since RFS promises
service *by the end of* it; and a row marked planned with a missing or
malformed quarter is treated as never in service rather than waved through.
Filtering happens at graph-build time so excluded segments simply do not exist
for the pathfinder, leaving diversity and k-shortest-path logic untouched.

When the date IS pushed forward and a returned route uses a planned segment,
the route card carries an `RFS 2027-Q2` badge showing the LATEST quarter on
that path — a route is only usable once its last planned piece is in service —
with a tooltip naming which segments are holding it up.

### 1.3 EOL — DONE
End of Life shipped as the exact mirror of RFS: `eol_status`/`eol_quarter` on
systems and segments, migration m061, and a segment must now be both built and
not-yet-retired to be routable. Effective EOL is the EARLIER of segment and
system (a ceiling, where RFS has a floor); a quarter resolves to its last day in
both directions; an `eol` row with an unparseable quarter counts as already
retired, mirroring RFS.

One consequence worth revisiting: because the mirror is exact, a typo in an EOL
quarter silently removes a cable that is carrying traffic today. That is
defensibly conservative — "if we cannot tell when a cable is usable, do not
offer it" — but the cost is higher in the EOL direction than the RFS one. If
that proves wrong in practice, the fix is to treat a malformed EOL quarter as
"never retires" instead.

### 1.4 Total market share (TeleGeography), at a point in time

The Market tab shows our share of the market's **new growth** (BR-92). A **total** share — our in-service consumed capacity ÷ the market's total used capacity — is deferred: our consumed capacity exists per segment (`SegmentCapacity`), but a segment carries many sub-region pairs, so it cannot be turned into a figure per pair without circuit-level in-service data (which circuits are carried, between which ends). It is a point-in-time figure only (no history). Needs: in-service circuits with their ends and bandwidth, then the same sub-region-pair grouping as the growth share.

### 1.2 Node codes in RouteList path chains
Route cards render a path as `Sydney → Auckland → Guam`, names only. Everywhere
else a node is written code-first (`SYD1 - Sydney`) via `utils/nodeLabel.ts`.
**CLOSED — stays names-only.** A five-hop chain with codes gets long enough to
wrap, and the Segment Breakdown underneath already shows codes.

---

## 2. Bugs

### 2.1 Coverage CSV import silently wipes node fields — DONE
`backend/app/api/bulk.py:1072` rebuilds each `Node` from only `id, name, lat,
lng, type, country, owner, trading_name, description, capabilities`. Every node
touched by a coverage import therefore loses `city`, `street_address`,
`verification_status`, `last_verified_date` and `on_net`. Fix by merging onto
the existing node (`model_copy(update=...)`) instead of reconstructing it, the
way `PUT /api/nodes/{id}` already does.

### 2.6 Bulk CSV import silently resets lifecycle dates — DONE
Fixed with 2.1 by the same `_merged()` helper. `backend/app/api/bulk.py` did not carry `rfs_status`/`rfs_quarter` in
`SEGMENT_COLS`/`SYSTEM_COLS`, and its importers reconstruct `CableSegment` /
`CableSystem` from the CSV columns alone. A segment or system import in upsert
mode therefore resets those fields to their defaults — and now `eol_status` /
`eol_quarter` with them. Pre-existing for RFS, doubled by EOL. Same shape as
2.1 and the same fix: merge onto the existing row rather than rebuilding it.

### 2.2 SolutionNotesOverlay is dark-theme only — DONE
Severity colours now come from `useTheme()`.
`frontend/src/components/SolutionNotesOverlay.tsx:31-35` used to hard-code severity
colours as literal hexes (`#89b4fa`, `#fab387`, `#f38ba8`) — those are the dark
palette's blue/orange/red. In the light and dusk themes the overlay reads
wrong. Everywhere else uses `t.blue` / `t.orange` / `t.red`.

### 2.3 Colocation category is unvalidated — DONE
Now `Field(ge=1, le=5)`; `category: 99` returns 422.
`ColocationCapabilities.category` (`backend/app/models.py:67`) used to be a bare `int`.
The API accepts `category: 99`, which renders as "Cat 99" against an undefined
label. The frontend type says 1-5; the backend should too.

### 2.4 Verification-status write has no error handling — DONE
Both `applyNodeVerif` and `applySegVerif` now go through `saveEdit` and rethrow,
so a failed PUT shows its reason and leaves the prompt open.
`applyNodeVerif` (`frontend/src/components/RefDataModal.tsx:858`) used to call
`api.updateNode` outside the `saveEdit` wrapper, so a failure is an unhandled
rejection with no UI feedback — the badge appears to change and silently
doesn't persist.

### 2.5 Fan-diagram labels still crowd at near-parallel clusters
`SegmentFanDiagram` de-collides labels by pushing them to further radial tiers,
which is purely angular and has no idea how wide the text is. Three
destinations within ~30° of each other (SYD1's Brisbane cluster) still touch
slightly. Proper fix: measure text extents and lay labels out vertically on
each side rather than radially.

---

## 3. Documentation debt

### 3.1 Guide pages are behind — CAUGHT UP
The in-app guide and its print/PDF export now cover everything that has shipped
since the 2026-08-04 refresh: Esri basemaps, segment spotlighting and the 1 Hz
route glow, verbose build info, Australian highway backhaul routing, the Visual
Network Editor, RFS and EOL, in-app confirm dialogs, node codes in data views,
Asset Search, the Current/Planned selector, and both Full Views. The Product
History page covers *that* these happened; the guide covers *how to use* them.

What to keep in mind rather than what is outstanding: a new feature needs THREE
edits, not one — the feature index near the top of `UserGuide.tsx`, its own
deep-dive section further down, and a Product History milestone. Miss the index
and the feature is documented but unfindable.

### 3.2 `generateUserGuide.ts` — DONE, deleted
`generateUserGuidePDF()` was 1,032 lines of hand-drawn jsPDF that nothing
imported: the "Export as PDF" button calls `handlePrint`, which uses the
print-portal path. Deleted rather than wired up, because the print portal
already exports every guide page automatically and stays correct as pages are
added, whereas the jsPDF document had to be hand-updated page by page and had
silently fallen months of features behind. `jspdf` remains a dependency — the
SLD export
(`utils/generateDiagram.ts`) still uses it.

---

## 4. Platform gaps

### 4.1 No per-node API reads
There is no `GET /api/nodes/{id}` and `GET /api/solution-notes` takes no query
parameters. Every surface that wants one node, or one node's notes, fetches the
entire collection and filters client-side — including Full View each time you
navigate a hop. There is also no index on `solution_notes.node_id`. Fine at
today's 230 nodes / 322 segments; the first thing to hurt as the dataset grows.

### 4.2 The site map is a third-party iframe
The node "Site Location" panel embeds `openstreetmap.org/export/embed.html`. It
ignores the app's theme and its configured tile provider, can't be styled, and
renders blank on restricted networks. Replacing it with a small Leaflet
instance using the app's own `mapTileUrl` would make it consistent and remove
the external dependency.

### 4.3 Pre-existing lint debt
**PARTIAL — mostly cleared.** `MobileLayout.tsx` (was 14) and `ProductHistory.tsx`
(was 7) are 0; `App.tsx` is 14 → 2 and `SolutionNotesOverlay.tsx` 9 → 3.
Remaining: `Map.tsx` 14 (mostly `sonarjs/no-nested-conditional`), `RouteList.tsx`
21, `RefDataModal.tsx` 76 (almost all `react-hooks/static-components` — its tab
panels are declared inside the component), `UserGuide.tsx` 2 and the last few in
`App.tsx`/`SolutionNotesOverlay.tsx`. None are bugs, but lint can't gate CI until
they're cleared.

### 4.5 The two Full Views are mutually imported
`NodeFullView` imports `SegmentFullView` and vice versa, because each opens the
other. ES module hoisting makes this work (both are function declarations, and
neither is called until render), and the alternative — a registry or a render
prop — would cost more clarity than the cycle does. Worth knowing about before
anything in either file moves to a top-level `const` arrow function, which
would break it.

### 4.6 Segment Full View has no map of the segment
The node view embeds a site map; the segment view draws a schematic instead
(see `SegmentPathDiagram`'s header for why). A real map of the path — the same
Leaflet instance 4.2 wants for the node — would answer "does this cable go
where I think it goes?" in a way the schematic deliberately does not, since
spoke geometry there is proportional but not geographic.

### 4.4 `ALLOW_OPEN_WRITES` is a local-only escape hatch
Worth a CI assertion that it is never set in a deployed environment. Today
nothing prevents it being switched on in production, where it would disable the
admin write guard entirely.

---

## 5. RouteSuite known gaps and deferred work (2026-12-05)

### 5.1 Security (details and proposed fixes: `docs/platform/security-and-nda.md`)

| # | Gap | Severity |
|---|---|---|
| G1 | The Bulk export download is an anchor click that sends no identity headers: in admin-key mode it always exports the non-NDA view | medium (wrong data, not a leak) |
| G2 | ~~No NDA check on capacity create / update / delete, `DELETE /api/systems/{id}`, `DELETE /api/nodes/{id}`~~ **Closed 2026-12-05**: all answer 404 for a hidden target without InfraDev NDA (the capacity-create oracle remains, G9) | closed |
| G3 | A confidential landing on a public cable reads as an "unknown end" in Cable Review for a viewer without InfraDev NDA | low |
| G4 | Seed segment ids are mixed-case (11 of 322, `TERRESTRIAL_PH02a`); the wizard upper-cases ids, so a review would create duplicates | medium |
| G5 | **Decision needed:** redacted NDA deals still carry end points, routing constraints, `auto_confidence` and the two route snapshots | decision |
| G6 | Real ids of NDA cables appear in forecast views (demand group `key`, `/forecast/unmet`, a redacted deal's route snapshots) beside anonymised names | high |
| G7 | Not NDA-filtered: `/api/city-pairs/*` (`/search` now drops Prospective `target` segments, always; `/cities` and the rest of the endpoint are open), `/api/outages`, `/api/solution-notes`, `/api/rules`, `/api/kml/*`, `/api/health/checks` | high |
| G8 | ~~`/api/projects/{id}/circuits` does not stop a route over an NDA cable being saved into a normal project~~ **Closed 2026-12-05**: 403 without InfraDev NDA; with it the project is flagged `nda` | closed |
| G9–G13 | existence oracles in bulk 403s **and `POST /api/capacity` accepting an unknown `segment_id` with 201 while a hidden one answers 404**; constant fallback redaction salt; `include_nda_cables` also enables Prospective cables; `ALLOW_OPEN_WRITES` in a deployed environment (see 4.4); the Cable wizard page is offered to Forecasting who cannot save | low–medium |
| G14 | An existing cable can be made confidential (`PUT /api/systems`, bulk systems import) while it still has non-`target` segments; the `target` rule is enforced on the segment side only | medium |

**Closed 2026-12-05:** G2 and G8; the Prospective half of G7; and two items formerly in 5.2 — validators on `PUT` (`merge_validated`) and the inert ownership ranking dimension (`_ownership_score` by enum value). Tests: `backend/tests/test_nda_write_guards.py`.

### 5.2 Deferred product work

  * **Contracted vs leasable splits in demand reports.** Only the
    cable-exposure view reports by cable type (`by_type`: available contracted /
    leasable, prospective, NDA). The demand groupings (`/forecast/demand`) and
    the Master Export have no cable-type dimension, so demand on contracted
    cables (we hold rights) cannot be separated from demand on leasable ones
    (we could lease) there.
  * **Automatic promotion on signing a lease.** Promoting a Prospective cable
    (`POST /forecast/target-cables/promote`) or re-pointing an NDA cable's
    demand is a manual Forecasting action; signing a lease does not trigger it.
  * **Cables Under Discussion** (BR-78): designed, not built.
  * **Pools-of-demand view and industry-total comparison** (BR-71, questions 2
    and 4): designed, not built.
  * **Top PoPs terminating-node grouping.** The Top PoPs panel counts only
    endpoint-level PoP ends. A demand grouping `pop` that uses the **terminating
    nodes of the route snapshot** (so a deal ending at a city is counted at the
    landing station its circuits actually terminate at) is not built.
  * **Two-stage finder follow-ups.** The staged Option Finder (subsea, backhaul,
    deeper) is built; open: re-measuring `candidate_pool` and the per-end
    landing-station counts on the enterprise network, a stage 3 default, and a
    browser test for the staging logic (BR-73 has none).
  * **Dead LLM code (optional).** `backend/app/nlp/*` and `POST /api/nlp/parse`
    are no longer called by the app (TSABuddy is browser-side). `app/nlp` is
    still used by Cable Import "Research", so removal means deciding whether to
    keep that step; `requirements-nlp.txt` and the `anthropic` / `openai`
    providers go with it.
  * **Per-process caches and sample-data job status** assume one backend worker
    (`docs/platform/architecture.md`, limitations).
  * **Cable Import Wizard writes `offnet_resell`** (routable by default) rather
    than offering Prospective; point it at the Cable Wizard or add a type
    choice.
  * **No automated test for React components** (Cable Wizard, Reference Data,
    forecast screens); BR-43 … BR-59 are UI rules checked by hand.

