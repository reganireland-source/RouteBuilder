# ─────────────────────────────────────────────────────────────────────────────
# forecast/places.py — country names for search (spec §24.4).
#
# Nodes and Target Sites carry a two-letter country code, but people search for
# "Australia" or "Hong Kong". This maps codes to the names (and common short
# forms) people type, so the deal search finds a deal by the country of any
# end point or node on its routes. Add a line here to teach it a new country.
#
# The same table is used in three more places. wizard.py reads country_phrases() so "avoid Russia"
# or "to USA" means something to the text reader. lexicon.py copies the phrases and display names
# into the browser's copy of the vocabulary. The outage reader (outage_reader/segments.py) uses the
# phrases to spot countries in a cable name. To teach it a country: add it to COUNTRY_NAMES. If
# people write it several ways, also give the phrases in _ALIASES below, and if title-casing the
# first name would look wrong, add a proper name to _DISPLAY.
# ─────────────────────────────────────────────────────────────────────────────

# Two-letter ISO code -> the name or names people type, lower case, all in one string. The first
# name is the main one. Anything after it is an alias used only for search ("united states usa
# america"). Spelling is as people type it, so "Korea" and "South Korea" both lead to KR. Countries
# not listed here still work as a bare code.
COUNTRY_NAMES: dict[str, str] = {
    "AE": "united arab emirates uae emirates", "AF": "afghanistan", "AL": "albania", "AM": "armenia", "AO": "angola",
    "AR": "argentina", "AT": "austria", "AU": "australia", "AZ": "azerbaijan", "BD": "bangladesh", "BE": "belgium",
    "BG": "bulgaria", "BH": "bahrain", "BN": "brunei", "BR": "brazil", "BT": "bhutan", "CA": "canada",
    "CH": "switzerland", "CL": "chile", "CN": "china", "CO": "colombia", "CY": "cyprus", "CZ": "czechia czech republic",
    "DE": "germany", "DJ": "djibouti", "DK": "denmark", "DZ": "algeria", "EC": "ecuador", "EE": "estonia",
    "EG": "egypt", "ES": "spain", "ET": "ethiopia", "FI": "finland", "FJ": "fiji", "FR": "france",
    "GB": "united kingdom uk britain great britain england", "GE": "georgia", "GH": "ghana", "GR": "greece",
    "GU": "guam", "HK": "hong kong", "HU": "hungary", "ID": "indonesia", "IE": "ireland", "IL": "israel",
    "IN": "india", "IQ": "iraq", "IR": "iran", "IS": "iceland", "IT": "italy", "JO": "jordan", "JP": "japan",
    "KE": "kenya", "KH": "cambodia", "KR": "south korea korea", "KW": "kuwait", "KZ": "kazakhstan", "LA": "laos",
    "LB": "lebanon", "LK": "sri lanka", "MA": "morocco", "MM": "myanmar burma", "MN": "mongolia", "MO": "macau macao",
    "MP": "northern mariana islands", "MU": "mauritius", "MV": "maldives", "MX": "mexico", "MY": "malaysia",
    "NC": "new caledonia", "NG": "nigeria", "NL": "netherlands holland", "NO": "norway", "NP": "nepal",
    "NZ": "new zealand", "OM": "oman", "PA": "panama", "PE": "peru", "PF": "french polynesia tahiti",
    "PG": "papua new guinea png", "PH": "philippines", "PK": "pakistan", "PL": "poland", "PT": "portugal",
    "QA": "qatar", "RO": "romania", "RU": "russia", "SA": "saudi arabia", "SE": "sweden", "SG": "singapore",
    "TH": "thailand", "TL": "timor-leste east timor", "TR": "turkey", "TW": "taiwan", "UA": "ukraine",
    "US": "united states usa america", "VN": "vietnam", "VU": "vanuatu", "WS": "samoa", "YE": "yemen",
    "ZA": "south africa",
}


def country_text(code: str | None) -> str:
    """'AU' -> 'au australia' (lower case), or '' for none."""
    if not code:
        return ""
    c = code.strip().upper()
    return f"{c.lower()} {COUNTRY_NAMES.get(c, '')}".strip()


# COUNTRY_NAMES carries search aliases after the name ("united states usa america"); for display, the proper name.
_DISPLAY = {
    "AE": "United Arab Emirates", "CZ": "Czechia", "GB": "United Kingdom", "KR": "South Korea", "PF": "French Polynesia",
    "PG": "Papua New Guinea", "TL": "Timor-Leste", "US": "United States",
}


# How a PoP, landing station or Target Site is named wherever RouteForecaster shows it: its code first, then its name, "PER1 - Perth". The
# codes are what people say out loud ("the PER1 handoff"), so they lead. A node hidden behind an NDA has an opaque id ("nda-3fa9...") that
# means nothing to the reader, so it keeps just its generic name ("NDA landing"). With no name we show the code alone.
def node_label(node_id: str | None, name: str | None) -> str:
    code = (node_id or "").strip()
    label = (name or "").strip()
    if not code or code.startswith("nda-"):
        return label or code
    return f"{code} - {label}" if label and label != code else code


def country_name(code: str | None) -> str:
    """'AU' -> 'Australia' for display; anything that is not a known two-letter code is returned as it was."""
    c = (code or "").strip()
    if len(c) == 2 and c.upper() in COUNTRY_NAMES:
        return _DISPLAY.get(c.upper()) or COUNTRY_NAMES[c.upper()].title()
    return c


# Countries that go by more than one name, split into separate phrases for the text reader. A
# country that is not in here has just its one name from COUNTRY_NAMES. Careful: for a country with
# aliases in COUNTRY_NAMES that is missing from this table, the whole alias string would become ONE
# phrase ("united states usa america") and no single alias would match.
_ALIASES = {
    "AE": ["united arab emirates", "uae", "emirates"], "CZ": ["czechia", "czech republic"],
    "GB": ["united kingdom", "uk", "britain", "great britain", "england"], "KR": ["south korea", "korea"],
    "MM": ["myanmar", "burma"], "MO": ["macau", "macao"], "NL": ["netherlands", "holland"],
    "PF": ["french polynesia", "tahiti"], "PG": ["papua new guinea", "png"], "TL": ["timor leste", "east timor"],
    "US": ["united states", "usa", "america"],
}


def country_phrases() -> dict[str, str]:
    """Every way of naming a country in text (lower case) → its ISO code ("usa" and "united states" → US)."""
    out: dict[str, str] = {}
    for code, names in COUNTRY_NAMES.items():
        for phrase in _ALIASES.get(code, [names]):
            out[phrase] = code
    return out

