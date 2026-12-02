# ─────────────────────────────────────────────────────────────────────────────
# forecast/sample_data.py — simulated demand for trying out Demand Forecasting.
#
# EVERYTHING here is fictional. Customers are invented names for general
# sectors (BFSI, manufacturing, technology, carrier, OTT, hyperscaler,
# multinational); people, opportunity ids and prices are made up.
#
# Loading creates, all tagged so they can be removed in one go:
#   * Target Sites (created_by "sample-data") for greenfield data-centre campuses
#   * a planned Target Cable (system/segments with ids "SIM-…", ownership target)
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
# ─────────────────────────────────────────────────────────────────────────────
import csv
import io
import random
import uuid
from datetime import date, timedelta
from typing import Optional

from ..data_loader import (
    delete_capacity_row, delete_forecast_doc, delete_project_row, delete_segment_row, delete_system_row,
    delete_target_site_row, load_forecast_docs, load_nodes, load_projects, load_segments,
    load_systems, load_target_sites, upsert_forecast_doc, upsert_project, upsert_segment, upsert_system,
    upsert_target_site,
)
from ..models import (
    AliasRule, CableSegment, CableSystem, CrmImportBatch, ForecastEndpoint, ForecastSolution, LinkedGroup,
    LinkedMember, Ownership, Project, ProjectCircuit, TargetSite,
)
from . import auto_enrich, logic
from .logic import haversine_km
from .access import Viewer

PREFIX = "sim-"
SEED_USER = "sample-data"

# ── The cast ─────────────────────────────────────────────────────────────────

OWNERS = ["priya nair", "daniel kwok", "mei lin chen", "tom walker", "ana silva", "kenji sato"]
ARCHITECTS = ["hiro tanaka", "olivia grant", "rahul mehta"]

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
DESIGN_FP_T = {"SMW3": 0.3, "AJC": 2.0, "AAG": 2.5, "SMW4": 4.0, "EAC": 4.0, "C2C": 5.0, "APG": 10.0, "TERRESTRIAL": 20.0}
DESIGN_FP_DEFAULT_T = 16.0

# City-pair corridors: (A, A country, Z, Z country, monthly price of 100G in USD).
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
TARGET_SITES = [
    ("JB1 Hyperscale Campus", "JB1", "Simcore Data Centres", "Johor Bahru", "MY", 1.4927, 103.7414,
     "Three hyperscalers are building here; today everything is backhauled to Singapore."),
    ("Batam Digital Park", "BDP1", "Simcore Data Centres", "Batam", "ID", 1.0456, 104.0305, "Landing-party interest from two carriers."),
    ("Cikarang Cloud Campus", "CKR2", "Nusantara Sim DC", "Cikarang", "ID", -6.3064, 107.1722, "East of Jakarta; Cloud region launch next year."),
    ("Saigon Hi-Tech Edge", "HCM1", "Delta Sim Edge", "Ho Chi Minh City", "VN", 10.8231, 106.6297, "OTT edge cache demand; no on-net presence in Vietnam."),
    ("Hanoi Northern Hub", "HAN1", "Delta Sim Edge", "Hanoi", "VN", 21.0285, 105.8542, "Manufacturing cluster; two RFPs mention it."),
    ("Laem Chabang Gateway", "LCB1", "Gulf Sim Facilities", "Chonburi", "TH", 13.0827, 100.8830, "Eastern seaboard industrial estate."),
]

ALIAS_RULES = [("SGDC1", "pop", "SGCL"), ("TYO", None, None), ("PERTH CBD", "city", "Perth")]


# ── Date helpers ─────────────────────────────────────────────────────────────

def _quarter_start(offset: int, today: date) -> date:
    idx = today.year * 4 + (today.month - 1) // 3 + offset
    return date(idx // 4, (idx % 4) * 3 + 1, 1)


def _close(offset: int, today: date, rng: random.Random) -> str:
    return (_quarter_start(offset, today) + timedelta(days=rng.randint(10, 80))).isoformat()


def _quarter_label(offset: int, today: date) -> str:
    d = _quarter_start(offset, today)
    return f"{d.year}-Q{(d.month - 1) // 3 + 1}"


# ── CRM snapshot generation ──────────────────────────────────────────────────

COLUMNS = ["Opportunity ID", "Opportunity Name", "Account Name", "Opportunity Owner", "Solution Architect", "Stage",
           "Probability (%)", "Forecast Category", "Close Date", "Created Date", "Type", "Lead Source", "Amount",
           "Next Step", "Description", "Product", "A-End", "Z-End", "Bandwidth", "Quantity", "Term (months)",
           "Required Date", "Target Price", "NDA", "RouteBuilder ID"]

STAGE_PROB = {"Prospecting": 10, "Qualification": 20, "Needs Analysis": 30, "Proposal/Price Quote": 50,
              "Negotiation/Review": 75, "Closed Won": 100, "Closed Lost": 0}
STAGE_CATEGORY = {"Prospecting": "Pipeline", "Qualification": "Pipeline", "Needs Analysis": "Pipeline",
                  "Proposal/Price Quote": "Best Case", "Negotiation/Review": "Commit", "Closed Won": "Closed",
                  "Closed Lost": "Omitted"}


def _sf_id(n: int) -> str:
    """A 15-character Salesforce-style opportunity id."""
    return f"0068s{n:07d}SIM"


def _line(product: str, a: str, z: str, bw: str = "", qty: int = 1, term: int = 36, price: Optional[float] = None,
          rfs: str = "") -> dict:
    return {"Product": product, "A-End": a, "Z-End": z, "Bandwidth": bw, "Quantity": str(qty),
            "Term (months)": str(term), "Required Date": rfs, "Target Price": f"{price:.0f}" if price else ""}


def _lit(a: str, z: str, bw: int, qty: int, protected: bool, price: float, term: int = 36, rfs: str = "") -> dict:
    prot = "Protected" if protected else "Unprotected"
    return _line(f"Wavelength {bw}G - {prot}", a, z, f"{bw}G", qty, term, price, rfs)


def _price(rng: random.Random, base_100g: float, bw: int, protected: bool) -> float:
    """Monthly price per circuit: scales sub-linearly with size, +45% protected."""
    p = base_100g * (bw / 100) ** 0.82 * (1.45 if protected else 1.0) * rng.uniform(0.72, 1.28)
    return round(p, -2)


def _hand_deals(today: date, rng: random.Random) -> list[dict]:
    """The deals that each show off one feature."""
    q = lambda k: _quarter_label(k, today)  # noqa: E731
    deals: list[dict] = []

    def add(name, account, owner, sa, stage, prob, offset, desc, lines=(), nda=False, typ="New Business", amount=0, step=""):
        deals.append({"name": name, "account": account, "owner": owner, "sa": sa, "stage": stage, "prob": prob,
                      "offset": offset, "desc": desc, "lines": list(lines), "nda": nda, "type": typ,
                      "amount": amount, "step": step, "source": rng.choice(["Partner", "RFP portal", "Referral", "Inbound", "Event"])})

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


def _bulk_deals(today: date, rng: random.Random, count: int) -> list[dict]:
    """Generated pipeline on the busy corridors, with a spread of prices."""
    out = []
    accounts = [(sector, name) for sector, names in SECTORS.items() for name in names if sector != "Hyperscaler"]
    for i in range(count):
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


def _all_crm_deals(today: date) -> list[dict]:
    rng = random.Random(20260)
    deals = _hand_deals(today, rng) + _bulk_deals(today, rng, 24)
    for n, d in enumerate(deals, start=1):
        d["id"] = _sf_id(n)
    return deals


def _rows(deals: list[dict], today: date, rb_ids: Optional[dict[str, str]] = None) -> list[dict]:
    rows = []
    rb_ids = rb_ids or {}
    rng = random.Random(7)
    for d in deals:
        base = {
            "Opportunity ID": d["id"], "Opportunity Name": d["name"], "Account Name": d["account"],
            "Opportunity Owner": d["owner"], "Solution Architect": d["sa"], "Stage": d["stage"],
            "Probability (%)": str(max(0, min(100, d["prob"]))), "Forecast Category": STAGE_CATEGORY[d["stage"]],
            "Close Date": _close(d["offset"], today, random.Random(d["id"])),
            "Created Date": (today - timedelta(days=rng.randint(20, 240))).isoformat(), "Type": d["type"],
            "Lead Source": d["source"], "Amount": str(d["amount"]), "Next Step": d["step"], "Description": d["desc"],
            "NDA": "Yes" if d["nda"] else "No", "RouteBuilder ID": rb_ids.get(d["id"], ""),
        }
        for line in d["lines"] or [{}]:
            rows.append({**{c: "" for c in COLUMNS}, **base, **line})
    return rows


def _csv(rows: list[dict]) -> bytes:
    out = io.StringIO()
    w = csv.DictWriter(out, fieldnames=COLUMNS, quoting=csv.QUOTE_ALL)
    w.writeheader()
    w.writerows(rows)
    return out.getvalue().encode("utf-8-sig")


def snapshot(week: int, today: Optional[date] = None, pre_codes: Optional[dict[str, str]] = None) -> tuple[str, bytes]:
    """(filename, CSV bytes) of the simulated weekly CRM export. Week 2 moves
    a few deals along, drops some, adds new ones, and carries the RouteBuilder
    ID of a pre-opportunity (pre_codes["merge"]) so it merges on import."""
    today = today or date.today()
    deals = _all_crm_deals(today)
    if week >= 2:
        by_name = {d["name"]: d for d in deals}
        w2_rng = random.Random(99)
        for d in deals:
            if d["stage"] in ("Closed Won", "Closed Lost"):
                continue
            if w2_rng.random() < 0.22:
                d["prob"] = max(5, min(95, d["prob"] + w2_rng.choice([-15, -10, 10, 15, 20])))
        by_name["Equator Mobile - Auckland backhaul upgrade"].update(stage="Closed Won", prob=100)
        by_name["Vertex Cloud Software - SaaS PoP expansion"].update(stage="Closed Lost", prob=0)
        by_name["Cirrus Cloud - Trans-Pacific Capacity Hong Kong-LA"].update(prob=90)
        by_name["Globex Pharma - APAC lab interconnect"].update(
            desc="Customer needs connectivity between labs in Singapore and Tokyo. Sized at 2 x 10G protected.")
        dropped = {"Atlas Reinsurance - DR link Sydney-Melbourne", "Brightline Logistics - Network modernisation",
                   "Northwind Industrial - Shanghai plant link"}
        deals = [d for d in deals if d["name"] not in dropped]
        rng = random.Random(31)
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
        deals += extra
        rb = {}
        if pre_codes and pre_codes.get("merge"):
            rb[extra[0]["id"]] = pre_codes["merge"]
        return f"crm-snapshot-week2-{today.isoformat()}.csv", _csv(_rows(deals, today, rb))
    return f"crm-snapshot-week1-{today.isoformat()}.csv", _csv(_rows(deals, today))


# ── Network additions ────────────────────────────────────────────────────────

def _sim_projects() -> list[Project]:
    return [p for p in load_projects() if p.id.startswith(PREFIX)]


def is_loaded() -> bool:
    return bool(_sim_projects())


def _pick_node(city: str, country: str, nodes, connected: set):
    pool = [n for n in nodes if (n.city or "").lower() == city.lower() and n.country == country and n.id in connected]
    pool.sort(key=lambda n: str(getattr(n.type, "value", n.type)) != "landing_station")
    return pool[0] if pool else None


def _add_network(note: list[str]) -> None:
    for sy in load_systems():
        if sy.design_capacity_per_fp_t is None and not sy.id.startswith("SIM-"):
            upsert_system(sy.model_copy(update={"design_capacity_per_fp_t": DESIGN_FP_T.get(sy.id, DESIGN_FP_DEFAULT_T)}))
    nodes, segments = load_nodes(), load_segments()
    connected = {x for s in segments for x in (s.start_node_id, s.end_node_id)}
    a, b = _pick_node("Jakarta", "ID", nodes, connected), _pick_node("Perth", "AU", nodes, connected)
    if a and b and not any(s.id == "SIM-TGT-JKT-PER" for s in segments):
        upsert_system(CableSystem(id="SIM-TGT-JAVA", name="Java-Australia Express (planned, no rights)",
                                  description="Simulated planned cable we hold no rights on — a Target Cable.",
                                  design_capacity_per_fp_t=24.0))
        km = haversine_km(a.lat, a.lng, b.lat, b.lng) * 1.25
        upsert_segment(CableSegment(id="SIM-TGT-JKT-PER", name="Java-Australia Express Jakarta-Perth", system_id="SIM-TGT-JAVA",
                                    start_node_id=a.id, end_node_id=b.id, type="wet", length_km=round(km), reliability=0.9995,
                                    cost_weight=1, ownership=Ownership.target, latency=round(km / 200, 2)))
    else:
        note.append("Target Cable not created (Jakarta or Perth has no cable landing).")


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


def _add_aliases(nodes) -> None:
    ids = {n.id for n in nodes}
    for pattern, kind, target in ALIAS_RULES:
        if kind == "pop" and target in ids:
            rule = AliasRule(id=PREFIX + uuid.uuid4().hex[:8], pattern=pattern, kind="endpoint",
                             endpoint=ForecastEndpoint(level="pop", node_id=target), created_by=SEED_USER)
        elif kind == "city":
            rule = AliasRule(id=PREFIX + uuid.uuid4().hex[:8], pattern=pattern, kind="endpoint",
                             endpoint=ForecastEndpoint(level="city", city=target, country="AU"), created_by=SEED_USER)
        elif kind is None:
            rule = AliasRule(id=PREFIX + uuid.uuid4().hex[:8], pattern=pattern, kind="ignore", created_by=SEED_USER)
        else:
            continue
        upsert_forecast_doc("forecast_alias_rules", rule)


# ── Manual pre-opportunities ─────────────────────────────────────────────────

def _city(city: str, cc: str) -> ForecastEndpoint:
    return ForecastEndpoint(level="city", city=city, country=cc)


def _site(sites: dict[str, TargetSite], facility: str) -> ForecastEndpoint:
    return ForecastEndpoint(level="target_site", target_site_id=sites[facility].id)


def _sol(name, a, z, *, st="lit", bw=None, frac=None, qty=1, prot=False, comm="unknown", rfs=None, prob=1.0,
         price=None, win=None, basis="monthly", options=1, include_target=False, shares=None, architect="olivia grant"):
    return {"name": name, "a": a, "z": z, "st": st, "bw": bw, "frac": frac, "qty": qty, "prot": prot, "comm": comm,
            "rfs": rfs, "prob": prob, "price": price, "win": win, "basis": basis, "options": options,
            "target": include_target, "shares": shares, "arch": architect}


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
            found = finder.options(prop, limit=max(2, s["options"]), include_target=s["target"])
            if s["target"]:
                found = [o for o in found if any(seg.get("ownership") == "target" for seg in o["route_snapshot"].get("segments", []))]
                if not found:
                    note.append(f"'{sp['name']}': no route over the planned Target Cable was found.")
            for k, opt in enumerate(found[:s["options"]]):
                share = s["shares"][k] if s["shares"] and k < len(s["shares"]) else None
                circuits.append(ProjectCircuit(
                    circuit_id=uuid.uuid4().hex[:8], solution_id=sid, order=len(circuits), label=opt["label"],
                    search_label=opt["search_label"], route_snapshot=opt["route_snapshot"],
                    protect_route_snapshot=opt["protect_route_snapshot"] if s["prot"] else None,
                    share=share, share_overridden=share is not None))
        override = sp.get("override")
        p = Project(
            id=pid, name=sp["name"], customer=sp["customer"], owner=sp["owner"], solution_architect=sp["sa"],
            close_quarter=sp["close"], crm_probability=sp["prob"], notes=sp["notes"], nda=sp.get("nda", False),
            probability_override=override[0] if override else None,
            probability_override_reason=override[1] if override else None,
            status=sp.get("status", "open"), in_forecast=True, source="pre_opportunity", visibility="confidential",
            pre_opportunity_id=logic.next_pre_opportunity_id([*projects_so_far, *out]),
            solutions=sols, circuits=circuits, created_at=today, updated_at=today)
        out.append(p)
    return out


# ── Load / clear ─────────────────────────────────────────────────────────────

def load(viewer: Viewer, run_import, today: Optional[date] = None, progress=None) -> dict:
    """Create the simulation. `run_import(viewer, filename, content, confirmed,
    id_prefix, finder)` is the CRM import (passed in to avoid importing the API
    layer here). `progress(stage, finder)` is told what is happening."""
    today = today or date.today()
    say = progress or (lambda stage, finder=None: None)
    notes: list[str] = []
    say("Adding Target Sites, the planned Target Cable and design capacities")
    _add_network(notes)
    sites = _add_sites(notes)
    nodes = load_nodes()
    _add_aliases(nodes)
    finder = auto_enrich.RouteFinder(nodes, {s.id: s for s in load_target_sites()}, load_segments(), load_systems())

    say("Importing the week-1 CRM snapshot and auto-enriching it (runs a route search per corridor)", finder)
    filename, content = snapshot(1, today)
    batch = run_import(viewer, filename, content, {}, PREFIX, finder)

    say("Building the manual pre-opportunities", finder)
    projects = _build_manual(_manual_specs(today, sites), finder, load_projects(), notes)
    for p in projects:
        upsert_project(p)

    say("Verifying some deals, linking the RFP, setting win prices", finder)
    _verify_some()
    _link_rfp()
    _set_win_prices()
    counts = _counts()
    return {"batch": batch, "manual": len(projects), "target_sites": len(sites), "notes": notes,
            "route_searches": finder.searches, **counts}


def _crm_by_name() -> dict[str, Project]:
    return {p.name: p for p in _sim_projects() if p.source == "crm"}


def _verify_some() -> None:
    """Simulated architects have already verified part of the pipeline."""
    verified = {
        "Cirrus Cloud - Trans-Pacific Capacity Hong Kong-LA", "Stratus Compute - Dark fibre pair Singapore-Hong Kong",
        "StreamVista - APAC CDN backbone", "Harbor & Vale - Low-latency market data Hong Kong-Tokyo",
        "Meridian Global Bank - Global Network Services RFP 2027", "Equator Mobile - Auckland backhaul upgrade",
        "Takumi Motors - Global ERP backbone", "Kestrel Insurance - Sydney-Melbourne 10G (won)",
    }
    now = date.today().isoformat() + "T00:00:00Z"
    for name, p in _crm_by_name().items():
        if name not in verified:
            continue
        sols = [s.model_copy(update={"enrichment": "verified", "verified_by": p.solution_architect or "olivia grant", "verified_at": now})
                for s in p.solutions]
        upsert_project(p.model_copy(update={"solutions": sols}))


def _link_rfp() -> None:
    crm = _crm_by_name()
    direct = crm.get("Meridian Global Bank - Global Network Services RFP 2027")
    p1 = crm.get("Pacifica Telecom - Meridian Bank GNS RFP (partner bid)")
    p2 = crm.get("Oriental Link - Meridian Bank GNS RFP (partner bid)")
    if not (direct and p1 and p2):
        return
    from ..api.forecast_groups import _apply_defaults
    group = LinkedGroup(id=PREFIX + uuid.uuid4().hex[:8], name="Meridian Global Bank GNS RFP", created_by=SEED_USER,
                        created_at=date.today().isoformat() + "T00:00:00Z",
                        notes="One RFP, bid directly and by two carrier partners. Counts once (100/0/0).",
                        members=[LinkedMember(opportunity_id=direct.id, role="direct"),
                                 LinkedMember(opportunity_id=p1.id, role="indirect", partner="Pacifica Telecom"),
                                 LinkedMember(opportunity_id=p2.id, role="indirect", partner="Oriental Link Carrier")])
    projects = {p.id: p for p in load_projects()}
    for p in _apply_defaults(group, projects, set()):
        upsert_project(p)
    upsert_forecast_doc("forecast_linked_groups", group)


def _set_win_prices() -> None:
    won = _crm_by_name().get("Kestrel Insurance - Sydney-Melbourne 10G (won)")
    if won:
        sols = [s.model_copy(update={"win_price": round((s.target_price or 0) * 0.93, -1)}) for s in won.solutions]
        upsert_project(won.model_copy(update={"solutions": sols}))


def _counts() -> dict:
    ps = _sim_projects()
    levels: dict[str, int] = {}
    for p in ps:
        if p.status == "open":
            lvl = logic.enrichment_status(p)
            levels[lvl] = levels.get(lvl, 0) + 1
    return {"crm_deals": sum(1 for p in ps if p.source == "crm"), "pre_opportunities": sum(1 for p in ps if p.source == "pre_opportunity"),
            "by_enrichment": levels}


def clear() -> dict:
    removed = {"projects": 0, "target_sites": 0, "segments": 0, "systems": 0, "alias_rules": 0, "groups": 0, "imports": 0}
    for p in load_projects():
        # Sample ids, plus CRM deals a later sample snapshot (week 2) created.
        if p.id.startswith(PREFIX) or ((p.opportunity_id or "").startswith("0068s") and (p.opportunity_id or "").endswith("SIM")):
            delete_project_row(p.id)
            removed["projects"] += 1
    for s in load_target_sites():
        if s.created_by == SEED_USER:
            delete_target_site_row(s.id)
            removed["target_sites"] += 1
    for seg in load_segments():
        if seg.id.startswith("SIM-"):
            delete_capacity_row(seg.id)
            delete_segment_row(seg.id)
            removed["segments"] += 1
    for sy in load_systems():
        if sy.id.startswith("SIM-"):
            delete_system_row(sy.id)
            removed["systems"] += 1
        elif sy.design_capacity_per_fp_t == DESIGN_FP_T.get(sy.id, DESIGN_FP_DEFAULT_T):
            upsert_system(sy.model_copy(update={"design_capacity_per_fp_t": None}))
    for table, model, key in (("forecast_alias_rules", AliasRule, "alias_rules"), ("forecast_linked_groups", LinkedGroup, "groups"),
                              ("forecast_imports", CrmImportBatch, "imports")):
        for doc in load_forecast_docs(table, model):
            if doc.id.startswith(PREFIX):
                delete_forecast_doc(table, doc.id)
                removed[key] += 1
    return removed
