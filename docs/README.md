# RouteSuite documentation

RouteSuite began as **RouteBuilder** (find and design circuits over a modelled subsea and terrestrial network). It now holds three things that share one network model, one identity layer and one deployment:

| Product | What it is | Docs |
|---|---|---|
| **RouteBuilder** | Route finding, network exploration, the network model and its editors | [`../DEVELOPER_GUIDE.md`](../DEVELOPER_GUIDE.md), [`platform/`](platform/) |
| **RouteForecaster** | Demand forecasting on that network: deals, solutions, circuit options, demand views, cable types, NDA cables | [`routeforecaster/`](routeforecaster/) |
| **Platform** | What both stand on: architecture, reference data, the cable wizard, security and NDA, the changes the forecaster made to the shared core | [`platform/`](platform/) |

These documents exist so the whole of it can be **rebuilt on the internal enterprise stack** (see [`routeforecaster/rebuild-guide.md`](routeforecaster/rebuild-guide.md)). The POC code is the reference implementation; the documents say what it must do, why, and where it does it.

## Map

```
docs/
  README.md                        this file — the map, the conventions, the reading order
  platform/
    architecture.md                suite, stack, storage modes, caching, deployment
    reference-data.md              nodes, segments, systems, capacity, rules; ownership and cable types; the editors; bulk CSV
    cable-wizard.md                the Cable Wizard and Cable Review (new cable from scratch)
    security-and-nda.md            identity, personas, admin guard, InfraDev NDA design and redaction, hardening status
    core-changes.md                every change the forecaster work made to the shared RouteBuilder core
  routeforecaster/
    README.md                      overview, scope, glossary, personas, build status
    business-rules.md              the BR-xx catalogue (normative)
    data-model.md                  opportunity, solution, circuit option, end point, target site, linked group, …
    algorithms.md                  the ALG-xx catalogue
    api.md                         every /api/forecast endpoint
    deals-ingest-and-scale.md      CRM import, enrichment, queue and pipeline, leads and intel, scale, sample data
    demand-views.md                demand lines, RouteWise / SegmentWise, units, prices, aggregation, unmet demand, analytics
    cables-and-nda.md              cable types, locked vs fungible, assumed local loops, the NDA cables page
    option-finder-and-parsers.md   the Option Finder (staged search), Solution Parser, rule engine, TSABuddy, Outage Parser
    ui-and-pages.md                the application, its pages and its design standards
    rebuild-guide.md               build order, prerequisites, test plan, golden fixtures, configuration, risks
    changelog.md                   version history
    section-map.md                 old spec § / BR / ALG → where it now lives (code comments cite the old numbers)
    archive/                       the original single-file spec (historical) and the design PDF
  okta-setup.md, entra-setup.md,   identity provider set-up and security scans (unchanged)
  okta-security-scan.md, entra-security-scan.md, REMEDIATION_STATUS.md
```

Repository-root documents: [`../DEVELOPER_GUIDE.md`](../DEVELOPER_GUIDE.md) (core RouteBuilder handover), [`../BACKLOG.md`](../BACKLOG.md) (engineering backlog), [`../PRODUCT.md`](../PRODUCT.md) and [`../DESIGN.md`](../DESIGN.md) (product and visual context), [`../SECURITY_REVIEW.md`](../SECURITY_REVIEW.md). In the app, the guides are `frontend/src/components/UserGuide.tsx` (RouteBuilder and suite guide pages) and `DemandLogicGuide.tsx` (RouteForecaster's "How demand works").

## Reading order

1. **Orientation:** this file, then [`routeforecaster/README.md`](routeforecaster/README.md).
2. **The model underneath:** [`platform/reference-data.md`](platform/reference-data.md) and [`platform/security-and-nda.md`](platform/security-and-nda.md).
3. **What the forecaster changed in the core:** [`platform/core-changes.md`](platform/core-changes.md) — read this before touching the internal RouteBuilder, because the forecaster depends on every item in it.
4. **Rules, data, algorithms, API:** [`business-rules.md`](routeforecaster/business-rules.md), [`data-model.md`](routeforecaster/data-model.md), [`algorithms.md`](routeforecaster/algorithms.md), [`api.md`](routeforecaster/api.md).
5. **Features:** deals and ingest, demand views, cables and NDA, the finder and parsers, the wizard, the UI.
6. **Build it:** [`routeforecaster/rebuild-guide.md`](routeforecaster/rebuild-guide.md).

## Conventions every document follows

- **Status tags.** A section is **[Built]** (the POC does this; the POC code is the reference), **[Changed in build]** (the design was adjusted while building — the built behaviour wins), or **[Designed]** (agreed but not built). Never describe designed behaviour as built.
- **Stable identifiers.** Business rules are `BR-nn`, algorithms `ALG-nn`; they are cited by code comments and tests and must never be renumbered. Old spec section numbers (`§32`) also appear in code comments: [`routeforecaster/section-map.md`](routeforecaster/section-map.md) resolves them.
- **Normative language.** "Must" is a requirement for a rebuild; "does" describes the POC; notes explain intent.
- **Code references** are written `path/to/file.py` (`symbol`) relative to the repository root, so a reader can open the reference implementation.
- **Every feature document has the same spine:** Purpose → Rules (BR ids) → Data → Behaviour → API → Code map → Tests → Rebuild notes → Limitations. Skip a heading only when it truly has no content.
- **No AI in the parsers.** The Outage Parser, the Solution Parser, TSABuddy and the Enrichment Wizard are rule-based by decision; a rebuild must not substitute a language model.
- **One place per fact.** A rule lives in `business-rules.md`; other documents cite its id rather than restating it. The one exception is the glossary in each product README.
- **Dates** are ISO (`2026-12-05`); money is never stored (there is a price *curve*, not revenue).
