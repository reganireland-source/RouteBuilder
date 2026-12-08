# ─────────────────────────────────────────────────────────────────────────────
# forecast/markets.py — the MARKET of a node (business-rules BR-91).
#
# A node's `city` is the physical town (Chikura, Mukilteo, Lantau). Demand is grouped by MARKET — the metro or region the demand
# belongs to (Greater Tokyo, US West Coast North, Hong Kong) — so a circuit that lands at Chikura and one that lands in Tokyo are
# the same market, not two city pairs. A node's market is `Node.market` when set, else its city, else its name. Edited in Reference
# Data (InfraDev); this table only SEEDS it (nodes.json and migration m064) for the towns that are part of a bigger market.
# ─────────────────────────────────────────────────────────────────────────────
from typing import Iterable, Optional

GREATER_TOKYO = "Greater Tokyo"
GREATER_OSAKA = "Greater Osaka"
US_WEST_NORTH = "US West Coast North"     # Seattle, Portland, Oregon
US_WEST_SOUTH = "US West Coast South"     # San Francisco, Los Angeles

# (country, city as stored on the node) → market
TOWN_MARKETS: dict[tuple[str, str], str] = {
    **{("JP", c): GREATER_TOKYO for c in ("Tokyo", "Chikura", "Minamiboso", "Chiba", "Kitaibaraki", "Hitachinaka", "Kamisu",
                                          "Maruyama", "Emi", "Wada", "Abiko")},
    **{("JP", c): GREATER_OSAKA for c in ("Osaka", "Shima")},
    **{("HK", c): "Hong Kong" for c in ("Lantau", "Chai Wan", "Stanley")},
    **{("PH", c): "Manila" for c in ("Cavite", "Nasugbu", "Makati", "Pasig")},
    ("PH", "Digos"): "Davao",
    **{("US", c): US_WEST_NORTH for c in ("Seattle", "Bellevue", "Mukilteo", "Bandon", "Portland")},
    **{("US", c): US_WEST_SOUTH for c in ("San Francisco", "Los Angeles", "Grover Beach")},
    ("TW", "Toucheng"): "Taipei",
    ("TW", "Fangshan"): "Kaohsiung",
}


def market_of(node) -> str:
    """The market a node belongs to: its own `market`, else its city, else its name (a confidential landing has none of these shown)."""
    return (getattr(node, "market", None) or getattr(node, "city", None) or getattr(node, "name", None) or "?")


def lookup(nodes: Iterable) -> dict[tuple[str, str], str]:
    """(city lower-cased, country) → market, from the nodes that name a market: how a city typed in a deal ('Los Angeles') finds its market."""
    out: dict[tuple[str, str], str] = {}
    for n in nodes:
        m, city = getattr(n, "market", None), getattr(n, "city", None)
        if m and city:
            out.setdefault((city.strip().lower(), getattr(n, "country", "") or ""), m)
    return out


def market_for_city(table: dict[tuple[str, str], str], city: Optional[str], country: Optional[str]) -> str:
    """The market of a city named in a deal or on a Target Site; a city no node maps stays as it is."""
    c = (city or "").strip()
    return table.get((c.lower(), country or ""), c or "?")


def place_of(node) -> str:
    """How a node is named where its exact place may not be shown (a redacted deal, a text search): its MARKET — for a confidential landing
    the level the business can share without exposing the station or the town. With no market set it falls back to the city (decision D1:
    redacted deals show city-level ends), else the country for a confidential node / the name for any other."""
    market = getattr(node, "market", None)
    if market:
        return market
    city = getattr(node, "city", None)
    if city:
        return city
    return (getattr(node, "country", None) if getattr(node, "confidential", False) else getattr(node, "name", None)) or "?"
