# Cable Wizard and Cable Review

How a new cable, or a reviewed existing one, gets into the network model: a four-step guided document, kept as a **draft outside the network** and published in **one all-or-nothing write**. Status: **[Built]**; the built behaviour wins where it differs from the interview decisions (differences are listed in [Decisions](#2-decisions)).

Related: [`reference-data.md`](reference-data.md) (the records it writes, the other editors) · [`security-and-nda.md`](security-and-nda.md) (NDA drafts and landings) · [`core-changes.md`](core-changes.md) · [`architecture.md`](architecture.md) · [`../routeforecaster/cables-and-nda.md`](../routeforecaster/cables-and-nda.md) (what the cable types mean to the forecast) · business rules **BR-66 … BR-69, BR-76, BR-77** in [`../routeforecaster/business-rules.md`](../routeforecaster/business-rules.md). The interview decisions and the API contract as first written are in the archived spec, section "Cable Wizard (new cable from scratch, and Cable Review)" (`../routeforecaster/archive/DEMAND_FORECASTING_SPEC_v1.14.md`, from line 1346); **this document describes the as-built responses**.

## Contents

1. [Purpose](#1-purpose)
2. [Decisions](#2-decisions)
3. [The document (`WizardDoc`)](#3-the-document-wizarddoc)
4. [Steps and UI behaviour](#4-steps-and-ui-behaviour)
5. [Checks](#5-checks)
6. [Estimate formulas](#6-estimate-formulas)
7. [Draft store](#7-draft-store)
8. [Publish](#8-publish)
9. [Review mode (Cable Review)](#9-review-mode-cable-review)
10. [API](#10-api)
11. [Launch points](#11-launch-points)
12. [Code map](#12-code-map)
13. [Tests](#13-tests)
14. [Limitations](#14-limitations)
15. [Rebuild notes](#15-rebuild-notes)

---

## 1. Purpose

Reference Data and the Network Editor are too low level to create a cable: a cable is a **system**, its **landings** (nodes) and the **segments** along it, each with the properties the forecast depends on (rights, RFS / EOL, fibre pairs, design capacity, confidentiality). The wizard walks that sequence — **1 Cable → 2 Landings → 3 Segments → 4 Review** — so a cable is never half-in-the-network, never routed over or counted before it is whole, and is checked before it is written. **Cable Review** is the same document prefilled from a live cable, ending in an explicit "mark verified" (BR-77). Anyone who may edit reference data builds a public cable; the InfraDev NDA type and any confidential landing need InfraDev NDA, and such a draft does not exist for anyone else.

## 2. Decisions

From the interview (archive section above) and what was built.

| Decision | As built |
|---|---|
| One component, three launch points | `CableWizard` with `variant` `modal` or `page` ([11](#11-launch-points)) |
| Cable type on step 1 sets the default **rights** of every segment; each segment may override | contracted → the picked right (`owned`, `iru`, `consortium`, `integrated_lit_lease`, `offnet_resell`); leasable → `leasable`; prospective and NDA → `target` (`cable_wizard.py` `default_ownership_of`) |
| Numbers estimated from distance; editable; "estimated" until edited or confirmed | [6](#6-estimate-formulas) |
| Reuse existing nodes; create only the missing; warn on likely duplicates | `searchNodes`, `likelyDuplicates` (client), `_lookalike` (server, 2 km or same name and country) |
| Errors block, warnings do not | [5](#5-checks) |
| Review: prefilled, extra checks, "mark verified"; may edit and add, **never delete** | [9](#9-review-mode-cable-review) |
| **Differences from the interview text** | (a) review warnings are: a landing or segment still not `verified`; a segment with `target` rights on a contracted or leasable cable; a segment `in_service` on a planned cable — the interview's "no RFS quarter on a planned part" is an **error** in every mode, and "design capacity missing" / "NDA cable with a visible landing" are warnings in both modes; (b) a new blank document defaults to type **Prospective**, RFS **planned**; (c) the UI defaults a contracted cable's right to **IRU** where the server would otherwise demand an explicit pick; (d) a Cable Review starts with `verify = true` (ticked), whereas `GET /from-system` returns `verify = false` |

## 3. The document (`WizardDoc`)

Models: `backend/app/cable_wizard.py` (`WizardDoc`, `WizardSystem`, `WizardNode`, `WizardSegment`); TypeScript mirror `frontend/src/types/index.ts`. The document is **lenient** (blank ids, missing coordinates are allowed) because a draft is saved half-built; `check` says what is wrong. Only an impossible shape (an unknown enum value) is a 422 on save. Unknown extra keys are ignored (`extra="ignore"`).

**`WizardDoc`**

| Field | Type | Default | Meaning |
|---|---|---|---|
| `mode` | `new` \| `review` | `new` | review = prefilled from a live cable |
| `system` | `WizardSystem` | blank | the cable |
| `nodes` | list[`WizardNode`] | [] | the landings, **in cable order** |
| `segments` | list[`WizardSegment`] | [] | |
| `verify` | bool | false | publish also marks every node and segment it writes as verified |

**`WizardSystem`**

| Field | Type | Default | Meaning |
|---|---|---|---|
| `id` | str | `""` | normalised on check; max 15 chars |
| `name`, `description` | str | `""` | |
| `code_name` | str? | null | required for `nda`; only InfraDev NDA may set one |
| `cable_type` | `contracted` \| `leasable` \| `prospective` \| `nda` | `contracted` (server) | UI default `prospective` |
| `default_ownership` | `Ownership`? | null | null → the type's own default; **contracted must pick one** or it is an error |
| `rfs_status`, `rfs_quarter`, `eol_status`, `eol_quarter` | | `in_service`, null, `active`, null | quarter required exactly when `planned` / `eol` |
| `fiber_pair_count` | int? | null | ≥ 0 |
| `design_capacity_per_fp_t` | float? | null | > 0 (Tbps) |
| `consortium_owners` | list[str] | [] | |
| `margin` | float? | null | |

**`WizardNode`**

| Field | Type | Default | Meaning |
|---|---|---|---|
| `ref` | str | `""` | an **existing node id**, or a temporary id for a new one (`NEW-1`, `NEW-2`…); what segments point at |
| `existing` | bool | false | true = already in the network (a new cable only references it; a review may update it) |
| `id` | str | `""` | final id (= `ref` for an existing node) |
| `name`, `country` (ISO-2), `city`, `lat`, `lng`, `owner`, `on_net`, `description` | | | `owner` blank is written as `Telstra` |
| `type` | `NodeType` | `landing_station` | a branching unit is allowed |
| `confidential` | bool | false | hidden from anyone without InfraDev NDA |

**`WizardSegment`**

| Field | Type | Default | Meaning |
|---|---|---|---|
| `id`, `name` | str | `""` | |
| `start`, `end` | node refs | `""` | |
| `type` | `wet` \| `terrestrial` | `wet` | UI default: wet when both ends are landing stations or branching units, else terrestrial |
| `ownership` | `Ownership`? | null | null = the cable's default |
| `length_km`, `latency`, `cost_weight`, `reliability` | | null, null, 1.0, 0.9999 | latency null → `length × 0.005` at build |
| `waypoints` | list of `[lat, lng]`? | null | |
| `rfs_*`, `eol_*`, `design_capacity_per_fp_t` | | as the cable | per segment |
| `estimated` | bool | false | the numbers are still the estimate |

## 4. Steps and UI behaviour

Code: `frontend/src/components/cablewizard/` (`CableWizard`, `WizardSession`, `StepCable`, `StepLandings`, `NewLandingForm`, `StepSegments`, `SegmentRow`, `StepReview`, `ReviewSummary`, `DraftList`, `useDraftSync`, `useWizardData`, `wizardUi`, `WizardChrome`) and pure helpers `frontend/src/utils/cableWizard.ts`, `cableWizardChecks.ts` (browser pre-checks, tested by `npm run test:wizard`).

| Step | What the user does | Notable behaviour |
|---|---|---|
| **Start** (`DraftList`) | **+ New cable**; search a live cable and press **Review**; continue or delete a stored draft (rows show errors / warnings counts) | the list shows **every draft the viewer may see** (not only their own — [7](#7-draft-store)) |
| **1 Cable** | pick the type (four cards; **InfraDev NDA** is disabled without the InfraDev NDA role, `canNda` read from `/api/forecast/me`); for contracted pick the right; id (letters/digits, up to 15; fixed in a review), name, code name (NDA), description; lifecycle; fibre pairs, design capacity per pair, margin, consortium owners | changing the type resets the default ownership; non-NDA clears the code name; NDA flags the cable's **new** landings confidential; renaming the id renames the segments built on it; a segment whose lifecycle equalled the cable's follows it |
| **2 Landings** | search existing nodes (id, name, city) and **Add**; or **+ Create a new landing** (name, type, city, 2-letter country, lat / lng — a pasted `lat, lng` is split —, suggested id, owner, on-net, confidential); order with ↑ ↓; **Edit** (new landings only) / **Remove** | a duplicate warning offers **Use this one**; each landing added is **joined to the previous one by a segment**; removing or moving a landing re-joins the chain; on an NDA cable new landings are confidential and locked; existing visible nodes keep their own visibility and are flagged on review |
| **3 Segments** | one card per segment (ids, medium, rights, four numbers; under **More**: lifecycle, design capacity, waypoints as `lat, lng` lines); **Confirm all estimates**; **Join missing landings**; **+ Add a branch** (a segment between any two landings) | numbers are estimated locally and replaced by the server's estimate once (`POST /estimate`) while still `estimated`; editing any number confirms the segment; segments between non-neighbours are tagged **branch** |
| **4 Review** | read the cable, landings and segments; the **server check** runs while the step is open; jump to the step that owns each issue; tick **Mark nodes and segments verified**; **Publish cable** (or **Save changes to the network** in a review) | Publish is disabled while checking, when the check could not run, or while errors remain; the result lists created / updated landings and segments and the remaining warnings |

**Draft sync** (`useDraftSync`): an untouched blank wizard stores nothing; the first change creates the draft; later changes are saved 0.9 s after the last keystroke and immediately on a step change, **Save draft**, leaving and **Publish**; saves run one at a time so a slow save never lands over a newer one; a failure shows in the save line and publish refuses with "The draft could not be saved". **Discard draft** asks for confirmation and deletes the server row.

**Gating in the browser** (`precheck`, `stepProblem`): Next is disabled while the current step has a blocking problem and a later step in the stepper cannot be reached until all earlier steps are clean. These are conveniences; the server re-checks everything.

### 4.x The sketch (Landings and Segments steps)
A rough picture of the cable so it can be seen to make sense — landings as dots, segments as lines, no map tiles (`frontend/src/components/cablewizard/CableSketch.tsx`; geometry in `frontend/src/utils/cableSketch.ts`). Equirectangular layout scaled by cos(latitude); longitudes are unwrapped when the cable crosses the date line, so a trans-Pacific cable is drawn the short way. **Line colour** = rights (green contracted, yellow leasable, orange Prospective, pink InfraDev NDA); **style** = medium (solid wet, dashed terrestrial); landings in cable order not yet joined by segments are drawn as faint dotted links. **Red** marks something to check: a landing no segment touches, or a segment whose stated length is below 0.9× or above 2.5× the great-circle distance between its ends (the label shows the ratio, e.g. `900 km ⚠ ×0.1`). Dots: circle = landing station, diamond = branching unit, square = PoP; filled = already in the network, ringed = new. The sketch is advisory — it never blocks a step.

## 5. Checks

`backend/app/cable_wizard.py` (`check`) returns `{errors: [Issue], warnings: [Issue]}`; `Issue = {step, field, ref, message}`; `step` ∈ `cable`, `landings`, `segments`, `review`. Errors **block** publishing; warnings never do. After the explicit rules, if there are no errors the real models are built as a safety net (`build`), and any validation failure becomes an error "The cable cannot be saved as it stands: …" (step `review`). `<…>` marks values filled in.

### 5.1 Errors

| Step | Message | Field |
|---|---|---|
| cable | The cable needs an id. | `id` |
| cable | (the id rule's message from `normalize_id`) | `id` |
| cable | Cable '<id>' does not exist, so it cannot be reviewed. *(review)* | `id` |
| cable | A cable with id '<id>' already exists. *(new)* | `id` |
| cable | The cable needs a name. | `name` |
| cable | An InfraDev NDA cable needs a code name. | `code_name` |
| cable | Only InfraDev NDA can create or change an InfraDev NDA cable or a confidential landing. | `cable_type` |
| cable | Only InfraDev NDA can set a code name. | `code_name` |
| cable | Pick which contracted right the cable is held under (owned, IRU, consortium, lit lease or off-net resale). | `default_ownership` |
| cable | A <type> cable's default ownership must be <one of owned, iru, consortium, integrated_lit_lease, offnet_resell \| leasable \| target>, not <value>. | `default_ownership` |
| cable | Cable: rfs_quarter / eol_quarter '<q>' must look like 2027-Q3. | `rfs_quarter` / `eol_quarter` |
| cable | Cable: rfs_quarter is required when rfs_status is 'planned' (and the three sister messages: must be empty when 'in_service'; eol_quarter required when 'eol'; must be empty when 'active'). | quarter fields |
| cable | Fibre pairs cannot be negative. | `fiber_pair_count` |
| cable | Design capacity per fibre pair must be greater than 0. | `design_capacity_per_fp_t` |
| landings | A landing has no id. | `id` |
| landings | (the id rule's message) | `id` |
| landings | Landing '<id>' is listed twice. | `id` |
| landings | Landing '<id>' is marked as existing but is not in the network. | `ref` |
| landings | Landing id '<id>' already exists: pick the existing node instead of creating it. | `id` |
| landings | Landing '<id>' cannot be made confidential without InfraDev NDA. | `confidential` |
| landings | Landing '<id>' needs a name. / needs a country. / needs coordinates. / has coordinates outside the valid range. *(new landings, and every landing of a review)* | `name` / `country` / `lat` |
| landings | Landing '<id>': on_net must be 'on_net' or 'off_net'. | `on_net` |
| segments | A cable needs at least one segment. | — |
| segments | A segment has no id. / (the id rule's message) / Segment id '<id>' is used twice in this cable. | `id` |
| segments | Segment id '<id>' already exists. *(new: any clash)* / … already exists and belongs to cable '<other>'. *(review: a segment of another cable)* | `id` |
| segments | Segment '<id>' needs a name. | `name` |
| segments | Segment '<id>' has no start landing. / no end landing. | `start` / `end` |
| segments | Segment '<id>' has an unknown start landing '<value>': it is neither one of this cable's landings nor in the network. (same for end) | `start` / `end` |
| segments | Segment '<id>' starts and ends at the same landing (<id>). | `end` |
| segments | Segment '<id>' needs a length greater than 0. | `length_km` |
| segments | Segment '<id>': reliability must be above 0 and at most 1. | `reliability` |
| segments | Segment '<id>': cost weight cannot be negative. | `cost_weight` |
| segments | Segment '<id>': latency cannot be negative. | `latency` |
| segments | Segment '<id>': design capacity must be greater than 0. | `design_capacity_per_fp_t` |
| segments | Segment '<id>': each waypoint must be a valid lat,lng pair. | `waypoints` |
| segments | Segment '<id>': (the RFS / EOL quarter messages as for the cable) | quarter fields |
| segments | Segment '<id>' of an InfraDev NDA cable must have ownership 'target' (no rights held): an InfraDev NDA cable is never a contracted or leasable right. Got '<value>'. *(NDA cable only: the segment's own ownership, else the cable's default; the value is reported, never rewritten)* | `ownership` |
| segments | The segments do not form one connected cable (<n> separate pieces: <lists>). Add the segment that joins them. | — |
| review | The cable cannot be saved as it stands: <model error>. *(safety net)* | — |

An unknown landing reference also covers a **confidential landing the viewer may not see** (it resolves to nothing for them), which is the gap noted in [14](#14-limitations).

### 5.2 Warnings

| Step | Message | Field |
|---|---|---|
| cable | No fibre pair count: fibre-pair demand cannot be sized on this cable. | `fiber_pair_count` |
| cable | No design capacity per fibre pair, on the cable or on any segment. | `design_capacity_per_fp_t` |
| cable | A consortium cable with no consortium members listed. | `consortium_owners` |
| landings | '<name>' looks like the existing node <id> (<name>): pick it instead if it is the same site. | `name` |
| landings | Landing '<id>' is visible to everyone although the cable is InfraDev NDA: flag it confidential to hide it. [It also serves <n> other cable(s), which would lose it too.] | `confidential` |
| landings | Landing '<id>' is confidential, so it is hidden from everyone without InfraDev NDA, including on this public cable. | `confidential` |
| landings | Landing '<id>' is not ours (owner '<owner>') on a contracted cable: we will rely on the partner's landing. *(branching units excluded; "ours" = `our_owners`)* | `owner` |
| landings | Landing '<id>' is not used by any segment. | `ref` |
| landings | None of the landings is in a country where we have a site (<countries>). | `country` |
| segments | Segment '<id>' still has an estimated length (<km> km): confirm or edit it. | `length_km` |
| segments | Segment '<id>' is <km> km but its landings are <n> km apart in a straight line. *(length < 95% of the great-circle distance, not estimated)* | `length_km` |
| review *(mode `review` only)* | Landing '<id>' is still '<status>'. / Segment '<id>' is still '<status>'. | `verification_status` |
| review | Segment '<id>' has no rights held on a <contracted \| leasable> cable. | `ownership` |
| review | Segment '<id>' is in service although the cable is planned. | `rfs_status` |

"Ours" for the landing and country warnings comes from `our_owners` in `/api/config` ([`architecture.md`](architecture.md#10-configuration)); the "country where we have a site" test ignores confidential nodes.

## 6. Estimate formulas

`cable_wizard.py` (`estimate`; the browser mirrors them in `utils/cableWizard.ts` `estimateSegment` so a segment looks the same whoever computed it; `POST /api/cable-wizard/estimate` is the authority and replaces a segment's local numbers once while it is still `estimated`).

| Number | Formula |
|---|---|
| `length_km` | great-circle (haversine) distance between the two landings × **1.2** (wet) or × **1.3** (terrestrial), rounded to 0.1 km |
| `latency` (ms) | `length_km × 0.005` (one-way fibre), rounded to 0.001 |
| `cost_weight` | 1.0 |
| `reliability` | **0.9999** wet, **0.999** terrestrial |

Zero distance gives length 0 (and therefore a "needs a length greater than 0" error until edited).

## 7. Draft store

| Aspect | Rule |
|---|---|
| Storage | table `cable_drafts` `(id TEXT PRIMARY KEY, data JSONB)` / `backend/data/cable_drafts.json` (missing file = no drafts); model `CableDraft {id, step, author, updated_at, doc}` with `doc` the `WizardDoc` as plain JSON; `data_loader.load_cable_drafts`, `upsert_cable_draft`, `delete_cable_draft_row`. **Outside the network**: nothing reads drafts for routing, forecasting or lists |
| Id | `cwd-` + 8 hex, unique among stored drafts |
| Author | the first saver's `viewer.user` (admin-key mode: the typed name, else `admin`); a later save keeps it |
| Who sees what | **all visible drafts to everyone who can see them** — the list is not filtered by author. A draft is **NDA** if its cable type is `nda` or any landing is `confidential` (`is_nda_doc`); an NDA draft is **left out of the list for a viewer without InfraDev NDA and every call naming it answers 404**; a document that cannot be parsed is treated as hidden |
| Creating / saving an NDA draft without InfraDev NDA | **403** (`nda.require_nda_to_set`) |
| Counts on the list | each summary runs a full `check` against the current network (errors, warnings) |
| Lifecycle | created on first change; replaced by `PUT`; deleted on **Discard** or after a successful publish. Nothing expires drafts |

## 8. Publish

`POST /api/cable-wizard/drafts/{id}/publish` (`api/cable_wizard.py` `publish_draft`).

1. Take the **process-wide lock** `_publish_lock` (one publish at a time so the check and the write see the same network).
2. Load the draft (404 if missing or not visible), parse the document (422 `detail` "The draft's document cannot be read." otherwise), load `Reference` (the **whole** network, hidden records included — a clash with a hidden record is still a clash).
3. Run `check` again. **Any error → HTTP 422 with `{errors, warnings}` at the top level of the body and nothing written.**
4. `build` constructs every model first (so a model error surfaces before any write): a `CableSystem` (merged onto the stored one in review, and `confidential = (cable_type == "nda")`), new nodes (status `draft`), updated nodes (review only), new segments (status `draft`), updated segments (review only). An existing node in a **new** cable is only referenced, never changed. `ownership` = the segment's own or the cable default. `verify` → `verification_status = verified`, `last_verified_date = today` on everything built.
5. `commit` (`cable_wizard.commit`): snapshot nodes, systems and segments; write **nodes, then the system, then segments** (`save_*`, whole-collection replace); if any write raises, restore every table from the snapshot (a failed restore is logged) and re-raise. Afterwards **re-read the three loaders while the snapshot lists are still held**, so every cache keyed on the identity of those lists (route search, deal search, the demand services) sees the change and a new list cannot reuse an old list's id ([`architecture.md`](architecture.md#8-caches-and-their-invalidation)). The Postgres snapshot restore is best effort: three separate table replaces are not one transaction.
6. Delete the draft and return the result.

**Failure responses:** 422 `{errors, warnings}` (checks); 422 `{errors:[{step:"review",…}], warnings:[]}` for a model surprise after a clean check; 500 `detail` "The cable could not be saved; nothing was changed." for a storage failure (restore attempted); 404 draft not visible. The browser treats a 422 whose body has `errors` (or the same under FastAPI's `detail`) as a **result**, not a failure (`WizardPublishError`).

## 9. Review mode (Cable Review)

| Aspect | Rule |
|---|---|
| Entry | `GET /api/cable-wizard/from-system/{id}` builds the document from the live cable; `POST /api/cable-wizard/review/{id}` starts, or **reopens**, the single review draft for that cable (the newest visible `review` draft for the id), seeded from the body's document or from the live cable. UI: Reference Data → Systems → **Review**, or the wizard's start page |
| `from_system` | cable type from `cable_types.system_type` (`nda`, `prospective`, else the state `contracted` / `leasable`); **default ownership** = the **most common** ownership among the segments that is coherent with the type (first of the most common wins a tie), else the type's default; segments equal to that default are written with `ownership: null` (inherit); landings = every distinct end node of the cable's segments the viewer may see, in segment order, as `existing: true`; `verify` false |
| Default ownership rule (coherence) | contracted → one of the five contracted rights; leasable → `leasable`; prospective and NDA → `target`. A segment of an **NDA** cable with any other ownership is a **blocking** error ([5.1](#51-errors); BR-79), so a review of a cable that was made confidential after the fact (G14) lists each such segment until it is set to `target` |
| UI | the session passes `verify: true`, so **Mark verified** is ticked by default; the header reads "Cable Review · <name>"; the warnings are shown as a **checklist** with tick boxes |
| What review may do | edit the cable, edit its landings' fields (written onto the stored node, including `owner` and `confidential`), edit its segments, **add** landings and segments. It **never deletes** a landing, segment or system (`commit` only replaces and appends) |
| What it checks extra | [5.2](#52-warnings) `review` rows; a segment id belonging to another cable is an error |
| Verify flag | `verify = true` sets `verified` and today's date on every landing and segment the build produces. A stored record is rewritten only if the built model differs from it (so with `verify` set it is rewritten unless it is already verified today; with `verify` unset an untouched record is not rewritten) |
| Not visible | 404 for a cable that does not exist or is an InfraDev NDA cable the viewer may not see |

## 10. API

Prefix `/api/cable-wizard`, router `backend/app/api/cable_wizard.py`. **Auth:** the POST / PUT / DELETE endpoints sit behind the admin guard like every reference-data write (`POST /estimate` and `POST /check` included); the two GET lists are open and NDA-narrowed. In SSO mode the viewer is the session; in admin-key mode the NDA decision comes from `X-Admin-Token` (see [`security-and-nda.md`](security-and-nda.md#2-identity-and-personas)). The contract as first written is in the archive; as built:

| Method | Path | Body | Response | Errors |
|---|---|---|---|---|
| POST | `/estimate` | `{start:{lat,lng}, end:{lat,lng}, type: wet\|terrestrial}` | `{length_km, latency, cost_weight, reliability}` | 422 bad type or coordinates (FastAPI `{detail:[…]}`) |
| POST | `/check` | a `WizardDoc` | `{errors:[Issue], warnings:[Issue]}`; never writes | 422 FastAPI validation (e.g. an unknown enum value) |
| GET | `/drafts` | | `[DraftSummary]` newest first: `{id, title, mode, cable_type, system_id, author, updated_at, step, errors, warnings}` | |
| POST | `/drafts` | `{doc, step}` | `201` `Draft` = summary + `doc` | **403** NDA document without InfraDev NDA |
| GET | `/drafts/{id}` | | `Draft` | 404 not found or not visible |
| PUT | `/drafts/{id}` | `{doc, step}` | `Draft` (author stays the first saver) | 404; 403 as above |
| DELETE | `/drafts/{id}` | | `204` | 404 |
| POST | `/drafts/{id}/publish` | — | `{system, created_nodes[], updated_nodes[], created_segments[], updated_segments[], warnings[]}` | **422 `{errors, warnings}`** (top level, not under `detail`); 422 `detail` unreadable document; 404; 500 `detail` |
| GET | `/from-system/{system_id}` | | `WizardDoc` (mode `review`) | 404 not found or an NDA cable the viewer may not see (id upper-cased server-side) |
| POST | `/review/{system_id}` | optional `{doc, step}` | `Draft` (existing review draft, or a new one) | 404; **422 `detail` "The document is not a review of this cable."**; 403 NDA |

`title` of a summary is the name, else the code name, else the id, else "Untitled cable". Frontend client functions: `api.cableWizardCheck`, `cableWizardDrafts`, `createCableDraft`, `getCableDraft`, `saveCableDraft`, `deleteCableDraft`, `publishCableDraft`, `cableWizardFromSystem`, `startCableReview`, `cableWizardEstimate` (`frontend/src/api/client.ts`).

## 11. Launch points

| From | How | Variant |
|---|---|---|
| Reference Data → **Systems** tab | **New cable wizard** button; per-system **Review** action (`ActionsCell onReview`) opens straight into a review (`initial = {kind:'review', systemId}`) | `modal` (z-index above Reference Data) |
| Network Editor (create sub-mode) | **New cable (wizard)** button; after a publish `App.tsx` `onCablePublished` calls `handleDataChange` so the map re-reads | `modal` |
| RouteForecaster → Reference → **Cable wizard** | page `cables`, shown to Forecasting and InfraDev NDA (`seesAll`); `onPublished` calls the shell's `onNetworkChanged` | `page` |

All three lazy-load the component. The wizard fetches nodes, segments, systems and the viewer's roles itself **after** the identity headers are set, so an NDA viewer's confidential records are present, and re-reads them after each publish.

## 12. Code map

| Concern | Path (`symbol`) |
|---|---|
| Logic: models, check, build, commit, from_system, estimate | `backend/app/cable_wizard.py` (`WizardDoc`, `check`, `build`, `commit`, `from_system`, `estimate`, `default_ownership_of`, `is_nda_doc`) |
| HTTP and draft store | `backend/app/api/cable_wizard.py` (`publish_draft`, `_visible`, `_publish_lock`, `start_review`); `backend/app/data_loader.py` (`load_cable_drafts`…); `backend/app/models.py` (`CableDraft`); `backend/app/db.py` (`cable_drafts`) |
| Visibility | `backend/app/nda.py` (`require_nda_to_set`) |
| UI | `frontend/src/components/cablewizard/*`; `frontend/src/utils/cableWizard.ts`, `cableWizardChecks.ts`; `frontend/src/api/client.ts` |
| Launch points | `RefDataModal.tsx`, `NetworkEditor.tsx`, `forecast/DemandShell.tsx`, `App.tsx` |

## 13. Tests

`backend/tests/test_cable_wizard.py` (run `pytest tests/test_cable_wizard.py`; the `client` fixture points the loaders at a temp copy of the data):

- Estimate: `test_estimate_wet_and_terrestrial_use_the_specified_factors`, `test_estimate_endpoint`
- Checks: `test_a_good_new_cable_has_no_errors`, `test_missing_cable_fields_are_errors`, `test_ids_are_normalised_before_the_clash_test`, `test_duplicate_ids_inside_the_document`, `test_new_landing_clashing_with_an_existing_node_is_an_error`, `test_segment_endpoints_must_exist_and_differ`, `test_a_segment_may_reference_an_existing_node_that_is_not_listed`, `test_a_cable_with_no_segments_is_an_error`, `test_the_segments_must_form_one_connected_chain`, `test_quarter_rules_are_reported_as_issues`, `test_cable_type_and_default_ownership_must_agree`, `test_numbers_that_the_models_would_reject_are_errors`, `test_an_nda_cable_needs_infradev_nda`
- Warnings: `test_estimated_lengths_warn`, `test_missing_design_capacity_and_fibre_pairs_warn`, `test_a_landing_that_is_not_ours_on_a_contracted_cable_warns`, `test_an_nda_cable_with_a_visible_landing_warns`, `test_no_landing_in_a_country_we_have_nothing_in_warns`, `test_a_new_landing_that_looks_like_an_existing_one_warns`
- Build / commit: `test_build_resolves_ownership_and_marks_verification`, `test_commit_restores_the_snapshot_when_a_later_write_fails`
- API and drafts: `test_check_endpoint_never_writes_and_returns_the_issue_shape`, `test_draft_crud`, `test_the_draft_title_falls_back_to_code_name_then_id`, `test_drafts_are_not_in_the_network`, `test_an_nda_draft_is_invisible_to_everyone_without_infradev_nda`
- Publish: `test_publish_a_new_public_cable_end_to_end`, `test_publish_with_errors_is_a_422_and_writes_nothing`, `test_publish_with_verify_marks_everything_verified`, `test_a_failed_write_during_publish_leaves_the_network_as_it_was`, `test_an_nda_cable_publishes_only_with_infradev_nda_and_stays_hidden`
- Review: `test_from_system_builds_a_review_document`, `test_from_system_is_a_404_for_a_confidential_cable_the_viewer_may_not_see`, `test_review_round_trip_updates_the_live_cable`, `test_review_without_verify_leaves_verification_alone`, `test_review_warns_about_unverified_records_and_missing_rights`, `test_review_of_a_cable_that_is_not_there_is_an_error`, `test_a_review_segment_may_not_steal_another_cables_segment_id`
- Guards and models: `test_wizard_writes_are_behind_the_admin_guard_and_reads_are_open`, `test_models_still_agree_with_the_wizard_defaults`

`backend/tests/test_nda_write_guards.py` (`test_the_cable_wizard_blocks_an_nda_segment_that_is_not_target`): an NDA cable whose segments inherit `target` has no errors; a segment with `owned` is one blocking error on `ownership` naming the segment, the value and `target`; the same through `POST /check`; publish of such a draft is a 422 and writes nothing.

Browser logic, `frontend/scripts/test-cable-wizard.mjs` (`npm run test:wizard`, bundles `utils/cableWizard.ts` with esbuild): estimate factors; default ownership follows the cable type; the chain of ids `<SYSTEM>-<A>-<B>`; reorder and remove keep the chain joined; numbers (editing confirms, re-shaping re-estimates); cable changes carry through (type, NDA, id rename, lifecycle); node-id suggestion; `precheck` blocking rules; disconnected chain and clashing ids; search and duplicates; coordinates and waypoints; partial drafts open with every field present. No automated test covers the React components.

## 14. Limitations

Gaps found while building and re-verified against the code for this document.

1. **Anchor-click export in admin-key mode.** Reference Data → Bulk **download** is a synthetic anchor click (`BulkImportPanel.tsx` `handleDownload`), which cannot send `X-Admin-Token`; in admin-key mode it therefore always exports the **non-NDA** view even for the key holder. (An NDA cable you just built will be missing from the CSV.)
2. **NDA checks on the capacity writes and on `DELETE` of systems and nodes (closed 2026-12-05).** `POST /capacity`, `PUT` / `DELETE /capacity/{segment_id}`, `DELETE /api/systems/{id}` and `DELETE /api/nodes/{id}` now answer **404** (the answer for an unknown id) for a hidden cable's segment, system or landing when the caller lacks InfraDev NDA ([`security-and-nda.md`](security-and-nda.md#hardening-done)). Still open: `POST /capacity` accepts an unknown `segment_id` with 201, so a hidden segment and an unknown one answer differently (G9). The wizard itself was never affected.
3. **A hidden confidential landing on a public cable reads as an unknown end.** For a viewer without InfraDev NDA, `Reference.node()` returns nothing for a confidential landing, so in a **review** of a public cable that has one the landing is missing from the landing list and its segments show "unknown start / end landing" errors. Such a viewer cannot fix it, and cannot publish that review.
4. **Seed segment ids are mixed-case** (11 of 322, e.g. `TERRESTRIAL_PH02a`, all in system `TERRESTRIAL`). The wizard upper-cases ids before every lookup, so a stored mixed-case id is never found: a new segment whose upper-cased id equals one is **not** detected as a clash, and a **review** of a cable that owns one would **create an upper-cased duplicate** instead of updating it (verified by running `from_system('TERRESTRIAL')` then `build`: 11 new segments `TERRESTRIAL_PH02A`…, 175 updated). Reviewing `TERRESTRIAL` is in practice blocked first by the connectivity error (a 20-piece "cable"), but any other cable given a mixed-case segment id would hit the duplicate.
5. **The draft list is shared**, not per author (summaries show the author). Anyone who can see a draft can edit, publish or delete it; the only author check is none.
6. **Publish is atomic only as far as the storage allows.** In PostgreSQL the three table replaces are separate transactions; the snapshot restore is best effort and a failed restore is only logged. The lock is per process.
7. **Whole-collection writes.** `commit` replaces all nodes, systems and segments, so a concurrent single-record edit made after the snapshot is lost (last writer wins).
8. **Server validators vs UI defaults.** The UI defaults a new contracted cable to IRU and a blank cable to Prospective / planned; the server does not default the contracted right.
9. Review never deletes, and there is no "unpublish": removing a cable is done in Reference Data (and does not cascade).
10. The `GET` endpoints are open; they leak nothing but NDA-visible drafts, but the wizard's `POST /check` and `/estimate` need the admin gate, so a Sales user in SSO mode cannot use the page (it is hidden from them in the forecaster).
11. **Making an existing cable confidential is not blocked while it has non-`target` segments** (G14, `PUT /api/systems` and the bulk systems import). The wizard check and a Cable Review then report a blocking `ownership` error on each such segment, which is how to find them; only InfraDev NDA can fix them.

## 15. Rebuild notes

- Keep the **document / check / build / commit** split: `check` and `build` are pure over a `Reference` snapshot and unit-testable without HTTP; the HTTP layer is thin.
- A rebuild **must** keep: checks run again inside publish; nothing written on any error; draft and publish visibility decided by one function (`is_nda_doc` + `sees_nda`); ids normalised before clash tests; a publish that refreshes whatever caches the forecaster uses.
- Prefer a **real transaction** across the three tables over snapshot-and-restore; if the enterprise store cannot, keep the snapshot.
- Decide whether drafts are per author (recommended: author-only plus Forecasting / InfraDev override) — the POC shares them.
- Make a hidden landing an explicit, named state in review ("a confidential landing you cannot see") rather than an unknown end.
- Fix the gaps in [14](#14-limitations) items 1 and 3 before go-live (item 2 is closed in the POC); they are security-relevant ([`security-and-nda.md`](security-and-nda.md#known-gaps)).
- The numbers in [6](#6-estimate-formulas) are product decisions (interview), not physics; keep them configurable if the enterprise network has a better source.
