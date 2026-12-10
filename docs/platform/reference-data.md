# Reference data: the network model and its editors

The network model is what RouteBuilder searches and what RouteForecaster lands demand on. This document describes it **as the rest of the suite sees it**: the records, the properties the forecaster added or depends on, what each ownership tier means commercially, how a cable's type is derived, the id rules, RFS and EOL, the verification workflow, and the editors that change it (which to use when, and who may).

Related: [`architecture.md`](architecture.md) · [`cable-wizard.md`](cable-wizard.md) · [`security-and-nda.md`](security-and-nda.md) · [`core-changes.md`](core-changes.md) (every change, with the file and test) · [`../routeforecaster/cables-and-nda.md`](../routeforecaster/cables-and-nda.md) (cable types, locked vs fungible, assumed loops — the algorithms) · [`../routeforecaster/data-model.md`](../routeforecaster/data-model.md) · [`../../DEVELOPER_GUIDE.md`](../../DEVELOPER_GUIDE.md).

Status tags: **[Built]** unless marked. Code is `backend/app/models.py` unless another path is given.

## Contents

1. [Purpose and records](#1-purpose-and-records)
2. [Rules](#2-rules)
3. [Data: field tables](#3-data-field-tables)
4. [Behaviour](#4-behaviour)
5. [The editors: which to use when](#5-the-editors-which-to-use-when)
6. [API](#6-api)
7. [Code map](#7-code-map)
8. [Tests](#8-tests)
9. [Rebuild notes](#9-rebuild-notes)
10. [Limitations](#10-limitations)

---

## 1. Purpose and records

| Record | Model | Table (file) | Key | Meaning |
|---|---|---|---|---|
| **Node** | `Node` | `nodes` (`nodes.json`) | `id` | a place: landing station (CLS), primary / secondary / extension PoP, branching unit, off-net site |
| **Segment** | `CableSegment` | `segments` | `id` | one hop of cable between two nodes — the edge of the routing graph; `wet` or `terrestrial` |
| **System** | `CableSystem` | `systems` | `id` | a named cable (EAC, C2C…) that segments belong to via `system_id` |
| **Capacity** | `SegmentCapacity` | `capacity` | `segment_id` | Total / Free / Reserved (Used derived), Tbps, one record per segment |
| **Interconnect rule** | `InterconnectRule` | `rules` | `node_id` | per-node handoff restrictions between systems |
| **Outage** | `SegmentOutage` | `outages` | `fault_id` | a live fault (`outage`) or a future work window (`planned_event`) on a segment |
| **Note** | `SolutionNote`, `NoteCategory` | `solution_notes`, `note_categories` | `id` | free text attached to a node or a segment |

Two further things are reference data in the broader sense and are **not** documented here: Target Sites and forecast settings ([`../routeforecaster/data-model.md`](../routeforecaster/data-model.md)).

## 2. Rules

Rules are cited by id from [`../routeforecaster/business-rules.md`](../routeforecaster/business-rules.md).

| # | Rule | BR |
|---|---|---|
| R1 | A segment's `ownership` is one of seven tiers; `target` (Prospective Cable) segments **must** be left out of route search unless the request includes them | BR-11 |
| R2 | A cable system's kind is **derived** from its segments (and the system's `confidential` flag), never stored | BR-66 |
| R3 | Rights are held **per segment**; build status (RFS, EOL) is a separate axis and never changes the kind | BR-66 |
| R4 | An InfraDev NDA cable, its segments, the landings flagged `confidential` and their capacity rows **must** be invisible to anyone without InfraDev NDA, in every list, export and import, and never in the routing graph for them | BR-67 |
| R5 | A planned item **must** carry an RFS quarter and an end-of-life item an EOL quarter; the quarter is forbidden when the status says otherwise | models |
| R6 | Ids use only letters, digits, `-`, `_`, `&`; they are **upper-cased on write**; maximum length per entity | `id_utils.py` |
| R7 | Free + Reserved **must not** exceed Total | models |
| R8 | A cable is added in one all-or-nothing write through the Cable Wizard, not field by field | BR-76 |
| R9 | A cable review ends in an explicit "mark verified" | BR-77 |
| R10 | "Ours" (for assumed local loops and the wizard's landing warning) is the `our_owners` setting | BR-69 |

## 3. Data: field tables

Only the properties the forecaster **added or depends on** are described in full; the pre-existing fields are listed so the record is complete. **Added** = introduced by the forecaster / wizard work ([`core-changes.md`](core-changes.md) section 1 has defaults and the diff).

### 3.1 Node

| Field | Type | Default | Meaning |
|---|---|---|---|
| `id` | str | — | normalised; max 15 chars (`ID_MAX_LEN["node"]`) |
| `name`, `country` (ISO-2), `lat` (−90…90), `lng` (−180…180), `type` (`NodeType`) | | | |
| `owner` | str | `Telstra` | who owns the site; read by `our_owners` matching (R10). A blank owner means "ours unless off-net" |
| `trading_name`, `city`, `street_address`, `description`, `capabilities` | | null | `city` is what forecast city-ends and assumed loops match on |
| `market` | str | null | The market the node's demand is grouped under (Greater Tokyo, US West Coast North …); blank = the city. Every forecast "city pair" is a market pair (BR-91). Seeded by migration m064; edited in the node editor |
| **`confidential`** (added) | bool | false | a landing or PoP that belongs to an InfraDev NDA cable; hidden from anyone without InfraDev NDA; never routed over for them. Only InfraDev NDA may set it or change such a node |
| `verification_status`, `last_verified_date` | `draft`\|`under_verification`\|`verified`, date | `draft`, null | informational data-quality state |
| `on_net` | `on_net`\|`off_net`\|null | null | feeds the "nearest on-net PoP" for Target Sites and the loop "ours" test |

### 3.2 System

| Field | Type | Default | Meaning |
|---|---|---|---|
| `id`, `name`, `description`, `margin` | | | `id` max 15 chars; `margin` is a 1–10 route-ranking hint |
| `rfs_status` / `rfs_quarter`, `eol_status` / `eol_quarter` | enums + `YYYY-Qn` | `in_service`, `active`, null | build status; cross-validated (R5). The **system** acts as a floor (RFS) and ceiling (EOL) for its segments ([4.3](#43-rfs-and-eol)) |
| `fiber_pair_count` | int ≥ 0? | null | fibre pairs on the cable (sizes fibre-pair demand; the wizard warns when blank) |
| `consortium_owners` | list[str]? | null | member operators |
| **`design_capacity_per_fp_t`** (added) | float > 0? (Tbps) | null | lit capacity one fibre pair is designed to carry; converts fibre pairs ↔ Gbps in every forecast view (BR-21). A segment may override |
| **`confidential`** (added) | bool | false | the system is an **InfraDev NDA cable** (BR-66) |
| **`code_name`** (added) | str? | null | the name InfraDev NDA users see for a confidential cable; everyone else sees "NDA cable N". Only InfraDev NDA may set it |

### 3.3 Segment

| Field | Type | Default | Meaning |
|---|---|---|---|
| `id` | str | — | normalised; max 30 chars. Wizard ids are `<SYSTEM>-<A>-<B>` |
| `name`, `system_id`, `start_node_id`, `end_node_id`, `type` (`wet`\|`terrestrial`) | | | |
| `length_km` ≥ 0, `reliability` (0,1], `cost_weight` ≥ 0, `latency` ms, `waypoints` | | | routing metrics and map shape |
| **`ownership`** | `Ownership` | — | the rights held on this segment — [3.5](#35-ownership-tiers). **Added values:** `leasable`, `target` |
| `verification_status`, `last_verified_date` | | `draft`, null | |
| `rfs_status/quarter`, `eol_status/quarter` | | `in_service`, `active` | **segment** lifecycle; the effective date combines it with the system's ([4.3](#43-rfs-and-eol)) |
| **`design_capacity_per_fp_t`** (added) | float > 0? | null | overrides the system's design capacity for this segment (blank inherits) |

### 3.4 Capacity, rules, outages, notes (unchanged, for completeness)

| Record | Fields | Notes |
|---|---|---|
| Capacity | `segment_id`, `total_capacity_t`, `available_capacity_t` (**Free**), `reserved_capacity_t` (default 0); Used = Total − Free − Reserved | **the forecaster compares demand with Free only** (BR-14 / BR-21 views). `capacity_split_error` enforces R7 on create, PUT merge and bulk import. A segment of a *leasable* or *Prospective* cable normally has **no** capacity record — "no known Free capacity" |
| Interconnect rule | `node_id`, `disallowed_pairs`, `allowed_pairs`, `no_handoff`, `allowed_handoff_segments` | applied inside route search; the forecaster inherits it through the finder |
| Outage | `segment_id`, `fault_id`, `fault_date`, `event_type` (`outage`\|`planned_event`), repair / planned windows, `service_impact` | only `event_type == "outage"` rows steer route search away |
| Note | `node_id` or `segment_id`, `category_id`, `title`, `text`, `severity` | |

### 3.5 Ownership tiers

`Ownership` is a per-segment value. Seven tiers, from most to least held; **the commercial meaning is what a rebuild must preserve** (the labels are in `frontend/src/components/formFields.tsx`, `OWNERSHIP_OPTS`).

| Value | Label in the UI | Commercial meaning | Cable kind it makes | In route search by default | Ranking score (`pathfinder._OWNERSHIP_SCORE`) | "On-net" by default (`on_net_ownership`) |
|---|---|---|---|---|---|---|
| `owned` | Owned | we own the fibre / capacity outright | Available · contracted | yes | 3 | yes |
| `iru` | IRU | indefeasible right of use: a long-term right behaving like ownership | Available · contracted | yes | 3 | yes |
| `consortium` | Consortium | we hold a share as a consortium member | Available · contracted | yes | 2 | yes |
| `integrated_lit_lease` | Integrated Lit Lease | a managed (lit) lease from another carrier | Available · contracted | yes | 1 | no |
| `offnet_resell` | Offnet Resell | capacity resold from another operator's network | Available · contracted | yes | 0 | no |
| **`leasable`** (added) | Leasable (not contracted) | **no contract**, but we could likely lease it from an existing partner if required; no known Free capacity | Available · leasable | **yes** | 0.5 | no |
| **`target`** (added) | Prospective Cable (no rights) | **no rights held**: a publicly known project (built or planned) we have no agreement on. Shown dotted and faint on the map. A planned or Prospective cable is outside the *Current* network, so it is not drawn until you look for it: picking it in Asset Search (a highlighted system or a picked segment) draws its segments whatever their dates say; everything else follows the chosen service date. Promoted to a commercial tier by Forecasting ([`../routeforecaster/api.md`](../routeforecaster/api.md): `POST /forecast/target-cables/promote`) | Prospective (or Available *mixed*) | **no** — only with `include_target_cables` | −1 | no |

**Ranking score (fixed 2026-12-05).** `pathfinder._ownership_score` looks the score up by the enum **value** (`getattr(ownership, "value", ownership)`) and `_OWNERSHIP_SCORE` lists every tier as in the table. It used to call `_OWNERSHIP_SCORE.get(str(s.ownership), 0)`; for this `str`-enum `str()` yields `"Ownership.owned"`, not `"owned"`, so on the Python 3.12 the POC runs on every tier scored 0 and the ownership dimension of ranking (`optimise_for=ownership`, the multi-dimension pooling) was inert. The score is for ranking only; it never filters a route. Regression tests: `test_nda_write_guards.py` (`test_ownership_score_reads_the_enum_value_and_orders_every_tier`, `test_optimising_for_ownership_prefers_the_owned_route_over_the_shorter_off_net_one`) — keep them in a rebuild.

`target` is the **stored** value; "Target Cable" survives only in stored data and typed text. The three **leased** tiers (`integrated_lit_lease`, `offnet_resell`, `leasable`) are those whose partner landings get an **assumed local loop** (`forecast/local_loops.py`, `LEASED`). An **InfraDev NDA** cable is not an ownership value: it is `CableSystem.confidential`; the wizard writes its segments as `target`.

## 4. Behaviour

### 4.1 How the cable type is derived

`backend/app/forecast/cable_types.py` (`system_type`, `segment_rights`); mirrored for filters in `frontend/src/utils/assetFilters.ts` (`cableTypeOf`) and `frontend/src/utils/refData.ts` (`systemCableKind`). Algorithm and examples: [`../routeforecaster/cables-and-nda.md`](../routeforecaster/cables-and-nda.md).

| Order | Test | Result |
|---|---|---|
| 1 | `system.confidential` | **InfraDev NDA** (`state` null, not mixed) |
| 2 | any segment `contracted` (owned, iru, consortium, lit lease, off-net resale) | **Available · contracted**; `mixed` if some segments are `target` |
| 3 | else any segment `leasable` | **Available · leasable**; `mixed` if some are `target` |
| 4 | else (all `target`, or no segments) | **Prospective** |

A system with no segments is therefore Prospective. The frontend's per-segment filter (`cableTypeOf`) returns `nda` if the segment's *system* is confidential, `prospective` for `target`, `available_leasable` for `leasable`, else `available_contracted`; the main map's **Cable Type** filter (`AssetFilterBar.tsx`) uses it.

### 4.2 Id normalisation (`backend/app/id_utils.py`)

| Rule | Value |
|---|---|
| Allowed characters | `A-Z a-z 0-9 _ - &` (`ID_SAFE_RE`). Refused: `/ ? # %`, spaces and control characters, because ids go into URL paths, CSV and drawio / Visio XML |
| Case | `normalize_id` strips and **upper-cases**; nodes, segments and systems are normalised on create (`POST`), and nodes and segments also on `PUT` / `DELETE` path ids |
| Maximum length | node 15, segment 30, system 15, capacity 30 (a segment id), coverage 15 (a node id); other entities 30 |
| Where applied | `api/nodes.py`, `api/segments.py`, `api/systems.py` (create), `api/bulk.py` (`_validate_id`), the Cable Wizard (`cable_wizard.py` `_norm`, before any clash test) and the wizard UI (`utils/cableWizard.ts` `cleanId`) |

The wizard suggests node ids as three letters of the city plus a digit (`SYD1`; PoPs end 2, 3, 4) or `<CABLE>BU1` for a branching unit, and segment ids as `<SYSTEM>-<A>-<B>` (`-2`, `-3` when taken). Two existing quirks a rebuild should not copy: `PUT` and `DELETE /api/systems/{id}` do **not** normalise the path id (a system created as `EAC` cannot be reached as `eac`), and the seed data contains **mixed-case segment ids** (11 of 322 in `backend/data/segments.json`, e.g. `TERRESTRIAL_PH02a`) that `normalize_id` would upper-case, so a `PUT` by the stored id of such a segment 404s ([10](#10-limitations)).

### 4.3 RFS and EOL

`backend/app/rfs.py`. Each of system and segment carries a status + quarter pair for the start of life (RFS: `in_service` | `planned`) and the end (EOL: `active` | `eol`).

| Rule | Detail |
|---|---|
| Quarter → date | `YYYY-Qn` resolves to the **last day** of the quarter, for both RFS and EOL (the conservative reading in both directions) |
| `in_service` / `active` | no constraint whatever the quarter field says |
| Planned with a missing or malformed quarter | treated as **never** in service; `eol` with a bad quarter as **already** retired (unknown = do not offer) |
| Effective RFS of a segment | the **later** of its own and its system's (the system is a floor) |
| Effective EOL of a segment | the **earlier** of its own and its system's (the system is a ceiling) |
| In route search | `RouteRequest.service_date` drops segments not yet built or already retired on that day; `None` = no filtering |
| In the forecast | `rfs_quarter` of a Prospective cable decides "fungible, late" (BR-70); a deal option's `service_date` constraint is set from the RFS quarter's end |
| Consistency | models reject a quarter that disagrees with the status (R5). **`PUT` on nodes, segments and systems re-runs the validators** on the merged record (`id_utils.merge_validated`, 422 naming the field; since 2026-12-05, before that it merged with `model_copy` and skipped them), and the editors also check client-side (`utils/refData.ts` `lifecycleError`); bulk import and the wizard re-run them too |

**RFS / EOL are not the cable kind** (R3): a cable planned for 2029 with `owned` segments is still *Available · contracted*; the forecaster treats the date separately.

### 4.4 Verification workflow

`verification_status` (`draft` → `under_verification` → `verified`) with `last_verified_date`, on nodes and segments only (not systems). It is **informational**: it never gates route search or forecasting. It exists so operators know how far to trust a record.

| Where it changes | How |
|---|---|
| Reference Data modal | click the status pill on a node or segment → a prompt offers Verified / Under Verification / Keep as Draft (`VerifPrompt`) and saves with `PUT` |
| Bulk CSV | columns `verification_status`, `last_verified_date` |
| **Cable Wizard publish** | new records are written `draft`; with the **"Mark nodes and segments verified"** box ticked (always ticked at the start of a Cable Review), every landing and segment the publish writes becomes `verified` with `last_verified_date = today` (BR-77) |
| Cable Import Wizard | creates records as `draft` |

The review checklist (the wizard's `review` warnings) lists every landing and segment of the cable still not `verified` ([`cable-wizard.md`](cable-wizard.md#5-checks)).

### 4.5 NDA visibility, in one paragraph

The four network lists (`/api/systems`, `/segments`, `/nodes`, `/capacity`) and the bulk exports drop confidential records for a viewer without InfraDev NDA; writes touching them answer 403; route search excludes them. Function by function: [`security-and-nda.md`](security-and-nda.md).

## 5. The editors: which to use when

Five ways to change reference data, plus two data-hygiene tools. **Pick the smallest tool that fits.**

| Editor | Where | Use it to | Do not use it for | Who may (as built) |
|---|---|---|---|---|
| **Reference Data modal** | `components/RefDataModal.tsx`; RouteBuilder Controls menu → "Ref Data" | tabular CRUD of nodes, segments, systems, capacity, outages, rules; the forecasting cable properties (design capacity, fibre pairs, consortium, RFS / EOL, NDA flag and code name); verification status; notes, coverage, tech, config, integrity checks, bulk | building a whole new cable (use the wizard) | everyone sees it; every **save** needs the admin gate (admin key or SSO admin group). The NDA fields additionally need InfraDev NDA |
| **Network Editor** | `components/NetworkEditor.tsx`; mode "Network Editor" in RouteBuilder | **geographic and minor edits**: drag nodes, edit waypoints, draw one segment (with initial capacity), delete a node or segment. It stages changes and applies them with **Save All**; its "New cable (wizard)" button (create sub-mode) opens the Cable Wizard | adding a cable end to end; changing forecast properties | admin only (the mode is shown only when `isAdmin`) |
| **Cable Import Wizard** | `components/CableImportWizard.tsx` (Cable Import) | model a **public** cable we do not own, from submarinecablemap.com data: identity, ordered landing stations, segment breakdown, then optional hand-off to KML Chop Import to attach geometry. Optional "Research" step uses an LLM (`CABLE_IMPORT_RESEARCH_ENABLED`) | non-public or reviewed cables; anything needing the forecast fields beyond identity, RFS / EOL, fibre pairs, consortium | admin |
| **Cable Wizard** | `components/cablewizard/*`; Reference Data → Systems → "New cable wizard" and per-system **Review**; Network Editor create sub-mode; RouteForecaster → Reference → **Cable wizard** (page; shown to Forecasting and InfraDev) | a **new cable** (any of the four types, including non-public and InfraDev NDA) or a **Cable Review** of a live one: all of cable, landings, segments, lifecycle, rights, design capacity, in one all-or-nothing publish, with a checklist and "mark verified" | deleting records (review may edit and add, never delete) | admin gate for all its writes; the NDA type and any confidential landing need InfraDev NDA. [`cable-wizard.md`](cable-wizard.md) |
| **Bulk CSV import / export** | Reference Data → Bulk (`BulkImportPanel.tsx`); `GET /api/bulk/export/*`, `POST /api/bulk/validate/*`, `POST /api/bulk/import/*` | change **many** rows of one table; round-trip through a spreadsheet; full replace | single records; geometry | admin for import; export is a plain GET |
| **KML library / sync** | `components/KmlLibrary.tsx`, `KmlChopImport.tsx`, `SegmentKmlCard.tsx`; `/api/kml/*` | attach surveyed route geometry (KML / KMZ) to segments, or sync a simplified trace from submarinecablemap.com; versions are never overwritten and can be re-activated | segment attributes | admin for writes |
| **Outage Parser** | Reference Data → Outages (`OutageParserModal.tsx`, `POST /api/outages/parse`, `backend/app/outage_reader/`) | read a pasted or uploaded outage / planned-event **table** by rule (no AI), review the proposals and the column mapping, then replace that type's records | free text, screenshots (refused with a message) | parse needs the admin gate (a POST, not exempt); the replace is `PUT /api/outages?event_type=…`, admin |

**Bulk CSV: columns and rules** (`backend/app/api/bulk.py`; the list below is the as-built column set; the leftmost columns pre-date the forecaster).

| Table | Columns | Added by the forecaster / wizard |
|---|---|---|
| nodes | `id,name,lat,lng,type,country,owner,trading_name,city,street_address,description,verification_status,last_verified_date` | `confidential` |
| segments | `id,name,system_id,start_node_id,end_node_id,type,length_km,latency,reliability,cost_weight,ownership,verification_status,last_verified_date` | `rfs_status,rfs_quarter,eol_status,eol_quarter,design_capacity_per_fp_t`; `ownership` accepts `leasable` and `target` (allow-lists are derived from the enums) |
| systems | `id,name,description,margin` | `rfs_status,rfs_quarter,eol_status,eol_quarter,fiber_pair_count,consortium_owners` (`;`-separated), `design_capacity_per_fp_t,confidential,code_name` |
| capacity | `segment_id,total_capacity_t,available_capacity_t,reserved_capacity_t` | — |
| coverage | `node_id,ipt_speeds,epl_speeds,evpl_speeds,gid_speeds,ipvpn_speeds,colocation_category` | — |

- **Two phases.** `validate` is a dry run returning a diff (added / modified / unchanged / deleted) and writes nothing; `import` re-parses the file and writes, reporting any failed row (`status: "partial"`). Modes: `upsert`, `add_only`, `full_replace` (the only one that deletes).
- **Optional columns.** A column **absent** from the file leaves the stored value alone (an old export round-trips untouched); a column **present and blank** clears a nullable field (quarters, fibre pairs, design capacity, consortium, code name) and leaves a status or flag at its stored value. Unlisted model fields survive (`_merged` goes through the model constructor so validators run).
- **NDA filtering** ([`security-and-nda.md`](security-and-nda.md#hardening-done)). For a viewer without InfraDev NDA: every export leaves out confidential systems, their segments, confidential nodes and their capacity rows; an import or validate that names, creates, changes or points a segment at a confidential record, sets `confidential` or a changed `code_name`, answers **403** and writes nothing; `full_replace` never deletes what the viewer cannot see. For everyone, a segments row on a confidential cable whose ownership is not `target` is a validation error (validate) and a failed row (import, status `partial`). InfraDev NDA bulk-edits them normally.
- **Known gap: the download button** (`BulkImportPanel.tsx` `handleDownload`) navigates by an anchor click, which cannot carry headers, so in admin-key mode the export is always the **non-NDA** view; SSO is unaffected only if the session cookie / token is sent, which a bare anchor does not do either — see [`security-and-nda.md`](security-and-nda.md#known-gaps).

## 6. API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/nodes`, `/api/segments`, `/api/systems`, `/api/capacity` | open reads, NDA-filtered |
| POST | same, body = the full model | admin gate; id normalised and uniqueness-checked; 409 if it exists; 403 for an NDA record without InfraDev NDA; a segment of a confidential cable must have ownership `target` (422); capacity: 404 on a confidential cable's segment, **but an unknown `segment_id` is accepted with 201** (G9) |
| PUT | `/api/nodes/{id}`, `/segments/{id}`, `/systems/{id}`, `/capacity/{segment_id}` | partial update (`exclude_unset` merge, **validators re-run on the merged record**, 422); 404; 403 when it touches an NDA record or sets `confidential` / `code_name`; 422 when a segment of a confidential cable would not be `target`; capacity: 404 on a confidential cable's segment |
| DELETE | same | 204 / 404; **segments** 403 on a confidential cable's segment; **nodes and systems**: 404 for a confidential record (same answer as an unknown id) without InfraDev NDA; **capacity**: 404 on a confidential cable's segment |
| GET / PUT | `/api/config` | `on_net_ownership`, `maps_provider`, `our_owners`, `ship_tracking` ([`architecture.md`](architecture.md#10-configuration)) |
| GET | `/api/health/checks` | integrity checks (dangling references etc.) — not NDA-filtered |
| `*` | `/api/bulk/*`, `/api/cable-wizard/*`, `/api/kml/*`, `/api/outages*`, `/api/rules*`, `/api/solution-notes*` | see sections 5 and [`cable-wizard.md`](cable-wizard.md) |

Per-endpoint NDA behaviour: [`security-and-nda.md`](security-and-nda.md#endpoint-families-and-their-nda-behaviour).

## 7. Code map

| Concern | Path (`symbol`) |
|---|---|
| Models and enums | `backend/app/models.py` (`Node`, `CableSystem`, `CableSegment`, `Ownership`, `SegmentCapacity`, `_check_rfs_quarter`, `_check_eol_quarter`) |
| Ids | `backend/app/id_utils.py` (`normalize_id`, `ID_MAX_LEN`, `ID_SAFE_RE`) |
| RFS / EOL | `backend/app/rfs.py` (`quarter_end_date`, `effective_rfs_date`, `effective_eol_date`, `filter_segments_in_service`) |
| Cable type | `backend/app/forecast/cable_types.py` (`system_type`, `segment_rights`, `display_name`) |
| NDA visibility | `backend/app/nda.py` |
| CRUD | `backend/app/api/nodes.py`, `segments.py`, `systems.py`, `capacity.py`, `config.py` |
| Bulk | `backend/app/api/bulk.py` (`_NdaScope`, `_refuse_nda_rows`, `_extra_cells`, `_merged`) |
| Editors | `frontend/src/components/RefDataModal.tsx`; `NetworkEditor.tsx`; `CableImportWizard.tsx`; `cablewizard/`; `BulkImportPanel.tsx`; `KmlLibrary.tsx`; `OutageParserModal.tsx` |
| Editor helpers | `frontend/src/utils/refData.ts` (`systemCableKind`, `systemUpdateBody`, `nodeUpdateBody`, `lifecycleError`, `designCapacityError`); `utils/assetFilters.ts` (`cableTypeOf`); `components/formFields.tsx` (`OWNERSHIP_OPTS`) |

## 8. Tests

| Area | Tests (`backend/tests/`) |
|---|---|
| Cable type derivation, loops, NDA lists | `test_forecast_cables.py` (`test_a_systems_type_is_derived_from_the_rights_on_its_segments`, `test_the_public_network_lists_leave_out_a_confidential_cable_for_anyone_without_infradev_nda`, `test_only_infradev_nda_can_make_a_confidential_cable`, `test_only_infradev_nda_can_make_or_change_a_confidential_landing`, `test_whose_sites_are_ours_is_a_setting_and_an_unstated_owner_is_ours`) |
| NDA write guards, `PUT` re-validation, target rule, ranking score | `test_nda_write_guards.py` (14 cases) |
| Bulk CSV columns and NDA | `test_nda_hardening.py` (`test_systems_csv_round_trips_the_lifecycle_and_design_columns`, `test_an_old_csv_without_the_new_columns_leaves_the_stored_values_alone`, `test_bad_lifecycle_cells_are_validation_errors_and_failed_rows`, `test_segments_csv_round_trips_lifecycle_and_design_capacity`, `test_nodes_csv_round_trips_confidential_for_infradev_nda`) |
| Core, unchanged | `test_rfs.py`, `test_eol.py`, `test_id_rules.py`, `test_cable_system_fields.py`, `test_reserved_capacity.py`, `test_bulk_preserves_fields.py`, `test_data_integrity.py` |
| Client helpers | none automated for `utils/refData.ts` (UI logic); `npm run test:wizard` covers the wizard helpers |

## 9. Rebuild notes

- A rebuild **must** keep: the seven ownership values with the meanings above (the forecaster's cable types are derived from them); `Node.confidential`, `System.confidential` + `code_name`; `design_capacity_per_fp_t` on system and segment; `fiber_pair_count`, `consortium_owners`; RFS / EOL on both. Anything that lets Free capacity be read per segment is also required (BR-21 views).
- Keep the **derived** cable kind derived. A stored kind would drift from the segments and from promotion (BR-12: promoting a Prospective cable changes segment `ownership`, nothing else).
- Make `PUT` re-run the model validators on the merged record (the POC does since 2026-12-05: `merge_validated`; before, the quarter rule could be broken through `PUT /segments`).
- Put **NDA checks on every write path** — the POC now does on capacity create / update / delete and on `DELETE` of systems and nodes (404 for a hidden target, `require_visible`), and refuses a non-`target` segment on a confidential cable; the open items are G9 (capacity create of an unknown segment) and G14 (making a cable with non-`target` segments confidential) — [`security-and-nda.md`](security-and-nda.md#known-gaps).
- Normalise ids the same way everywhere, including path ids of systems, and **fix the mixed-case seed segment ids** before relying on case-insensitive lookups.
- Seed data: `backend/data/*.json` seeds a fresh database, then migrations run (`db.py`); keep the JSON in step after a data migration (`dump_postgres_to_json.py` or `POST /api/health/admin/dump-to-json`).

## 10. Limitations

- `POST /api/capacity` accepts any unknown `segment_id` (201), while a hidden segment answers 404 for a viewer without InfraDev NDA: an existence oracle (G9). Making an existing cable confidential while it has non-`target` segments is not refused (G14).
- Deleting a node or system does not cascade; dangling references are only reported by `/api/health/checks`.
- Seed segment ids are mixed-case; `normalize_id` upper-cases, so path ids of those segments must be sent exactly as stored for `PUT` / `DELETE` to find them, and a case-insensitive clash test (the wizard's) is stricter than the editors.
- The Cable Import Wizard creates every segment as `offnet_resell` (Available · contracted), not `target`: a cable imported there is **routable by default**. Prospective or NDA cables should be built in the Cable Wizard.
- The bulk-import help text (`BulkImportPanel.tsx`) lists `target` but not `leasable` among the ownership values although the server accepts both.
- Two cable-type implementations exist (backend per system, frontend per segment for filters); they agree except that the frontend filter has no "mixed" notion and a system with no segments is Prospective only on the backend.

## Node code change

A node's id (its 4-alpha PoP / CLS code) is its identity: segments store it as their two ends; saved projects and forecast deals store it inside route snapshots and end points; alias rules, Target Sites, cable drafts, interconnect rules and notes name it too. So a code is changed with **one operation that moves the node and every reference together**, never by editing the id in one place.

* **In the app:** Reference Data → Nodes → **Edit** a node → **Change code…** (admin only). Type the new code → **Preview** (says how many cable segments, saved routes, forecast circuits, rules, Target Sites and notes will move) → **Change code to …**. Keep the **old code as an alias** (on by default) so a CRM file or feasibility path that still says it resolves to the node instead of landing in Unmapped Node Codes. Anyone with the app already open refreshes to see it.
* **API:** `POST /api/nodes/{id}/rename` with `{new_id, dry_run (default true), keep_old_as_alias (default true)}` → `{old_id, new_id, node_name, applied, alias_added, changes: [{label, documents, references}]}`. Admin only; a confidential landing needs InfraDev NDA (404 otherwise); 409 if the new code is the same or already in use; 422 if it is not a valid id (letters, digits, `-`, `_`, `&`, up to 15).
* **What moves:** the node and its rule row (their key changes), and every place the **exact** id appears as a whole value or key in: cable segments, segment capacity, outages, interface types, saved projects and forecast deals (route snapshots, end points), Target Sites, cable drafts, forecast alias rules / intel / unmapped codes / linked groups / settings, config, and solution notes. **What does not:** words that merely mention the code (a name, a description, a note's wording; `EQ-SY10` is not `EQ-SY1`), segment ids, and the audit history (`forecast_audit`, `forecast_imports`), which stays as written; the change itself is audited (`entity = node`, `field = id`).
* **How:** `backend/app/node_rename.py` (`change_code`, `replace_ids`). In Postgres it is one transaction (a dry run rolls back); in JSON-file mode every file is worked out first and then written atomically. Both use the same replacement function, so the preview is what the change does. Tests: `tests/test_node_code_change.py`.
* **Redacted views:** a confidential node's opaque id for viewers without InfraDev NDA is derived from its code, so it changes with it.

## Node id renames (history)

Renames made before the function existed were one-off migrations. The seed files (`backend/data/nodes.json`, `segments.json`) are changed in place and the live database follows on the next start, when `init_db` runs the migration once (`_migrations`).

| Date | Rename | Migration | What moved |
|---|---|---|---|
| 2026-12-10 | `EQ-SY1` → `SYEQ` (Equinix SY1 Sydney) | `m065` | the node and its rule row; both segments that end at it (`EQ_AU_SY01` Equinix SY1 – Sydney Metro, `EQ_AU_SY04` Equinix SY4 – Equinix SY1); every saved project, forecast deal circuit and endpoint, alias rule, target site, draft and note that names it. Names, segment ids and every other field stay as they were; the audit history is left as it was written. |
