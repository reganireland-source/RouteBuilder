# ─────────────────────────────────────────────────────────────────────────────
# forecast/lead_taxonomy.py — how manual entries are classified (spec §27).
#
# A B2B infrastructure telco sells over a long cycle (often 12–36 months), and
# most demand is visible well before it is a CRM opportunity. An entry made by
# hand is therefore described along INDEPENDENT dimensions, not one "type":
#
#   kind        demand signal (has a route and a quantity) or market intel
#               (qualitative: a competitor, a cable, a rule — attaches to a
#               customer, place or system, and can spawn demand signals)
#   family/type WHAT drives it (the lists below)
#   evidence    HOW SURE WE ARE the signal is real — separate from probability
#   dates       decision date and need-by date, each with its own basis
#   probability always typed by a person; the typical range and our measured
#               win rate for the class are shown as GUIDANCE, never filled in
#
# Weak or speculative entries (and anything with rumour-grade evidence) default
# to the WATCHLIST: kept visible, out of the firm forecast, includable on
# purpose. The lists are code, not settings: change them here and the whole
# feature follows.
#
# Where it sits: this file is only data plus two small helpers, nothing is stored here. The API
# serves it to the browser as one JSON blob (`catalogue()`, GET /forecast/lead-classes) so the entry
# forms build their drop-downs from it. api/forecast.py checks saved entries against the codes here,
# api/forecast_leads.py does the same for market intel, and sample_data.py uses it to make demo
# entries. Rules: BR-34 (classes), BR-35 (evidence), BR-36 (watchlist), BR-37 (date basis).
# ─────────────────────────────────────────────────────────────────────────────
from dataclasses import dataclass, field
from typing import Optional

# ── Evidence: how sure are we the signal is real ─────────────────────────────

# Five levels, best first by `rank` (5 is the strongest). Evidence is separate from probability: it
# says how sure we are the signal is real, not how likely we are to win it (BR-35). It does not
# change the demand arithmetic. It drives the watchlist default (rumour starts on the watchlist),
# the badges in lists, and the analytics. The intel list uses `rank` to order what it shows next to
# a deal.
EVIDENCE = [
    {"code": "confirmed_written", "label": "Confirmed in writing", "rank": 5,
     "description": "The customer said so in an email, RFP document or contract."},
    {"code": "confirmed_verbal", "label": "Confirmed verbally by the customer", "rank": 4,
     "description": "A customer contact told us directly (meeting, call)."},
    {"code": "third_party", "label": "Reliable third party or partner", "rank": 3,
     "description": "A partner, reseller, analyst or public source we trust."},
    {"code": "inference", "label": "Our own inference", "rank": 2,
     "description": "We deduced it from what we know; nobody has told us."},
    {"code": "rumour", "label": "Rumour", "rank": 1,
     "description": "Heard second- or third-hand; unverified."},
]
EVIDENCE_CODES = [e["code"] for e in EVIDENCE]

# ── How certain is a date ────────────────────────────────────────────────────

# How far a date can be trusted. Estimate and placeholder dates are counted as untrusted in the
# analytics (BR-37). An entry carries one of these as the basis of its dates.
DATE_BASIS = [
    {"code": "hard", "label": "Hard date", "description": "A fixed, known date (RFP due, contract expiry)."},
    {"code": "customer_quarter", "label": "Customer-stated quarter", "description": "The customer gave a quarter or window."},
    {"code": "estimate", "label": "Our estimate", "description": "Our best judgement."},
    {"code": "placeholder", "label": "Placeholder", "description": "A date entered only because one is needed; unknown."},
]
DATE_BASIS_CODES = [d["code"] for d in DATE_BASIS]

# ── Why an entry ended without becoming a won deal ───────────────────────────

# The reasons a signal can be closed without becoming a won deal. api/forecast.py refuses a code
# that is not in this list. A person cannot pick `absorbed_into_crm`: only the merge with a CRM
# opportunity sets it (BR-40).
RETIRE_REASONS = [
    {"code": "went_to_competitor", "label": "Went to a competitor"},
    {"code": "cancelled", "label": "Cancelled by the customer"},
    {"code": "timing_slipped", "label": "Timing slipped out of range"},
    {"code": "no_longer_relevant", "label": "No longer relevant"},
    {"code": "duplicate", "label": "Duplicate of another entry"},
    {"code": "absorbed_into_crm", "label": "Became a CRM opportunity"},
    {"code": "other", "label": "Other"},
]
RETIRE_CODES = [r["code"] for r in RETIRE_REASONS]

# Impact of a piece of market intel.
# What a piece of market intel means for us. Only used by intel entries (BR-42).
INTEL_IMPACT = [
    {"code": "more_demand", "label": "More demand for us"}, {"code": "less_demand", "label": "Less demand for us"},
    {"code": "price_pressure", "label": "Price pressure"}, {"code": "threat", "label": "Threat to an account or route"},
    {"code": "opportunity", "label": "Opportunity to win or displace"}, {"code": "neutral", "label": "Context only"},
]
INTEL_IMPACT_CODES = [i["code"] for i in INTEL_IMPACT]


# One kind of lead. `kind` says what it can be entered as: "demand" (has a route and a quantity),
# "intel" (a note about the market), or "both". `prob` is the usual probability range in percent. It
# is guidance shown beside the box, it is never filled in for the person. `requires` lists fields
# the type needs. For a deal this is advice only, the server never refuses a deal for missing one
# (BR-34). For market intel it is enforced (forecast_leads.py `_validate`). `watchlist` means new
# entries of this type start out of the firm forecast (BR-36).
@dataclass(frozen=True)
class LeadType:
    code: str
    family: str
    label: str
    kind: str                      # "demand" | "intel" | "both"
    description: str
    prob: tuple[int, int]          # typical probability range, % — guidance only
    requires: tuple[str, ...] = ()  # fields that must be filled for this type
    watchlist: bool = False        # default OUT of the firm forecast


# A group of related types, so the type picker can be shown in sections.
@dataclass(frozen=True)
class Family:
    code: str
    label: str
    description: str
    types: list[LeadType] = field(default_factory=list)


# A short way to build a LeadType below. `lo` and `hi` become the (low, high) probability range.
def _t(code, family, label, kind, description, lo, hi, requires=(), watchlist=False) -> LeadType:
    return LeadType(code, family, label, kind, description, (lo, hi), tuple(requires), watchlist)


# The full list: 7 families and 31 types. Order here is the order people see. Types with prob 0, 0
# are intel only, so there is no probability to suggest. To add a type, add it here, nothing else
# needs to know about it.
FAMILIES: list[Family] = [
    Family("customer_procurement", "Customer procurement",
           "The customer is buying, or about to — the strongest signals.", [
        _t("rfp_prealert", "customer_procurement", "RFP / RFI pre-alert", "demand",
           "The customer has told us a tender is coming; it is not yet issued.", 10, 25, ("customer", "decision_date")),
        _t("rfp_in_prep", "customer_procurement", "RFP in preparation", "demand",
           "An RFP exists and we are shaping a response; not yet in the CRM.", 20, 40, ("customer", "decision_date")),
        _t("budgetary_quote", "customer_procurement", "Budgetary quote request", "demand",
           "The customer asked for indicative pricing to plan a budget.", 25, 45, ("customer",)),
        _t("stated_requirement", "customer_procurement", "Customer-stated requirement", "demand",
           "The customer said they will need capacity (verbal or written).", 20, 50, ("customer",)),
        _t("capacity_plan", "customer_procurement", "Shared capacity plan or forecast", "demand",
           "The customer shared a multi-year demand plan (typical of hyperscalers and carriers).", 30, 60, ("customer",)),
        _t("workshop_trial", "customer_procurement", "Technical workshop or trial", "demand",
           "The customer is engineering a solution with us or testing a service.", 25, 50, ("customer",)),
    ]),
    Family("account_lifecycle", "Existing-account lifecycle",
           "Demand that comes from services we already have or have had.", [
        _t("contract_expiry", "account_lifecycle", "Contract or IRU expiry / renewal", "demand",
           "An existing lease or IRU is ending, so the customer must renew, move or leave.", 40, 75, ("customer", "decision_date")),
        _t("growth", "account_lifecycle", "Growth on existing circuits", "demand",
           "Utilisation is rising and the customer will need more.", 40, 70, ("customer",)),
        _t("migration", "account_lifecycle", "Migration or consolidation", "demand",
           "The customer is moving, merging or re-architecting its network.", 30, 60, ("customer",)),
        _t("winback", "account_lifecycle", "Win-back", "demand",
           "A former customer is looking again.", 10, 30, ("customer",)),
        _t("cross_sell", "account_lifecycle", "Upsell or cross-sell", "demand",
           "A new product or route sold into an existing account.", 15, 40, ("customer",)),
        _t("own_capacity", "account_lifecycle", "Our own capacity-exhaustion trigger", "demand",
           "Our network is filling on a route, which pulls in demand or an upgrade.", 30, 60, ()),
    ]),
    Family("customer_project", "Customer project",
           "A project at the customer that will need connectivity.", [
        _t("dc_region_launch", "customer_project", "Data-centre campus or cloud-region launch", "demand",
           "A campus or region is being built; connectivity follows.", 15, 40, ("customer", "route_or_site")),
        _t("new_site", "customer_project", "New plant, office or customer M&A", "demand",
           "A new site opens, or an acquisition or restructure changes the network.", 10, 35, ("customer",)),
    ]),
    Family("market_ecosystem", "Market and ecosystem",
           "Changes in the market that create or remove demand — usually intel first.", [
        _t("new_cable", "market_ecosystem", "New cable system or consortium forming", "intel",
           "A cable is announced or a consortium is forming: capacity to buy, or competition to meet.", 0, 0, ("route_or_site",)),
        _t("dc_opening", "market_ecosystem", "Data-centre opening near a Target Site", "both",
           "A facility opens where we have no presence; demand will follow.", 10, 35, ("route_or_site",)),
        _t("regulatory", "market_ecosystem", "Landing, licence or sovereignty rule change", "intel",
           "A rule change affects who can land, sell or must keep data local.", 0, 0, ()),
        _t("gov_programme", "market_ecosystem", "Government or sovereign programme", "both",
           "A national programme is funding connectivity.", 10, 35, ()),
        _t("outage_diversity", "market_ecosystem", "Outage-driven diversity demand", "demand",
           "A cable cut or conflict is pushing customers to add diverse routes.", 20, 50, ("route_or_site",)),
    ]),
    Family("competitor", "Competitor",
           "What competitors are doing — mostly intel, sometimes a chance to displace.", [
        _t("comp_win_loss", "competitor", "Competitor win or loss at a customer", "intel",
           "A competitor won or lost a customer or deal.", 0, 0, ("competitors",)),
        _t("comp_contract_expiry", "competitor", "Incumbent contract expiring", "both",
           "A competitor's contract at a customer is ending: a chance to displace.", 10, 35, ("customer", "competitors")),
        _t("comp_pricing", "competitor", "Competitor price move or new product", "intel",
           "A competitor changed pricing or launched something.", 0, 0, ("competitors",)),
        _t("comp_capacity", "competitor", "Competitor capacity shortage or outage", "both",
           "A competitor cannot serve a route, so customers look elsewhere.", 15, 40, ("competitors", "route_or_site")),
        _t("comp_exit", "competitor", "Competitor exit or divestment", "intel",
           "A competitor is leaving a market or selling assets.", 0, 0, ("competitors",)),
    ]),
    Family("channel_referral", "Channel and referral",
           "Demand that reaches us through someone else.", [
        _t("partner_referral", "channel_referral", "Partner or reseller referral", "demand",
           "A partner is bringing us an opportunity.", 10, 30, ("customer", "evidence_source")),
        _t("carrier_swap", "channel_referral", "Carrier capacity-swap interest", "demand",
           "Another carrier wants to exchange or buy capacity.", 20, 40, ("customer",)),
        _t("public_tender", "channel_referral", "Public tender notice", "demand",
           "A tender is published; we are not yet engaged.", 10, 25, ("customer", "decision_date")),
    ]),
    Family("weak_speculative", "Weak or speculative",
           "Unverified: worth watching, not counting. Kept on the watchlist unless included on purpose.", [
        _t("rumour", "weak_speculative", "Rumour", "both",
           "Heard second- or third-hand.", 0, 15, (), True),
        _t("conference_chatter", "weak_speculative", "Conference or market chatter", "both",
           "Picked up at an event or in conversation.", 0, 15, (), True),
        _t("press_hiring", "weak_speculative", "Press, hiring or job-ad signal", "both",
           "A press release, filing or job advert suggests a project.", 0, 20, (), True),
        _t("whitespace", "weak_speculative", "Account-team hunch or white-space target", "both",
           "We think a customer should be buying; nobody has said so.", 0, 15, (), True),
    ]),
]

# Quick lookups built from the list above: type code to LeadType, and type code to its family code.
TYPES: dict[str, LeadType] = {t.code: t for f in FAMILIES for t in f.types}
FAMILY_OF: dict[str, str] = {t.code: t.family for t in TYPES.values()}


# The LeadType for a code, or None for a blank or unknown code.
def type_of(code: Optional[str]) -> Optional[LeadType]:
    return TYPES.get(code or "")


def default_in_forecast(lead_type: Optional[str], evidence: Optional[str]) -> bool:
    """Weak types and rumour-grade evidence start on the watchlist."""
    t = type_of(lead_type)
    if evidence == "rumour":
        return False
    return not (t and t.watchlist)


def catalogue() -> dict:
    """The lists as plain data for the API."""
    return {
        "families": [{
            "code": f.code, "label": f.label, "description": f.description,
            "types": [{"code": t.code, "label": t.label, "kind": t.kind, "description": t.description,
                       "typical_prob": list(t.prob), "requires": list(t.requires), "watchlist": t.watchlist}
                      for t in f.types],
        } for f in FAMILIES],
        "evidence": EVIDENCE, "date_basis": DATE_BASIS, "retire_reasons": RETIRE_REASONS, "intel_impact": INTEL_IMPACT,
    }
