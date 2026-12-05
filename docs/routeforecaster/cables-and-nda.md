# Cables and NDA

The three kinds of cable system (Available, Prospective, InfraDev NDA), how a system's kind is derived, which demand is locked to a cable and which is fungible, the assumed local loops that stand in for backhaul we do not own, and the InfraDev NDA design (confidential cables that nobody without InfraDev NDA is ever told about). Also the screens that expose them: the main map's **Cable Type** filter, the **InfraDev NDA Cables** page, and the **Cables** panel in Analytics.

Status tags: **[Built]**, **[Changed in build]**, **[Designed]**. Rules are cited by id ([`business-rules.md`](business-rules.md)); spec sections are resolved by [`section-map.md`](section-map.md). The identity, persona and redaction foundations are in [`../platform/security-and-nda.md`](../platform/security-and-nda.md); the reference-data editors and the Cable Wizard in [`../platform/reference-data.md`](../platform/reference-data.md) and [`../platform/cable-wizard.md`](../platform/cable-wizard.md); how the finder searches the three kinds in [`option-finder-and-parsers.md`](option-finder-and-parsers.md); the demand arithmetic in [`demand-views.md`](demand-views.md).

---

## 1. Purpose

Demand is sold over cables we hold, cables we can readily lease, cables that exist but on which we hold nothing, and cables that are only a confidential project. The forecast must weigh all four without ever routing a customer solution over something we cannot sell, and without revealing a confidential project to anyone who has not been told of it. This document defines the vocabulary, the derivation, the visibility rules and the risk view ("which demand disappears if this cable is not built").

---

## 2. Rules

| Id | Rule (normative) |
|---|---|
| BR-10 | Target Sites never take part in route search. |
| BR-11 | Prospective Cable segments (ownership `target`) are excluded from route search unless the request explicitly includes them. |
| BR-12, BR-24 | Promoting a Prospective Cable to a commercial tier keeps all demand history (saved paths keep their segment ids). |
| BR-09 | NDA customer and deal detail is removed **by the server** before data reaches a user without InfraDev NDA; NDA quantities still count in every total. |
| BR-62 | Naming a cable system in a solution takes each end to that cable's landing station ([`option-finder-and-parsers.md`](option-finder-and-parsers.md) §4.6). |
| BR-66 (spec §32) | Every cable system is exactly one of three kinds, **derived** from the rights held per segment plus the system's `confidential` flag; build status (RFS, end of life) never changes the kind. NDA means "no rights held": when we sign for a confidential cable it becomes Available and its demand is re-pointed. |
| BR-67 | A confidential cable, its segments and the landings flagged `confidential` that exist only for it are left out of the public network lists and are **never** in the routing graph for anyone without InfraDev NDA; `include_nda_cables` is honoured only for a viewer who holds InfraDev NDA. Only InfraDev NDA creates, changes or code-names one, or adds an option on one (which makes the deal an NDA deal). |
| BR-68 | In every forecast view the cable keeps its place and its demand counts, but anyone without InfraDev NDA sees "NDA cable N", "NDA cable N · leg k" and "NDA landing". |
| BR-69 | Assumed local loops: a cable we lease lands at the partner's landing station, where we would not own the backhaul; a virtual terrestrial segment to our own site in the same city is assumed (search time only, never stored, never owned) and a real backhaul always beats it. |
| BR-70 (spec §33) | Demand on a cable is **locked** when no option of its solution with demand avoids it, **fungible** when one does; each solution is judged on its own options. |
| BR-75 | The InfraDev NDA Cables page is shown only to InfraDev NDA viewers. |
| BR-76, BR-77 | A new cable is built in the Cable Wizard as a server-side draft and published in one write; Cable Review ends in "Mark verified" ([`../platform/cable-wizard.md`](../platform/cable-wizard.md)). |
| BR-78 (spec §29) | Cables Under Discussion: recorded in [`business-rules.md`](business-rules.md) as **[Designed — not built]**; most of its purpose is met by the cable types of BR-66 – BR-70 (§4.7 maps each §29 decision). |
| One cable record (§32) | The three kinds share the cable-system record (the `confidential` flag and `code_name` for NDA cables; the `leasable` and `target` ownership tiers on segments), so demand, segments and SegmentWise logic are shared; only visibility and default routing differ. |
| Naming (§32) | "Target Cable" is **Prospective Cable** everywhere on screen and in exports; the stored value stays `target`. "Target Site" keeps its name. |

---

## 3. Data

### 3.1 The three kinds **[Built]**

| Kind | Meaning | In solutions | Demand attaches by |
|---|---|---|---|
| **Available** | We own or lease it, or can readily lease it from an existing partner. Two states: **contracted** (owned, IRU, consortium, lit lease, off-net resale) and **leasable** (likely available if required; not contracted, no known Free capacity) | Routed by default | Routed solutions |
| **Prospective** | A publicly known project, built or being built, on which we hold no capacity and have no agreement. Formerly *Target Cable* | **Off by default; toggled in** per search, and the option is badged Prospective | Routed solutions once toggled in |
| **InfraDev NDA** | A confidential project known by a code name. Always "no rights held" | **Never** appears in anyone's routes unless the viewer holds InfraDev NDA and asks | Options added by InfraDev NDA; everyone else sees an anonymous "NDA cable N" |

### 3.2 Ownership tiers (on a segment) **[Built]**

`Ownership` (`backend/app/models.py`) is the right held on one **segment**. Rights are per segment; the cable's kind is derived from them (§4.1).

| Value | Rights (`cable_types.segment_rights`) | Route-ranking score (`pathfinder._OWNERSHIP_SCORE`) | Notes |
|---|---|---|---|
| `owned` | contracted | 3 | |
| `iru` | contracted | 3 | |
| `consortium` | contracted | 2 | |
| `integrated_lit_lease` | contracted | 1 | A leased cable: lands at a partner CLS (assumed loops apply) |
| `offnet_resell` | contracted | 0 | Lowest contracted tier; also the tier of an assumed local loop; assumed loops apply |
| `leasable` | **leasable** | 0 | Available but not contracted; assumed loops apply |
| `target` | **prospective** | not scored | Prospective Cable: excluded from search unless included (BR-11) |

Any value other than `target` and `leasable` is "contracted" for typing; `LEASED = {integrated_lit_lease, offnet_resell, leasable}` is the set whose landings get assumed loops.

### 3.3 Cable system and landing fields **[Built]**

| Where | Field | Meaning |
|---|---|---|
| `CableSystem` | `confidential` (bool), `code_name` | InfraDev NDA flag and the name everyone with InfraDev NDA uses. `name` is the real name, shown only to InfraDev NDA |
| | `rfs_status` (`in_service`/`planned`), `rfs_quarter` | Build status; a planned cable has a quarter. Used to flag a fallback as *late* (§4.6) and by the route search's `service_date` filter |
| | `eol_status`, `eol_quarter` | End of life; the other end of the same constraint |
| | `fiber_pair_count`, `consortium_owners`, `design_capacity_per_fp_t` | System-level facts; design capacity is overridden per segment |
| `CableSegment` | `system_id`, `ownership`, `type` (`wet`/`terrestrial`), `design_capacity_per_fp_t` | A segment carries no confidential flag of its own: it is NDA because its **system** is |
| `Node` | `confidential` | A landing flagged confidential is hidden with the cable. Flagging a landing that also serves public cables hides it from everyone else for those cables too |
| config | `our_owners` | List of names; whose sites are "ours" for assumed loops (default `["Telstra"]`, `PUT /api/config`) |

### 3.4 The assumed local loop **[Built]**

A loop is a `CableSegment` created on the fly for one search; it is never stored.

| Property | Value |
|---|---|
| id | `LOOP:<landing node id>><our site id>` (prefix `LOOP:`; `local_loops.is_loop`, `loop_ends`) |
| name | "Assumed local loop A → B" |
| system | `LOCAL_LOOP` (labelled "Assumed local loops" in demand views; not in the systems list) |
| type | `terrestrial` (counted as a terrestrial hop in SegmentWise) |
| ownership | `offnet_resell` (the lowest contracted tier; never counted as owned) |
| length_km | `max(1.0, round(great-circle km × 1.3, 1))` (road and fibre are longer than the crow flies) |
| latency | `round(km × 0.005, 3)` ms |
| reliability, cost_weight | 0.999, **20.0** (dear on purpose: a real backhaul always beats an assumed one) |

---

## 4. Behaviour

### 4.1 Deriving a system's kind **[Built]**

`cable_types.system_type(system, segments)` looks at the system's segments only:

1. `system.confidential` → **InfraDev NDA** (`state` none, `mixed` false).
2. Else collect `segment_rights` of its segments.
3. If any is *contracted* → **Available · contracted**; else if any is *leasable* → **Available · leasable**; `mixed = true` when any segment is also *prospective* (the cable is partly ours, partly not; `prospective_segments` lists them).
4. Else → **Prospective** (this includes a system that has **no segments**).

Labels: "Available · Contracted", "Available · Leasable (not contracted)", "Prospective", "InfraDev NDA". The Cables panel and exports use the four-way key `available_contracted | available_leasable | prospective | nda`.

Worked example: system A has segments `a1` owned and `a2` target → Available · Contracted, **mixed**, prospective segment `a2`. System L has only a `leasable` segment → Available · Leasable. System P has only `target` segments → Prospective. P flagged `confidential` → InfraDev NDA whatever its segments say. Test: `test_a_systems_type_is_derived_from_the_rights_on_its_segments`.

The **main map's Cable Type filter** (`frontend/src/components/AssetFilterBar.tsx`, `utils/assetFilters.ts` `cableTypeOf`) applies the same idea **per segment**, not per system: a segment of a confidential system is `nda`; ownership `target` is `prospective`; `leasable` is `available_leasable`; everything else `available_contracted`. A mixed cable therefore appears under two filter values, by its segments. `confidentialSystems` is the set of systems the viewer can see as confidential (empty for viewers without InfraDev NDA, because the lists never contain them).

**Build status is a separate axis.** A built, in-service cable on which we hold nothing is Prospective; a planned cable we own is Available. RFS and end of life never change the kind. The guide (`DemandLogicGuide.tsx` section 11) explains the two questions: *do we hold rights?* and *is it built yet?*.

### 4.2 Cable kinds in route search **[Built]**

Route search (`POST /api/routes`, `backend/app/api/routes.py`, `backend/app/graph.py` `build_graph`) is the only place routing is decided:

| Flag | Effect |
|---|---|
| (default) | Prospective (`target`) segments and confidential cables are not in the graph |
| `include_target_cables` | adds `target` segments (BR-11). Used by the Option Finder's Prospective and NDA tabs and by `routing.include_target_cables` in auto-enrichment |
| `include_nda_cables` | honoured **only** if the caller holds InfraDev NDA (`viewer_from_request(...).sees_nda`); ignored for everyone else. When honoured it also turns on `include_target_cables` (NDA segments are `target`) and keeps confidential nodes |
| `include_assumed_loops` | adds assumed local loops (§4.4); **off by default** so the main RouteBuilder search is unchanged; ignored when `subsea_only` |
| `subsea_only` | leaves every terrestrial segment (loops included) out ([`option-finder-and-parsers.md`](option-finder-and-parsers.md) §4.2) |
| `service_date` | segments whose own or system RFS is later, or EOL earlier, are excluded from the graph |

Without the flag the hidden systems are passed to `build_graph(exclude_systems=…, exclude_nodes=…)` and removed.

### 4.3 The InfraDev NDA design **[Built]**

**Who may do what.** Only InfraDev NDA can create, change or code-name a confidential cable, a segment of one, or a confidential landing, and only InfraDev NDA can add a circuit option on one. The check is `nda.require_nda_to_set` (`backend/app/nda.py`): it raises 403 when the write would create or touch a confidential record and the caller does not hold InfraDev NDA. A PUT that does not mention `confidential` on an ordinary node is not an NDA request.

**What is hidden, and where.**

| Surface | Viewer without InfraDev NDA sees |
|---|---|
| `GET /api/systems`, `/segments`, `/nodes`, `/capacity` | confidential systems, their segments, their confidential landings and the capacity rows of those segments are **absent** (`nda.visible_*`) |
| Route search | never routed over, even if asked (`include_nda_cables` ignored) |
| Forecast views (`_network(viewer)` in `forecast_analytics.py`) | the cable keeps its place and its demand still counts, but it is shown as **"NDA cable N"**, its legs as **"NDA cable N · leg k"** and its landings as **"NDA landing"** (city "NDA", trading name, description and address cleared). `N` is the 1-based position of the system id among confidential system ids sorted ascending; `k` counts the system's segments in list order |
| `GET /forecast/cable-exposure` | row `id` `nda-N`, `name` "NDA cable N", rfs fields null |
| Deal list `top_systems` | confidential systems are left out entirely |
| Deal rows, search, filters | an NDA deal is quantities only; route elements of an NDA deal are not searchable ([`../platform/security-and-nda.md`](../platform/security-and-nda.md)) |
| Bulk CSV export, validate and import | NDA rows are left out of every CSV export, validate and import, and a non-NDA user cannot make or change a confidential row there (`backend/app/api/bulk.py`; `test_nda_hardening.py`; committed in `b0e5b0a`) |
| Cable Wizard drafts | an NDA draft is invisible to everyone else; publishing NDA records needs InfraDev NDA |

**Viewers with InfraDev NDA** see the real name (or `code_name`, via `cable_types.display_name`) in the forecast views, and the real ids and names everywhere else.

**The services cache is keyed on NDA visibility.** `_services_cached` includes `viewer.sees_nda` in its key, so a viewer without InfraDev NDA can never be served names computed for one with it. A rebuild with a cache **must** key on every input that changes what a viewer may see.

**An option on an NDA cable.** `add_option` / `update_option` check whether either path of the option runs over a confidential system (`_uses_nda_cable`). If so, only InfraDev NDA may save it (403 otherwise) and the **deal becomes an NDA deal** (`nda = true`) automatically. A deal with such an option is then redacted for everyone without InfraDev NDA like any NDA deal (quantities, paths and timing only).

**Never routed in a solution.** Because the graph excludes NDA cables unless the viewer holds InfraDev NDA and asks, the CRM wizard, auto-enrichment, the batch route finder and the Option Finder's Available and Prospective tabs can never produce an option on one. Only the Option Finder's **InfraDev NDA** tab (offered to InfraDev NDA viewers only, `canNda`) asks (`include_nda_cables`), and it keeps only routes that use a confidential system.

**Code names.** `code_name` is how everyone with InfraDev NDA refers to the cable; the NDA Cables page requires one ("it is how everyone else will see the demand on it"). Everyone else sees "NDA cable N" and cannot learn the code name, the real name, the partners, the landings or the legs.

**InfraDev NDA Cables page** (`frontend/src/components/forecast/NdaCablesTab.tsx`; rail entry "InfraDev NDA Cables", shown only to InfraDev NDA viewers; a viewer without it who reaches the page sees "InfraDev NDA cables are only for people with InfraDev NDA"). It lists the confidential cables and lets InfraDev NDA delete them, flag their landings confidential, and **create or edit them in the Cable Wizard** ("+ New InfraDev NDA cable" opens a blank wizard; "Edit" opens a Cable Review of that cable, prefilled — [`../platform/cable-wizard.md`](../platform/cable-wizard.md)); the fields and rules below are the wizard's step 1:

| Field | Rule (client validation) |
|---|---|
| Id | required on create |
| Code name, Real name | both required |
| Ready for service | In service, or Planned (needs an RFS quarter `YYYY-Qn`) |
| Lifecycle | Active, or End of life (needs an EOL quarter) |
| Fibre pairs | whole number ≥ 0; Design capacity per pair (Tbps) > 0; Consortium: comma-separated names; Description |

Each cable expands to **Segments** (read-only list; segments are attached in Reference Data by giving them this system, or built in the Cable Wizard) and **Landings**: each landing has a checkbox that flags the node confidential (so it is hidden with the cable), with a warning "also serves N other cables" where flagging would also hide it from public cables, and "visible to all" while unflagged. Saving sends `confidential: true`; deleting asks for confirmation and leaves the segments without a system.

### 4.4 Assumed local loops **[Built]**

`local_loops.assumed_loops(nodes, segments, our_owners)` returns the loops for one search:

1. **Our sites**: nodes with a city, of type `landing_station`, `primary_pop` or `secondary_pop` (not `extension_pop`), that are *ours*, grouped by (lower-cased city, country). `is_ours`: if the node has an `owner`, it is ours when the owner (lower-cased) **starts with** any `our_owners` name; with no owner it is ours unless `on_net == off_net` or its type is `off_net`.
2. **Landings to loop**: for each segment whose ownership is in `LEASED`, each end that is a `landing_station` with a city and is **not ours**.
3. For each such landing and each of our sites in the same city (and country), other than the landing itself, add a loop (§3.4). Landings are processed in id order.
4. **No site of ours in that city → no loop**, and the demand stays `no_presence` if the end is a Target Site, otherwise simply unreachable.

A route search applies it only when `include_assumed_loops` is true and `subsea_only` is false, using only the nodes and segments the viewer may see. In ranking, **options that need fewer assumed loops come first**, then the search's own weighted cost (finder `rank`, batch finder `_real_backhaul_first`). On screen a route that uses one shows "loop A→B" with an **ASSUMED LOOP** badge and, on the option, "assumes a local loop". The Master Export's Demand Lines tab has an **Assumed local loops** column. In demand views a loop is a terrestrial hop with the system "Assumed local loops"; `top_systems` never counts it.

Worked example: we lease cable PARTNER (`offnet_resell`) that lands at `PCLS` (owner Telkom, Jakarta). Our Jakarta sites: `OURCLS` (Telstra, landing), `OURP1` (primary PoP), `OURP2` (secondary PoP); `OUREXT` (extension) and `THEIRS` (Equinix) are not eligible. Loops: `LOOP:PCLS>OURCLS`, `LOOP:PCLS>OURP1`, `LOOP:PCLS>OURP2`. An owned or consortium cable at the same landing gets none; a landing that is already ours gets none. Tests: `test_a_leased_cables_partner_landing_gets_a_loop_to_each_of_our_sites_in_that_city`, `test_no_loop_without_a_site_of_ours_in_the_city_or_for_landings_that_are_not_a_leased_partners`, `test_whose_sites_are_ours_is_a_setting_and_an_unstated_owner_is_ours`.

### 4.5 Promotion and lifecycle **[Built / Designed]**

* **Prospective → commercial tier [Built]:** `POST /forecast/target-cables/promote` (Forecasting) moves the cable's `target` segments to `offnet_resell` (default), `integrated_lit_lease`, `iru`, `consortium` or `owned`. It joins route search; saved options keep their segment ids; audited (BR-12, BR-15).
* **NDA → Available [Designed]:** when we sign for a confidential cable it becomes Available: clear `confidential` and set a real ownership on its segments; its demand follows because options keep their segment ids. There is no automatic promotion, and no screen for it beyond editing the records.
* A Prospective segment's demand reads as **"not on our system"** (ALG-05); a confidential cable's segments are `target`, so its demand reads the same way.

### 4.6 Locked vs fungible demand (spec §33) **[Built]**

A solution's circuit options are alternatives; the customer picks one (shares total at most 100%). For a cable X, the demand of a solution that runs over X is **exposed** to X.

| Kind | Meaning |
|---|---|
| **locked** | No option **with demand** avoids X. If X is not built, or not ours, that demand has nowhere to go |
| **locked_single** ("only one option modelled") | Locked too, but the solution has a single option; shown apart because alternatives may never have been entered |
| **fungible** | An option that avoids X exists; the exposed share would move to it (the shares give the expected split) |
| **fungible_late** | Every option that avoids X relies on a cable that is not ready (RFS later than the quarter the solution is needed). It still counts as a fallback but is flagged |

Algorithm (`demand.cable_exposure`):

```
for each service with a path, demand > 0 (gbps + fp), quarter ≤ last quarter of the window:
    group by (deal, solution)  → "options"
for each solution, for each cable X used by any option:
    using  = options that use X;  others = options that do not
    if no others:         kind = locked_single if only one option in total else locked
    elif any other option is on time (no cable on it with rfs_status planned and rfs_quarter later than the solution's quarter):
                          kind = fungible
    else:                 kind = fungible_late
    add each using option's metrics (all of METRICS, both bases) to row.exposed and row[kind]
```

Zero-demand options are not fallbacks (they are dropped before grouping). Every figure is in both bases: RouteWise is the circuits once; SegmentWise counts only the segments **on that cable**. For a Prospective or InfraDev NDA cable the headline is **"disappears if this is not built" = locked + locked_single** (`at_risk`). The `TERRESTRIAL` system is excluded from the view.

Worked example (spec §33, as tests): a 100 G solution with options o1 over X (60 G weighted) and o2 over Y (40 G): X is fungible 60 G, Y fungible 40 G. Two options both over X (50 + 50): X is locked 100 G. One option only: X is locked_single 100 G. If o2 runs over a planned cable P ready 2028-Q2 and the solution is needed 2027-Q1: X's 60 G is `fungible_late`; needed 2028-Q3, it is `fungible`.

**Where it shows.** `GET /forecast/cable-exposure`; the **Cables** tab of Analytics (type cards for the four keys with cables carrying demand, exposed, locked and fungible; filter All / Available / Prospective / InfraDev NDA; per cable a split bar and the kind legend; **MIXED** badge; "ready 2028-Q2"; for non-Available cables a red "Disappears if this is not built" line with the SegmentWise figure); a Dashboard tile **"Locked to a cable we don't have"** (the `at_risk` total, locked + only-one-option, summed over the Prospective and InfraDev NDA cables only; Available cables are not at risk in this sense); the guide's section 10.

### 4.7 The older "Cables Under Discussion" (spec §29) is superseded **[Changed in build]**

The archived spec §29 (agreed 2026-12-03, never built) proposed a separate **Cable Under Discussion** (CUD) entity. The cable-type design of §32 replaced it: a confidential project is simply an InfraDev NDA cable in the one cable-system record, and a publicly known one is a Prospective cable. Mapping of every §29 decision:

| §29 concept | Where it went |
|---|---|
| A named project for a possible new cable (§29.1) | A cable system flagged `confidential` with a `code_name` (InfraDev NDA), or a system whose segments are `target` (Prospective). A *future* cable already modelled with an RFS quarter stays a normal system (build status is a separate axis) |
| Identity: name, short code, notes, target RFS quarter (§29.2) | `CableSystem`: `name`, `code_name`, `description`, `rfs_status = planned` + `rfs_quarter` |
| Status Active / Dropped (§29.2) | **Not built.** A cable is deleted, or left planned; there is no Dropped state that keeps demand for history while it stops counting |
| Route skeleton: landing points as fictitious Target Sites, legs with fibre pairs and design capacity (§29.2) | Landings are ordinary **nodes** flagged `confidential`; legs are segments of the system; `fiber_pair_count` and `design_capacity_per_fp_t` are system-level with a per-segment design override. **Spec drift:** §32's prose says a Prospective cable's landings may be Target Sites; in the code a Target Site is never a cable landing (BR-10, never in the graph) |
| Partners with FP allocations, checked against the total # FPs (§29.2) | `consortium_owners` is a list of names; per-partner FP allocation and the shortfall check are **not built** |
| Only InfraDev NDA creates and edits cables, partners, legs (§29.2) | Built: `require_nda_to_set` on systems, segments and nodes; the InfraDev NDA Cables page |
| Demand as **cable-demand lines on a deal**, not solutions, with no routes (§29.3) | **Not built, deliberately dropped.** Demand rides the ordinary path: a solution with a circuit option over the cable, added by InfraDev NDA, which makes the deal an NDA deal. A demand signal with no specific cable stays a solution at city-pair level |
| Reporting in its own bucket "On a cable under discussion"; a Cables Under Discussion view of FP wanted vs on offer (§29.4) | Demand on an NDA or Prospective cable reads `not_on_system` in the unmet views; the **Cables** panel (§4.6) shows exposed, locked and fungible demand per cable. The FP-wanted-vs-offered comparison is **not built** |
| NDA placeholder "NDA cable 3" with its FP count (§29.5) | Built as "NDA cable N" (name only; `fiber_pair_count` is not shown to non-NDA viewers) |
| §29.6 attaching to an NDA cable makes the deal NDA | Built (`_nda_option_guard`) |
| §29.6 export tabs "Cables Under Discussion" and "Cable Demand Lines"; a "Cable under discussion" picker | Replaced by the *Cable System Demand* and *Demand Lines* tabs and the `on_system` slice; no dedicated tabs |
| No automatic promotion (§29.2) | Same: promotion is by hand (§4.5) |

`DemandLogicGuide.tsx` still draws "Cable under discussion … PLANNED — spec §29" in four places (section 1 diagram, section 9 diagram, section 11 diagram and callout); it should be updated to say InfraDev NDA / Prospective.

---

## 5. API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/systems`, `/api/segments`, `/api/nodes`, `/api/capacity` | NDA records left out for viewers without InfraDev NDA |
| POST/PUT | `/api/systems`, `/api/systems/{id}` | `confidential`, `code_name` need InfraDev NDA (403); a PUT on a confidential system by anyone else is 403 |
| POST/PUT/DELETE | `/api/segments[/{id}]` | a segment of a confidential system is InfraDev NDA's to create, move onto the cable, change and delete (403 otherwise) |
| POST/PUT | `/api/nodes[/{id}]` | `confidential` needs InfraDev NDA |
| POST | `/api/routes` | `include_target_cables`, `include_nda_cables`, `include_assumed_loops`, `subsea_only`, `candidate_pool`, `service_date` (§4.2) |
| GET/PUT | `/api/config` | `our_owners` (list of non-empty names; 400 otherwise), `on_net_ownership`, `maps_provider` |
| GET | `/api/forecast/cable-exposure` | the deal filters + `from`, `to`, `bands`, `include_won`, … → `{quarters, cables[], by_type, type_labels}`. A cable: `{id, name, type, state, label, mixed, rfs_status, rfs_quarter, deals, solutions, exposed, locked, locked_single, fungible, fungible_late, at_risk}`, each demand block holding every metric of both bases; `by_type` is keyed by the four type keys, each `{cables, exposed, locked, locked_single, fungible, fungible_late}`. Rows are sorted by `(exposed.eq_gbps, exposed.eq_fp)` descending; only cables carrying demand appear |
| POST | `/api/forecast/target-cables/promote` | §4.5 |
| POST | `/api/forecast/opportunities/{id}/solutions/{sid}/options` (and PUT) | NDA-cable guard (§4.3) |

---

## 6. Code map

| Concern | Reference implementation |
|---|---|
| Cable kind derivation | `backend/app/forecast/cable_types.py` (`system_type`, `segment_rights`, `label_of`, `display_name`) |
| NDA visibility helpers and write guard | `backend/app/nda.py` (`visible_systems`, `visible_segments`, `visible_nodes`, `visible_capacity`, `require_nda_to_set`) |
| Where the guards are applied | `backend/app/api/systems.py`, `segments.py`, `nodes.py`, `capacity.py`, `bulk.py`, `cable_wizard.py` (`api/`) |
| Routing graph exclusion | `backend/app/api/routes.py` (`search_routes`), `backend/app/graph.py` (`build_graph`) |
| Assumed local loops | `backend/app/forecast/local_loops.py` (`assumed_loops`, `is_ours`, `is_loop`, `loop_ends`, `LOOP_SYSTEM`) |
| Anonymised forecast network | `backend/app/api/forecast_analytics.py` (`_network`) |
| Option-on-NDA-cable guard | `backend/app/api/forecast.py` (`_uses_nda_cable`, `_nda_option_guard`) |
| Locked vs fungible | `backend/app/forecast/demand.py` (`cable_exposure`), `forecast_analytics.py` (`cable_exposure_view`) |
| Cable Type map filter | `frontend/src/components/AssetFilterBar.tsx`, `frontend/src/utils/assetFilters.ts` (`cableTypeOf`) |
| Cables panel, Dashboard tile | `frontend/src/components/forecast/CablesPanel.tsx`, `DashboardTab.tsx` |
| NDA Cables page | `frontend/src/components/forecast/NdaCablesTab.tsx` |
| Finder tabs | `frontend/src/components/forecast/finderSearch.ts` (`categoryOf`, `request`), `FinderParts.tsx` |
| Reference Data editor (flag, code name, design capacity, fibre pairs, consortium, EOL, cable-type badge) | `frontend/src/components/RefDataModal.tsx`, `frontend/src/utils/refData.ts` |

---

## 7. Tests

| Behaviour | Test (`backend/tests/test_forecast_cables.py` unless stated) |
|---|---|
| Kind derivation, labels, mixed | `test_a_systems_type_is_derived_from_the_rights_on_its_segments` |
| Code name vs anonymous name | `test_a_confidential_cable_shows_its_code_name_only_to_infradev_nda` |
| Locked, only-one-option, fungible, late, per-solution, zero-demand options, SegmentWise on-cable | `test_demand_is_fungible_when_another_option_avoids_the_cable`, `test_demand_is_locked_when_every_option_uses_the_cable_and_a_single_option_is_flagged`, `test_a_fallback_on_a_cable_that_is_late_counts_but_is_flagged`, `test_each_solution_is_judged_on_its_own_options_and_zero_demand_options_are_not_fallbacks`, `test_segmentwise_exposure_counts_only_the_segments_on_that_cable` |
| Exposure through the API | `test_the_exposure_view_reports_a_single_option_deal_as_locked_with_the_cables_type` |
| Only InfraDev NDA creates / changes; lists leave it out; never routed unless asked by InfraDev NDA; option makes the deal NDA; demand counted but named only for InfraDev NDA; confidential landings | `test_only_infradev_nda_can_make_a_confidential_cable`, `test_the_public_network_lists_leave_out_a_confidential_cable_for_anyone_without_infradev_nda`, `test_a_confidential_cable_is_never_routed_over_unless_infradev_nda_asks`, `test_an_option_on_a_confidential_cable_is_infradev_nda_only_and_makes_the_deal_an_nda_deal`, `test_demand_on_a_confidential_cable_is_counted_but_named_only_for_infradev_nda`, `test_only_infradev_nda_can_make_or_change_a_confidential_landing` |
| Assumed loops | the three loop tests in §4.4, `test_route_search_uses_assumed_loops_only_when_asked_and_a_loop_is_a_terrestrial_hop`, `test_segmentwise_counts_a_loop_as_terrestrial_and_the_demand_views_label_it` |
| Bulk tools and segment writes | `backend/tests/test_nda_hardening.py` (exports leave NDA out, non-NDA cannot make or change a confidential row in bulk, round trip spares what they cannot see, segment writes); `backend/tests/test_nda_write_guards.py` (404 deletes and capacity writes, route-in-Project guard, `target` rule for a confidential cable's segments) |
| `subsea_only` | `backend/tests/test_route_subsea_only.py` |

---

## 8. Rebuild notes

* **Derive, never store, the kind.** Store rights per segment and the `confidential` flag per system; derive the kind and the "mixed" flag on read. Do not add a stored cable-type column that can disagree with the segments (the Cable Wizard sets a default ownership per segment from the chosen type; it does not store the type).
* **Enforce "NDA is no rights".** Nothing in the POC forces the segments of a confidential system to be `target`; the demand views treat NDA demand as "not on system" only because they are. A rebuild **must** reject any other ownership on a confidential system's segments.
* **Hide before you query.** Remove NDA cables, segments, landings and capacity in the data-access layer used by every list, export and graph build, not per endpoint. Include `sees_nda` in every cache key. Test every read path with a viewer who lacks InfraDev NDA.
* **Opaque ids.** Forecast views anonymise names, but group keys (`system:` / segment keys), `system_id` fields and a redacted NDA deal's saved route snapshots still carry the real system, segment and node ids. Give NDA cables ids that reveal nothing (for example `NDA-007`), or substitute opaque ids in every response.
* **Guard deletes.** `DELETE /api/systems/{id}` and `DELETE /api/nodes/{id}` have no NDA guard in the POC (a caller who knows an id can delete an NDA record blind); `DELETE /api/segments/{id}` does.
* **Loops are search-time only.** Add them to the graph per request, rank them last, never persist them, and treat an unknown loop id in a saved snapshot as terrestrial / `offnet_resell` / `LOCAL_LOOP`.
* **`our_owners`** is configuration, not code; the match is a case-insensitive prefix.
* **Exposure needs RFS.** `fungible_late` needs `rfs_status` and `rfs_quarter` on the systems; keep them mandatory for planned cables (the model validates a planned system has a quarter).

## 9. Limitations

* Not built: contracted / leasable splits in the demand views (the exposure view does split by type); automatic promotion on signing; per-partner FP allocations; Dropped state for a cable; cable-demand lines (the older §29 design).
* NDA hardening of the admin bulk tools (KML import, CSV export, the cable import wizard) was "not built in v1" in the archive. The bulk CSV export / validate / import and the segment write guards were added afterwards (`backend/app/api/bulk.py`, `segments.py`, `backend/tests/test_nda_hardening.py`, commit `b0e5b0a`); KML import and the cable import wizard were not reviewed here and should be checked before a rebuild is called complete.
* A confidential landing that also serves public cables is hidden from everyone else for those cables too; the page warns but cannot split the node.
* Node-level NDA is a flag on the landing, not derived from the cable: a landing left unflagged stays visible, and the Cable Wizard only warns ("NDA cable with a landing left visible").
