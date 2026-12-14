# Demand views

How a deal becomes weighted demand on real cables, and how that one demand signal is cut, ranked, priced, compared with capacity, drilled into and exported. This is the engine behind the Dashboard, Analytics, Map and Master Export pages ([`ui-and-pages.md`](ui-and-pages.md)).

Status tags: **[Built]** (the POC does this; the code is the reference), **[Changed in build]**, **[Designed]**. Rules are cited by id; the catalogue is [`business-rules.md`](business-rules.md). Algorithms ALG-01 to ALG-12 are in [`algorithms.md`](algorithms.md); this document explains them *as built* and is the place for the per-view detail. Where the old spec and the code differ, the code is described and the difference is flagged **Spec drift**.

Related: [`data-model.md`](data-model.md) (opportunity, solution, circuit option, end point, target site, linked group), [`deals-ingest-and-scale.md`](deals-ingest-and-scale.md) (what counts, enrichment levels, filters), [`cables-and-nda.md`](cables-and-nda.md) (cable types, locked vs fungible, NDA), [`api.md`](api.md) (every endpoint).

---

## One language at every level of detail and every horizon (the big idea)

Every demand line says the same five things — **from, to, how much, when, how likely** — and may be as fuzzy as "Japan ↔ the US, 2 T, 2029, 20%" or as exact as the segments and backhauls of a verified deal on our own network this quarter. The same weighting (BR-04, ALG-01) and the same totals apply to both, so:

| Level of detail | Typical source | Horizon | Counted as |
|---|---|---|---|
| Region ↔ region *(planned — no region level yet)* | a market view or rumour | 3–5 years | RouteWise only |
| Country pair | a hand-entered signal or intel | 2–4 years | RouteWise only (unrouted) |
| City pair | a CRM deal with no route yet (a solution with no options counts at the pair between its ends — BR-16 as built) | 1–2 years | RouteWise only (unrouted) |
| Cable system · PoP | a circuit option picked, not yet verified to the segment | next year | RouteWise + SegmentWise |
| Segments and backhauls | a verified deal on our own network | this quarter | RouteWise + SegmentWise per segment |

- **Detail rolls up.** A verified circuit over five segments is also the same RouteWise on its city pair and its country pair (and, when regions exist, its region pair): aggregating detail lands it in the language the fuzzy forecasts are already written in, so the two add in one macro view without translation.
- **Fuzzy comes in.** A line known only at city or country level still counts: it carries RouteWise straight away; SegmentWise (what we would build) appears only as it gains a route (`test_unrouted_demand_has_routewise_but_no_segmentwise`). Detail grows out of the fuzzy as deals firm up, and nothing is double-counted while it does.
- **Drill the other way.** Every macro number opens back to the deals, circuits and segments behind it (the drill-down).

The in-app guide shows this as a pyramid at the top of "How demand works" (`frontend/src/components/DemandLogicGuide.tsx`, `ScaleDiagram`).

## 1. Purpose

The business had a pipeline-shaped view of demand (opportunities, probabilities, free-text paths) that could not be summed by segment, cable system, site, city pair or country pair, and demand it could not serve was not captured at all. RouteForecaster turns every counted solution into **weighted bandwidth on real network paths** so one dataset answers both "where will demand exceed Free capacity, and when?" and "where do customers want what we cannot sell today, and why?".

### 1.1 One demand signal, four questions (spec §34) **[Built]**

There is **one** consolidated set of demand signals: every counted deal's weighted demand, with its probability, landed on real cables. It answers four questions. Questions 1–3 guide supply-side decisions.

| # | Question | Guides | Basis | Served today by |
|---|---|---|---|---|
| 1 | Where is our specific demand on our **current network**? | AOP (annual operating plan) investment in capacity we hold | SegmentWise | Analytics → Cable segment / Cable system; Unmet demand → Owned but full |
| 2 | Where do we have **pools of similar demand**? | The Offnet Supercell team taking down targeted bulk leases | RouteWise | Analytics → City pair / Country pair. **[Designed]** a dedicated pools view |
| 3 | Where is our **general route demand**? | New InfraDev cable acquisitions | RouteWise | Analytics → Cables (locked vs fungible, "disappears if this is not built"); Unmet demand → Prospective Cables wanted |
| 4 | What is the **shape and size of the demand trajectory**, and does it match industry aggregates? | A credibility check on the whole signal (not a supply decision) | Both | Dashboard; Analytics trend by confidence band. **[Designed]** comparison with external industry totals |

**The interlinking principle (normative, BR-71).** Decisions 1–3 are not mutually exclusive: buying a new cable (3) changes the demand that still needs our current assets (1); taking down a bulk lease (2) serves demand that could have been served by existing capacity (1) or a new cable (3); one deal can sit on an owned-but-full segment, in a lease pool and on a Prospective cable option at once. A rebuild **must** therefore keep one consolidated view of demand and its probability. Every view, slice and export **must** read the same demand lines; a new question is a new cut of that signal, never a new forecast, otherwise the same demand is counted, and invested against, more than once.

The in-app diagram of this is `frontend/src/components/DemandLogicGuide.tsx`, section 2 (flow of the four questions and a Venn diagram of the three overlapping supply decisions).

---

## 2. Rules

| Id | Rule (normative) | Where it bites |
|---|---|---|
| BR-07 | A protected solution's circuit option has two paths; **both** carry the option's full weighted demand on their own segments. | SegmentWise, segment/system groupings |
| BR-08, ALG-04 | Channel shares of solutions that represent the same need must total at most 100%. | §4.11 |
| BR-09 | Totals include NDA deals' quantities for every viewer; anything naming an NDA deal is removed by the server. | every view; [`platform/security-and-nda.md`](../platform/security-and-nda.md) |
| BR-12, BR-24 | Promoting a Target Site to a PoP, or a Prospective Cable to a commercial tier, keeps all demand history: demand at the site resolves to the PoP, saved paths keep their segment ids. | §4.8 |
| BR-14 | Won deals are reported as won (band `won`, only when asked for). They do not change capacity, Reserved or Used. | §4.1 |
| BR-16 (superseded by BR-18) | An *unenriched* or low-confidence deal does not count. A **counted** solution that has no circuit option yet still counts, as one **unrouted** service at city-pair level (RouteWise, no SegmentWise). | §4.2 |
| BR-18 | Only `verified` and `auto_high` solutions contribute to any total, chart or ranking. Coverage (deals and demand per level, verified share) is returned with every demand view so the gap is always visible. | §4.1, §5 |
| BR-21 | Service types are `lit` (Gbps per circuit), `fibre` (one fibre pair per circuit) and `spectrum` (a fraction of a fibre pair per circuit). Demand is held in two units, lit Gbps and fibre pairs (FP); every view may show it separate, all as capacity, or all as fibre pairs, converted with design capacity per FP. | §4.4, §4.5 |
| BR-22 | Prices are per solution and per circuit: `target_price`, `win_price`, `price_basis` (monthly or one-off), in the settings currency. An NDA deal's prices are deal detail. Money is never summed into revenue: there is a price *curve*, not a forecast of revenue. | §4.7 |
| BR-36 | A watchlist signal (open pre-opportunity with `in_forecast = false`) is its own band, `watchlist`, excluded from the firm totals and from "full capacity" figures, shown only when asked. | §4.1, §4.8 |
| BR-44 | One **demand view** (unit, bands, from/to, service type, lease/IRU, deal slice, what-if) is shared by Dashboard, Analytics and Map; changing it in one changes the others. | §4.10 |
| BR-58 | The Master Export is built from the same engine as the screens: a tab's totals equal Analytics for the same settings. | §4.12 |
| BR-64 | Every solution carries a commercial construct, **Lease** (default, monthly) or **IRU** (up front, once); the price basis follows it. | §4.5, §4.7 |
| BR-65, ALG-12 (spec §30) | **RouteWise** and **SegmentWise** are always reported side by side and named; one is never quoted, summed or ranked as if it were the other. | §4.6, every view |
| BR-71 (spec §34) | One consolidated demand signal answers the four questions; a new question is a new cut of the same demand lines, never a second forecast. | §1.1 |
| BR-72 | Two PoP views: **Handoff Traffic** (`pop`, where circuits end — the customer demand signal) and **Transiting plus Handoff traffic** (`pop_route`, every PoP on the route, end or transit). Deals are sliceable by either; the filters and facets `pop` and `pop_route` are restricted dimensions. | §3.4, §4.3 |
| BR-70 | Locked vs fungible demand per cable, in both bases. | [`cables-and-nda.md`](cables-and-nda.md) §4.6 |

**Rule ids.** BR-01 … BR-63 are the archive spec's own; BR-64 … BR-78 were assigned in [`business-rules.md`](business-rules.md) to rules the spec stated without an id (its §29–§34 and addenda). BR-23 and BR-25 were never defined. Spec sections resolve through [`section-map.md`](section-map.md).

---

## 3. Data

### 3.1 The demand line (a "service") **[Built]**

A **service** is one circuit option of one counted solution, carrying its weighted demand. A solution with no options is one unrouted service. All reporting sums services. Code: `backend/app/forecast/demand.py` (`Service`, `services`).

| Field | Meaning |
|---|---|
| `opp`, `sol`, `solution_id`, `option_id` | The deal, the solution and the circuit option (`option_id` is null for an unrouted service) |
| `gbps`, `fp` | Weighted demand (ALG-01) in lit Gbps and fibre pairs; a solution has one of them, the other is 0 |
| `quarter` | The quarter it is needed (§4.1) |
| `band` | `firm`, `likely`, `speculative`, `won` or `watchlist` |
| `reason` | Serviceability: `serviceable`, `unrouted`, `no_presence`, `not_on_system` |
| `a`, `z` | Resolved end points (`End`: key, label, city, country, unpromoted Target Site id) |
| `paths` | `[(role, [(segment_id, system_id, ownership)])]`, role `primary` or `protect`. Ownership and system come from the live segment, falling back to the saved snapshot (so an assumed local loop, which is never stored, still resolves) |
| `design_t` | Lowest design capacity per FP (Tbps) among the primary path's segments that have one |
| `target_cables` | Segment ids on the paths whose ownership is `target`, unless assumed leased by a what-if |
| `loops` | Assumed local loop ids on its paths ([`cables-and-nda.md`](cables-and-nda.md) §3.4) |
| `commercial`, `price_basis` | `lease` / `iru`; `monthly` / `one_off` |
| `provisional` | The solution is `auto_high` (counted but not yet verified) |

`Record` is one service's contribution to one group: a `key`, a `label`, the service, the `design_t` used for RouteWise conversion, and the `segs` (segment ids with repeats) that count towards the group's SegmentWise. `values()` returns every metric below.

### 3.2 Metrics **[Built]**

| Family | Metrics | Meaning |
|---|---|---|
| RouteWise | `gbps`, `fp` | Weighted lit Gbps; weighted fibre pairs |
| | `eq_gbps`, `eq_fp` | Everything as capacity; everything as fibre pairs (design capacity of the record) |
| | `unconv_gbps`, `unconv_fp` | Demand that cannot convert because no design capacity is known (shown with `*`): `unconv_gbps = gbps` and `unconv_fp = fp` when there is no design capacity, else 0 |
| SegmentWise | `sw_gbps`, `sw_fp` | Σ over every segment used of the weighted demand |
| | `sw_eq_gbps`, `sw_eq_fp` | The same converted **segment by segment** with each segment's own design capacity |

There is no `unconv_*` for SegmentWise: a segment with no design capacity simply contributes its own kind of demand unconverted (lit Gbps to `sw_eq_gbps`, fibre pairs to `sw_eq_fp`, nothing in the other).

Wet / terrestrial split: every SegmentWise metric is also kept per medium, `segment_split = {wet: {sw_*}, terrestrial: {sw_*}}`. An assumed local loop (id `LOOP:`) counts as **terrestrial**; any segment not typed `terrestrial` counts as wet.

### 3.3 Bands **[Built]**

`band_of(p)` with `p = P(opportunity) × P(solution)` (settings `band_firm` default 0.75, `band_likely` default 0.40; `likely` must be below `firm`):

| Band | Condition |
|---|---|
| `firm` | p ≥ band_firm |
| `likely` | band_likely ≤ p < band_firm |
| `speculative` | p < band_likely |
| `won` | the deal's status is `won` (only present when `include_won`) |
| `watchlist` | an open pre-opportunity with `in_forecast = false` (only present when `include_watchlist`) |

### 3.4 Groupings **[Built]**

`group_by` takes one of the following. "Once per …" says how many times one service is counted inside a group. Code: `demand.py` (`records`, `GROUPINGS`).

| `group_by` | Key / label | One service contributes | SegmentWise of the group |
|---|---|---|---|
| `segment` | segment id / segment name (an assumed loop is labelled "Assumed local loop A → B") | its **full** demand on **every** segment of every path (a segment on both primary and protect paths is two records) | that segment alone: RouteWise and SegmentWise are the same figure, so a segment list adds up to SegmentWise, never to RouteWise |
| `system` | system id / system name (`LOCAL_LOOP` is "Assumed local loops") | once **per path** per system it crosses (three segments of one cable are one use of that cable) | that system's segments on the paths |
| `city_pair` | `a\|b` sorted city names / "A ↔ B" | once per service | the service's whole footprint |
| `country_pair` | `a\|b` sorted ISO codes / "A ↔ B" | once per service | whole footprint |
| `site` | `pop:<node>`, `site:<target site>` or `city:<City>\|<CC>` / label | once **per end** (a service whose two ends resolve to the same key is counted once). A promoted Target Site resolves to its PoP key | whole footprint |
| `pop` — **Handoff Traffic** | `pop:<node>` / the node's name | once **at each node it terminates at**: the first and last node of its primary route (a service counts once at each of its two ends, never at a middle node); an unrouted service has only its PoP end points | whole footprint |
| `pop_route` — **Transiting plus Handoff traffic** | `pop:<node>` / the node's name | once **at every node on its route**, primary and protect (a protect path consumes PoP capacity too), end or transit, de-duplicated so a node on both paths counts once; branching units (a passive undersea junction) are left out, landing stations and every PoP type count; an unrouted service has only its PoP end points | whole footprint |
| `reason` | the serviceability reason | once per service | whole footprint |
| `customer`, `customer_segment`, `vertical`, `owner`, `architect` | lower-cased attribute / display name; blank → "Customer not set" etc.; an NDA deal the viewer may not see → key `nda` "NDA deals" | once per service | whole footprint |

`segment` here means a **cable** segment; the CRM's market segment is `customer_segment`. The UI labels them "Cable segment" and "Customer segment (CRM)". Groupings that name people or accounts (`customer`, `owner`, `architect`) are for Forecasting Management and InfraDev NDA only (HTTP 403 for sellers).

**Two PoP views (BR-72).** They answer different questions and the Dashboard shows them side by side.

* **Handoff Traffic — `group_by=pop`** is single-ended and answers *where do customers want to be delivered?*, the customer demand signal (most important). One row per node a service terminates at — the first and last node of its primary route (a circuit counts once at each of its two ends, never at a middle node); an unrouted service has only its PoP end points. Dashboard panel *Handoff Traffic* (hint: the PoP where the circuit is handed off to the customer — the customer demand signal; click to slice, which adds a *Handoff PoP* chip). Analytics group-by label *Handoff Traffic*.
* **Transiting plus Handoff traffic — `group_by=pop_route`** answers *how busy is this building?* — floor space, total traffic, capacity and operations. One row per node on the service's primary **and** protect route, end or transit, each service counted **once per node** however many of its paths touch it (RouteWise once; SegmentWise as every group computes it, the service's whole footprint). Branching units are excluded (looked up in the network's nodes); landing stations and all PoP types count; an unrouted service has only its PoP end points. Every `pop` row is also a `pop_route` row with the same RouteWise demand; `pop_route` adds the transit nodes. Dashboard panel *Transiting plus Handoff traffic* (hint: every PoP circuits end at or pass through — floor space, total traffic, capacity and operations; click to slice, which adds a *Handoff or transit PoP* chip). Analytics group-by label *Transiting plus Handoff traffic*.

Both use key `pop:<node id>`, label the node's name, and `lat`/`lng` for the map. (`site` still counts each end of a service, including Target Sites and city ends; it is not used for the PoP panels.) Code: `demand._terminating_nodes`, `demand._route_nodes`, `Service.ends`, `Service.route_nodes`, `records`; tests `test_pop_grouping_counts_each_service_once_at_each_node_it_terminates_at`, `test_pop_route_grouping_covers_every_node_on_the_route_but_no_branching_unit`, `test_pop_route_rows_are_a_superset_of_the_terminating_view`.

---

## 4. Behaviour

### 4.1 Weighted demand (ALG-01 as built) **[Built]**

```
unit_gbps, unit_fp = solution.unit_demand()
  lit      → (bandwidth_gbps, 0)
  fibre    → (0, 1)
  spectrum → (0, spectrum_fraction)             # spectrum without a fraction is rejected

P_opp    = probability_override ?? crm_probability ?? 1.0         (BR-04)
factor   = quantity × P_opp × solution.probability × solution.channel_share
option   = unit × factor × option_share           # per circuit option
solution without options: unit × factor           # one unrouted service
```

Option shares are even unless overridden (ALG-03): shares set by hand are kept, the remainder `1 − Σ overridden` is split evenly among the rest; a save whose overridden shares total more than `1 + 1e-9` is rejected (422).

**Which services exist (counted demand only).** A deal contributes only if `in_forecast` is true (or it is a watchlist signal and the watchlist was asked for), and its status is `open` (or `won` when `include_won`). Only solutions at enrichment level `verified` or `auto_high` count (BR-18); `auto_high` services are flagged `provisional`. Everything else is reported by `coverage()` (deals and demand per level, demand left out) but never summed.

**Quarter.** `rfs_quarter`, else the quarter of `need_by_date`, else `close_quarter`, else the current quarter. **Spec drift:** spec §19.1 omits the need-by date step (it is BR-37, §27.5).

**Time series.** A service is cumulative from its quarter onward and "new" only in its quarter. `window(from, to, horizon)` gives the quarters (default current quarter for `horizon_quarters` = 8 quarters, at most 60; `from`/`to` swapped if reversed). Demand that started before the window is **carried in**: cumulative = carried-in + running sum of new, so cumulative equals the running sum of new (T3.2). A service whose quarter is after the window is dropped. A group's `total` is its cumulative value at the last quarter, summed over every band present.

### 4.2 Demand lines (ALG-02 as built) — worked example **[Built]**

A pre-opportunity at 70% (no override), one solution Singapore–Tokyo, 2 × 100G, protected, probability 1, channel share 1, two circuit options with even shares (0.5 each):

```
factor           = 2 × 0.70 × 1 × 1                 = 1.4
per option       = 100 × 1.4 × 0.5                  = 70 G weighted
option A primary = 2 terrestrial + 2 wet segments;  option A protect = 1 terrestrial + 2 wet
```

| Measure for option A | Value |
|---|---|
| RouteWise | 70 G |
| SegmentWise (primary 4 + protect 3 segments) | 70 × 7 = 490 G: wet 280 G, terrestrial 210 G |
| Option B (a different wet core) | adds another 70 G RouteWise and its own segments |
| The solution, RouteWise | 140 G = 2 × 100G × 0.7, split between the two options by their shares (70 + 70) |

The band is `likely` (0.7 ≥ 0.40, < 0.75). A solution with no option yet is one service of 140 G with `reason = unrouted`: it counts at the city pair "Singapore ↔ Tokyo" and moves onto segments as soon as an option is added.

### 4.3 Slicing and groupings **[Built]**

Every analytics endpoint takes the **same deal filters** as `GET /forecast/deals` (BR-29), so a slice in Analytics is exactly a list of deals you can open ("Show these deals"). The filter keys include search text, seller, architect, stage, commit, status, level, source, segment, vertical, close quarter, service, probability range, NDA, linked, in-forecast, protected, lead family/type, evidence, watchlist, stale, `on_segment`, `on_system`, `customer`, `place`, `city_pair`, `country_pair`, `pop` and `pop_route`. The slice keeps the matching deal ids and the services are filtered to them; visibility is **not** applied (aggregate charts cover every deal), but an NDA deal the viewer may not see in full never matches a restricted filter.

| Slice dimension | Meaning |
|---|---|
| `city_pair`, `country_pair` | a solution of the deal runs between the pair, either way round ("Perth ↔ Singapore", "Australia ↔ Singapore"). A pair names no person, so sellers may slice by it |
| `pop` (*Handoff PoP*) | the PoP (any network node) at which the deal's circuits **terminate**, single-ended: the first and last node of each option's primary route, plus any solution end that is a PoP (or a Target Site already promoted to one). A city-level end resolves to nothing; a node a route merely passes through does not count. `pop` is a list of node ids, any-of. It is restricted: an NDA deal the viewer may not see never matches it. The facet value is `{value: node id, label: "ID · name", count}` |
| `pop_route` (*Handoff or transit PoP*) | the PoP (any network node except a branching unit) a deal's circuits **use**, end or transit: every node of each option's primary **and** protect route, plus the end points `pop` covers. A list of node ids, any-of, case-insensitive; `pop` semantics are unchanged. Restricted exactly like `pop`: an NDA deal the viewer may not see in full never matches it and is not counted in the picker. The facet value is `{value: node id, label: "ID · name", count}` |
| `on_segment`, `on_system` | deals with a circuit option (primary or protect) over any of these segments / systems; used to carry a map selection across |
| `customer`, `place` | real filters; `place` matches a city or country by name |

The groupings `customer`, `owner` and `architect` are for Forecasting Management and InfraDev NDA (403 otherwise), because their labels are other people's names. Slicing by seller, architect, stage, commit status or search text is open to everyone, but for a seller the slice counts only THEIR OWN deals (`Filters.allowed_ids` in `backend/app/api/forecast_analytics.py`), so it cannot be used to read other people's pipeline out of the totals. It used to answer 403, which showed as an error banner on every page whenever a seller typed in the search box.

### 4.4 Design capacity and units (spec §21.1–21.2) **[Built]**

`CableSystem.design_capacity_per_fp_t` is the Tbps one fibre pair is designed to carry; `CableSegment.design_capacity_per_fp_t` overrides it per segment (`Network.design_t`: segment, else its system, else none). With design capacity `d` (Tbps):

```
eq_gbps = gbps + fp  × d × 1000            # all as capacity
eq_fp   = fp   + gbps / (d × 1000)         # all as fibre pairs
```

Worked example, `d = 20`: 1 FP = 20,000 G; 400 G lit = 0.02 FP; "1.5 FP + 2 T lit" separate = 32,000 G capacity = 1.6 FP.

Which `d` is used:

| Record | `d` |
|---|---|
| `segment` group | that segment's |
| `system` group | the system's own; **Spec drift:** if the system has none the POC falls back to the design capacity of the *last segment seen on the path* (a leaked loop variable in `records`), which can belong to another system. A rebuild **must** use the lowest design capacity among that system's segments on the path |
| `city_pair`, `country_pair`, `site`, `reason`, attribute groupings | the service's `design_t`: lowest design capacity along the **primary** path's segments that have one |
| SegmentWise | each segment converts with its own |

The user's unit choice is one of three (`UnitMode`): **separate** ("1.5 FP + 2 T lit"), **all as capacity** (`eq_gbps`, fibre-pair demand converted, remainder shown `+ n FP*`) and **all as fibre pairs** (`eq_fp`, remainder `+ n G*`). Demand with no design capacity is shown with a trailing `*` and never silently dropped.

### 4.5 Service types: Dark, Spectrum, Lit (spec §21.1, §31) **[Built]**

| Service type (stored) | Shown as | Size | Unit demand per circuit |
|---|---|---|---|
| `fibre` | **Dark** | one fibre pair | 1 FP |
| `spectrum` | **Spectrum** | `spectrum_fraction` of a pair: ⅛, ¼, ⅓, ½, ¾, 1 | the fraction (a spectrum with no fraction is rejected) |
| `lit` | **Lit** | `bandwidth_gbps` | that many Gbps |

`quantity` multiplies each. Stored values are unchanged (`fibre`, `spectrum`, `lit`); only the on-screen names are Dark / Spectrum / Lit, in the filter, lists, exports and search. Reading rules for typed text (e.g. "N GHz" as a share of 4,800 GHz C-band) are in [`option-finder-and-parsers.md`](option-finder-and-parsers.md) §4.9.

**Lease or IRU on every solution (spec §31).** Every solution carries `commercial`, one of two values: **Lease** (the default, paid monthly) or **IRU** (indefeasible right of use, paid up front once). It belongs to the solution, not the deal: a deal can hold both, though most hold one (the deal list marks a deal that holds an IRU, or both).

| Rule | Detail |
|---|---|
| Two values only | There is no "not known" in storage. A solution read or saved with no word on it is a lease; an older solution that was priced one-off is an IRU (`ForecastSolution._commercial_and_price_basis`). The CRM and typed-text readers still recognise "IRU" and "lease". **Spec drift:** both readers (`wizard.py`, `solutionText.ts`) still emit `commercial: "unknown"` for "not stated" so the screen can say "Lease (the default — not stated)"; it is mapped to `lease` when the solution is created |
| Price basis follows it | An IRU's prices are one-off; a lease's are monthly per circuit. The solution form shows the basis rather than asking; the price curve keeps the two apart |
| Reporting | The Analytics and Dashboard "IRU / Lease" filter, the demand lines (`commercial`), the Solutions and Demand Lines export columns, the Deals tab's Commercial column and the deal search (words: iru, indefeasible, lease, monthly) all use the solution's construct |

### 4.6 RouteWise and SegmentWise (spec §30, ALG-12) **[Built]**

You **sell RouteWise** and you **build and plan SegmentWise**. They are two different, equally valid numbers for the same demand.

| | RouteWise | SegmentWise |
|---|---|---|
| Meaning | the capacity of the end-to-end circuit, counted once | the capacity of every segment the circuit uses, summed |
| A 100G circuit over 2 terrestrial + 2 wet hops | **100G** | **400G** = 200G wet + 200G terrestrial |
| Answers | what are we selling, to whom, between where, at what price | how loaded is each segment and system, what must we build, lease or augment |
| Metrics | `gbps`, `fp`, `eq_gbps`, `eq_fp` (`unconv_*`) | `sw_gbps`, `sw_fp`, `sw_eq_gbps`, `sw_eq_fp` |

Rules (ALG-12, normative):

1. SegmentWise of a service = Σ over every segment on its paths of the service's weighted demand, each **converted with that segment's own design capacity** and split by the segment's medium (wet / terrestrial).
2. A **protect path adds its own segments** to SegmentWise (it consumes capacity there, BR-07) but never changes RouteWise. A segment used by both paths counts twice.
3. A service with **no route yet** has RouteWise but **no SegmentWise** until it is routed. Totals report that demand as `unrouted` so the gap is visible.
4. SegmentWise ≥ RouteWise for any routed demand (RouteWise × number of segments, converted).
5. Scope of a group's SegmentWise follows §3.4: a segment row is that segment alone; a system row is that system's segments on the paths (its RouteWise is the circuits that use it, once each); pair, country, site, customer, segment-of-customer, vertical, seller, architect and reason rows use the whole footprint; a **Prospective Cable** shows what is needed *on that cable*. The PoP summary in the export is RouteWise only (a PoP has no segments of its own).

**Which views report both.** `GET /forecast/demand` returns every metric in both bases per group, `segment_split` per group, and for the whole forecast `overall`, `overall_split` and `unrouted`. The drill-down, the unmet view (and its Target Site and Prospective Cable rankings), cable exposure (locked/fungible) and the export carry both. Screens: Dashboard (separate RouteWise and SegmentWise tiles with the wet/terrestrial split, band tiles showing both, one chart per basis); Analytics (headline pair, **Rank by RouteWise / SegmentWise** switch, both numbers on every row and in the drill-down, a chart per basis — a single chart for a segment, where they coincide); the Map's line thickness is labelled SegmentWise; deal and solution figures are labelled RouteWise.

**How to rank.** `basis=route` (default) ranks groups by `(eq_gbps, fp)`; `basis=segment` by `(sw_eq_gbps, sw_fp)`. Rank by the basis that matches the question: load, augmentation and "owned but full" read **SegmentWise**; pools, pairs, customers and cable acquisition read **RouteWise** (§1.1). A segment list may be ranked by either; its rows add up to SegmentWise only.

**Worked example.** One 100G solution at probability 1, one option, no protection, over two wet segments of cable system W and two terrestrial segments of system T: the city_pair row is RouteWise 100G and SegmentWise 400G (200 wet + 200 terrestrial); the four segment rows are 100G each (and add up to 400G, the SegmentWise figure); system W shows RouteWise 100G (the circuit, once) and SegmentWise 200G; system T the same. Test: `test_a_100g_circuit_over_2_wet_and_2_terrestrial_hops_is_100g_routewise_and_400g_segmentwise`.

### 4.7 Prices and the price curve (spec §21.3, BR-22) **[Built]**

Per solution: `target_price` (what the customer wants to pay), `win_price` (agreed once won), `price_basis`, per circuit, in `ForecastSettings.currency` (3 letters, default USD). No currency conversion, discounting or term normalisation beyond monthly vs one-off.

`GET /forecast/price-curve?group_by&key&unit&basis&quarter&won`:

* Takes the services on one route (a group key), optionally up to a quarter.
* **One point per solution**: a solution's options are alternatives, so their weighted quantities add up. Price is `win_price` for a won deal that has one, else `target_price`; only solutions whose `price_basis` equals `basis` (`monthly` | `one_off`) are used. A solution with no price is counted in `unpriced` (count and `eq_gbps`), not plotted. An NDA deal's price is deal detail: its points are dropped for a viewer without InfraDev NDA and counted in `nda_hidden`.
* **Unit price** per Gbps for lit (`price ÷ bandwidth`) or per FP for dark/spectrum (`price ÷ 1` or `price ÷ fraction`). `unit=gbps` converts a fibre price to per-Gbps and `unit=fp` converts a lit price to per-FP with design capacity; `lit` and `fibre` keep one kind.
* Points are sorted by price, highest first, with a running `cumulative` quantity: the demand curve (how much demand will pay at least this price).
* `supply` is **Free** capacity in the same unit: a segment's own; a system's tightest segment; for pairs the best routed option's bottleneck (the minimum Free along its primary path, best option wins). `null` when unknown.
* The UI draws a staircase against a dashed Free line, names the first point whose cumulative reaches Free as the clearing price ("Our Free capacity is used up by demand paying X or more — below that price, demand is unserved"), and cuts the axis at 4 × Free when one deal dwarfs the rest.

Worked example: Free = 250 G; points (per Gbps) 120 × 100 G, 100 × 200 G, 80 × 300 G → cumulative 100, 300, 600; the clearing price is 100 (cumulative 300 ≥ 250).

### 4.8 Serviceability and unmet demand (ALG-05 as built) **[Built]**

Every service has one `reason`, first match wins:

| Order | Reason | Condition |
|---|---|---|
| 1 | `no_presence` | an end is an **unpromoted Target Site** (not assumed present by the what-if) |
| 2 | `not_on_system` | a path has a segment whose ownership is `target` (a Prospective Cable) and neither the segment nor its system is assumed leased |
| 3 | `unrouted` | no circuit option yet |
| 4 | `serviceable` | otherwise |

**Owned but full** is separate and per segment and quarter: the cumulative demand of the segment (as capacity, `eq_gbps`, all bands **except `won` and `watchlist`**) above the segment's **Free** capacity (`SegmentCapacity.available_capacity_t × 1000`) is the `excess_gbps` for that quarter and `first_full` is the first quarter with excess. A segment with no capacity record, or a Prospective segment, has no excess. **Spec drift:** spec §19.1 says "excluding won"; the code also excludes watchlist.

*Unmet demand* is everything not `serviceable`: `by_reason` series, `target_sites` (ranked: deals, values, lat/lng, city, country and the **nearest on-net PoP** — any node not off-net — with distance), `target_cables` (Prospective systems wanted, with the segments, deals and, for RouteWise, the circuits that want the cable; for SegmentWise, what they need *on* that cable), and `full_segments` (owned but full, worst first). Both rankings are by `(eq_gbps, fp)` and ignore `won` services.

**What-if.** `assume_sites=<target site ids>` treats those Target Sites as popped out (no `no_presence`); `assume_cables=<system or segment ids>` treats those Prospective Cables as leased (no `not_on_system`). The response carries `baseline_by_reason` totals for comparison. The what-if only affects the `reason` classification; demand totals do not change.

**Promotion.** `POST /forecast/target-sites/{id}/promote {node_id}` sets `promoted_to_node_id`; demand at the site resolves to that PoP from then on (BR-12). `POST /forecast/target-cables/promote {system_id | segment_ids, ownership}` moves Prospective segments (`target`) to `offnet_resell` (default), `integrated_lit_lease`, `iru`, `consortium` or `owned`; saved options keep their segment ids so history follows. Both audited (BR-15); Target Site promotion needs Forecasting or InfraDev NDA, cable promotion Forecasting.

### 4.9 Aggregation and disaggregation **[Built]**

*Aggregation:* one service is counted differently at each level. Segment, cable-system and PoP levels measure **load** (the service uses all of them); pair, country and reason levels measure **volume** (it counts once). Time aggregates by the quarter each solution is needed (§4.1).

*Disaggregation:* nothing is a dead end. `GET /forecast/demand/drilldown?group_by&key&quarter&mode&metric&limit` returns the top contributing opportunities for one group at one quarter, sorted by the chosen metric (default `eq_gbps`), `limit` 1–100 (default 10), plus `others` (count and values) and `total`. A deal the viewer may not see rolls into `others` (`hidden`); an NDA deal the viewer may not see in full appears as "NDA deal · <quantities>" with an opaque id; the totals equal the clicked element's value (T3.3). The same slice applies on every page, and the Deals list's "Show these deals" opens exactly the deals behind a figure.

### 4.10 The demand view is shared (BR-44) **[Built]**

The shell holds one `DemandViewFilters` (`frontend/src/components/forecast/demandView.ts`): `unit`, `mode` (cumulative / new), `from`, `to`, `bands` (firm, likely, speculative), `includeWon`, `includeWatchlist`, `serviceType`, `commercial`, `assumeSites`, `assumeCables`, and the deal `slice` (the same filters as the Deals list). The Dashboard, Analytics and Map read it, so the figures always agree. `demandQuery` turns it into query parameters: bands are sent as one list that adds `won` and `watchlist` when ticked; the what-if parameters go only to the unmet view.

### 4.11 Linked groups and channel shares (spec §20) **[Built]**

A global RFP is often bid directly and through partners: several deals, one need. A **Linked Group** has exactly one **direct** deal and any number of **indirect** deals (with a partner name); a deal is in at most one group (`Project.linked_group_id`). Forecasting Management and InfraDev NDA only; a group with an NDA member needs InfraDev NDA.

* Linking sets each indirect solution to `channel = indirect`, `channel_share = 0` and `duplicates_solution = "<deal id>/<solution id>"` of the direct solution it duplicates: the direct deal's solution with the same service type and the same city pair (either direction), else the direct deal's only solution (`logic.match_direct_solution`). The direct solution keeps `channel_share = 1`. The default is **100 / 0 / 0**, so the need counts once. New members get the defaults; existing members keep their shares.
* Shares can be moved (e.g. 60/40 when it is unclear which channel wins). ALG-04 / BR-08: for every need (the direct solution plus every solution whose `duplicates_solution` points at it) `Σ channel_share ≤ 1 + 1e-9`; a save that breaks it returns 422 with the offending need named. A solution cannot duplicate itself or a solution outside the group.
* ALG-01 multiplies `channel_share`, so a linked RFP bid four ways counts once (T4.2). Dissolving a group resets every member to standalone (`direct`, share 1, no `duplicates_solution`).

### 4.12 The Master Export (spec §28.19, BR-58) **[Built]**

`GET /forecast/export/master?format=xlsx|csv` (and the standard deal filters, `from`/`to`, `include_won`, `include_watchlist`, `bands`). One download with everything the caller may see: an Excel workbook, or a zip with one CSV per tab. Built from the same `demand.services / records / aggregate` as the screens.

| Tab | Kind | One row per | Notes |
|---|---|---|---|
| Read me | guide | item | who exported, access level, window, bands, includes, filters, currency, definitions (RouteWise, SegmentWise, Weighted, Country, PoP, Counted demand) and a tab guide |
| Overview | summary | measure / quarter | headline by band (RouteWise and SegmentWise, each with wet/terrestrial), cumulative and new demand by quarter in both bases, "Can we serve it today?" (by reason), coverage by enrichment level |
| Country Demand | summary | country | a service counts once for the country of **each** end (twice if the ends differ) |
| Country Pair Demand | summary | pair | once per service |
| City Pair Demand | summary | pair | once per service |
| Cable System Demand | summary | system | once per path per system; with design capacity |
| Segment Demand | summary | segment | against Free capacity: Free (Gbps), demand as % of Free, "Over Free at end of window" |
| PoP Demand | summary | PoP | **RouteWise only**; every service counts once at each PoP its route touches; "Terminating" = primary route start/end, "Transited" = passes through; deals terminating. An unrouted service counts only at ends that are PoPs |
| Customer Demand | summary | customer | **Forecasting and InfraDev NDA only**; NDA deals appear as "NDA deals" unless InfraDev NDA |
| Deals | raw | deal | every status, counted or not; 40 columns incl. counted level, routing, commercial, lead classification |
| Solutions | raw | solution | including ones not yet counted, with "Why not counted"; routing constraints; prices; verification |
| Circuit Options | raw | circuit option | segments end to end separated by ` \| `, protect path, km, systems, PoPs, "Uses a Prospective Cable", serviceability |
| Demand Lines | raw | circuit option of each counted solution | the feed behind every summary: quarter, band, serviceability, ends, pairs, size, commercial, RouteWise and SegmentWise (wet / terrestrial), segments, route km, systems, **assumed local loops**, "Auto-enriched (unverified)". An unrouted solution is one row at city-pair level |
| Ref Segments, Ref PoPs | reference | segment / PoP | to join against |

Every summary tab carries band columns, RouteWise totals (as capacity, lit, fibre pairs, as fibre pairs), SegmentWise total / wet / terrestrial (+ FP), and cumulative-by-quarter columns for each basis. Summary tabs are blue, raw grey, reference light grey, guide green.

Access follows the app: summaries include every deal's quantities; raw tabs omit deals the viewer may not see (a seller sees their own deals); an NDA deal the viewer may not see in full is quantities only (no name, customer, end points, route or solution rows). Cells beginning `=`, `+`, `-` or `@` are written as text so CRM data cannot run as an Excel formula. Every export is written to the audit log ("export · master · format · tabs · rows · filters"). The file is named `RouteForecaster-Master-Export-<date>.xlsx|zip` and sent `Cache-Control: no-store`.

---

## 5. API

Prefix `/api/forecast`. All views take the deal filters of §4.3 plus the demand-line filters below; the full parameter list for every endpoint is in [`api.md`](api.md).

| Method | Path | Notes |
|---|---|---|
| GET | `/demand` | `group_by` (§3.4), `from`, `to` (quarters like `2027-Q3`; 422 otherwise), `limit` (1–2000, default 50), `basis=route\|segment` (ranking), `bands` (comma list), `include_won`, `include_watchlist`, `service_type` (`lit,fibre,spectrum`), `commercial` (`lease,iru`), `assume_sites`, `assume_cables`. Returns `{group_by, quarters, bands, currency, band_thresholds, groups[], group_count, overall, overall_split, unrouted, basis, deals, coverage}`. A group: `{key, label, series{new, cumulative}, carried_in, segment_split, deals, total}` where `series[mode][metric][band][i]`; segment groups add `ownership`, `system_id`, `design_t`, `free_gbps`, `reserved_gbps`, `total_gbps`, `excess_gbps[]`; system groups `design_t`; site groups `lat`, `lng`, `target_site` |
| GET | `/demand/drilldown` | §4.9 |
| GET | `/unmet` | `by_reason`, `target_sites`, `target_cables`, `full_segments`, `assumed`, `baseline_by_reason` (when what-if) |
| GET | `/cable-exposure` | [`cables-and-nda.md`](cables-and-nda.md) §4.6 |
| GET | `/price-curve` | `group_by`, `key` (required), `unit=gbps\|fp\|lit\|fibre`, `basis=monthly\|one_off`, `quarter`, `won` (default true) |
| POST | `/target-sites/{id}/promote`, `/target-cables/promote` | §4.8 |
| GET | `/export/master` | §4.12 |
| GET/POST/PUT/DELETE | `/linked-groups[/{gid}]`, PUT `/linked-groups/{gid}/shares` | §4.11 |
| GET | `/audit` | change history (BR-15); Forecasting / InfraDev NDA; NDA deals' events hidden without InfraDev NDA |

Authorisation: all views need a forecasting role (sales, forecasting or infradev_nda). Aggregate views cover every deal regardless of whose it is; slicing or grouping by people is Forecasting/InfraDev only (403). The services are computed once per (loaded data, settings, viewer's NDA visibility, won, watchlist, what-if) and cached (≤ 7 entries), so a slider drag or tab switch does not recompute them.

---

## 6. Code map

| Concern | Reference implementation |
|---|---|
| Weighted demand, shares, redaction | `backend/app/forecast/logic.py` (`summary`, `effective_shares`, `opportunity_probability`, `redact`, `channel_errors`, `match_direct_solution`) |
| Services, records, aggregation, coverage, locked/fungible | `backend/app/forecast/demand.py` (`services`, `records`, `aggregate`, `segment_extras`, `contributors`, `coverage`, `cable_exposure`) |
| Views API, filters, price curve, promotion, audit | `backend/app/api/forecast_analytics.py` (`demand_view`, `demand_drilldown`, `unmet_view`, `cable_exposure_view`, `price_curve`, `Filters`) |
| Solution fields, units | `backend/app/models.py` (`ForecastSolution`, `ForecastSettings`, `CableSystem`, `CableSegment`) |
| Linked groups | `backend/app/api/forecast_groups.py` |
| Master Export | `backend/app/forecast/export.py`, `backend/app/api/forecast_export.py` |
| Shared demand view and formatting | `frontend/src/components/forecast/demandView.ts`, `forecastUi.ts` (`fmtTotal`, `fmtSegTotal`, `UnitMode`, `swMetric`), `basis.tsx` |
| Pages | `DashboardTab.tsx`, `AnalyticsTab.tsx`, `MapPage.tsx` + `useDemandMapLayer.ts` + `DemandMapControls.tsx`, `CablesPanel.tsx`, `ExportTab.tsx`, `LinkedTab.tsx`, `charts.tsx` (`StackedBars`, `PriceStaircase`, `RankBar`) |
| In-app guide | `frontend/src/components/DemandLogicGuide.tsx` (sections 2, 5, 6, 7, 8, 9, 10) |

---

## 7. Tests

| Behaviour | Test |
|---|---|
| Reconciliation, cumulative = running sum of new, drill-down totals and NDA rows, unmet reasons and what-if, owned-but-full, Prospective and Target Site promotion | `backend/tests/test_forecast_phase2_4.py` (`test_t3_1_…`, `test_t3_2_…`, `test_t3_3_…`, `test_t3_4_…`, `test_owned_but_full_flags_excess_over_free`, `test_target_cable_demand_is_not_on_system`, `test_promoted_target_site_resolves_to_its_pop`) |
| Units, design capacity conversion, price curve | `test_fibre_and_spectrum_demand_weighs_in_fibre_pairs`, `test_design_capacity_converts_units_on_segments`, `test_price_curve_orders_demand_by_target_price` |
| Lease / IRU | `test_a_solution_is_a_lease_unless_toggled_to_an_iru_and_an_iru_is_paid_up_front`, `test_a_deal_can_hold_a_lease_and_an_iru_and_the_list_says_so`, `test_old_solutions_with_no_commercial_are_leases_and_one_off_priced_ones_are_irus`, `test_iru_and_lease_are_searchable_words` |
| Counting rule | `test_only_verified_and_high_confidence_demand_counts`, `test_unenriched_deals_do_not_count` |
| Linked deals | `test_t4_1_channel_shares_over_100_are_rejected`, `test_t4_2_linked_rfp_counts_once`, `test_linked_groups_need_forecasting` |
| RouteWise / SegmentWise | `backend/tests/test_forecast_routewise.py` (the 100G example, protect path, unrouted, segment rows add to SegmentWise, system rows, per-segment design capacity, both bases through the API, ranking by either basis, unmet view keeps both) |
| Master Export | `backend/tests/test_forecast_export.py` (tabs, summaries reconcile with the views, demand lines add up, country and PoP tabs, NDA and seller rules, formula-safe cells, CSV zip, filters and window, audit) |
| PoP / pair slices | `backend/tests/test_forecast_search.py` (`test_pop_filter_and_facet_cover_where_circuits_terminate`, `test_pop_route_filter_and_facet_cover_every_node_on_the_route`, `test_city_pair_and_country_pair_filters_and_facets`, `test_filter_to_deals_on_a_cable_segment_or_system`) |

---

## 8. Rebuild notes

* **Keep one engine.** Services → records → aggregate is pure (no I/O); every screen, drill-down, what-if and export must call it. Do not write a second aggregation for the export or for a dashboard.
* **Materialise.** The POC recomputes demand on every read (cached against the identity of the loaded data). That is fine for hundreds of deals and about 0.1–0.4 s warm / 1 s cold at 3,200 deals; for thousands, materialise demand lines in a table rebuilt on change (or a view), keyed by deal, solution, option, quarter and band.
* **Both bases from day one.** Compute SegmentWise per segment (it needs per-segment design capacity and medium); do not derive it from RouteWise × a hop count.
* **Quarter and band arithmetic** (`q_index`, `window`, `band_of`) are small and must match exactly: bands are `≥` firm and `≥` likely, quarters `YYYY-Qn`.
* **Fix the two quirks** in §4.4 (system design-capacity fallback) and §4.8 (owned-but-full excludes won and watchlist: state it as a rule).
* **Redaction is server-side.** `_network()` renames NDA cables, legs and landings for viewers without InfraDev NDA; the services cache is keyed on that visibility so names cannot leak between viewers. Group keys and `system_id` fields still carry real ids for NDA cables ([`cables-and-nda.md`](cables-and-nda.md) §8): give NDA cables non-revealing ids.
* **Money is not stored.** Keep a price curve, not revenue.
* **Rank cap.** `limit` ≤ 2000 on `/demand`; drill-down ≤ 100.

## 9. Limitations

* Planned, not built: a dedicated pools view (question 2) and comparison with external industry totals (question 4).
* Price curves use each deal's stated target price: no currency conversion, discounting or term normalisation beyond monthly vs one-off.
* The map draws segments straight or via ocean waypoints, not surveyed geometry.
* The demand views do not split Available cables into contracted and leasable (the cable-exposure view does, by type).
* `unconv_*` appears only for RouteWise; SegmentWise silently leaves a segment without design capacity unconverted.
* Facet and slice computation re-runs the deal search per request; fine at thousands of deals, index for tens of thousands.
