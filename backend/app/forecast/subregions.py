# ─────────────────────────────────────────────────────────────────────────────
# forecast/subregions.py — the SUB-REGION of a country, the level above Country pair (business-rules BR-92).
#
# The demand levels, fine to coarse: Segment · City pair (a market pair, BR-91) · Country pair · SUB-REGION pair. The sub-regions are
# TeleGeography's 13 (its Subregion-to-Subregion capacity data is compared with ours at this level) and they roll up to its 7 regions.
# TeleGeography's own country lists are not in the data file, so the table below is our best reading of its geography; the countries
# it is least sure of are in UNCERTAIN and are shown as such. East Asia includes South-East Asia (the file has no separate one).
# ─────────────────────────────────────────────────────────────────────────────
from typing import Optional

CARIB = "Caribbean & Atlantic"
CENTRAL_AM = "Central America"
SOUTH_AM = "South America"
US_CA = "U.S. & Canada"
W_EUROPE = "Western Europe"
E_EUROPE = "Eastern Europe"
MIDEAST = "Middle East"
N_AFRICA = "Northern Africa"
SS_AFRICA = "Sub-Saharan Africa"
C_ASIA = "Central Asia & Caucasus"
E_ASIA = "East Asia"
S_ASIA = "South Asia"
OCEANIA = "Oceania"

REGION_OF: dict[str, str] = {
    CARIB: "Latin America", CENTRAL_AM: "Latin America", SOUTH_AM: "Latin America", US_CA: "U.S. & Canada",
    W_EUROPE: "Europe", E_EUROPE: "Europe", MIDEAST: "Middle East", N_AFRICA: "Africa", SS_AFRICA: "Africa",
    C_ASIA: "Asia", E_ASIA: "Asia", S_ASIA: "Asia", OCEANIA: "Oceania",
}

_MEMBERS: dict[str, str] = {
    US_CA: "US CA",
    CARIB: "AG AI AW BB BM BS BQ CU CW DM DO GD GP HT JM KN KY LC MQ MS PR SX TC TT VC VG VI",
    CENTRAL_AM: "BZ CR GT HN MX NI PA SV",
    SOUTH_AM: "AR BO BR CL CO EC FK GF GY PE PY SR UY VE",
    W_EUROPE: "AD AT BE CH CY DE DK ES FI FR GB GR IE IS IT LI LU MC MT NL NO PT SE SM VA",
    E_EUROPE: "AL BA BG BY CZ EE HR HU LT LV MD ME MK PL RO RS RU SI SK UA XK",
    MIDEAST: "AE BH IL IQ IR JO KW LB OM PS QA SA SY TR YE",
    N_AFRICA: "DZ EG EH LY MA SD TN",
    SS_AFRICA: ("AO BF BI BJ BW CD CF CG CI CM CV DJ ER ET GA GH GM GN GQ GW KE KM LR LS MG ML MR MU MW MZ NA NE NG RE RW SC SL SN SO SS ST SZ TD TG TZ UG YT ZA ZM ZW"),
    C_ASIA: "AM AZ GE KZ KG TJ TM UZ",
    S_ASIA: "AF BD BT IN LK MV NP PK",
    E_ASIA: "BN CN HK ID JP KH KP KR LA MM MN MO MY PH SG TH TL TW VN",
    OCEANIA: "AS AU CK FJ FM GU KI MH MP NC NR NU NZ PF PG PW SB TK TO TV VU WF WS",
}

SUBREGION_OF: dict[str, str] = {c: sub for sub, members in _MEMBERS.items() for c in members.split()}

# Countries whose sub-region is a judgement (TeleGeography's definitions are not in the data file); shown as such in the Market view.
UNCERTAIN = {"TR": "Turkey (Middle East or Eastern Europe)", "MX": "Mexico (Central America or U.S. & Canada)", "CY": "Cyprus (Western Europe or Middle East)",
             "GR": "Greece (Western or Eastern Europe)", "SD": "Sudan (Northern Africa or Sub-Saharan Africa)", "RU": "Russia (Eastern Europe or Asia)",
             "ID": "Indonesia and South-East Asia (East Asia in this data)"}

UNASSIGNED = "Unassigned"


def subregion_of(country: Optional[str]) -> str:
    """TeleGeography sub-region of an ISO-2 country, or 'Unassigned' for a country (or a blank) the table does not name."""
    return SUBREGION_OF.get((country or "").strip().upper(), UNASSIGNED)


def region_of(subregion: str) -> str:
    return REGION_OF.get(subregion, UNASSIGNED)
