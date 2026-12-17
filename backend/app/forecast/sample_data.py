# ─────────────────────────────────────────────────────────────────────────────
# forecast/sample_data.py — simulated demand for trying out Demand Forecasting.
#
# EVERYTHING here is fictional. Customers are invented names for general
# sectors (BFSI, manufacturing, technology, carrier, OTT, hyperscaler,
# multinational); people, opportunity ids and prices are made up.
#
# Loading creates, all tagged so they can be removed in one go:
#   * Target Sites (created_by "sample-data") for greenfield data-centre campuses
#   * a planned Prospective Cable (system/segments with ids "SIM-…", ownership target)
#   * design capacity per fibre pair on systems that have none
#   * ~45 CRM opportunities, applied through the REAL import pipeline from a
#     generated Salesforce-style snapshot (week 1) — auto-enrichment, absent
#     handling and merging all run exactly as they do for a real upload
#   * ~12 manual pre-opportunities with verified solutions and routed options
#   * one linked RFP group (direct + two partner bids), alias rules, prices
#   * some deals verified by simulated architects, some left for you to do
#
# A "week 2" snapshot can then be downloaded and uploaded in CRM import to see
# changed / absent / new / merged. Removal deletes everything tagged "sim-" /
# "SIM-" / created_by "sample-data"; design capacities it set are reset.
#
# Dates are relative to today, so the data is always forward-looking.
# Where it sits: only api/forecast_sample.py imports this file. It calls load(), clear(),
# is_loaded(), snapshot() and _counts(). The Simulated demand box in Settings is the only screen
# that reaches it.
# The one idea: the data is repeatable and removable. Random generators use fixed seeds, so the
# same call gives the same deals, and everything created is tagged ("sim-" ids, "SIM-" segments,
# created_by "sample-data", CRM ids that look like 0068s...SIM) so clear() can find exactly what
# load() made and nothing else.
# The week-1 CRM deals are not written straight into storage. They are turned into a CSV and
# pushed through the real import (run_import), so the demo also exercises the import, the
# auto-enrichment and the merge code.
# ─────────────────────────────────────────────────────────────────────────────
import csv
import hashlib
import io
import random
import uuid
from datetime import date, timedelta
from functools import lru_cache
from typing import Optional

from ..data_loader import (
    delete_capacity_row, delete_forecast_doc, delete_projects, delete_segment_row, delete_system_row,
    delete_target_site_row, load_forecast_docs, load_nodes, load_projects, load_segments,
    load_systems, load_target_sites, upsert_forecast_doc, upsert_forecast_docs, upsert_projects, upsert_segment, upsert_system,
    upsert_target_site,
)
from ..models import (
    FutureBuild, MarketIntel, AliasRule, CableSegment, CableSystem, CrmImportBatch, ForecastEndpoint, ForecastSolution, LinkedGroup,
    LinkedMember, Ownership, Project, ProjectCircuit, TargetSite,
)
from . import auto_enrich, logic, sample_builds
from . import lead_taxonomy as lead
from .logic import haversine_km
from .access import Viewer

# Every id this file makes starts with this, which is how clear() recognises it.
PREFIX = "sim-"
# Route searches are the slow part of a load. This dict is handed to the RouteFinder, so a second
# load in the same server process reuses the answers and finishes much faster. It is lost when the
# server restarts.
_ROUTE_CACHE: dict = {}      # route searches survive between loads in one process
# The created_by value on things that have no sim- id of their own (Target Sites, alias rules).
# clear() finds them by it.
SEED_USER = "sample-data"

# ── The cast ─────────────────────────────────────────────────────────────────

# Sellers and architects are lower case because the CRM import lower-cases people's names when it
# reads them (crm_import.read_rows), so that is how they end up stored anyway.
OWNERS = ["priya nair", "daniel kwok", "mei lin chen", "tom walker", "ana silva", "kenji sato"]
ARCHITECTS = ["hiro tanaka", "olivia grant", "rahul mehta"]

# Invented customers for the small demo set, grouped by sector. _bulk_deals skips the Hyperscaler
# group. The hyperscaler deals are all hand-written in _hand_deals.
SECTORS: dict[str, list[str]] = {
    "BFSI": ["Meridian Global Bank", "Atlas Reinsurance Group", "Harbor & Vale Capital Markets", "Sunrise Payments", "Kestrel Insurance"],
    "Manufacturing": ["Northwind Industrial", "Takumi Motors", "Aurora Semiconductors", "Brightline Logistics"],
    "Technology": ["Vertex Cloud Software", "Nimbus Data Systems", "Cobalt Analytics", "Quantix Software"],
    "Carrier": ["Pacifica Telecom", "Oriental Link Carrier", "Atlantic Gateway Telecom", "Equator Mobile"],
    "OTT": ["StreamVista", "PlayPulse Games", "ClipWave"],
    "Hyperscaler": ["Cirrus Cloud (Hyperscaler A)", "Stratus Compute (Hyperscaler B)", "Zenith Cloud (Hyperscaler C)"],
    "Multinational": ["Orion Consumer Brands", "Globex Pharma", "Titan Energy Group"],
}

# Design capacity per fibre pair (Tbps) for systems with none set.
# Design capacity per fibre pair in Tbps, for systems that have none set. Without it the
# fibre-pair and capacity conversion (BR-21) has nothing to work with. Keyed by system id. Any
# system not listed gets the default below. These are demo figures.
# Careful: clear() resets any system whose design capacity equals the number in this table, so a
# person who typed the same number by hand would lose it too.
DESIGN_FP_T = {"SMW3": 0.3, "AJC": 2.0, "AAG": 2.5, "SMW4": 4.0, "EAC": 4.0, "C2C": 5.0, "APG": 10.0, "TERRESTRIAL": 20.0}
DESIGN_FP_DEFAULT_T = 16.0

# City-pair corridors: (A, A country, Z, Z country, monthly price of 100G in USD).
# The busy city pairs that generated deals are placed on. A is the first city, Z the second. The
# last number is the monthly price of one 100G circuit in USD, which _price scales for other
# sizes.
CORRIDORS = [
    ("Singapore", "SG", "Hong Kong", "HK", 12000), ("Singapore", "SG", "Tokyo", "JP", 20000),
    ("Hong Kong", "HK", "Tokyo", "JP", 15000), ("Singapore", "SG", "Sydney", "AU", 26000),
    ("Sydney", "AU", "Los Angeles", "US", 42000), ("Tokyo", "JP", "Los Angeles", "US", 38000),
    ("Hong Kong", "HK", "Los Angeles", "US", 40000), ("Singapore", "SG", "Mumbai", "IN", 22000),
    ("Seoul", "KR", "Tokyo", "JP", 11000), ("Singapore", "SG", "Jakarta", "ID", 8000),
    ("Sydney", "AU", "Auckland", "NZ", 14000), ("Singapore", "SG", "Perth", "AU", 18000),
    ("Hong Kong", "HK", "Taipei", "TW", 9000), ("Singapore", "SG", "Seoul", "KR", 24000),
]

# Greenfield campuses: name, facility, operator, city, country, lat, lng, intel.
# Greenfield data-centre campuses we have no presence at. They become Target Sites, so a deal can
# end at a place that is not on our network yet. The facility code (JB1, HCM1 ...) is how deals
# and _site() refer to them.
TARGET_SITES = [
    ("JB1 Hyperscale Campus", "JB1", "Simcore Data Centres", "Johor Bahru", "MY", 1.4927, 103.7414,
     "Three hyperscalers are building here; today everything is backhauled to Singapore."),
    ("Batam Digital Park", "BDP1", "Simcore Data Centres", "Batam", "ID", 1.0456, 104.0305, "Landing-party interest from two carriers."),
    ("Cikarang Cloud Campus", "CKR2", "Nusantara Sim DC", "Cikarang", "ID", -6.3064, 107.1722, "East of Jakarta; Cloud region launch next year."),
    ("Saigon Hi-Tech Edge", "HCM1", "Delta Sim Edge", "Ho Chi Minh City", "VN", 10.8231, 106.6297, "OTT edge cache demand; no on-net presence in Vietnam."),
    ("Hanoi Northern Hub", "HAN1", "Delta Sim Edge", "Hanoi", "VN", 21.0285, 105.8542, "Manufacturing cluster; two RFPs mention it."),
    ("Laem Chabang Gateway", "LCB1", "Gulf Sim Facilities", "Chonburi", "TH", 13.0827, 100.8830, "Eastern seaboard industrial estate."),
]

# Teaching rules for the text reader, as (text, kind, target). "pop" points the text at a PoP id,
# "city" at a city, and None means "ignore this word". See _add_aliases. Two demo deals use SGDC1
# on purpose, so the teaching rule has something to act on.
ALIAS_RULES = [("SGDC1", "pop", "SGCL"), ("TYO", None, None), ("PERTH CBD", "city", "Perth")]


# ── Segments, verticals and who sells to whom ────────────────────────────────
# A customer SEGMENT is how the business is organised to sell (Global Accounts,
# Enterprise …); a VERTICAL is the customer's industry. Both come from the CRM.

SEGMENT_VERTICALS: dict[str, list[str]] = {
    "Global Accounts": ["BFSI", "Manufacturing", "Technology", "Energy & Resources", "Retail & Consumer", "Healthcare & Pharma"],
    "Enterprise": ["BFSI", "Manufacturing", "Technology", "Logistics", "Retail & Consumer", "Healthcare & Pharma", "Energy & Resources"],
    "Mid-Market": ["Technology", "Manufacturing", "Logistics", "Retail & Consumer"],
    "Wholesale & Carrier": ["Carrier"],
    "Hyperscale & Cloud": ["Hyperscaler", "Media & OTT", "Technology"],
    "Public Sector": ["Government", "Healthcare & Pharma"],
}
# How common each customer segment is among the generated accounts at scale. Bigger number, more
# accounts.
SEGMENT_WEIGHT = {"Global Accounts": 14, "Enterprise": 34, "Mid-Market": 24, "Wholesale & Carrier": 12, "Hyperscale & Cloud": 8, "Public Sector": 8}

# Maps the small demo set's sectors onto the segment and vertical names the CRM would hold.
SECTOR_CLASS = {  # the small demo set's sectors → (segment, vertical)
    "BFSI": ("Enterprise", "BFSI"), "Manufacturing": ("Enterprise", "Manufacturing"), "Technology": ("Mid-Market", "Technology"),
    "Carrier": ("Wholesale & Carrier", "Carrier"), "OTT": ("Hyperscale & Cloud", "Media & OTT"),
    "Hyperscaler": ("Hyperscale & Cloud", "Hyperscaler"), "Multinational": ("Global Accounts", "Manufacturing"),
}


# (segment, vertical) for a demo account. Anything unknown falls back to Enterprise / Technology.
# Accounts called "Confidential ..." are the NDA hyperscaler. Meridian is picked out first so it
# lands in Global Accounts instead of Enterprise.
def classify(account: str) -> tuple[str, str]:
    """(segment, vertical) of a demo-set account."""
    if account.startswith("Confidential"):
        return SECTOR_CLASS["Hyperscaler"]
    if account == "Meridian Global Bank":
        return ("Global Accounts", "BFSI")
    for sector, names in SECTORS.items():
        if account in names:
            return SECTOR_CLASS[sector]
    return ("Enterprise", "Technology")


# Word lists used to make up account names at scale ("Cobalt" + "Software" ...). Pure invention,
# any resemblance to a real company is chance.
NAME_PREFIX = ["Orion", "Atlas", "Meridian", "Helios", "Nimbus", "Aurora", "Vertex", "Cobalt", "Quantix", "Zenith", "Stratus", "Cirrus",
               "Northwind", "Harbor", "Kestrel", "Sunrise", "Brightline", "Globex", "Titan", "Pacifica", "Equator", "Oriental",
               "Atlantic", "Summit", "Pinnacle", "Evergreen", "Silverline", "Bluewater", "Redwood", "Ironbridge", "Lakeshore",
               "Crestview", "Falcon", "Granite", "Horizon", "Ivory", "Juniper", "Keystone", "Lumina", "Monarch", "Nova",
               "Onyx", "Paragon", "Quartz", "Riverstone", "Sapphire", "Trident", "Umbra", "Vanguard", "Westfield", "Xenon",
               "Yellowstone", "Zephyr", "Alder", "Beacon", "Cascade", "Delta", "Ember", "Fjord", "Glacier", "Harvest",
               "Indigo", "Jade", "Kinetic", "Lotus", "Mosaic", "Nexus", "Opal", "Prism", "Quill", "Radiant", "Solstice", "Tundra"]
VERTICAL_SUFFIX = {
    "BFSI": ["Bank", "Insurance", "Capital", "Assurance", "Payments", "Securities", "Reinsurance", "Trust"],
    "Manufacturing": ["Motors", "Industrial", "Semiconductors", "Steel", "Electronics", "Machinery", "Chemicals"],
    "Technology": ["Software", "Systems", "Cloud Services", "Analytics", "Networks", "Labs", "Digital"],
    "Carrier": ["Telecom", "Mobile", "Carrier", "Communications", "Wireless"],
    "Media & OTT": ["Streaming", "Media", "Games", "Studios", "Broadcast"],
    "Hyperscaler": ["Cloud", "Compute", "Platforms"],
    "Energy & Resources": ["Energy", "Resources", "Petroleum", "Mining", "Power"],
    "Healthcare & Pharma": ["Pharma", "Health", "Biosciences", "Medical"],
    "Government": ["Government Agency", "Digital Authority", "Revenue Office", "Transport Authority"],
    "Retail & Consumer": ["Brands", "Retail Group", "Foods", "Fashion", "Stores"],
    "Logistics": ["Logistics", "Shipping", "Freight", "Airlines", "Ports"],
}
FIRST = ["Aiko", "Ben", "Carla", "Dev", "Elena", "Farid", "Grace", "Hana", "Ivan", "Jia", "Kofi", "Lena", "Mateo", "Nadia", "Omar",
         "Priya", "Quinn", "Rosa", "Sven", "Tara", "Uma", "Victor", "Wen", "Ximena", "Yusuf", "Zoe", "Arjun", "Bianca", "Chen", "Dara",
         "Emil", "Fatima", "Gus", "Hiro", "Isla", "Jorge", "Kira", "Liam", "Mina", "Noor"]
LAST = ["Tan", "Walker", "Silva", "Nair", "Sato", "Kwok", "Okafor", "Lindqvist", "Moreau", "Haddad", "Petrov", "Reyes", "Novak", "Banerjee",
        "Kim", "Fischer", "Costa", "Ahmed", "Larsen", "Mendes", "Ito", "Brooks", "Cheng", "Dubois", "Evans", "Fraser", "Gupta", "Hughes",
        "Ivanov", "Jensen", "Khan", "Lopez", "Murphy", "Nguyen", "Ortiz", "Patel", "Quinn", "Rossi", "Singh", "Turner"]
# Like CORRIDORS but for the big data set. The last number is a relative weight: how often deals
# land on that pair.
SCALE_CORRIDORS = [
    ("Singapore", "SG", "Hong Kong", "HK", 12000, 14), ("Singapore", "SG", "Tokyo", "JP", 20000, 9), ("Hong Kong", "HK", "Tokyo", "JP", 15000, 8),
    ("Singapore", "SG", "Sydney", "AU", 26000, 7), ("Sydney", "AU", "Los Angeles", "US", 42000, 6), ("Tokyo", "JP", "Los Angeles", "US", 38000, 7),
    ("Hong Kong", "HK", "Los Angeles", "US", 40000, 6), ("Singapore", "SG", "Mumbai", "IN", 22000, 6), ("Seoul", "KR", "Tokyo", "JP", 11000, 5),
    ("Singapore", "SG", "Jakarta", "ID", 8000, 6), ("Sydney", "AU", "Auckland", "NZ", 14000, 4), ("Singapore", "SG", "Perth", "AU", 18000, 4),
    ("Hong Kong", "HK", "Taipei", "TW", 9000, 4), ("Singapore", "SG", "Seoul", "KR", 24000, 3), ("Singapore", "SG", "Kuala Lumpur", "MY", 6500, 5),
    ("Hong Kong", "HK", "Shanghai", "CN", 10000, 4), ("Tokyo", "JP", "Osaka", "JP", 3500, 4), ("Sydney", "AU", "Melbourne", "AU", 4200, 5),
    ("Los Angeles", "US", "New York", "US", 17000, 4), ("Singapore", "SG", "London", "GB", 36000, 3), ("Tokyo", "JP", "Seattle", "US", 36000, 3),
    ("Hong Kong", "HK", "Manila", "PH", 8500, 3), ("Singapore", "SG", "Manila", "PH", 9500, 3), ("Singapore", "SG", "Chennai", "IN", 21000, 3),
    ("Mumbai", "IN", "Dubai", "AE", 13000, 3), ("Brisbane", "AU", "Sydney", "AU", 3800, 3), ("Perth", "AU", "Sydney", "AU", 11000, 3),
    ("Taipei", "TW", "Tokyo", "JP", 9500, 3), ("Los Angeles", "US", "Seattle", "US", 7000, 3), ("Hong Kong", "HK", "Seoul", "KR", 13500, 3),
    ("Auckland", "NZ", "Los Angeles", "US", 33000, 2), ("Kuala Lumpur", "MY", "Jakarta", "ID", 7000, 2), ("New York", "US", "London", "GB", 30000, 2),
    ("Honolulu", "US", "Tokyo", "JP", 31000, 1), ("Singapore", "SG", "Dubai", "AE", 30000, 2), ("Busan", "KR", "Osaka", "JP", 7000, 1),
]


# Makes up names until there are n of them. The ones in `taken` come first, so the named demo
# people stay in the list. `avoid` keeps sellers and architects from sharing a name. Names are
# lower case, like the importer's.
def _people(rng: random.Random, n: int, taken: list[str], avoid: tuple = ()) -> list[str]:
    out = list(taken)
    seen = set(out) | set(avoid)
    while len(out) < n:
        name = f"{rng.choice(FIRST)} {rng.choice(LAST)}".lower()
        if name not in seen:
            seen.add(name)
            out.append(name)
    return out


# ── Date helpers ─────────────────────────────────────────────────────────────

# First day of the calendar quarter that is `offset` quarters from today's (0 = this quarter, 1 =
# next, -1 = last).
def _quarter_start(offset: int, today: date) -> date:
    idx = today.year * 4 + (today.month - 1) // 3 + offset
    return date(idx // 4, (idx % 4) * 3 + 1, 1)


# A close date a few weeks into that quarter. It is seeded from the deal id by the caller, so the
# same deal gets the same date in week 1 and week 2. Otherwise the week-2 import would report
# every close date as changed.
def _close(offset: int, today: date, rng: random.Random) -> str:
    return (_quarter_start(offset, today) + timedelta(days=rng.randint(10, 80))).isoformat()


def _quarter_label(offset: int, today: date) -> str:
    d = _quarter_start(offset, today)
    return f"{d.year}-Q{(d.month - 1) // 3 + 1}"


# ── CRM snapshot generation ──────────────────────────────────────────────────

# The columns of the fake CRM export, in Salesforce style. The names are ones crm_import already
# knows (OPP_FIELDS / LINE_FIELDS), so the normal header mapping picks them up. The Product /
# A-End / Z-End / Bandwidth ... columns are the line items.
COLUMNS = ["Opportunity ID", "Opportunity Name", "Account Name", "Segment", "Industry", "Opportunity Owner", "Solution Architect", "Stage",
           "Probability (%)", "Forecast Category", "Close Date", "Created Date", "Type", "Lead Source", "Amount",
           "Next Step", "Description", "Product", "A-End", "Z-End", "Bandwidth", "Quantity", "Term (months)",
           "Required Date", "Target Price", "NDA", "RouteBuilder ID"]

# The probability (in percent) a deal gets by default at each stage. The generators nudge it by a
# few points so not every deal at a stage has the same figure.
STAGE_PROB = {"Prospecting": 10, "Qualification": 20, "Needs Analysis": 30, "Proposal/Price Quote": 50,
              "Negotiation/Review": 75, "Closed Won": 100, "Closed Lost": 0}
# The CRM's forecast category for each stage. It feeds the Commit status column.
STAGE_CATEGORY = {"Prospecting": "Pipeline", "Qualification": "Pipeline", "Needs Analysis": "Pipeline",
                  "Proposal/Price Quote": "Best Case", "Negotiation/Review": "Commit", "Closed Won": "Closed",
                  "Closed Lost": "Omitted"}


# Salesforce-style opportunity id. The 0068s start and SIM end are what clear() looks for to find
# CRM deals that a downloaded week-2 file created later.
def _sf_id(n: int) -> str:
    """A 15-character Salesforce-style opportunity id."""
    return f"0068s{n:07d}SIM"


# One line item of a deal, as the columns of a CSV row. price is per circuit per month. Everything
# is a string because that is what a CSV holds.
def _line(product: str, a: str, z: str, bw: str = "", qty: int = 1, term: int = 36, price: Optional[float] = None,
          rfs: str = "") -> dict:
    return {"Product": product, "A-End": a, "Z-End": z, "Bandwidth": bw, "Quantity": str(qty),
            "Term (months)": str(term), "Required Date": rfs, "Target Price": f"{price:.0f}" if price else ""}


# A lit wavelength line. The product text ("Wavelength 100G - Protected") is part of what the text
# reader sees for this line.
def _lit(a: str, z: str, bw: int, qty: int, protected: bool, price: float, term: int = 36, rfs: str = "") -> dict:
    prot = "Protected" if protected else "Unprotected"
    return _line(f"Wavelength {bw}G - {prot}", a, z, f"{bw}G", qty, term, price, rfs)


# Monthly price per circuit. A bigger circuit costs more but not in proportion (the 0.82 power
# means 400G is about 3.1 times a 100G, not 4 times). Protected adds 45%. A random 28% either way
# spreads the prices so the price curve has something to show. Rounded to the nearest hundred.
def _price(rng: random.Random, base_100g: float, bw: int, protected: bool) -> float:
    """Monthly price per circuit: scales sub-linearly with size, +45% protected."""
    p = base_100g * (bw / 100) ** 0.82 * (1.45 if protected else 1.0) * rng.uniform(0.72, 1.28)
    return round(p, -2)


# The hand-written deals, each there to show one thing: a global RFP bid three ways, hyperscaler
# lit / dark fibre / spectrum, an NDA deal, text-only deals the wizard has to read, vague deals it
# cannot, and closed deals.
# Careful: other code finds some of these deals by their exact name (snapshot() week 2 edits them,
# _verify_some and _link_rfp look them up). Rename one here and those steps fail or quietly skip
# it.
def _hand_deals(today: date, rng: random.Random) -> list[dict]:
    """The deals that each show off one feature."""
    deals: list[dict] = []

    # Adds one deal. `lines` are the line items (empty = text only, no lines). amount is the CRM
    # Amount. The lead source is picked at random.
    def add(name, account, owner, sa, stage, prob, offset, desc, lines=(), nda=False, typ="New Business", amount=0, step=""):
        deals.append({"name": name, "account": account, "owner": owner, "sa": sa, "stage": stage, "prob": prob,
                      "offset": offset, "desc": desc, "lines": list(lines), "nda": nda, "type": typ,
                      "amount": amount, "step": step, "source": rng.choice(["Partner", "RFP portal", "Referral", "Inbound", "Event"])})

    # The two partner bids reuse lines of the direct bid. That is deliberate: it is the same
    # customer need bid three ways, and _link_rfp links them so it counts once (BR-08).
    # 1. The global RFP: bid directly and through two carriers.
    rfp = [
        _lit("Singapore", "Hong Kong", 100, 2, True, 21000), _lit("Singapore", "Tokyo", 100, 2, True, 33000),
        _lit("Hong Kong", "Tokyo", 100, 1, True, 24500), _lit("Singapore", "Sydney", 10, 2, False, 6800),
        _lit("Sydney", "Los Angeles", 100, 2, True, 61000), _lit("Hong Kong", "Los Angeles", 100, 1, True, 58000),
        _lit("Singapore", "Mumbai", 10, 2, False, 5200), _lit("Singapore", "London", 10, 2, True, 11800),
        _lit("Tokyo", "Seoul", 10, 1, False, 3100),
    ]
    add("Meridian Global Bank - Global Network Services RFP 2027", "Meridian Global Bank", "priya nair", "olivia grant",
        "Proposal/Price Quote", 40, 1, "Global RFP. 50 circuits tendered, around 20 are in our footprint. Incumbent Pacifica Telecom. "
        "Customer wants protected 100G on the trunk routes and simplex 10G on regional spurs.", rfp, amount=3_400_000,
        step="Price submission due; BAFO expected")
    add("Pacifica Telecom - Meridian Bank GNS RFP (partner bid)", "Pacifica Telecom", "daniel kwok", "olivia grant",
        "Qualification", 25, 1, "Pacifica bidding the Meridian RFP and wants our wholesale capacity underneath. Same circuits as the direct bid.",
        [rfp[0], rfp[1], rfp[4], rfp[7]], typ="Existing Business", amount=1_100_000)
    add("Oriental Link - Meridian Bank GNS RFP (partner bid)", "Oriental Link Carrier", "daniel kwok", "olivia grant",
        "Prospecting", 15, 1, "Second carrier bid of the same Meridian RFP, Asia legs only.",
        [rfp[2], rfp[3], rfp[6]], typ="Existing Business", amount=450_000)

    # 2. Hyperscalers: big lit, dark fibre, spectrum, and a stealth NDA build.
    add("Cirrus Cloud - Trans-Pacific Capacity Hong Kong-LA", "Cirrus Cloud (Hyperscaler A)", "mei lin chen", "hiro tanaka",
        "Negotiation/Review", 75, 0, "12 x 400G across the Pacific for the next region build. Lease or IRU, customer undecided on commercial structure.",
        [_lit("Hong Kong", "Los Angeles", 400, 12, False, 118000, 60)], amount=17_000_000, step="Legal review of IRU draft")
    add("Stratus Compute - Dark fibre pair Singapore-Hong Kong", "Stratus Compute (Hyperscaler B)", "mei lin chen", "hiro tanaka",
        "Proposal/Price Quote", 50, 2, "Dark fibre pair on the Singapore-Hong Kong corridor, 15 year IRU.",
        [_line("Dark fibre pair (IRU)", "Singapore", "Hong Kong", "", 2, 180, 3_800_000)], amount=7_600_000)
    add("Zenith Cloud - Spectrum Sydney-Los Angeles", "Zenith Cloud (Hyperscaler C)", "mei lin chen", "rahul mehta",
        "Needs Analysis", 30, 3, "Half a fibre pair of spectrum for their own transponders. 15 year IRU.",
        [_line("Managed spectrum - half fibre pair (IRU)", "Sydney", "Los Angeles", "", 1, 180, 5_200_000)], amount=5_200_000)
    add("Project Aurora", "Confidential - Hyperscaler", "mei lin chen", "hiro tanaka", "Qualification", 30, 2,
        "Stealth build, NDA. 4 x 400G Singapore to Perth plus onward Perth connectivity.",
        [_lit("Singapore", "Perth", 400, 4, True, 99000, 60)], nda=True, amount=9_000_000)
    add("Cirrus Cloud - JB1 campus connectivity", "Cirrus Cloud (Hyperscaler A)", "mei lin chen", "hiro tanaka",
        "Proposal/Price Quote", 50, 2, "JB1 to Singapore, 4 x 400G protected. No presence at JB1 today.",
        [_lit("JB1", "Singapore", 400, 4, True, 36000, 60)], amount=5_200_000)
    add("Stratus Compute - Cikarang DC to Singapore", "Stratus Compute (Hyperscaler B)", "ana silva", "rahul mehta",
        "Needs Analysis", 30, 3, "CKR2 campus to Singapore, 100G x 8.", [_lit("CKR2", "Singapore", 100, 8, True, 16500, 48)], amount=3_500_000)

    # 3. OTT and gaming.
    add("StreamVista - APAC CDN backbone", "StreamVista", "tom walker", "olivia grant", "Negotiation/Review", 70, 1,
        "CDN origin backbone Tokyo to Singapore plus Seoul to Tokyo.",
        [_lit("Tokyo", "Singapore", 100, 4, False, 18500), _lit("Seoul", "Tokyo", 100, 2, False, 10200)], amount=3_300_000)
    add("StreamVista - Ho Chi Minh City edge", "StreamVista", "tom walker", "olivia grant", "Qualification", 20, 3,
        "Edge cache in Saigon Hi-Tech park (HCM1) back to Hong Kong, 100G x 2.", [_lit("HCM1", "Hong Kong", 100, 2, False, 17800)], amount=800_000)
    add("PlayPulse Games - Low latency Singapore-Jakarta", "PlayPulse Games", "tom walker", "rahul mehta", "Needs Analysis", 30, 2,
        "Three simplex 10G circuits, lowest possible latency to Jakarta.", [_lit("SGDC1", "Jakarta", 10, 3, False, 1900, 24)], amount=130_000)

    # 4. Carriers.
    add("Pacifica Telecom - Capacity swap Hong Kong-Singapore", "Pacifica Telecom", "daniel kwok", "olivia grant", "Proposal/Price Quote", 50, 2,
        "Quarter of a fibre pair of spectrum swapped for equivalent capacity elsewhere.",
        [_line("Managed spectrum - quarter fibre pair (IRU)", "Hong Kong", "Singapore", "", 1, 180, 1_900_000)], typ="Existing Business", amount=1_900_000)
    add("Equator Mobile - Auckland backhaul upgrade", "Equator Mobile", "ana silva", "rahul mehta", "Negotiation/Review", 80, 0,
        "Upgrade Auckland-Sydney from 10G to 100G.", [_lit("Auckland", "Sydney", 100, 1, True, 25500)], typ="Existing Business", amount=600_000)

    # 5. Manufacturing, technology, BFSI regional work.
    add("Takumi Motors - Global ERP backbone", "Takumi Motors", "kenji sato", "hiro tanaka", "Proposal/Price Quote", 55, 1,
        "Plant links to the HQ ERP in Tokyo.", [_lit("Tokyo", "Singapore", 10, 2, False, 3600), _lit("Tokyo", "Sydney", 10, 1, False, 5100)], amount=380_000)
    add("Northwind Industrial - Shanghai plant link", "Northwind Industrial", "kenji sato", "hiro tanaka", "Qualification", 25, 2,
        "10G from Singapore to the Shanghai plant, simplex.", [_lit("Singapore", "Shanghai", 10, 1, False, 4900)], amount=60_000)
    add("Northwind Industrial - Hanoi plant", "Northwind Industrial", "kenji sato", "hiro tanaka", "Prospecting", 10, 3,
        "New plant at Hanoi HAN1 needs 10G to Singapore.", [_lit("HAN1", "Singapore", 10, 2, True, 7200)], amount=170_000)
    add("Vertex Cloud Software - SaaS PoP expansion", "Vertex Cloud Software", "ana silva", "rahul mehta", "Proposal/Price Quote", 50, 1,
        "Three 10G unprotected circuits from Singapore to Mumbai.", [_lit("Singapore", "Mumbai", 10, 3, False, 4300)], amount=150_000)
    add("Harbor & Vale - Low-latency market data Hong Kong-Tokyo", "Harbor & Vale Capital Markets", "priya nair", "olivia grant",
        "Negotiation/Review", 80, 0, "Ultra low latency 10G, protected, lowest latency path required.",
        [_lit("Hong Kong", "Tokyo", 10, 2, True, 9800, 24)], amount=235_000)
    add("Atlas Reinsurance - DR link Sydney-Melbourne", "Atlas Reinsurance Group", "tom walker", "rahul mehta", "Proposal/Price Quote", 60, 1,
        "Simplex 10G disaster recovery link.", [_lit("Sydney", "Melbourne", 10, 1, False, 1700)], amount=40_000)

    # 6. Text-only deals: no line items, the wizard has to read the description.
    add("Harbor & Vale - APAC trading mesh", "Harbor & Vale Capital Markets", "priya nair", "olivia grant", "Needs Analysis", 30, 2,
        "Mesh of 10G circuits between Singapore, Hong Kong and Tokyo for the trading floor refresh. 3 x 10G protected.")
    add("Kestrel Insurance - Regional DR", "Kestrel Insurance", "tom walker", "rahul mehta", "Qualification", 20, 3,
        "Looking at 100G between Sydney and Perth, simplex, for storage replication.")
    add("Sunrise Payments - SGDC1 to HKG settlement link", "Sunrise Payments", "priya nair", "olivia grant", "Qualification", 25, 2,
        "SGDC1 to HKG 10G x 2 protected, settlement platform.")

    # 7. Vague or unrecognisable: auto-enrichment cannot count these until an architect looks.
    add("Globex Pharma - APAC lab interconnect", "Globex Pharma", "ana silva", "rahul mehta", "Qualification", 20, 3,
        "Customer needs connectivity between labs in Singapore and Tokyo. Sizing not yet known.")
    add("Titan Energy - Offshore connectivity", "Titan Energy Group", "kenji sato", "hiro tanaka", "Prospecting", 10, 4,
        "Offshore platforms off Perth and Darwin. Requirements workshop booked.")
    add("Orion Consumer Brands - regional connectivity refresh", "Orion Consumer Brands", "daniel kwok", "olivia grant", "Prospecting", 10, 4,
        "Refresh of the regional network, scope to be confirmed.")
    add("Brightline Logistics - Network modernisation", "Brightline Logistics", "kenji sato", "hiro tanaka", "Prospecting", 10, 5,
        "Early conversation about modernising the WAN.")

    # 8. Closed deals.
    add("Kestrel Insurance - Sydney-Melbourne 10G (won)", "Kestrel Insurance", "tom walker", "rahul mehta", "Closed Won", 100, -1,
        "Signed last quarter.", [_lit("Sydney", "Melbourne", 10, 2, True, 3200)], amount=76_000)
    add("Aurora Semiconductors - Seoul fab link (lost)", "Aurora Semiconductors", "kenji sato", "hiro tanaka", "Closed Lost", 0, -1,
        "Lost to the incumbent on price.", [_lit("Seoul", "Singapore", 100, 1, True, 33000)], amount=400_000)
    return deals


# Pipeline for the small demo set: `count` generated deals on the busy corridors, with a spread of
# prices. About 55% have a line item, 20% have clear free text, 15% name two places with no size,
# and 10% say nothing we can read. That mix gives the importer every level of enrichment to work
# on.
def _bulk_deals(today: date, rng: random.Random, count: int) -> list[dict]:
    """Generated pipeline on the busy corridors, with a spread of prices."""
    out = []
    accounts = [(sector, name) for sector, names in SECTORS.items() for name in names if sector != "Hyperscaler"]
    for _ in range(count):
        sector, account = rng.choice(accounts)
        a, ac, z, zc, base = rng.choice(CORRIDORS)
        bw = rng.choices([10, 100, 400], weights=[45, 45, 10])[0]
        qty = rng.choice([1, 1, 2, 2, 3, 4]) if bw < 400 else rng.choice([1, 2, 4])
        protected = rng.random() < 0.4
        stage = rng.choices(["Prospecting", "Qualification", "Needs Analysis", "Proposal/Price Quote", "Negotiation/Review"],
                            weights=[10, 20, 25, 30, 15])[0]
        offset = rng.randint(0, 6)
        price = _price(rng, base, bw, protected)
        style = rng.random()
        prot_txt = "protected" if protected else "simplex"
        if style < 0.55:
            lines = [_lit(a, z, bw, qty, protected, price, rng.choice([24, 36, 60]))]
            desc = f"{sector} customer, {bw}G {a} to {z}."
        elif style < 0.75:
            lines = []
            desc = f"{qty} x {bw}G {prot_txt} between {a} and {z} for {account}."
        elif style < 0.90:
            lines = []
            desc = f"{account} is looking at connectivity between {a} and {z}. Capacity to be confirmed."
        else:
            lines = []
            desc = f"{sector} connectivity project, scope still being defined."
        out.append({"name": f"{account.split(' (')[0]} - {a}/{z} {bw}G" if style < 0.9 else f"{account.split(' (')[0]} - connectivity project",
                    "account": account, "owner": rng.choice(OWNERS), "sa": rng.choice(ARCHITECTS), "stage": stage,
                    "prob": STAGE_PROB[stage] + rng.choice([-5, 0, 5]), "offset": offset, "desc": desc, "lines": lines,
                    "nda": False, "type": rng.choice(["New Business", "New Business", "Existing Business"]),
                    "amount": int(price * qty * 24), "step": rng.choice(["Customer call", "Price review", "Send proposal", "Technical workshop", ""]),
                    "source": rng.choice(["Partner", "RFP portal", "Referral", "Inbound", "Event", "Account plan"])})
    return out


# Sizes of the big data set. SCALE_DEALS includes the hand-written deals.
SCALE_DEALS = 3000          # CRM opportunities at scale (the demo set is part of them)
SCALE_PRE_OPPS = 200        # manual pre-opportunities at scale
SCALE_SELLERS, SCALE_ARCHITECTS, SCALE_ACCOUNTS = 100, 50, 700


# The fixed cast for the big data set: sellers, architects and accounts. It is cached and seeded,
# so a week-2 file generated later agrees with week 1 about who works with whom. Each seller
# focuses on one or two segments and works with two architects. Each account belongs to one seller
# and gets one of that seller's two architects.
# The weights make a few accounts big and most small. The account at position i gets a weight of
# 1 divided by (i + 1) to the power 0.55, a gentle long tail.
@lru_cache(maxsize=1)
def _roster() -> dict:
    """Sellers, architects and accounts for the scale data set — fixed, so a
    week-2 snapshot generated later agrees with week 1."""
    rng = random.Random(777)
    sellers = _people(rng, SCALE_SELLERS, OWNERS, avoid=ARCHITECTS)
    architects = _people(rng, SCALE_ARCHITECTS, ARCHITECTS, avoid=sellers)
    segs = list(SEGMENT_WEIGHT)
    seller_focus = {n: [segs[i % len(segs)]] + ([rng.choice(segs)] if rng.random() < 0.3 else []) for i, n in enumerate(sellers)}
    seller_sa = {n: rng.sample(architects, 2) for n in sellers}
    by_segment: dict[str, list[str]] = {sg: [n for n in sellers if sg in seller_focus[n]] for sg in segs}
    accounts: list[dict] = []
    used: set[str] = set()
    while len(accounts) < SCALE_ACCOUNTS:
        seg = rng.choices(segs, weights=list(SEGMENT_WEIGHT.values()))[0]
        vert = rng.choice(SEGMENT_VERTICALS[seg])
        name = f"{rng.choice(NAME_PREFIX)} {rng.choice(VERTICAL_SUFFIX[vert])}"
        if name in used:
            name += f" {rng.choice(['APAC', 'Global', 'Holdings', 'Group', 'International', 'Asia'])}"
        if name in used:
            continue
        used.add(name)
        owner = rng.choice(by_segment[seg])
        accounts.append({"name": name, "segment": seg, "vertical": vert, "owner": owner, "sa": rng.choice(seller_sa[owner])})
    return {"sellers": sellers, "architects": architects, "accounts": accounts,
            "weights": [1 / ((i + 1) ** 0.55) for i in range(len(accounts))]}


# Generated pipeline for the big data set. About 6% won and 8% lost, 1.5% NDA. Hyperscalers get
# bigger circuits, and some dark fibre and spectrum. Of the rest, about 58% have one clear line,
# 10% are RFPs with 2 to 8 lines, 14% have clear free text only, 9% name places with no size, and
# 9% say nothing readable. The `first` argument is not used.
def _scale_deals(today: date, rng: random.Random, count: int, first: int) -> list[dict]:
    """Generated pipeline: every enrichment state, every service type, RFPs
    with many lines, won / lost / NDA, spread over sellers and architects."""
    r = _roster()
    cors = SCALE_CORRIDORS
    cw = [c[5] for c in cors]
    out = []
    for _ in range(count):
        acc = rng.choices(r["accounts"], weights=r["weights"])[0]
        a, ac, z, zc, base, _w = rng.choices(cors, weights=cw)[0]
        # Half the time flip the direction so A to Z and Z to A both appear.
        if rng.random() < 0.5:
            a, z = z, a
        closed = rng.random()
        stage = ("Closed Won" if closed < 0.06 else "Closed Lost" if closed < 0.14
                 else rng.choices(["Prospecting", "Qualification", "Needs Analysis", "Proposal/Price Quote", "Negotiation/Review"],
                                  weights=[14, 22, 24, 26, 14])[0])
        offset = rng.randint(-2, -1) if stage.startswith("Closed") else rng.randint(0, 7)
        hyper = acc["segment"] == "Hyperscale & Cloud"
        bw = rng.choices([10, 100, 400], weights=[45, 45, 10] if not hyper else [10, 50, 40])[0]
        qty = rng.choice([1, 1, 2, 2, 3, 4]) if bw < 400 else rng.choice([1, 2, 4, 8])
        prot = rng.random() < 0.4
        style = rng.random()
        lines: list[dict] = []
        short = acc["name"]
        if style < 0.58:
            svc = rng.random()
            if hyper and svc < 0.08:
                lines = [_line("Dark fibre pair (IRU)", a, z, "", rng.choice([1, 2]), 180, rng.choice([1.2e6, 2.4e6, 3.8e6]))]
                name, desc = f"{short} - {a}/{z} dark fibre", f"Dark fibre on {a}-{z}."
            elif hyper and svc < 0.14:
                frac = rng.choice(["quarter", "half", "third"])
                lines = [_line(f"Managed spectrum - {frac} fibre pair (IRU)", a, z, "", 1, 180, rng.choice([1.5e6, 2.6e6, 4.4e6]))]
                name, desc = f"{short} - {a}/{z} spectrum", f"{frac.title()} fibre pair of spectrum, {a}-{z}."
            else:
                lines = [_lit(a, z, bw, qty, prot, _price(rng, base, bw, prot), rng.choice([24, 36, 60]))]
                name, desc = f"{short} - {a}/{z} {bw}G", f"{acc['vertical']} customer, {bw}G {a} to {z}."
        elif style < 0.68:       # an RFP with several lines
            for a2, _, z2, _, b2, _w2 in rng.sample(cors, rng.randint(2, 8)):
                bw2, p2 = rng.choice([10, 100]), rng.random() < 0.5
                lines.append(_lit(a2, z2, bw2, rng.choice([1, 2, 2, 4]), p2, _price(rng, b2, bw2, p2), 60))
            name = f"{short} - Network services RFP {today.year + rng.randint(0, 1)}"
            desc = f"RFP with {len(lines)} lines in our footprint out of {len(lines) * 3} tendered."
        elif style < 0.82:       # clear free text, no line items
            name, desc = f"{short} - {a}/{z}", f"{qty} x {bw}G {'protected' if prot else 'simplex'} between {a} and {z} for {short}."
        elif style < 0.91:       # places but no size
            name, desc = f"{short} - {a}/{z} connectivity", f"{short} is looking at connectivity between {a} and {z}. Capacity to be confirmed."
        else:                    # nothing we can read
            name, desc = f"{short} - connectivity project", rng.choice(["Network modernisation, scope to be defined.", "Early conversation about the WAN.",
                                                                       "Requirements workshop booked.", "Regional refresh, no detail yet."])
        out.append({"name": name, "account": acc["name"], "segment": acc["segment"], "vertical": acc["vertical"], "owner": acc["owner"],
                    "sa": acc["sa"], "stage": stage, "prob": STAGE_PROB[stage] + (0 if stage.startswith("Closed") else rng.choice([-5, 0, 5])),
                    "offset": offset, "desc": desc, "lines": lines, "nda": rng.random() < 0.015,
                    "type": rng.choice(["New Business", "New Business", "Existing Business"]),
                    "amount": int(rng.uniform(40_000, 4_000_000)), "step": rng.choice(["Customer call", "Price review", "Send proposal", "Technical workshop", ""]),
                    "source": rng.choice(["Partner", "RFP portal", "Referral", "Inbound", "Event", "Account plan"])})
    return out


# All CRM deals of the simulation, same seed every time. The hand-written ones come first and take
# ids 1, 2, 3 ... then the generated ones. snapshot() relies on that order to tell them apart. In
# the small set the generated part is 24 deals, which makes the 53 the docs mention.
def _all_crm_deals(today: date, scale: bool = False) -> list[dict]:
    rng = random.Random(20260)
    deals = _hand_deals(today, rng)
    deals += _scale_deals(today, rng, SCALE_DEALS - len(deals), 0) if scale else _bulk_deals(today, rng, 24)
    for d in deals:
        d.setdefault("segment", None)
    for n, d in enumerate(deals, start=1):
        d["id"] = _sf_id(n)
    return deals


# Turns deals into CSV rows, one row per line item. A deal with no lines gets one row with the
# line columns blank. Opportunity-level columns repeat on every row of a deal, like a real export.
# rb_ids maps a CRM id to a RouteBuilder id, used so week 2 can name a pre-opportunity to merge
# with.
def _rows(deals: list[dict], today: date, rb_ids: Optional[dict[str, str]] = None) -> list[dict]:
    rows = []
    rb_ids = rb_ids or {}
    rng = random.Random(7)
    for d in deals:
        base = {
            "Opportunity ID": d["id"], "Opportunity Name": d["name"], "Account Name": d["account"],
            "Segment": d.get("segment") or classify(d["account"])[0], "Industry": d.get("vertical") or classify(d["account"])[1],
            "Opportunity Owner": d["owner"], "Solution Architect": d["sa"], "Stage": d["stage"],
            "Probability (%)": str(max(0, min(100, d["prob"]))), "Forecast Category": STAGE_CATEGORY[d["stage"]],
            # Seeded from the deal id, see _close.
            "Close Date": _close(d["offset"], today, random.Random(d["id"])),
            "Created Date": (today - timedelta(days=rng.randint(20, 240))).isoformat(), "Type": d["type"],
            "Lead Source": d["source"], "Amount": str(d["amount"]), "Next Step": d["step"], "Description": d["desc"],
            "NDA": "Yes" if d["nda"] else "No", "RouteBuilder ID": rb_ids.get(d["id"], ""),
        }
        for line in d["lines"] or [{}]:
            rows.append({**{c: "" for c in COLUMNS}, **base, **line})
    return rows


# CSV bytes with a byte-order mark and every field quoted, the way an Excel export looks.
# crm_import.parse_file copes with both.
def _csv(rows: list[dict]) -> bytes:
    out = io.StringIO()
    w = csv.DictWriter(out, fieldnames=COLUMNS, quoting=csv.QUOTE_ALL)
    w.writeheader()
    w.writerows(rows)
    return out.getvalue().encode("utf-8-sig")


# Builds the fake weekly CRM file the import is tried on. Week 1 is the whole set. Week 2 is a
# week later, built on the same deals, with some changes so the import has something to show for
# each case.
def snapshot(week: int, today: Optional[date] = None, pre_codes: Optional[dict[str, str]] = None, scale: bool = False) -> tuple[str, bytes]:
    """(filename, CSV bytes) of the simulated weekly CRM export. Week 2 moves
    a few deals along, drops some, adds new ones, and carries the RouteBuilder
    ID of a pre-opportunity (pre_codes["merge"]) so it merges on import."""
    today = today or date.today()
    deals = _all_crm_deals(today, scale)
    if week >= 2:
        by_name = {d["name"]: d for d in deals}
        # Week 2 changes, in order: about 22% of open deals shift probability by 10 to 20 points,
        # then four named deals change (one won, one lost, one probability raised, one re-worded),
        # then three deals drop out of the file (they go to "absent", BR-03), and finally three
        # new ones are added.
        w2_rng = random.Random(99)
        for d in deals:
            if d["stage"] in ("Closed Won", "Closed Lost"):
                continue
            if w2_rng.random() < 0.22:
                d["prob"] = max(5, min(95, d["prob"] + w2_rng.choice([-15, -10, 10, 15, 20])))
        # The named deals are picked on purpose, so the demo has one of each case. The re-worded
        # one now states a size, so the import re-reads it and enriches it again (BR-19).
        by_name["Equator Mobile - Auckland backhaul upgrade"].update(stage="Closed Won", prob=100)
        by_name["Vertex Cloud Software - SaaS PoP expansion"].update(stage="Closed Lost", prob=0)
        by_name["Cirrus Cloud - Trans-Pacific Capacity Hong Kong-LA"].update(prob=90)
        by_name["Globex Pharma - APAC lab interconnect"].update(
            desc="Customer needs connectivity between labs in Singapore and Tokyo. Sized at 2 x 10G protected.")
        dropped = {"Atlas Reinsurance - DR link Sydney-Melbourne", "Brightline Logistics - Network modernisation",
                   "Northwind Industrial - Shanghai plant link"}
        deals = [d for d in deals if d["name"] not in dropped]
        if scale:                # a realistic week at scale: ~1.5% fall out of the export, ~1.3% are new
            hand = len(_hand_deals(today, random.Random(20260)))
            # Only generated deals that are still open can drop out of the file. The hand-written
            # ones are skipped by id and closed ones by stage, so the named demo deals stay put.
            pool = [d for d in deals if int(d["id"][5:12]) > hand and d["stage"] not in ("Closed Won", "Closed Lost")]
            gone = {d["id"] for d in w2_rng.sample(pool, 45)}
            deals = [d for d in deals if d["id"] not in gone]
        # The three new deals of week 2. The first one is the "Oriental Link" deal that carries
        # the RouteBuilder id of a pre-opportunity, so the import merges the two by itself.
        # Careful: at scale (3,000 deals) ids 500 to 502 already belong to generated deals in the
        # file, so these three share an id with them. The importer reads rows with the same id as
        # one deal, so at scale the new deals do not come through as new and the merge demo does
        # not fire. In the small set there is no clash.
        extra = [
            {"name": "Oriental Link Carrier - Seoul-Tokyo 100G", "account": "Oriental Link Carrier", "owner": "daniel kwok",
             "sa": "olivia grant", "stage": "Proposal/Price Quote", "prob": 50, "offset": 1, "desc": "2 x 100G Seoul to Tokyo for peering.",
             "lines": [_lit("Seoul", "Tokyo", 100, 2, False, 9400)], "nda": False, "type": "Existing Business", "amount": 450_000,
             "step": "Price review", "source": "Partner"},
            {"name": "Nimbus Data Systems - Perth edge", "account": "Nimbus Data Systems", "owner": "ana silva", "sa": "rahul mehta",
             "stage": "Qualification", "prob": 20, "offset": 2, "desc": "Singapore to Perth 100G for a new edge node.",
             "lines": [_lit("Singapore", "Perth", 100, 1, False, 17200)], "nda": False, "type": "New Business", "amount": 400_000,
             "step": "Customer call", "source": "Inbound"},
            {"name": "Cobalt Analytics - Mumbai analytics hub", "account": "Cobalt Analytics", "owner": "priya nair", "sa": "olivia grant",
             "stage": "Needs Analysis", "prob": 30, "offset": 3, "desc": "Singapore to Mumbai, 2 x 10G.",
             "lines": [_lit("Singapore", "Mumbai", 10, 2, True, 6900)], "nda": False, "type": "New Business", "amount": 160_000,
             "step": "Technical workshop", "source": "Event"},
        ]
        for n, d in enumerate(extra, start=500):
            d["id"] = _sf_id(n)
        if scale:
            more = _scale_deals(today, random.Random(555), 40, 0)
            for n, d in enumerate(more, start=6000):
                d["id"] = _sf_id(n)
            extra += more
        deals += extra
        # Only the first new deal carries a pre-opportunity code, and only when the caller found
        # one.
        rb = {}
        if pre_codes and pre_codes.get("merge"):
            rb[extra[0]["id"]] = pre_codes["merge"]
        return f"crm-snapshot-week2-{today.isoformat()}.csv", _csv(_rows(deals, today, rb))
    return f"crm-snapshot-week1-{today.isoformat()}.csv", _csv(_rows(deals, today))


# ── Network additions ────────────────────────────────────────────────────────

# Everything the simulation put in the deal store, found by its id prefix.
def _sim_projects() -> list[Project]:
    return [p for p in load_projects() if p.id.startswith(PREFIX)]


def is_loaded() -> bool:
    return bool(_sim_projects())


# The best node for a city: one in that city and country that is on at least one segment (so a
# route can actually start there), landing stations first. None if there is none.
def _pick_node(city: str, country: str, nodes, connected: set):
    pool = [n for n in nodes if (n.city or "").lower() == city.lower() and n.country == country and n.id in connected]
    pool.sort(key=lambda n: str(getattr(n.type, "value", n.type)) != "landing_station")
    return pool[0] if pool else None


# First give every system without a design capacity one (the tables above), skipping our own SIM-
# ones. Then add one planned cable, "Java-Australia Express", between the Jakarta and Perth nodes,
# owned as "target": a Prospective Cable we hold no rights on, to show routes over cables we do
# not own.
# If Jakarta or Perth has no landing in the loaded network, the cable is skipped and a note says
# so. The same note also shows if the cable is already there.
def _add_network(note: list[str]) -> None:
    for sy in load_systems():
        if sy.design_capacity_per_fp_t is None and not sy.id.startswith("SIM-"):
            upsert_system(sy.model_copy(update={"design_capacity_per_fp_t": DESIGN_FP_T.get(sy.id, DESIGN_FP_DEFAULT_T)}))
    nodes, segments = load_nodes(), load_segments()
    connected = {x for s in segments for x in (s.start_node_id, s.end_node_id)}
    a, b = _pick_node("Jakarta", "ID", nodes, connected), _pick_node("Perth", "AU", nodes, connected)
    if a and b and not any(s.id == "SIM-TGT-JKT-PER" for s in segments):
        upsert_system(CableSystem(id="SIM-TGT-JAVA", name="Java-Australia Express (planned, no rights)",
                                  description="Simulated planned cable we hold no rights on — a Prospective Cable.",
                                  design_capacity_per_fp_t=24.0))
        # A straight line between the two nodes, plus 25% because a cable does not run straight.
        # Latency is km / 200 (light in fibre does about 200 km per millisecond, one way).
        # Reliability and cost weight are demo values.
        km = haversine_km(a.lat, a.lng, b.lat, b.lng) * 1.25
        upsert_segment(CableSegment(id="SIM-TGT-JKT-PER", name="Java-Australia Express Jakarta-Perth", system_id="SIM-TGT-JAVA",
                                    start_node_id=a.id, end_node_id=b.id, type="wet", length_km=round(km), reliability=0.9995,
                                    cost_weight=1, ownership=Ownership.target, latency=round(km / 200, 2)))
    else:
        note.append("Prospective Cable not created (Jakarta or Perth has no cable landing).")


# Creates the Target Sites. Codes come from next_target_site_code, which looks at the sites
# already there (including the ones just made), so two sites in one city get different numbers.
# Returns them by facility code so the deals can refer to "HCM1" and so on.
def _add_sites(note: list[str]) -> dict[str, TargetSite]:
    existing = load_target_sites()
    out: dict[str, TargetSite] = {}
    for name, facility, operator, city, cc, lat, lng, intel in TARGET_SITES:
        site = TargetSite(id=logic.next_target_site_code(existing, cc, city), name=name, facility=facility, operator=operator,
                          city=city, country=cc, lat=lat, lng=lng, notes=intel, created_by=SEED_USER,
                          created_at=date.today().isoformat() + "T00:00:00Z")
        upsert_target_site(site)
        existing.append(site)
        out[facility] = site
    return out


# Adds the teaching rules from ALIAS_RULES. A "pop" rule is only added when that PoP exists in the
# loaded network. The city rule is always Australia (it is only used for Perth).
# The rule's id comes from its words, so loading the sample data a second time replaces the rule instead of adding a copy of it.
def _add_aliases(nodes) -> None:
    ids = {n.id for n in nodes}
    for pattern, kind, target in ALIAS_RULES:
        rid = PREFIX + hashlib.sha1(pattern.lower().encode()).hexdigest()[:8]
        if kind == "pop" and target in ids:
            rule = AliasRule(id=rid, pattern=pattern, kind="endpoint",
                             endpoint=ForecastEndpoint(level="pop", node_id=target), created_by=SEED_USER)
        elif kind == "city":
            rule = AliasRule(id=rid, pattern=pattern, kind="endpoint",
                             endpoint=ForecastEndpoint(level="city", city=target, country="AU"), created_by=SEED_USER)
        elif kind is None:
            rule = AliasRule(id=rid, pattern=pattern, kind="ignore", created_by=SEED_USER)
        else:
            continue
        upsert_forecast_doc("forecast_alias_rules", rule)


# Future Build Capacity: simulated scheduled upgrades on owned / consortium / IRU wet segments over the next four quarters (sample_builds.py).
# Tagged updated_by "sample-data", so clear() takes them away again.
def _add_builds(today: date) -> None:
    upsert_forecast_docs("future_builds", sample_builds.simulated_builds(load_segments(), load_systems(), today, SEED_USER))


# ── Manual pre-opportunities ─────────────────────────────────────────────────

# Small helpers to write an end point of a hand-written solution.
def _city(city: str, cc: str) -> ForecastEndpoint:
    return ForecastEndpoint(level="city", city=city, country=cc)


def _site(sites: dict[str, TargetSite], facility: str) -> ForecastEndpoint:
    return ForecastEndpoint(level="target_site", target_site_id=sites[facility].id)


# One solution of a hand-written pre-opportunity, as a plain dict that _build_manual reads.
# `options` is how many route options to search for and attach (0 means leave it unrouted, used
# for Target Site ends that have no network yet). `include_target` lets the route use the planned
# cable. `shares` sets option shares by hand. comm="unknown" is read as a lease (BR-64), and the
# price basis follows the commercial construct whatever `basis` says, so `basis` here is only for
# readability.
def _sol(name, a, z, *, st="lit", bw=None, frac=None, qty=1, prot=False, comm="unknown", rfs=None, prob=1.0,
         price=None, win=None, basis="monthly", options=1, include_target=False, shares=None, architect="olivia grant"):
    return {"name": name, "a": a, "z": z, "st": st, "bw": bw, "frac": frac, "qty": qty, "prot": prot, "comm": comm,
            "rfs": rfs, "prob": prob, "price": price, "win": win, "basis": basis, "options": options,
            "target": include_target, "shares": shares, "arch": architect}


# The hand-written pre-opportunities (leads someone typed in before the CRM had them). Each one
# shows a case: a plain SD-WAN deal, a lead that looks like part of the global RFP (the note says
# to merge it once confirmed), an NDA deal, dark fibre, spectrum, Target Site ends with no route
# yet, a route over the planned cable, a probability override with a reason (BR-04), a won deal,
# and one the week-2 file merges by id.
# `close` is a quarter label. q(k) is k quarters from now. The keys are also used by HAND_CLASS
# below to give each its lead type and evidence.
def _manual_specs(today: date, sites: dict[str, TargetSite]) -> list[dict]:
    q = lambda k: _quarter_label(k, today)  # noqa: E731
    spec = lambda **kw: kw  # noqa: E731
    return [
        spec(key="sdwan", name="Quantix Software - SD-WAN backbone", customer="Quantix Software", owner="ana silva", sa="rahul mehta",
             close=q(1), prob=0.5, notes="Engineering lead confirmed budget. Simplex circuits are fine, resilience is in the SD-WAN overlay.",
             sols=[_sol("Singapore-Tokyo 10G x3 simplex", _city("Singapore", "SG"), _city("Tokyo", "JP"), bw=10, qty=3, rfs=q(2), price=3900, options=2),
                   _sol("Singapore-Hong Kong 10G x3 simplex", _city("Singapore", "SG"), _city("Hong Kong", "HK"), bw=10, qty=3, rfs=q(2), price=2800)]),
        spec(key="merge-suggest", name="Meridian Global Bank - APAC resilience (sales intel)", customer="Meridian Global Bank", owner="priya nair",
             sa="olivia grant", close=q(1), prob=0.4, notes="Sales shaped this before the RFP appeared in the CRM. Looks like part of the global RFP — merge it once confirmed.",
             sols=[_sol("Singapore-Hong Kong 100G protected", _city("Singapore", "SG"), _city("Hong Kong", "HK"), bw=100, qty=2, prot=True, rfs=q(2), price=20500, options=2, shares=[0.7, 0.3])]),
        spec(key="helix", name="Project Helix", customer="Confidential - Hyperscaler", owner="mei lin chen", sa="hiro tanaka", close=q(2), prob=0.35, nda=True,
             notes="NDA. Two diverse routes to Perth requested; customer will take the better of the two.",
             sols=[_sol("Singapore-Perth 400G protected", _city("Singapore", "SG"), _city("Perth", "AU"), bw=400, qty=4, prot=True, comm="iru", rfs=q(3), price=1_450_000, basis="one_off", options=2),
                   _sol("Singapore-Perth dark fibre pair", _city("Singapore", "SG"), _city("Perth", "AU"), st="fibre", qty=1, comm="iru", rfs=q(4), prob=0.5, price=3_900_000, basis="one_off")]),
        spec(key="df-jakarta", name="Cirrus Cloud - Singapore-Jakarta dark fibre", customer="Cirrus Cloud (Hyperscaler A)", owner="mei lin chen", sa="hiro tanaka",
             close=q(2), prob=0.45, notes="Customer wants its own fibre pair into the new Jakarta region.",
             sols=[_sol("Singapore-Jakarta dark fibre pairs", _city("Singapore", "SG"), _city("Jakarta", "ID"), st="fibre", qty=2, comm="iru", rfs=q(4), price=1_650_000, basis="one_off")]),
        spec(key="spec-tokyo-la", name="Stratus Compute - Tokyo-Los Angeles spectrum", customer="Stratus Compute (Hyperscaler B)", owner="mei lin chen", sa="rahul mehta",
             close=q(3), prob=0.3, notes="Half a fibre pair for their own optical terminals.",
             sols=[_sol("Tokyo-LA half spectrum", _city("Tokyo", "JP"), _city("Los Angeles", "US"), st="spectrum", frac=0.5, comm="iru", rfs=q(5), price=4_600_000, basis="one_off")]),
        spec(key="saigon", name="ClipWave - Ho Chi Minh City edge", customer="ClipWave", owner="tom walker", sa="olivia grant", close=q(3), prob=0.25,
             notes="Wants an edge presence in Vietnam. We have no PoP there; Saigon Hi-Tech Edge is the likely site.",
             sols=[_sol("Saigon-Hong Kong 100G x2", _site(sites, "HCM1"), _city("Hong Kong", "HK"), bw=100, qty=2, rfs=q(4), price=18300, options=0)]),
        spec(key="batam", name="Atlantic Gateway Telecom - Batam landing party", customer="Atlantic Gateway Telecom", owner="daniel kwok", sa="olivia grant",
             close=q(4), prob=0.2, notes="Carrier is considering a landing at Batam; wants onward capacity to Singapore and Hong Kong.",
             sols=[_sol("Batam-Singapore 400G x2", _site(sites, "BDP1"), _city("Singapore", "SG"), bw=400, qty=2, prot=True, rfs=q(5), price=54000, options=0),
                   _sol("Batam-Hong Kong 100G x2", _site(sites, "BDP1"), _city("Hong Kong", "HK"), bw=100, qty=2, rfs=q(5), price=17600, options=0)]),
        spec(key="java-aus", name="Equator Mobile - Jakarta-Perth via planned cable", customer="Equator Mobile", owner="ana silva", sa="rahul mehta",
             close=q(3), prob=0.3, notes="Only works if we secure rights on the planned Java-Australia Express. Pricing assumes lease terms we have not agreed.",
             sols=[_sol("Jakarta-Perth 100G x2", _city("Jakarta", "ID"), _city("Perth", "AU"), bw=100, qty=2, rfs=q(5), price=15900, options=1, include_target=True)]),
        spec(key="energy", name="Titan Energy - Perth and Darwin sites", customer="Titan Energy Group", owner="kenji sato", sa="hiro tanaka", close=q(4), prob=0.15,
             notes="City-level requirement only: sites near Perth and Darwin, no addresses yet.",
             sols=[_sol("Perth-Darwin 10G", _city("Perth", "AU"), _city("Darwin", "AU"), bw=10, qty=2, rfs=q(5), price=6200, options=0)]),
        spec(key="orion-rfp", name="Orion Consumer Brands - global network RFP (shaping)", customer="Orion Consumer Brands", owner="daniel kwok", sa="olivia grant",
             close=q(2), prob=0.5, override=(0.35, "RFP tenders 50 circuits; only about 20 are in our sweet spot, so we weigh down."),
             notes="Pre-RFP intel from the account team. Likely 5 priority corridors.",
             sols=[_sol("Singapore-Sydney 10G x4", _city("Singapore", "SG"), _city("Sydney", "AU"), bw=10, qty=4, rfs=q(3), price=7600),
                   _sol("Tokyo-Singapore 10G x2", _city("Tokyo", "JP"), _city("Singapore", "SG"), bw=10, qty=2, rfs=q(3), price=4200),
                   _sol("Hong Kong-Los Angeles 100G", _city("Hong Kong", "HK"), _city("Los Angeles", "US"), bw=100, qty=1, prot=True, rfs=q(3), prob=0.4, price=58000),
                   _sol("Sydney-Auckland 10G x2", _city("Sydney", "AU"), _city("Auckland", "NZ"), bw=10, qty=2, rfs=q(3), prob=0.6, price=3300),
                   _sol("Mumbai-Singapore 10G x2", _city("Mumbai", "IN"), _city("Singapore", "SG"), bw=10, qty=2, rfs=q(3), prob=0.6, price=5600)]),
        spec(key="merge-explicit", name="Oriental Link - Seoul-Tokyo peering (pre-opportunity)", customer="Oriental Link Carrier", owner="daniel kwok", sa="olivia grant",
             close=q(1), prob=0.5, notes="Verbal commitment before the CRM record. The week-2 CRM snapshot carries this RouteBuilder ID and merges it automatically.",
             sols=[_sol("Seoul-Tokyo 100G x2", _city("Seoul", "KR"), _city("Tokyo", "JP"), bw=100, qty=2, rfs=q(2), price=9300)], merge=True),
        spec(key="won-manual", name="Takumi Motors - Tokyo-Osaka DR (won)", customer="Takumi Motors", owner="kenji sato", sa="hiro tanaka", close=q(-1), prob=1.0,
             notes="Signed. Negotiated below target.", status="won",
             sols=[_sol("Tokyo-Osaka 10G protected", _city("Tokyo", "JP"), _city("Osaka", "JP"), bw=10, qty=1, prot=True, rfs=q(0), price=2600, win=2250)]),
        spec(key="hanoi", name="Northwind Industrial - Hanoi and Laem Chabang plants", customer="Northwind Industrial", owner="kenji sato", sa="hiro tanaka", close=q(4), prob=0.2,
             notes="Two new plants in South-East Asia, early planning.",
             sols=[_sol("Hanoi-Singapore 10G x2", _site(sites, "HAN1"), _city("Singapore", "SG"), bw=10, qty=2, rfs=q(6), price=7500, options=0),
                   _sol("Laem Chabang-Singapore 10G x2", _site(sites, "LCB1"), _city("Singapore", "SG"), bw=10, qty=2, rfs=q(6), price=6900, options=0)]),
    ]


# Relative frequency of each lead type among manual entries, and how they usually end:
# (weight, chance it reaches the CRM, chance a CRM deal from it is won, chance a non-converter is retired not lost).
# The lead type codes come from forecast/lead_taxonomy.py.
TYPE_PROFILE = {
    "rfp_prealert": (6, 0.45, 0.35, 0.7), "rfp_in_prep": (5, 0.70, 0.45, 0.6), "budgetary_quote": (5, 0.35, 0.30, 0.7),
    "stated_requirement": (8, 0.40, 0.40, 0.7), "capacity_plan": (4, 0.55, 0.55, 0.6), "workshop_trial": (3, 0.50, 0.45, 0.6),
    "contract_expiry": (6, 0.70, 0.65, 0.5), "growth": (8, 0.65, 0.75, 0.5), "migration": (4, 0.50, 0.55, 0.6),
    "winback": (2, 0.25, 0.35, 0.7), "cross_sell": (4, 0.40, 0.50, 0.7), "own_capacity": (2, 0.60, 0.70, 0.5),
    "dc_region_launch": (4, 0.30, 0.35, 0.7), "new_site": (3, 0.30, 0.40, 0.7), "outage_diversity": (1, 0.50, 0.50, 0.6),
    "dc_opening": (2, 0.20, 0.30, 0.7), "gov_programme": (1, 0.15, 0.25, 0.8), "comp_contract_expiry": (2, 0.25, 0.30, 0.7),
    "comp_capacity": (1, 0.30, 0.40, 0.7), "partner_referral": (4, 0.30, 0.35, 0.7), "carrier_swap": (2, 0.40, 0.50, 0.6),
    "public_tender": (2, 0.15, 0.20, 0.8), "rumour": (3, 0.05, 0.20, 0.9), "conference_chatter": (2, 0.08, 0.25, 0.9),
    "press_hiring": (2, 0.10, 0.25, 0.9), "whitespace": (3, 0.06, 0.30, 0.9),
}
# Evidence levels each family tends to have. A level listed twice is twice as likely.
EVIDENCE_BY_FAMILY = {
    "customer_procurement": ["confirmed_written", "confirmed_verbal", "confirmed_verbal"],
    "account_lifecycle": ["confirmed_verbal", "inference", "confirmed_written"],
    "customer_project": ["third_party", "confirmed_verbal", "inference"],
    "market_ecosystem": ["third_party", "inference"], "competitor": ["third_party", "inference", "confirmed_verbal"],
    "channel_referral": ["third_party", "confirmed_verbal"], "weak_speculative": ["rumour", "rumour", "inference"],
}
SOURCES = ["Customer CTO", "Procurement lead", "Account manager", "Partner referral", "Industry briefing", "Customer capacity pack",
           "Conference conversation", "Press release", "Existing contract record", "Technical workshop"]


# A lead type, picked at random with the weights from TYPE_PROFILE.
def _pick_type(rng: random.Random) -> str:
    codes = list(TYPE_PROFILE)
    return rng.choices(codes, weights=[TYPE_PROFILE[c][0] for c in codes])[0]


# A random classification: (type, evidence, who told us, days ago it was heard, date basis). Same
# shape as the entries in HAND_CLASS.
def _class_for(rng: random.Random, ltype: str) -> tuple:
    fam = lead.FAMILY_OF[ltype]
    return (ltype, rng.choice(EVIDENCE_BY_FAMILY[fam]), rng.choice(SOURCES), rng.randint(5, 120),
            rng.choices(lead.DATE_BASIS_CODES, weights=[3, 4, 4, 2])[0])


# `count` generated pre-opportunities for the big data set, each with one to three solutions (60 /
# 28 / 12%). Some hyperscaler ones are dark fibre. The architect on each solution is the
# account's.
def _scale_manual_specs(today: date, count: int) -> list[dict]:
    """Pre-opportunities sellers shaped before (or without) a CRM record."""
    rng = random.Random(4242)
    r = _roster()
    q = lambda k: _quarter_label(k, today)  # noqa: E731
    out = []
    for i in range(count):
        acc = rng.choices(r["accounts"], weights=r["weights"])[0]
        sols = []
        for _ in range(rng.choices([1, 2, 3], weights=[60, 28, 12])[0]):
            a, ac, z, zc, base, _w = rng.choices(SCALE_CORRIDORS, weights=[c[5] for c in SCALE_CORRIDORS])[0]
            if rng.random() < 0.5:
                a, z = z, a
            hyper = acc["segment"] == "Hyperscale & Cloud"
            bw = rng.choices([10, 100, 400], weights=[45, 45, 10] if not hyper else [10, 50, 40])[0]
            prot = rng.random() < 0.4
            qty = rng.choice([1, 2, 2, 4])
            price = _price(rng, base, bw, prot)
            if hyper and rng.random() < 0.1:
                sols.append(_sol(f"{a}-{z} dark fibre", _city(a, ac), _city(z, zc), st="fibre", qty=rng.choice([1, 2]), comm="iru",
                                 rfs=q(rng.randint(2, 7)), price=rng.choice([1.2e6, 2.4e6]), basis="one_off", options=1, architect=acc["sa"]))
            else:
                sols.append(_sol(f"{a}-{z} {bw}G{' protected' if prot else ''}", _city(a, ac), _city(z, zc), bw=bw, qty=qty, prot=prot,
                                 rfs=q(rng.randint(1, 7)), prob=rng.choice([1.0, 1.0, 0.7, 0.5]), price=price, options=rng.choice([1, 1, 2]),
                                 architect=acc["sa"]))
        ltype = _pick_type(rng)
        out.append(dict(key=f"sc{i}", cls=_class_for(rng, ltype), name=f"{acc['name']} - {sols[0]['name']}{' and more' if len(sols) > 1 else ''} (pre-opportunity)",
                        customer=acc["name"], owner=acc["owner"], sa=acc["sa"], close=q(rng.randint(0, 6)), prob=rng.choice([0.2, 0.3, 0.5, 0.6]),
                        notes=rng.choice(["Seller intel: customer has budget this year.", "From an account-plan workshop.", "Competitor is bidding too.", "Verbal interest, nothing in the CRM yet."]),
                        sols=sols, segment=acc["segment"], vertical=acc["vertical"]))
    return out


# Classification of the hand-written manual entries (spec §27): type, evidence, who told us, days ago heard, date basis.
HAND_CLASS = {
    "sdwan": ("stated_requirement", "confirmed_verbal", "Engineering lead, Quantix", 40, "customer_quarter"),
    "merge-suggest": ("rfp_in_prep", "confirmed_written", "RFP document received", 25, "hard"),
    "helix": ("capacity_plan", "confirmed_written", "Customer forecast pack", 70, "customer_quarter"),
    "df-jakarta": ("capacity_plan", "confirmed_verbal", "Cirrus regional planning lead", 33, "customer_quarter"),
    "spec-tokyo-la": ("stated_requirement", "confirmed_verbal", "Stratus network architect", 18, "estimate"),
    "saigon": ("dc_region_launch", "third_party", "Local partner in Vietnam", 55, "estimate"),
    "batam": ("dc_opening", "inference", "Account team site visit notes", 12, "placeholder"),
    "java-aus": ("outage_diversity", "third_party", "Industry briefing", 47, "estimate"),
    "energy": ("whitespace", "inference", "Account plan white-space review", 90, "placeholder"),
    "orion-rfp": ("rfp_prealert", "confirmed_verbal", "Orion procurement lead", 21, "customer_quarter"),
    "merge-explicit": ("budgetary_quote", "confirmed_written", "Email from Oriental Link", 15, "hard"),
    "won-manual": ("contract_expiry", "confirmed_written", "Existing contract record", 200, "hard"),
    "hanoi": ("press_hiring", "inference", "Job adverts for a new plant manager", 28, "placeholder"),
}


# Turns "2027-Q2" into a date in the middle of that quarter, the 15th of its middle month.
def _decision_date(close: str) -> str:
    """A date inside a quarter label like '2027-Q2' (the middle month, the 15th)."""
    y, n = close.split("-Q")
    return date(int(y), (int(n) - 1) * 3 + 2, 15).isoformat()


# The lead-classification fields of a project (BR-34, BR-35, BR-37), or an empty dict when the
# spec has none. Decision date and need-by date are both set to the middle of the close quarter. A
# competitor is filled in only for the types that ask for one. in_forecast comes from the type's
# watchlist default (BR-36), so weak and rumour-based leads start on the watchlist.
def _class_kwargs(sp: dict, today: date) -> dict:
    """Project fields for a spec's classification, or {} when it has none."""
    c = sp.get("cls") or HAND_CLASS.get(sp.get("key", ""))
    if not c:
        return {}
    ltype, evidence, source, days_ago, basis = c
    t = lead.type_of(ltype)
    competitors = sp.get("competitors") or (["Rival Net"] if t and "competitors" in t.requires else [])
    return {
        "lead_type": ltype, "lead_family": lead.FAMILY_OF[ltype], "evidence": evidence, "evidence_source": source,
        "heard_on": (today - timedelta(days=days_ago)).isoformat(), "date_basis": basis,
        "decision_date": _decision_date(sp["close"]), "need_by_date": _decision_date(sp["close"]),
        "competitors": competitors, "in_forecast": lead.default_in_forecast(ltype, evidence),
    }


# Turns the specs into saved-shape Projects. For each solution we make a ForecastSolution that
# starts as verified, by the named architect, so it counts right away (BR-18). Then ask the route
# finder for options and attach them as circuits. Protect routes are only kept for protected
# solutions.
# Pre-opportunity codes are numbered from the projects loaded so far plus the ones already made in
# this loop, so two new ones never get the same code.
def _build_manual(specs: list[dict], finder: auto_enrich.RouteFinder, projects_so_far: list[Project], note: list[str]) -> list[Project]:
    out: list[Project] = []
    today = date.today().isoformat()
    now = today + "T00:00:00Z"
    for sp in specs:
        pid = PREFIX + uuid.uuid4().hex[:8]
        sols: list[ForecastSolution] = []
        circuits: list[ProjectCircuit] = []
        for s in sp["sols"]:
            sid = f"sol-{uuid.uuid4().hex[:8]}"
            sols.append(ForecastSolution(
                solution_id=sid, name=s["name"], a_end=s["a"], z_end=s["z"], service_type=s["st"], bandwidth_gbps=s["bw"],
                spectrum_fraction=s["frac"], quantity=s["qty"], protected=s["prot"], commercial=s["comm"], rfs_quarter=s["rfs"],
                probability=s["prob"], target_price=s["price"], win_price=s["win"], price_basis=s["basis"], enrichment="verified",
                verified_by=s["arch"], verified_at=now))
            if not s["options"]:
                continue
            prop = {"a_end": {"endpoint": s["a"].model_dump()}, "z_end": {"endpoint": s["z"].model_dump()},
                    "protected": s["prot"], "systems_hint": []}
            # Ask for at least two candidates, then keep the first `options` of them below. When
            # the solution is meant to use the planned cable, keep only routes that really do
            # cross a target segment. If none do, say so in the notes instead of failing.
            found = finder.options(prop, limit=max(2, s["options"]), include_target=s["target"])
            if s["target"]:
                found = [o for o in found if any(seg.get("ownership") == "target" for seg in o["route_snapshot"].get("segments", []))]
                if not found:
                    note.append(f"'{sp['name']}': no route over the planned Prospective Cable was found.")
            for k, opt in enumerate(found[:s["options"]]):
                # An explicit share marks the option as hand-set (share_overridden).
                share = s["shares"][k] if s["shares"] and k < len(s["shares"]) else None
                circuits.append(ProjectCircuit(
                    circuit_id=uuid.uuid4().hex[:8], solution_id=sid, order=len(circuits), label=opt["label"],
                    search_label=opt["search_label"], route_snapshot=opt["route_snapshot"],
                    protect_route_snapshot=opt["protect_route_snapshot"] if s["prot"] else None,
                    share=share, share_overridden=share is not None))
        override = sp.get("override")
        cls = _class_kwargs(sp, date.today())
        # `{"in_forecast": True, **cls}`: a classified lead can override in_forecast (watchlist
        # leads are False), and everything else starts in the forecast. crm_probability on a
        # pre-opportunity is the creator's own estimate (BR-04).
        p = Project(
            id=pid, name=sp["name"], customer=sp["customer"], owner=sp["owner"], solution_architect=sp["sa"],
            segment=sp.get("segment") or classify(sp["customer"])[0], vertical=sp.get("vertical") or classify(sp["customer"])[1],
            close_quarter=sp["close"], crm_probability=sp["prob"], notes=sp["notes"], nda=sp.get("nda", False),
            probability_override=override[0] if override else None,
            probability_override_reason=override[1] if override else None,
            status=sp.get("status", "open"), source="pre_opportunity", visibility="confidential",
            pre_opportunity_id=logic.next_pre_opportunity_id([*projects_so_far, *out]),
            solutions=sols, circuits=circuits, created_at=today, updated_at=today, **{"in_forecast": True, **cls})
        out.append(p)
    return out


# ── History: how earlier signals ended (feeds the conversion analytics) ──────

# How often each reason is picked when an earlier signal was closed out without being won. See
# BR-39.
RETIRE_WEIGHTS = {"went_to_competitor": 4, "cancelled": 3, "timing_slipped": 3, "no_longer_relevant": 2, "duplicate": 1}


# Earlier leads with a known outcome, so the conversion and win-rate analytics (BR-40, lead_stats)
# have something to measure. Every one is in_forecast False, so none of them adds demand.
# For each: either it reached the CRM (a stub CRM deal, won or lost, plus the pre-opportunity
# marked merged into it) or it did not (retired or lost, with a reason). TYPE_PROFILE says how
# likely each type is to convert, win and be retired rather than lost.
def _history(today: date, count: int) -> list[Project]:
    """Earlier manual signals with an outcome: retired or lost (with a reason),
    or merged into a CRM opportunity that was then won, lost or is in progress.
    CRM stubs for the converted ones carry ids that clear() recognises."""
    rng = random.Random(9090)
    r = _roster()
    out: list[Project] = []
    n_crm = 0
    for i in range(count):
        ltype = _pick_type(rng)
        _w, p_conv, p_win, p_retire = TYPE_PROFILE[ltype]
        acc = rng.choices(r["accounts"], weights=r["weights"])[0]
        ltype_t = lead.type_of(ltype)
        evidence = rng.choice(EVIDENCE_BY_FAMILY[lead.FAMILY_OF[ltype]])
        heard = today - timedelta(days=rng.randint(60, 520))
        base = dict(
            id=f"{PREFIX}hist-{i:04d}", name=f"{acc['name']} - earlier signal ({ltype_t.label})", customer=acc["name"],
            owner=acc["owner"], solution_architect=acc["sa"], segment=acc["segment"], vertical=acc["vertical"],
            source="pre_opportunity", pre_opportunity_id=f"PRE-{heard.year}-H{i:04d}", in_forecast=False,
            lead_type=ltype, lead_family=lead.FAMILY_OF[ltype], evidence=evidence, evidence_source=rng.choice(SOURCES),
            heard_on=heard.isoformat(), date_basis="estimate", competitors=["Rival Net"] if "competitors" in ltype_t.requires else [],
            created_at=heard.isoformat(), crm_probability=rng.choice([0.2, 0.3, 0.5]),
        )
        roll = rng.random()
        # Reached the CRM. The stub is always won or lost, never open: an open stub would show up
        # as "absent" in the week-2 import. Its opportunity id has the 0068s...SIM shape so
        # clear() finds it. The pre-opportunity code is the normal shape with an H before the
        # number.
        if roll < p_conv:                               # reached the CRM
            n_crm += 1
            closed = heard + timedelta(days=rng.randint(20, 160))
            state = rng.random()
            status = "won" if state < p_win else "lost"   # decided: an open stub would show up as "absent" in the week-2 import
            crm_id = f"{PREFIX}hist-crm-{n_crm:04d}"
            out.append(Project(id=crm_id, name=f"{acc['name']} - history ({status})", customer=acc["name"], owner=acc["owner"],
                               solution_architect=acc["sa"], segment=acc["segment"], vertical=acc["vertical"], source="crm",
                               opportunity_id=f"0068s{9000000 + n_crm:07d}SIM", status=status, in_forecast=False, close_quarter=None,
                               lead_type=ltype, lead_family=lead.FAMILY_OF[ltype], evidence=evidence, heard_on=heard.isoformat(),
                               created_at=closed.isoformat(), updated_at=closed.isoformat(), pre_opportunity_id=base["pre_opportunity_id"]))
            # absorbed_into_crm is the reason reserved for merges (BR-39).
            out.append(Project(**base, status="merged", merged_into=crm_id, retired_reason="absorbed_into_crm",
                               retired_on=closed.isoformat(), updated_at=closed.isoformat()))
        else:
            when = heard + timedelta(days=rng.randint(30, 300))
            reason = rng.choices(list(RETIRE_WEIGHTS), weights=list(RETIRE_WEIGHTS.values()))[0]
            retired = rng.random() < p_retire
            out.append(Project(**base, status="retired" if retired else "lost", retired_reason=reason,
                               retired_on=when.isoformat(), updated_at=when.isoformat(),
                               notes=f"Closed out ({'retired' if retired else 'lost'}): {reason.replace('_', ' ')}"))
    return out


# ── Market intel ─────────────────────────────────────────────────────────────

# Invented rivals for the intel records.
COMPETITORS = ["Rival Net", "Southern Pacific Carrier", "Orient Backbone", "Pacific Wholesale", "Meridian Fibre", "Atlas Transit"]
# Templates for market intel. The braces are filled in by _intel_records: {c} competitor, {a} and
# {z} the cities, {cust} a customer, {cc} a country code. Intel is qualitative, it has no quantity
# and never counts as demand (BR-42).
INTEL_TEMPLATES = [  # (type, title, impact, kind of places, summary)
    ("comp_pricing", "{c} cuts {a}-{z} 100G pricing", "price_pressure", "pair", "Wholesale price reported roughly 15% lower for 3-year terms."),
    ("comp_win_loss", "{c} wins {cust}", "threat", "customer", "Customer moved its APAC network to {c}; our circuits are up for review."),
    ("comp_exit", "{c} exits the {a} market", "opportunity", "city", "Selling its terrestrial assets; customers will need a new supplier."),
    ("comp_capacity", "{c} short of capacity {a}-{z}", "opportunity", "pair", "Customers were told lead times of 9+ months."),
    ("comp_contract_expiry", "{c} contract at {cust} expires", "opportunity", "customer", "Incumbent term ends next year; renewal not yet tendered."),
    ("new_cable", "New cable system {a}-{z} announced", "threat", "pair", "Consortium formed; RFS expected in two years. Capacity to buy, or price pressure to meet."),
    ("dc_opening", "New data-centre campus opens in {a}", "more_demand", "city", "First phase of a hyperscale campus; operators are asking about backhaul."),
    ("regulatory", "{cc} data-localisation rule takes effect", "more_demand", "country", "Local hosting required for regulated sectors; demand to move workloads in-country."),
    ("gov_programme", "{cc} national connectivity programme funded", "more_demand", "country", "Tender window expected this year."),
    ("rumour", "Talk of a new region launch in {a}", "neutral", "city", "Heard at a conference; no confirmation."),
    ("conference_chatter", "{cust} said to be reviewing its carriers", "neutral", "customer", "Second-hand from a conference conversation."),
]


# Makes `count` intel records by going round the templates, with random places, customers and
# dates. A data-centre opening points at a Target Site instead of a city when its record number
# divides by 3. Only some types get an effective date, and status is mostly open, with some
# actioned or expired.
def _intel_records(today: date, count: int, sites: dict[str, TargetSite]) -> list[MarketIntel]:
    rng = random.Random(1212)
    r = _roster()
    out: list[MarketIntel] = []
    corridor = [c[:4] for c in SCALE_CORRIDORS]
    for i in range(count):
        ltype, title, impact, where, summary = INTEL_TEMPLATES[i % len(INTEL_TEMPLATES)]
        a, ac, z, zc = rng.choice(corridor)
        cust = rng.choice(r["accounts"])["name"]
        comp = rng.choice(COMPETITORS)
        places: list[ForecastEndpoint] = []
        if where == "pair":
            places = [ForecastEndpoint(level="city", city=a, country=ac), ForecastEndpoint(level="city", city=z, country=zc)]
        elif where in ("city", "country"):
            places = [ForecastEndpoint(level="city", city=a, country=ac)]
        if ltype == "dc_opening" and i % 3 == 0 and sites:
            site = rng.choice(list(sites.values()))
            places = [ForecastEndpoint(level="target_site", target_site_id=site.id)]
        t = lead.type_of(ltype)
        evidence = rng.choice(EVIDENCE_BY_FAMILY[lead.FAMILY_OF[ltype]])
        heard = today - timedelta(days=rng.randint(2, 200))
        fmt = dict(c=comp, a=a, z=z, cust=cust, cc=ac)
        status = rng.choices(["open", "actioned", "expired"], weights=[7, 2, 2])[0]
        out.append(MarketIntel(
            id=f"{PREFIX}int-{i + 1:04d}", title=title.format(**fmt), family=lead.FAMILY_OF[ltype], type=ltype,
            summary=summary.format(**fmt), evidence=evidence, evidence_source=rng.choice(SOURCES), heard_on=heard.isoformat(),
            effective_date=(today + timedelta(days=rng.randint(30, 700))).isoformat() if ltype in ("new_cable", "regulatory", "comp_contract_expiry", "dc_opening") else None,
            date_basis=rng.choice(["hard", "estimate", "customer_quarter"]) if ltype in ("new_cable", "regulatory") else None,
            impact=impact, competitors=[comp] if "competitors" in t.requires else [], customers=[cust] if where == "customer" else [],
            places=places, system_ids=[], status=status, created_by=rng.choice(r["sellers"]),
            created_at=heard.isoformat() + "T00:00:00Z", updated_at=heard.isoformat() + "T00:00:00Z"))
    return out


# ── Load / clear ─────────────────────────────────────────────────────────────

# Creates the whole simulation. Order matters. The network additions come first, because the route
# finder is built from the segments and systems as they are at that moment, so the planned cable
# has to exist by then. The week-1 file is imported next, through run_import, so the deals exist
# before the manual ones are built (their pre-opportunity codes are numbered from what is already
# there). History and intel follow. The last three steps need the imported deals to exist: mark
# some as verified, link the RFP, set win prices on won deals.
# Any error here is caught by api/forecast_sample.py, which calls clear().
def load(viewer: Viewer, run_import, today: Optional[date] = None, progress=None, scale: bool = False) -> dict:
    """Create the simulation. `run_import(viewer, filename, content, confirmed,
    id_prefix, finder)` is the CRM import (passed in to avoid importing the API
    layer here). `progress(stage, finder)` is told what is happening. `scale`
    loads ~3,000 CRM opportunities, 100 sellers and 50 architects instead of
    the ~65-deal demo set."""
    today = today or date.today()
    say = progress or (lambda stage, finder=None: None)
    notes: list[str] = []
    say("Adding Target Sites, the planned Prospective Cable and design capacities")
    _add_network(notes)
    sites = _add_sites(notes)
    nodes = load_nodes()
    _add_aliases(nodes)
    _add_builds(today)
    finder = auto_enrich.RouteFinder(nodes, {s.id: s for s in load_target_sites()}, load_segments(), load_systems(),
                                     cache=_ROUTE_CACHE)

    # Only for the progress message. 53 is the small set: the 29 hand-written deals plus 24
    # generated.
    deals = SCALE_DEALS if scale else 53
    say(f"Importing the week-1 CRM snapshot ({deals:,} opportunities) and auto-enriching it (a route search per distinct corridor)", finder)
    filename, content = snapshot(1, today, scale=scale)
    batch = run_import(viewer, filename, content, {}, PREFIX, finder)

    say("Building the manual pre-opportunities", finder)
    specs = _manual_specs(today, sites) + (_scale_manual_specs(today, SCALE_PRE_OPPS) if scale else [])
    projects = _build_manual(specs, finder, load_projects(), notes)
    upsert_projects(projects)

    say("Adding earlier signals (how past leads ended) and market intel", finder)
    upsert_projects(_history(today, 420 if scale else 40))
    site_lookup = {st.id: st for st in load_target_sites()}
    for rec in _intel_records(today, 70 if scale else 14, site_lookup):
        upsert_forecast_doc("forecast_intel", rec)

    say("Verifying some deals, linking the RFP, setting win prices", finder)
    _verify_some(scale)
    _link_rfp()
    _set_win_prices()
    counts = _counts()
    # The summary the page shows. Lists in the import batch are turned into counts.
    return {"batch": {k: (v if not isinstance(v, list) else len(v)) for k, v in batch.items()}, "manual": len(projects),
            "target_sites": len(sites), "notes": notes, "route_searches": finder.searches, "scale": scale, **counts}


# The sample CRM deals by name, for the steps that look up a named deal.
def _crm_by_name() -> dict[str, Project]:
    return {p.name: p for p in _sim_projects() if p.source == "crm"}


# Marks part of the pipeline as already verified by an architect, so the demo shows all levels at
# once. The named deals are always verified. At scale, about 40% of the rest that read as
# auto_high are too. The choice comes from an md5 of the id, not random(), so a reload picks the
# same ones. md5 is only used as a stable shuffle here.
def _verify_some(scale: bool = False) -> None:
    """Simulated architects have already verified part of the pipeline: the
    named demo deals, and at scale about 40% of the high-confidence readings."""
    named = {
        "Cirrus Cloud - Trans-Pacific Capacity Hong Kong-LA", "Stratus Compute - Dark fibre pair Singapore-Hong Kong",
        "StreamVista - APAC CDN backbone", "Harbor & Vale - Low-latency market data Hong Kong-Tokyo",
        "Meridian Global Bank - Global Network Services RFP 2027", "Equator Mobile - Auckland backhaul upgrade",
        "Takumi Motors - Global ERP backbone", "Kestrel Insurance - Sydney-Melbourne 10G (won)",
    }
    now = date.today().isoformat() + "T00:00:00Z"
    changed = []
    for p in _sim_projects():
        if p.source != "crm":
            continue
        pick = p.name in named
        if scale and not pick and logic.enrichment_status(p) == "auto_high":
            pick = int(hashlib.md5(p.id.encode(), usedforsecurity=False).hexdigest(), 16) % 100 < 40
        if not pick:
            continue
        sols = [s.model_copy(update={"enrichment": "verified", "verified_by": p.solution_architect or "olivia grant", "verified_at": now})
                for s in p.solutions]
        changed.append(p.model_copy(update={"solutions": sols}))
    upsert_projects(changed)


# Links the three Meridian RFP bids into one group, so the shared circuits count once (100% to the
# direct bid, 0% to the two partner bids, BR-08). If one of the three is missing the step is
# skipped.
def _link_rfp() -> None:
    crm = _crm_by_name()
    direct = crm.get("Meridian Global Bank - Global Network Services RFP 2027")
    p1 = crm.get("Pacifica Telecom - Meridian Bank GNS RFP (partner bid)")
    p2 = crm.get("Oriental Link - Meridian Bank GNS RFP (partner bid)")
    if not (direct and p1 and p2):
        return
    # Imported here, not at the top, to keep this module free of the API layer when it loads.
    # run_import is passed into load() for the same reason.
    from ..api.forecast_groups import _apply_defaults
    group = LinkedGroup(id=PREFIX + uuid.uuid4().hex[:8], name="Meridian Global Bank GNS RFP", created_by=SEED_USER,
                        created_at=date.today().isoformat() + "T00:00:00Z",
                        notes="One RFP, bid directly and by two carrier partners. Counts once (100/0/0).",
                        members=[LinkedMember(opportunity_id=direct.id, role="direct"),
                                 LinkedMember(opportunity_id=p1.id, role="indirect", partner="Pacifica Telecom"),
                                 LinkedMember(opportunity_id=p2.id, role="indirect", partner="Oriental Link Carrier")])
    projects = {p.id: p for p in load_projects()}
    upsert_projects(_apply_defaults(group, projects, set()))
    upsert_forecast_doc("forecast_linked_groups", group)


# Gives each won deal a win price of 93% of its target price, rounded to tens, so there is a gap
# between target and win to show. A solution with no target price gets none.
def _set_win_prices() -> None:
    changed = []
    for p in _sim_projects():
        if p.source == "crm" and p.status == "won":
            sols = [s.model_copy(update={"win_price": round((s.target_price or 0) * 0.93, -1) or None}) for s in p.solutions]
            changed.append(p.model_copy(update={"solutions": sols}))
    upsert_projects(changed)


# How many sample CRM deals and pre-opportunities exist, and how the open, in-forecast ones split
# by enrichment level. Used by the status call and the load result.
def _counts() -> dict:
    ps = _sim_projects()
    levels: dict[str, int] = {}
    for p in ps:
        if p.status == "open" and p.in_forecast:
            lvl = logic.enrichment_status(p)
            levels[lvl] = levels.get(lvl, 0) + 1
    return {"crm_deals": sum(1 for p in ps if p.source == "crm"), "pre_opportunities": sum(1 for p in ps if p.source == "pre_opportunity"),
            "by_enrichment": levels}


# Removes everything the simulation made, found by the tags (see the header). Safe to call when
# nothing is loaded.
def clear() -> dict:
    removed = {"projects": 0, "target_sites": 0, "segments": 0, "systems": 0, "alias_rules": 0, "groups": 0, "imports": 0, "intel": 0}
    # Sample ids, plus CRM deals a later sample snapshot (week 2) created.
    # Projects: our sim- ids, plus CRM deals that a downloaded week-2 file created when someone
    # imported it (their ids have no prefix, so they are found by the 0068s...SIM shape).
    ids = [p.id for p in load_projects()
           if p.id.startswith(PREFIX) or ((p.opportunity_id or "").startswith("0068s") and (p.opportunity_id or "").endswith("SIM"))]
    removed["projects"] = delete_projects(ids)
    for s in load_target_sites():
        if s.created_by == SEED_USER:
            delete_target_site_row(s.id)
            removed["target_sites"] += 1
    # The segment's capacity row goes first, then the segment itself.
    for seg in load_segments():
        if seg.id.startswith("SIM-"):
            delete_capacity_row(seg.id)
            delete_segment_row(seg.id)
            removed["segments"] += 1
    # Our own SIM- systems are deleted. For the others, the design capacity we set is put back to
    # blank, but only where it still equals our value.
    for sy in load_systems():
        if sy.id.startswith("SIM-"):
            delete_system_row(sy.id)
            removed["systems"] += 1
        elif sy.design_capacity_per_fp_t == DESIGN_FP_T.get(sy.id, DESIGN_FP_DEFAULT_T):
            upsert_system(sy.model_copy(update={"design_capacity_per_fp_t": None}))
    # Simulated future builds are tagged by who made them.
    for b in load_forecast_docs("future_builds", FutureBuild):
        if b.updated_by == SEED_USER:
            delete_forecast_doc("future_builds", b.id)
            removed["builds"] = removed.get("builds", 0) + 1
    # The remaining document tables: delete anything whose id starts with the prefix.
    for table, model, key in (("forecast_alias_rules", AliasRule, "alias_rules"), ("forecast_linked_groups", LinkedGroup, "groups"),
                              ("forecast_imports", CrmImportBatch, "imports"), ("forecast_intel", MarketIntel, "intel")):
        for doc in load_forecast_docs(table, model):
            if doc.id.startswith(PREFIX):
                delete_forecast_doc(table, doc.id)
                removed[key] += 1
    return removed
