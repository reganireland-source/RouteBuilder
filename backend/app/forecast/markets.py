# ─────────────────────────────────────────────────────────────────────────────
# forecast/markets.py — the MARKET of a node (business-rules BR-91).
#
# A node's `city` is the physical town (Chikura, Mukilteo, Lantau). Demand is grouped by MARKET — the metro or region the demand
# belongs to (Greater Tokyo, US West Coast North, Hong Kong) — so a circuit that lands at Chikura and one that lands in Tokyo are
# the same market, not two city pairs. A node's market is `Node.market` when set, else its city, else its name. Edited in Reference
# Data (InfraDev); this table only SEEDS it (nodes.json and migration m064) for the towns that are part of a bigger market.
# ─────────────────────────────────────────────────────────────────────────────
# Where it sits: demand.py, search.py and logic.py call these helpers whenever they need to say
# which market a node, city or site is in. A "market" is a named group of towns that count as one
# place for demand, so Chikura and Tokyo both read as Greater Tokyo. The order of preference is
# always: market set on the node, then a market worked out from position (US West Coast only), then
# the city.
from typing import Iterable, Optional

GREATER_TOKYO = "Greater Tokyo"
GREATER_OSAKA = "Greater Osaka"
US_WEST_NORTH = "US West Coast North"     # Seattle, Portland, Oregon
US_WEST_SOUTH = "US West Coast South"     # San Francisco, Los Angeles

# (country, city as stored on the node) → market
# Only a seed. The real values live on each node (Node.market, edited in Reference Data). This table
# is what nodes.json and migration m064 started from, so changing it does not change live data. Each
# line below says "these towns, in this country, belong to that market".
TOWN_MARKETS: dict[tuple[str, str], str] = {
    **{("JP", c): GREATER_TOKYO for c in ("Tokyo", "Chikura", "Minamiboso", "Chiba", "Kitaibaraki", "Hitachinaka", "Kamisu",
                                          "Maruyama", "Emi", "Wada", "Abiko")},
    **{("JP", c): GREATER_OSAKA for c in ("Osaka", "Shima")},
    **{("HK", c): "Hong Kong" for c in ("Lantau", "Chai Wan", "Stanley")},
    **{("PH", c): "Manila" for c in ("Cavite", "Nasugbu", "Makati", "Pasig")},
    ("PH", "Digos"): "Davao",
    **{("US", c): US_WEST_NORTH for c in ("Seattle", "Bellevue", "Mukilteo", "Bandon", "Portland", "Hillsboro", "Tacoma", "Everett",
                                          "Pacific City", "Nedonna Beach", "Tillamook", "Port Angeles", "Florence")},
    **{("US", c): US_WEST_SOUTH for c in ("San Francisco", "Los Angeles", "Grover Beach", "Monterey", "Morro Bay", "Hermosa Beach", "El Segundo",
                                          "Manhattan Beach", "Santa Barbara", "Half Moon Bay", "San Jose", "Santa Clara", "Palo Alto", "Oakland",
                                          "San Diego", "Redondo Beach", "Long Beach")},
    ("TW", "Toucheng"): "Taipei",
    ("TW", "Fangshan"): "Kaohsiung",
}


# The fallback for a US town the table does not name. It uses position only: a box around the
# Pacific coast, and the 42 degree line (the California-Oregon border) splits North from South.
# Anywhere else returns None, so a node outside the US needs its market set by hand.
def geo_market(country: Optional[str], lat: Optional[float], lng: Optional[float]) -> Optional[str]:
    """The US West Coast market of a place by where it is, for any town the table above does not name (Monterey, a new landing): the Pacific
    coast from San Diego to the Canadian border, North of the California–Oregon line (42°N), South below it. Hawaii and the inland states
    are not on it. Nothing for other countries — those are set per node."""
    # Needs a country and a position. Without either, there is nothing to go on, so no market.
    if country != "US" or lat is None or lng is None:
        return None
    if -125.0 <= lng <= -117.0 and 32.3 <= lat <= 49.1:
        return US_WEST_NORTH if lat >= 42.0 else US_WEST_SOUTH
    return None


def effective_market(node) -> Optional[str]:
    """The market set on the node, else the West Coast market its position gives it, else None (it reads as its city)."""
    # Order: a market typed on the node wins, then the position rule. getattr is used, so an
    # object without one of these fields gives None instead of an error.
    return getattr(node, "market", None) or geo_market(getattr(node, "country", None), getattr(node, "lat", None), getattr(node, "lng", None))


# The last fallbacks, in order: market, city, name, then "?".
def market_of(node) -> str:
    """The market a node belongs to: its own `market`, else the West Coast one its position gives it, else its city, else its name."""
    return effective_market(node) or getattr(node, "city", None) or getattr(node, "name", None) or "?"


# Builds the table used for cities that are typed into a deal ("Los Angeles"), where we have no node
# to look at. Keys are lower-case city plus country. setdefault means the first node that names a
# market for a city wins.
def lookup(nodes: Iterable) -> dict[tuple[str, str], str]:
    """(city lower-cased, country) → market, from the nodes that name a market: how a city typed in a deal ('Los Angeles') finds its market."""
    out: dict[tuple[str, str], str] = {}
    for n in nodes:
        m, city = effective_market(n), getattr(n, "city", None)
        if m and city:
            out.setdefault((city.strip().lower(), getattr(n, "country", "") or ""), m)
    return out


def market_for_city(table: dict[tuple[str, str], str], city: Optional[str], country: Optional[str],
                    lat: Optional[float] = None, lng: Optional[float] = None) -> str:
    """The market of a city named in a deal or on a Target Site: that of the nodes in the city, else (for a place with a position) the one its
    position gives it, else the city as it is."""
    c = (city or "").strip()
    return table.get((c.lower(), country or "")) or geo_market(country, lat, lng) or c or "?"


# This is the redaction-safe name of a node. A redacted deal shows this instead of the real PoP or
# landing name (decision D1). A confidential node with no market and no city shows only its country.
def place_of(node) -> str:
    """How a node is named where its exact place may not be shown (a redacted deal, a text search): its MARKET — for a confidential landing
    the level the business can share without exposing the station or the town. With no market set it falls back to the city (decision D1:
    redacted deals show city-level ends), else the country for a confidential node / the name for any other."""
    market = effective_market(node)
    if market:
        return market
    # No market, so fall back to the city. That is the "city-level end points" rule for redacted
    # deals (D1).
    city = getattr(node, "city", None)
    if city:
        return city
    # A confidential node is never named, so it shows its country. Any other node shows its name.
    return (getattr(node, "country", None) if getattr(node, "confidential", False) else getattr(node, "name", None)) or "?"
