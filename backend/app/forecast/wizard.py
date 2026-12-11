# ─────────────────────────────────────────────────────────────────────────────
# forecast/wizard.py — the Enrichment Wizard (spec ALG-09). Rule-based on
# purpose: no LLM or external AI service is used (enterprise restriction).
#
# It reads an opportunity's free text — CRM line items (A-end, Z-end,
# bandwidth, product, path columns), then the opportunity name, the raw CRM
# columns and the notes — and proposes solutions:
#
#   1. Normalise: lower case, accents stripped, words split on punctuation.
#   2. Alias rules first (user-taught: "SG3" → Target Site TGT-SG-SIN-001,
#      "APG" → system APG, "c/o" → ignore).
#   3. Gazetteer match, longest phrase first: node ids and names, Target Site
#      ids and names, node cities, common city/airport abbreviations; then a
#      fuzzy pass (difflib ≥ 0.85) for misspelt city names.
#   4. Units: "2 x 100G", "100GE x 4", "1T" (lit); "dark fibre", "2 FP",
#      "fibre pair" (fibre); "quarter spectrum", "1/2 spectrum", "1200 GHz"
#      (spectrum). Protection words (protected, diverse, 1+1), IRU / lease.
#   5. End points pair in reading order: (1st, 2nd), (3rd, 4th) …
#   6. Route search runs per proposal (diverse pairs when protected) and up
#      to three circuit options are proposed.
#
# Every field carries a confidence — alias / exact / fuzzy / guessed /
# missing — and nothing is saved until the architect confirms.
#
# How to read this file: the one idea is "a Gazetteer plus some regexes, run over free text". The
# Gazetteer is a big lookup table of every phrase we know (node names, cities, cable systems ...).
# Reading walks along the words, finds the longest known phrase at each spot, and decides what it is
# from the cue word in front of it ("via", "avoid", or none). Places with no cue are the end points.
# Places and cables with a cue are routing constraints.
#
# There are two copies of this engine. This one runs on the server (CRM import, the Enrichment
# Wizard, the /forecast/solution-parse endpoint, auto_enrich.py). frontend/src/utils/solutionText.ts
# runs in the browser while someone types (Solution Parser, TSABuddy). They must read every phrase
# the same way. The regexes are copied by hand, character for character. The word lists are
# generated from this file by lexicon.py. Both copies are held to one shared fixture,
# backend/tests/fixtures/solution_text_cases.json. So a change to a pattern or a cue list here is a
# change in solutionText.ts too, plus the fixture. See
# docs/routeforecaster/option-finder-and-parsers.md (BR-60 to BR-63).
# ─────────────────────────────────────────────────────────────────────────────
import re
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Optional

from ..models import AliasRule, CableSegment, CableSystem, ForecastEndpoint, Node, Project, RouteConstraints, TargetSite
from .logic import haversine_km
from . import places
from .places import country_name, country_phrases

# Little words that never count as a place on their own. A one-word phrase that is a stopword is
# never put in the gazetteer (see `add` in Gazetteer.__init__), and a stopword never starts a fuzzy
# match. Careful: "per" is in here AND is the abbreviation for Perth below. The stopword wins, so
# "per" never reads as Perth. The single letters a, z, g and t are here too. They turn up in "A
# end", "Z end", "100 G" and "1 T".
STOPWORDS = {"to", "and", "or", "the", "via", "x", "a", "z", "of", "in", "on", "at", "for", "with",
             "from", "end", "site", "pop", "dc", "new", "per", "by", "is", "be", "id", "fp", "g", "t"}

# Common city shorthands → city name (only used when that city has nodes).
ABBREVIATIONS = {
    "sg": "Singapore", "sin": "Singapore", "spore": "Singapore",
    "hk": "Hong Kong", "hkg": "Hong Kong",
    "tyo": "Tokyo", "tok": "Tokyo", "tky": "Tokyo", "nrt": "Tokyo", "hnd": "Tokyo",
    "osa": "Osaka", "kix": "Osaka",
    "la": "Los Angeles", "lax": "Los Angeles",
    "sf": "San Francisco", "sfo": "San Francisco", "sjc": "San Jose",
    "sea": "Seattle", "nyc": "New York", "ny": "New York", "jfk": "New York",
    "syd": "Sydney", "mel": "Melbourne", "per": "Perth", "bne": "Brisbane", "akl": "Auckland",
    "jkt": "Jakarta", "cgk": "Jakarta", "mnl": "Manila", "tpe": "Taipei", "khh": "Kaohsiung",
    "sel": "Seoul", "icn": "Seoul", "pus": "Busan", "bkk": "Bangkok", "kul": "Kuala Lumpur", "kl": "Kuala Lumpur",
    "mrs": "Marseille", "lon": "London", "ldn": "London", "lhr": "London", "fra": "Frankfurt",
    "ams": "Amsterdam", "par": "Paris", "mum": "Mumbai", "bom": "Mumbai", "maa": "Chennai",
    "dxb": "Dubai", "gum": "Hagåtña", "guam": "Hagåtña", "hnl": "Honolulu", "sha": "Shanghai", "pvg": "Shanghai",
    "chi": "Chicago", "ord": "Chicago", "dfw": "Dallas", "mia": "Miami",
}

# The regexes below read the commercial and size detail. They all run on text that has already been
# folded (lower case, no accents) by fold(). The same patterns exist in solutionText.ts, so edit
# both. Words that mean "this circuit has a protect path". "ring" counts too.
PROTECT_RE = re.compile(r"\b(protected|protection|diverse|diversity|1\s*\+\s*1|dual\s+path|resilient|redundant|ring)\b")
# Negations of the above. read_terms() strips these out first, so "no protection" does not read as
# protected.
NOT_PROTECTED_RE = re.compile(r"\b(?:no\s+protection|not\s+protected|without\s+protection|non[- ]protected|unprotected)\b")
# IRU: the customer buys the right to use the capacity outright, instead of paying a monthly lease
# (LEASE_RE).
IRU_RE = re.compile(r"\biru\b")
LEASE_RE = re.compile(r"\b(lease|leased|leasing|mrc|monthly|rental)\b")
# Dark fibre wording: "dark fibre", "fibre pair(s)", "2 FP", "FP x 2", "DF", "IRU FP", "FP:" and "FP
# between". Fibre is checked before lit bandwidth in read_units, so a line that says "2 FP" is not
# read as a lit circuit.
FIBRE_RE = re.compile(r"\b(dark\s+fib(?:re|er)|fib(?:re|er)\s+pairs?|\d+\s*fps?\b|fps?\s*x\s*\d+|df)\b|\biru\s+fps?\b|\bfps?\s*(?::|between\b)")
# Pulls the number of fibre pairs out of "2 FP", "2 x fibre pairs" or "FP x 2". Either group 1 or
# group 2 has the number.
FP_COUNT_RE = re.compile(r"\b(\d+)\s*(?:x\s*)?(?:fps?|fib(?:re|er)\s+pairs?|pairs?)\b|\b(?:fps?|pairs?)\s*x\s*(\d+)\b")
# Spectrum wording (a slice of a fibre pair's optical spectrum rather than a lit circuit).
SPECTRUM_RE = re.compile(r"\b(spectrum|oss|open\s+spectrum|managed\s+spectrum|ghz)\b")
# An absolute amount of spectrum, like "1200 GHz". Turned into a fraction using C_BAND_GHZ.
GHZ_RE = re.compile(r"\b(\d+(?:\.\d+)?)\s*ghz\b")
# Spoken fractions of a fibre pair's spectrum. The first one that matches wins, so the order
# matters: "three quarters" has to come before "quarter", or it would be read as a quarter.
FRACTIONS = [
    (re.compile(r"\b(three\s+quarters?|3\s*/\s*4|75\s*%)\b"), 0.75),
    (re.compile(r"\b(half|1\s*/\s*2|50\s*%)\b"), 0.5),
    (re.compile(r"\b(third|1\s*/\s*3)\b"), 1 / 3),
    (re.compile(r"\b(quarter|1\s*/\s*4|25\s*%)\b"), 0.25),
    (re.compile(r"\b(eighth|1\s*/\s*8|12\.5\s*%)\b"), 0.125),
    (re.compile(r"\b(full\s+spectrum|whole\s+spectrum|100\s*%)\b"), 1.0),
]
# What a whole fibre pair is worth in GHz (the usable C-band), used when someone asks for "N GHz" in
# read_units. So 1200 GHz reads as a quarter.
C_BAND_GHZ = 4800.0   # usable C-band per fibre pair, for "N GHz" spectrum requests
# A lit bandwidth like "100G", "2 x 100G", "100GE x 4", "1T" or "622M". Groups: 1 = count in front
# ("2 x"), 2 = the number, 3 = the unit, 4 = count behind ("x 4"). The unit decides the scale in
# read_units: t = terabit (x1000 to get Gbps), m = megabit (/1000), anything else is already Gbps.
# The count becomes the quantity.
BW_RE = re.compile(
    r"(?:\b(\d+)\s*[x×*]\s*)?\b(\d+(?:\.\d+)?)\s*(tbps|tb|t|gbps|gbe|ge|gb|g|gig|mbps|mb|m)\b(?:\s*[x×*]\s*(\d+)\b)?")
# A contract length such as "5 years", "36 months", "3-yr". The text is kept as written, we do not
# convert it.
TERM_RE = re.compile(r"\b(\d+)\s*(?:-\s*)?(years?|yrs?|y|months?|mths?|mo)\b")


# Lower case and strip accents, so "Hagåtña" and "hagatna" are the same word. Everything in the
# engine reads text through this first.
def fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(c)).lower()


# The words of a text: letters and digits only, in order. This is the unit the gazetteer is keyed
# on.
def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", fold(text))


# ── Gazetteer ────────────────────────────────────────────────────────────────

# One thing the gazetteer knows a phrase for. `endpoint` is what gets stored on a solution.
# `confidence` says how we found it: alias (someone taught us the word), exact, or fuzzy (a
# misspelling we corrected). `priority` settles a tie when two entries have the same words: the
# lower number wins. 0 taught alias, 1 node id, 2 Target Site, 3 city, 4 node name, 5 city
# abbreviation (same order as the table in option-finder-and-parsers.md section 3.4).
@dataclass
class Place:
    endpoint: ForecastEndpoint
    label: str
    confidence: str       # alias | exact | fuzzy
    priority: int         # lower wins when two phrases tie on length
    short: Optional[str] = None     # how a solution name shows this end when it is not the label (a CLS shows its city)


# A place found in the text. start and end are word positions (not characters) in the token list, so
# that the pairing step can keep things in reading order. `text` is the words that matched, kept for
# the "matched" chips.
@dataclass
class Mention:
    start: int
    end: int
    place: Place
    text: str


# The lookup table of every phrase the reader knows, built once from the network and then reused.
# Keys are tuples of words, so a three-word name is one key of three words and matching can try the
# longest first. It is built from: the nodes, the Target Sites (potential sites that are not on the
# network yet), the cable systems, the cable segments, and the alias rules that people taught it
# ("SG3" means this Target Site). Callers build one with api/forecast_crm.py `_gazetteer()` and hand
# it to propose / propose_text.
class Gazetteer:
    def __init__(self, nodes: list[Node], sites: list[TargetSite], systems: list[CableSystem],
                 rules: list[AliasRule], segments: Optional[list[CableSegment]] = None):
        # The tables. `phrases` is places (end points). Systems, segments and countries are separate
        # because they are only used as constraints or soft hints.
        self.phrases: dict[tuple, Place] = {}
        self.ignore: set[tuple] = set()
        self.system_phrases: dict[tuple, str] = {}
        self.segment_phrases: dict[tuple, str] = {}
        self.country_keys: dict[tuple, str] = {}
        self.cities: dict[str, Place] = {}
        self.connected = {x for sg in (segments or []) for x in (sg.start_node_id, sg.end_node_id)}
        self.degree: dict[str, int] = {}          # how many cable segments touch each node — a city's best node is its hub
        for sg in segments or []:
            for x in (sg.start_node_id, sg.end_node_id):
                self.degree[x] = self.degree.get(x, 0) + 1
        self.node_systems: dict[str, set[str]] = {}      # which cable systems land at (touch) each node
        for sg in segments or []:
            for x in (sg.start_node_id, sg.end_node_id):
                self.node_systems.setdefault(x, set()).add(sg.system_id)
        # Nodes grouped by country. Only used when a named cable system has to be taken to its
        # landing station in a country (see _landing).
        self.country_nodes: dict[str, list[Node]] = {}
        for n in nodes:
            if n.country:
                self.country_nodes.setdefault(n.country, []).append(n)
        self.system_label = {sy.id: sy.name for sy in systems}
        self.segment_label = {sg.id: sg.name for sg in (segments or [])}
        self.city_nodes: dict[str, list[Node]] = {}
        # Target Sites that were deleted are ignored. The rest can be end points until they are
        # promoted to a real node.
        live_sites = [s for s in sites if not s.deleted]

        # Put one phrase in the table. Single words that are stopwords or just a number are skipped,
        # since they would match all over ordinary text. If two entries have the same words, the one
        # with the lower priority number stays (see Place).
        def add(phrase: str, place: Place):
            key = tuple(tokens(phrase))
            if not key or (len(key) == 1 and (key[0] in STOPWORDS or key[0].isdigit())):
                return
            cur = self.phrases.get(key)
            if cur is None or place.priority < cur.priority:
                self.phrases[key] = place

        # Step 1: taught alias rules. They go in first and with priority 0, so they beat everything
        # else that has the same words. An "ignore" rule makes a phrase count for nothing ("c/o"). A
        # "system" rule points a word at a cable system.
        for r in rules:
            key = tuple(tokens(r.pattern))
            if r.kind == "ignore":
                self.ignore.add(key)
            elif r.kind == "system" and r.system_id:
                self.system_phrases[key] = r.system_id
            elif r.kind == "endpoint" and r.endpoint:
                add(r.pattern, Place(r.endpoint, self._label(r.endpoint, nodes, live_sites), "alias", 0))
        # Step 2: every node can be named by its id (SYEQ) or its name. A node is a PoP, so the end
        # point is level 'pop'.
        for n in nodes:
            ep = ForecastEndpoint(level="pop", node_id=n.id)
            add(n.id, Place(ep, places.node_label(n.id, n.name), "exact", 1))
            add(n.name, Place(ep, places.node_label(n.id, n.name), "exact", 4))
        # Step 3: Target Sites, by id, name and facility. A site that has been promoted to a node is
        # skipped, the node covers it.
        for s in live_sites:
            if s.promoted_to_node_id:
                continue
            ep = ForecastEndpoint(level="target_site", target_site_id=s.id)
            add(s.id, Place(ep, places.node_label(s.id, s.name), "exact", 2))
            add(s.name, Place(ep, places.node_label(s.id, s.name), "exact", 2))
            if s.facility:
                add(s.facility, Place(ep, places.node_label(s.id, s.name), "exact", 2))
        # Step 4: cities. The first node of a city makes the city entry. We need a country as well,
        # see the note inside.
        for n in nodes:
            # A waypoint such as a branching unit may carry a city but no country; it is not a place
            # anyone buys service to, and a city end point needs both.
            if n.city and n.country and n.city.lower() not in self.cities:
                place = Place(ForecastEndpoint(level="city", city=n.city, country=n.country),
                              f"{n.city} (city)", "exact", 3)
                self.cities[n.city.lower()] = place
                add(n.city, place)
        # Step 5: city shorthands (SG, TYO ...). This has to come after the cities step, because it
        # points at the city entries made there, and it skips any city we have no nodes in.
        for abbr, city in ABBREVIATIONS.items():
            place = self.cities.get(city.lower())
            if place:
                add(abbr, Place(place.endpoint, place.label, "exact", 5))
        # Step 6: cable systems by id and by name. setdefault, so a taught system alias from step 1
        # is never overwritten. A one-word system name that is a stopword is skipped too.
        for sy in systems:
            for phrase in {sy.id, sy.name}:
                key = tuple(tokens(phrase))
                if key and not (len(key) == 1 and key[0] in STOPWORDS):
                    self.system_phrases.setdefault(key, sy.id)
        # Segments and countries are only ever constraints (via / avoid), never end points.
        for sg in segments or []:
            for phrase in {sg.id, sg.name}:
                key = tuple(tokens(phrase))
                if key:
                    self.segment_phrases.setdefault(key, sg.id)
        for phrase, code in country_phrases().items():     # "avoid Russia" means something even with no node there
            self.country_keys[tuple(tokens(phrase))] = code
        # Step 7: remember which nodes each city has, for picking a landing station later.
        for n in nodes:
            if n.city and n.country:
                self.city_nodes.setdefault(n.city.lower(), []).append(n)
        for lst in self.city_nodes.values():     # best first: landing stations, then ones the network connects, best connected first
            lst.sort(key=lambda n: (str(getattr(n.type, "value", n.type)) != "landing_station", n.id not in self.connected, -self.degree.get(n.id, 0), n.id))
        # The longest phrase in words. scan() and _match() never look further ahead than this.
        self.max_len = max((len(k) for k in [*self.phrases, *self.system_phrases, *self.segment_phrases, *self.country_keys, *self.ignore]), default=1)
        # Just the cities again, under the name the fuzzy matcher loops over.
        self.city_words = {k: p for k, p in self.cities.items()}

    @staticmethod
    # The text shown for a taught alias: "SYEQ · name" for a PoP, "id · name" for a Target Site,
    # "Tokyo (city)" for a city.
    def _label(ep: ForecastEndpoint, nodes: list[Node], sites: list[TargetSite]) -> str:
        if ep.level == "pop":
            n = next((x for x in nodes if x.id == ep.node_id), None)
            return places.node_label(ep.node_id, n.name) if n else str(ep.node_id)
        if ep.level == "target_site":
            s = next((x for x in sites if x.id == ep.target_site_id), None)
            return places.node_label(ep.target_site_id, s.name) if s else str(ep.target_site_id)
        return f"{ep.city} (city)"

    # Reads text that is only places and cables, with no via/avoid wording. The CRM's A-end and
    # Z-end columns are like that. Longest phrase first at every position. Ignore rules are tried
    # before places and systems, so a taught "ignore" word disappears. If nothing matches we try a
    # fuzzy city, but never starting on a stopword. The full free-text reader with cue words is
    # Gazetteer.read (the _read function further down).
    def scan(self, text: str) -> tuple[list[Mention], list[str]]:
        """Places mentioned, in reading order, and cable systems mentioned."""
        toks = tokens(text)
        i, found, systems = 0, [], []
        while i < len(toks):
            hit = None
            for n in range(min(self.max_len, len(toks) - i), 0, -1):
                key = tuple(toks[i:i + n])
                if key in self.ignore:
                    hit = ("ignore", n, None)
                    break
                if key in self.phrases:
                    hit = ("place", n, self.phrases[key])
                    break
                if key in self.system_phrases:
                    hit = ("system", n, self.system_phrases[key])
                    break
            if hit is None:
                if toks[i] in STOPWORDS:
                    i += 1               # "to", "via" … never start a (fuzzy) place name
                    continue
                fuzzy = self._fuzzy(toks, i)
                if fuzzy:
                    n, place = fuzzy
                    found.append(Mention(i, i + n, place, " ".join(toks[i:i + n])))
                    i += n
                    continue
                i += 1
                continue
            kind, n, val = hit
            if kind == "place":
                found.append(Mention(i, i + n, val, " ".join(toks[i:i + n])))
            elif kind == "system" and val not in systems:
                systems.append(val)
            i += n
        return found, systems

    # Catches misspelt cities ("Singpore", "Hongkong"). Tries two words and then one. It is strict:
    # the phrase needs at least 5 letters, no digits and no stopwords, and the best city must score
    # 0.85 or more on difflib's ratio. The browser version re-implements SequenceMatcher.ratio() so
    # both sides give the same score.
    def _fuzzy(self, toks: list[str], i: int) -> Optional[tuple[int, Place]]:
        for n in (2, 1):
            if i + n > len(toks):
                continue
            phrase = " ".join(toks[i:i + n])
            if len(phrase.replace(" ", "")) < 5 or any(t.isdigit() or t in STOPWORDS for t in toks[i:i + n]):
                continue
            best, score = None, 0.0
            for city, place in self.city_words.items():
                sc = SequenceMatcher(None, phrase, " ".join(tokens(city))).ratio()
                if sc > score:
                    best, score = place, sc
            if best is not None and score >= 0.85:
                return n, Place(best.endpoint, best.label, "fuzzy", best.priority)
        return None


# ── Technical reading: constraints with include / avoid cues ─────────────────

# Cue words. A cue in front of a place or cable turns it from "an end point" into "a routing
# constraint". include = the route must go over it, avoid = the route must stay off it. These five
# lists are copied to the browser by lexicon.py, so edit them here only and regenerate
# textLexicon.ts.
INCLUDE_CUES = {"via", "through", "thru", "over", "using", "use", "include", "including", "incl", "transit", "transiting",
                "routed", "routing"}
AVOID_CUES = {"avoid", "avoiding", "avoids", "avoided", "without", "exclude", "excluding", "excl", "bypass", "bypassing",
              "except", "skip", "skipping", "never"}
NEGATORS = {"not", "never"}                      # "not via X" avoids X
# Small words that can sit between a cue and the thing it applies to without ending the scope
# ("avoid the cables in China"). Anything else unknown ends the scope.
FILLERS = {"the", "a", "an", "and", "or", "cable", "cables", "system", "systems", "segment", "segments", "country",
           "countries", "route", "routes", "path", "paths", "pop", "pops", "node", "nodes", "landing", "station", "city",
           "cities", "any", "of", "in", "at", "also", "plus", "both", "either", "nor"}
# Words that close a scope. In "via Guam to Tokyo" the "to" is what stops Tokyo being read as a via.
SCOPE_END = {"to", "from", "but", "then", "for", "with", "x"}

# The technical phrases below are not places or cables, they are routing options: diversity, hop
# limits, what to optimise for, and "allow Prospective Cables". They are matched on their own and
# then cut out of the text (see _without_technical) so their words are not read again as cues or
# cable names.
DIVERSITY_RES = [
    (re.compile(r"\b(?:wet|submarine|subsea|undersea)[ -]?(?:diverse|diversity|protected|protection|disjoint)\b"), "wet"),
    (re.compile(r"\bnode[ -]?(?:diverse|diversity|disjoint)\b|\bfull[ -]?node\b"), "full_nodes"),
]
# Land-side diversity, with an optional end: "terrestrial diverse at origin", "backhaul protected
# both". No end means both.
TERRESTRIAL_DIVERSITY_RE = re.compile(
    r"\b(?:terrestrial|backhaul|land|tail)[ -]?(?:diverse|diversity|protected|protection)"
    r"(?:\s+(?:at\s+)?(?:the\s+)?(origin|a[ -]?end|destination|z[ -]?end|both))?")
# "max 2 wet hops", "at most 3 terrestrial segments". Group 1 is the number, group 2 says which kind
# (wet words or land words).
HOPS_RE = re.compile(r"\b(?:max(?:imum)?|up to|at most|no more than|limit(?:ed)? to)\s+(\d+)\s+"
                     r"(wet|submarine|subsea|undersea|terrestrial|land|backhaul)\s*(?:hops?|segments?|legs?|cables?)?\b")
# What to optimise the route for. The first pattern that matches wins, so this order is the
# priority.
OBJECTIVE_RES = [
    (re.compile(r"\b(?:lowest|low|minimum|minimal|min)[ -]?latency\b|\bfastest\b|\bquickest\b"), "latency"),
    (re.compile(r"\bshortest\b|\bleast distance\b|\bminimum distance\b"), "distance"),
    (re.compile(r"\bfewest\s+(?:hops|segments|cables|systems)\b|\bleast hops\b"), "hops"),
    (re.compile(r"\b(?:most|max(?:imum)?|highest|largest)\s+(?:available\s+)?capacity\b"), "capacity"),
    (re.compile(r"\b(?:most|max(?:imum)?)\s+(?:on[- ]?net|owned)\b|\bon[- ]?net\s+(?:first|preferred)\b"), "ownership"),
]
# "including prospective cables". The routing field is still called include_target_cables, the
# screen says Prospective Cables.
TARGET_CABLES_RE = re.compile(r"\b(?:incl(?:ude|uding)?|allow(?:ing)?|with|using|via|plus)\s+(?:target|prospective)\s+cables?\b")


# Like tokens(), but keeps the places where one thought ends, written as "|". A semicolon, a middle
# dot, a bar, a new line or a full stop followed by a space all end a thought. Cue words only reach
# to the end of their thought, so in "avoid Hong Kong. Singapore to Tokyo" the avoid does not carry
# over to Singapore.
def stream(text: str) -> list[str]:
    """Words in reading order, with "|" where one thought ends (; · newline, or a full stop)."""
    t = fold(text)
    t = re.sub(r"[;·|\n]+|\.(?=\s|$)", " | ", t)
    return re.findall(r"\||[a-z0-9]+", t)


# The last day of a quarter. A typed RFS quarter becomes the service date that route search uses.
def quarter_end(q: str) -> str:
    """"2027-Q3" → "2027-09-30"."""
    y, n = q.split("-Q")
    return f"{int(y)}-{[3, 6, 9, 12][int(n) - 1]:02d}-{[31, 30, 30, 31][int(n) - 1]:02d}"


# What reading a piece of text found, before it is turned into proposals. `places` are the plain
# mentions, so they are the end points. `routing` is the constraints dict (it can become a
# RouteConstraints). `chips` and `unresolved` are for the person looking at the screen: what we
# understood, and what we saw but could not use.
@dataclass
class Reading:
    places: list[Mention]            # places named plainly — the end points, in reading order
    soft_systems: list[str]          # cable systems named plainly — a preference, not a rule
    routing: dict                    # RouteConstraints as a dict
    chips: list[dict]                # what was read, for people: {polarity, what, id, label, matched}
    unresolved: list[str]            # things seen but not usable ("Japan is a country — choose a city")
    countries: list = field(default_factory=list)    # unscoped country names: (start, end, ISO code, text) — an end when a cable system is named


# Reads the routing options (diversity, hop limits, objective, Prospective Cables) out of the text
# and returns them as a partial RouteConstraints dict. Only the keys that were found are in it. For
# diversity and objective the first pattern that matches wins.
def _technical(text: str) -> dict:
    t = fold(text)
    out: dict = {}
    for rx, kind in DIVERSITY_RES:
        if rx.search(t):
            out["diversity"] = kind
            break
    else:
        m = TERRESTRIAL_DIVERSITY_RE.search(t)
        if m:
            end = (m.group(1) or "both").replace(" ", "").replace("-", "")
            out["diversity"] = {"origin": "terrestrial_origin", "aend": "terrestrial_origin", "destination": "terrestrial_destination",
                                "zend": "terrestrial_destination"}.get(end, "terrestrial_both")
    for m in HOPS_RE.finditer(t):
        key = "max_wet_hops" if m.group(2) in ("wet", "submarine", "subsea", "undersea") else "max_terrestrial_hops"
        out[key] = max(1, int(m.group(1)))
    for rx, kind in OBJECTIVE_RES:
        if rx.search(t):
            out["optimise_for"] = kind
            break
    if TARGET_CABLES_RE.search(t):
        out["include_target_cables"] = True
    return out


def _without_technical(text: str) -> str:
    """The text with the diversity / hop-limit / objective / Prospective Cable phrases cut out, so their words ("terrestrial",
    "via prospective cables") are not mistaken for cable systems or via cues."""
    t = fold(text)
    for rx in [*(r for r, _ in DIVERSITY_RES), TERRESTRIAL_DIVERSITY_RE, HOPS_RE, *(r for r, _ in OBJECTIVE_RES), TARGET_CABLES_RE]:
        t = rx.sub(" ; ", t)
    return t


# The warning shown when a country is named with no cue. A country is an end point only when a cable
# is named (BR-62).
def _country_message(code: str) -> str:
    return f"{country_name(code)} is a country — pick a city or PoP for the end point (or say “via / avoid {country_name(code)}”)"


# The capitals "US" are the United States where a place is expected ("SG to US"); the pronoun "us" is lower case, and a cable name such
# like "SEA-US" or an amount like "US$5k" is left alone.
US_RE = re.compile(r"(?<![-\w$])US(?![-\w$])")


# The free-text reader. Walks the words once, left to right, and sorts what it recognises into three
# piles:
#   places with no cue                 -> end points (Reading.places), paired up later
#   places, cables, countries with cue -> constraints, shown as chips
#   things it saw but cannot use       -> `unresolved` messages for the person
# The one piece of state is `scope`: None, "include" or "avoid". A cue word sets it and it stays set
# for the words after it, so "avoid China and Russia" avoids both. It is cleared at the end of a
# thought, at a scope-ending word (to, from, but ...) and at any unknown word that is not just
# filler. It is attached to Gazetteer as `read` further down.
def _read(self: "Gazetteer", text: str) -> Reading:
    # Step 1: cut the technical phrases out first (and turn a capital US into USA), then split into
    # words with thought breaks.
    toks = stream(_without_technical(US_RE.sub("USA", text)))
    places: list[Mention] = []
    soft: list[str] = []
    chips: list[dict] = []
    unresolved: list[str] = []
    countries: list[tuple] = []
    # The constraints being collected, one list per RouteConstraints field.
    cons: dict[str, list[str]] = {k: [] for k in (
        "must_include_nodes", "must_avoid_nodes", "must_include_segments", "must_avoid_segments", "must_include_systems",
        "must_avoid_systems", "must_include_countries", "must_avoid_countries")}

    # Record one constraint, once. `ident` can be a list because avoiding a city means avoiding
    # every node in it. The chip is what the person sees on screen.
    def constrain(polarity: str, what: str, ident, label: str, matched: str):
        ids = ident if isinstance(ident, list) else [ident]
        kind = {"node": "nodes", "city": "nodes", "segment": "segments", "system": "systems", "country": "countries"}[what]
        key = f"must_{polarity}_{kind}"
        new = [i for i in ids if i not in cons[key]]
        if new:
            cons[key].extend(new)
            chips.append({"polarity": polarity, "what": what, "id": ids[0], "ids": ids, "label": label, "matched": matched})

    # Step 2: walk the words.
    scope: Optional[str] = None
    i = 0
    while i < len(toks):
        t = toks[i]
        # End of a thought: the cue stops applying.
        if t == "|":
            scope, i = None, i + 1
            continue
        # A cue word. A negator just before an include cue flips it, so "not via X" avoids X.
        if t in INCLUDE_CUES or t in AVOID_CUES:
            scope = "avoid" if (t in AVOID_CUES or (i > 0 and toks[i - 1] in NEGATORS)) else "include"
            i += 1
            continue
        if t == "no" and i + 1 < len(toks) and self._match(toks, i + 1) is not None:
            scope, i = "avoid", i + 1                # "no Russia" avoids it; "no protection" says nothing about routing
            continue
        # Try the longest known phrase starting at this word.
        hit = self._match(toks, i)
        if hit is None:
            # Nothing known starts here. A scope-ending word closes the scope. Any other unknown
            # word that is not filler gets a fuzzy-city try first, and if that fails it closes the
            # scope too.
            if t in SCOPE_END:
                scope = None
            elif t not in FILLERS and t not in STOPWORDS:
                fuzzy = self._fuzzy(toks, i)
                if fuzzy:
                    n, place = fuzzy
                    if scope is None:
                        places.append(Mention(i, i + n, place, " ".join(toks[i:i + n])))
                    else:
                        self._place_constraint(scope, place, " ".join(toks[i:i + n]), constrain, unresolved)
                    i += n
                    continue
                scope = None
            i += 1
            continue
        kind, n, val = hit
        matched = " ".join(toks[i:i + n])
        i += n
        if kind == "ignore":
            continue
        # A place with no cue is an end point. With a cue it is a constraint on the route (see
        # _place_constraint).
        if kind == "place":
            if scope is None:
                places.append(Mention(i - n, i, val, matched))
            else:
                self._place_constraint(scope, val, matched, constrain, unresolved)
        # A cable system. With a cue it is a hard rule. Without one it is only a preference
        # (systems_hint).
        elif kind == "system":
            if scope is None:
                if val not in soft:
                    soft.append(val)
            else:
                constrain(scope, "system", val, self.system_label.get(val, val), matched)
        # A cable segment is always a constraint, and an include when no cue was given.
        elif kind == "segment":
            constrain(scope or "include", "segment", val, self.segment_label.get(val, val), matched)
        # A country with no cue is not an end point, but we remember where it was: _land_ends can
        # use it if a cable is named.
        elif kind == "country":
            if scope is None:
                unresolved.append(_country_message(val))
                countries.append((i - n, i, val, matched))
            else:
                constrain(scope, "country", val, country_name(val), matched)
    # Step 3: something both included and avoided can never be satisfied, so say so.
    for inc, av in (("must_include_nodes", "must_avoid_nodes"), ("must_include_segments", "must_avoid_segments"),
                    ("must_include_systems", "must_avoid_systems"), ("must_include_countries", "must_avoid_countries")):
        both = set(cons[inc]) & set(cons[av])
        if both:
            unresolved.append(f"{', '.join(sorted(both))} is both included and avoided — nothing can satisfy that")
    # The include/avoid lists and the technical options use different keys, so this is a plain
    # merge.
    routing = {**cons, **_technical(text)}
    return Reading(places, soft, routing, chips, unresolved, countries)


# Longest phrase starting at word i. At each length it tries ignore rules, places, segments, systems
# and countries in that order, so a place beats a segment with the same words. Returns (kind, length
# in words, value) or None. Same job as the loop inside scan(), plus segments and countries, which
# only matter once there is a cue.
def _match(self: "Gazetteer", toks: list[str], i: int):
    for n in range(min(self.max_len, len(toks) - i), 0, -1):
        key = tuple(toks[i:i + n])
        if key in self.ignore:
            return ("ignore", n, None)
        if key in self.phrases:
            return ("place", n, self.phrases[key])
        if key in self.segment_phrases:
            return ("segment", n, self.segment_phrases[key])
        if key in self.system_phrases:
            return ("system", n, self.system_phrases[key])
        if key in self.country_keys:
            return ("country", n, self.country_keys[key])
    return None


def _place_constraint(self: "Gazetteer", polarity: str, place: Place, matched: str, constrain, unresolved: list[str]) -> None:
    """A place with a via / avoid cue is a constraint on routing, not an end point. A PoP is itself; a city means
    its landing station when included (any one will do) and all of its nodes when avoided."""
    ep = place.endpoint
    if ep.level == "pop":
        constrain(polarity, "node", ep.node_id, place.label, matched)
    elif ep.level == "city":
        nodes = self.city_nodes.get((ep.city or "").lower(), [])
        usable = [n for n in nodes if n.id in self.connected] or nodes
        if not usable:
            unresolved.append(f"{ep.city} has no nodes to route {'via' if polarity == 'include' else 'around'}")
        elif polarity == "include":
            constrain("include", "city", usable[0].id, f"{ep.city} ({usable[0].id})", matched)
        else:
            constrain("avoid", "city", [n.id for n in usable], ep.city or usable[0].id, matched)
    else:
        unresolved.append(f"{place.label} is a Target Site — routes cannot go {'via' if polarity == 'include' else 'around'} one")


def _landing(self: "Gazetteer", city: Optional[str], country: Optional[str], systems: set) -> tuple[Optional[Node], int]:
    """The cable landing station (CLS) where a named cable system comes ashore in a city, or in a country when no city is
    given — and how many such stations there were. A city with no PoP named is always assumed to end at a CLS; naming a
    system says which one. No system means no answer for a country (which of its stations?) and no change for a city."""
    if not systems:
        return None, 0
    # Where to look: the city's nodes if a city was given, otherwise every node in the country.
    pool = self.city_nodes.get((city or "").lower(), []) if city else self.country_nodes.get(country or "", [])
    # Only landing stations that are on the network and that one of the named cable systems touches.
    cls = [n for n in pool if str(getattr(n.type, "value", n.type)) == "landing_station" and n.id in self.connected
           and self.node_systems.get(n.id, set()) & systems]
    if not cls:
        return None, 0
    # Pick the best: the one most of the named systems land at, then the best connected, then lowest
    # id so it is stable.
    best = min(cls, key=lambda n: (-len(self.node_systems[n.id] & systems), -self.degree.get(n.id, 0), n.id))
    return best, len(cls)


# These four are defined as plain functions above and attached to the class here.
Gazetteer.landing = _landing                # type: ignore[attr-defined]
Gazetteer.read = _read                      # type: ignore[attr-defined]
Gazetteer._match = _match                   # type: ignore[attr-defined]
Gazetteer._place_constraint = _place_constraint   # type: ignore[attr-defined]


# ── Units and terms ──────────────────────────────────────────────────────────

# Reads the size and kind of service out of the text. Checked in this order, first one that matches
# wins: spectrum, then dark fibre, then lit bandwidth. `conf` says how sure each part is: exact (the
# text said it), guessed (we filled in a default) or missing. That confidence later decides
# auto_high vs auto_low (auto_enrich.classify). Lit sizes come back in Gbps whatever the unit in the
# text was.
def read_units(text: str) -> dict:
    """service_type, bandwidth_gbps, spectrum_fraction, quantity (+ how sure)."""
    t = fold(text)
    # Start from "lit, size unknown". Lit is the default service type, but its confidence is only
    # guessed until a size is found.
    out = {"service_type": "lit", "bandwidth_gbps": None, "spectrum_fraction": None, "quantity": None,
           "conf": {"service_type": "guessed", "size": "missing", "quantity": "guessed"}}
    if SPECTRUM_RE.search(t):
        out["service_type"] = "spectrum"
        out["conf"]["service_type"] = "exact"
        # "N GHz" is a share of a whole fibre pair (C_BAND_GHZ). Otherwise look for a spoken
        # fraction.
        ghz = GHZ_RE.search(t)
        if ghz:
            out["spectrum_fraction"] = round(min(1.0, float(ghz.group(1)) / C_BAND_GHZ), 4)
            out["conf"]["size"] = "exact"
        else:
            for rx, frac in FRACTIONS:
                if rx.search(t):
                    out["spectrum_fraction"] = frac
                    out["conf"]["size"] = "exact"
                    break
        # Said "spectrum" but not how much: assume a quarter and flag the size as guessed.
        if out["spectrum_fraction"] is None:
            out["spectrum_fraction"] = 0.25
            out["conf"]["size"] = "guessed"
    # Dark fibre. The size is the fibre itself, so it counts as exact. The number of pairs is the
    # quantity.
    elif FIBRE_RE.search(t):
        out["service_type"] = "fibre"
        out["conf"]["service_type"] = "exact"
        out["conf"]["size"] = "exact"
        m = FP_COUNT_RE.search(t)
        if m:
            out["quantity"] = int(m.group(1) or m.group(2))
            out["conf"]["quantity"] = "exact"
    else:
        m = BW_RE.search(t)
        if m:
            # Convert to Gbps: a unit starting with t is terabit (x1000), starting with m is megabit
            # (/1000), anything else is already Gbps.
            value, unit = float(m.group(2)), m.group(3)
            gbps = value * 1000 if unit.startswith("t") else value / 1000 if unit.startswith("m") else value
            if gbps > 0:
                out["bandwidth_gbps"] = gbps
                out["conf"]["size"] = "exact"
                out["conf"]["service_type"] = "exact"
                # The count can be in front ("2 x 100G") or behind ("100G x 2").
                qty = m.group(1) or m.group(4)
                if qty:
                    out["quantity"] = int(qty)
                    out["conf"]["quantity"] = "exact"
    return out


# Commercial terms: is it protected, IRU or lease, and the contract term as text. The "no
# protection" style phrases are removed before the protection words are looked for, so "no
# protection" does not read as protected. `commercial` stays "unknown" when nothing is said. That is
# a reading only, it is not a stored value.
def read_terms(text: str) -> dict:
    t = fold(text)
    commercial = "iru" if IRU_RE.search(t) else "lease" if LEASE_RE.search(t) else "unknown"
    term = TERM_RE.search(t)
    term_text = f"{term.group(1)} {term.group(2)}" if term else None
    return {"protected": bool(PROTECT_RE.search(NOT_PROTECTED_RE.sub(" ", t))), "commercial": commercial, "term": term_text}


# Pulls the first number out of a CRM cell ("$14,000" gives 14000.0). Used for the line item's
# target price column.
def parse_price(v) -> Optional[float]:
    m = re.search(r"\d[\d,]*(?:\.\d+)?", str(v or ""))
    return float(m.group().replace(",", "")) if m else None


# First whole number in a CRM cell, or None. Used for the line item's quantity column.
def parse_int(v) -> Optional[int]:
    m = re.search(r"\d+", str(v or ""))
    return int(m.group()) if m else None


# ── Proposals ────────────────────────────────────────────────────────────────

# One end of a proposal as a plain dict for the API. A missing end has no endpoint and confidence
# "missing".
def _ep_dict(m: Optional[Mention]) -> dict:
    if m is None:
        return {"endpoint": None, "label": None, "confidence": "missing", "matched": None}
    return {"endpoint": m.place.endpoint.model_dump(), "label": m.place.label,
            "confidence": m.place.confidence, "matched": m.text}


# The short form of a label for a solution name: "SYEQ - Singapore" gives "Singapore", "Tokyo
# (city)" gives "Tokyo".
def _short(label: Optional[str]) -> str:
    if not label:
        return "?"
    return label.split(" - ", 1)[-1].replace(" (city)", "")


# Builds one proposal dict from an A end, a Z end and what was read. This dict is the shape that
# auto_enrich.solution_from and the wizard and parser endpoints work with. Routing starts empty here
# and _attach fills it in. `qty_default` is a quantity that came from its own CRM column, used when
# the text did not state one. The name is "A–Z [Protected] size", for example "Singapore–Tokyo
# Protected 100G" (the solution name uses the place, not the landing station name).
def _proposal(a: Optional[Mention], z: Optional[Mention], units: dict, terms: dict, systems: list[str],
              rfs: Optional[str], source: str, qty_default: Optional[int], pairing: str) -> dict:
    qty = units["quantity"] or qty_default or 1
    conf = dict(units["conf"])
    if qty_default and not units["quantity"]:
        conf["quantity"] = "exact"
    size = (f"{_fmt_gbps(units['bandwidth_gbps'])}" if units["service_type"] == "lit" and units["bandwidth_gbps"]
            else "Dark Fibre" if units["service_type"] == "fibre"
            else f"{_fraction_label(units['spectrum_fraction'])} Spectrum" if units["service_type"] == "spectrum" else "")
    end_a = a.place.short if a and a.place.short else _short(_ep_dict(a)["label"])
    end_z = z.place.short if z and z.place.short else _short(_ep_dict(z)["label"])
    name = f"{end_a}–{end_z}{' Protected' if terms['protected'] else ''} {size}".strip()
    return {
        "name": name, "source_text": source, "pairing": pairing,
        "a_end": _ep_dict(a), "z_end": _ep_dict(z),
        "service_type": units["service_type"], "bandwidth_gbps": units["bandwidth_gbps"],
        "spectrum_fraction": units["spectrum_fraction"], "quantity": qty,
        "protected": terms["protected"], "commercial": terms["commercial"], "term": terms["term"],
        "rfs_quarter": rfs, "systems_hint": systems, "target_price": None,
        # Protection and commercial type are "guessed" when the text did not say. An RFS quarter is
        # "missing" when we have none.
        "confidence": {**conf, "protected": "exact" if terms["protected"] else "guessed",
                       "commercial": "guessed" if terms["commercial"] == "unknown" else "exact",
                       "rfs_quarter": "exact" if rfs else "missing"},
        "options": [],
        # Technical depth: what was read as routing constraints (and how to show it), and what could not be used.
        "routing": RouteConstraints().model_dump(mode="json"), "routing_read": [], "unresolved": [],
    }


# Adds the routing constraints to a proposal. A typed RFS quarter also sets the service date on the
# route search. Asking for any kind of diversity means the solution is protected, even if the word
# "protected" never appeared.
def _attach(prop: dict, reading: Reading, service_quarter: Optional[str] = None) -> dict:
    routing = dict(reading.routing)
    if service_quarter:
        routing["service_date"] = quarter_end(service_quarter)
    prop["routing"] = RouteConstraints(**routing).model_dump(mode="json")
    prop["routing_read"] = [*reading.chips, *_info_chips(prop["routing"])]
    prop["unresolved"] = reading.unresolved
    if prop["routing"]["diversity"] not in (None, "none"):
        prop["protected"] = True
    return prop


# Chips for the routing options that are not an include or an avoid (diversity, hop limits,
# objective, date, Prospective Cables). Polarity "info": they only report what was understood.
def _info_chips(r: dict) -> list[dict]:
    out = []
    if r.get("diversity"):
        out.append({"polarity": "info", "what": "diversity", "id": r["diversity"], "label": r["diversity"].replace("_", " ") + " diversity", "matched": ""})
    if r.get("max_wet_hops"):
        out.append({"polarity": "info", "what": "limit", "id": "max_wet_hops", "label": f"at most {r['max_wet_hops']} wet hop(s)", "matched": ""})
    if r.get("max_terrestrial_hops"):
        out.append({"polarity": "info", "what": "limit", "id": "max_terrestrial_hops", "label": f"at most {r['max_terrestrial_hops']} terrestrial hop(s)", "matched": ""})
    if r.get("optimise_for"):
        out.append({"polarity": "info", "what": "objective", "id": r["optimise_for"], "label": f"optimise for {r['optimise_for']}", "matched": ""})
    if r.get("service_date"):
        out.append({"polarity": "info", "what": "date", "id": r["service_date"], "label": f"in service by {r['service_date']}", "matched": ""})
    if r.get("include_target_cables"):
        out.append({"polarity": "info", "what": "target", "id": "include_target_cables", "label": "Prospective Cables allowed", "matched": ""})
    return out


# 1000 Gbps and up is shown in T ("1.2T"), the rest in G ("100G").
def _fmt_gbps(g: float) -> str:
    return f"{g / 1000:g}T" if g >= 1000 else f"{g:g}G"


# A spectrum fraction as it is written in a solution name: ¼, ½, ¾, ⅛, Full, otherwise a percent.
def _fraction_label(f: Optional[float]) -> str:
    return {0.25: "¼", 0.5: "½", 0.75: "¾", 1.0: "Full", 0.125: "⅛"}.get(f or 0, f"{round((f or 0) * 100)}%")


# Proposals for a CRM deal. Two routes, tried in this order:
#   1. The deal has CRM line items: each line becomes a proposal. The A-end and Z-end columns are
#     scanned for places, and the product, bandwidth, path and term columns are read for size and
#     terms.
#   2. No line items: fall back to the free text of the deal (name, description, other CRM fields,
#     notes), see propose_text.
def propose(project: Project, gaz: Gazetteer, rfs_from) -> list[dict]:
    """Solution proposals for an opportunity (ALG-09 steps 1–5)."""
    out: list[dict] = []
    for line in project.crm_lines or []:
        # Product, bandwidth, path and term are read together as one string for units, protection
        # and cues.
        text = " ".join(str(line.get(k, "")) for k in ("product", "bandwidth", "path", "term"))
        a_list, sys_a = gaz.scan(line.get("a_end", ""))
        z_list, sys_z = gaz.scan(line.get("z_end", ""))
        reading = gaz.read(text)
        # The path column can name both ends when the A-end and Z-end columns gave nothing.
        path_list = gaz.read(line.get("path", "")).places
        sys_p = reading.soft_systems
        if not a_list and not z_list and len(path_list) >= 2:
            a_list, z_list = path_list[:1], path_list[1:2]
        units = read_units(text)
        terms = read_terms(text)
        if reading.routing.get("diversity") not in (None, "none"):
            terms["protected"] = True
        # Cable systems named in either end column or the text, once each, in the order seen.
        systems = list(dict.fromkeys([*sys_a, *sys_z, *sys_p]))
        prop = _proposal(a_list[0] if a_list else None, z_list[0] if z_list else None, units, terms, systems,
                         rfs_from(line.get("rfs")) or project.close_quarter,
                         " · ".join(f"{k}: {v}" for k, v in line.items() if v), parse_int(line.get("quantity")),
                         "line item")
        prop["target_price"] = parse_price(line.get("target_price"))
        out.append(_attach(prop, reading))
    if out:
        return out
    # Step 2: no line items. Gather every bit of free text on the deal, drop repeats, and read it as
    # one piece.
    pieces = [project.name or "", project.opportunity_name or "", project.description or ""]
    pieces += [str(v) for k, v in (project.crm_fields or {}).items() if isinstance(v, str) and len(v) > 2]
    pieces.append(project.notes or "")
    text = " · ".join(dict.fromkeys(p for p in pieces if p))
    return propose_text(text, gaz, project.close_quarter)


# A price after a price word ("target", "price", "budget", MRC, NRC), a currency symbol or a
# currency code, with an optional k ("14k"). The number alone is not a price, it has to follow one
# of those.
PRICE_RE = re.compile(r"(?:\b(?:target|price|budget|mrc|nrc)\b(?:\s+price)?\s*(?:of|is|at|:|=)?\s*[$£€]?\s*|[$£€]\s*|\b(?:usd|aud|sgd|eur|gbp)\b\s*)(\d[\d,]*(?:\.\d+)?)\s*(k\b)?", re.I)


def read_price(text: str) -> Optional[float]:
    """"target $14,000", "USD 14k", "price 12000" → 14000.0 (a number must follow a price word or a currency)."""
    m = PRICE_RE.search(text or "")
    if not m:
        return None
    v = float(m.group(1).replace(",", ""))
    return v * 1000 if m.group(2) else v


def _land_ends(gaz: "Gazetteer", reading: Reading) -> list[Mention]:
    """The end-point places of a reading, with a named cable system taken to its landing station. "Singapore to USA using
    BiFrost" ends at BiFrost's CLS in Singapore and in the USA: a city becomes that CLS, and a country — otherwise not an end
    point — becomes the system's CLS there. With no system named a city stays a city (it will end at a CLS when routed)."""
    # Cable systems named anywhere in the text, hard or soft. They decide which landing station each
    # end uses.
    named = set(reading.routing.get("must_include_systems") or []) | set(reading.soft_systems)
    out: list[tuple[int, Mention]] = [(m.start, m) for m in reading.places]
    chips: list[tuple[int, dict]] = []
    # First the countries that were named with no cue. They become an end only if a named cable
    # lands there.
    for start, end, code, text in reading.countries:
        node, n = gaz.landing(None, code, named)
        if node is None:
            continue
        reading.unresolved = [u for u in reading.unresolved if u != _country_message(code)]
        ep = ForecastEndpoint(level="pop", node_id=node.id)
        out.append((start, Mention(start, end, Place(ep, places.node_label(node.id, node.name), "exact", 1, node.city or country_name(code)), text)))
        chips.append((start, _landing_chip(gaz, country_name(code), node, n, named)))
    # Then every city end that has a named cable landing in it becomes that landing station (a PoP).
    # Others stay as they are.
    landed: list[tuple[int, Mention]] = []
    for start, m in out:
        ep = m.place.endpoint
        node, n = gaz.landing(ep.city, ep.country, named) if ep.level == "city" else (None, 0)
        if node is not None:
            m = Mention(m.start, m.end, Place(ForecastEndpoint(level="pop", node_id=node.id), places.node_label(node.id, node.name), m.place.confidence, 1, ep.city), m.text)
            chips.append((start, _landing_chip(gaz, ep.city or "", node, n, named)))
        landed.append((start, m))
    # Put the chips in reading order so they line up with the ends on screen.
    reading.chips.extend(c for _, c in sorted(chips, key=lambda x: x[0]))
    return [m for _, m in sorted(landed, key=lambda x: x[0])]


# The explanatory chip, e.g. "Singapore ends at TUAS (BiFrost landing station)".
def _landing_chip(gaz: "Gazetteer", where: str, node: Node, count: int, systems: set) -> dict:
    names = " / ".join(gaz.system_label.get(s, s) for s in sorted(systems & gaz.node_systems.get(node.id, set())))
    more = f" — {count} of its landing stations are there, name one to choose" if count > 1 else ""
    return {"polarity": "info", "what": "landing", "id": node.id, "label": f"{where} ends at {node.id} ({names} landing station){more}", "matched": ""}


# "1.2T each". Groups: the number and the unit.
EACH_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(tbps|tb|t|gbps|gb|g)\s+each\b")


def _each_split(text: str, gaz: Gazetteer) -> Optional[tuple[float, list[str]]]:
    """"New 1.2T each on BiFrost, Echo and SEA-US" → (1200.0, [BIFROST, ECHO, SEAUS]): a size said to be EACH, and the two or more cable
    systems it is on. Each system is a solution of its own, of that size; a total named elsewhere (a title that says 3.6T) is only the sum."""
    m = EACH_RE.search(fold(text))
    if not m:
        return None
    tail = gaz.read(fold(text)[m.end():])
    systems = list(dict.fromkeys([*tail.soft_systems, *tail.routing.get("must_include_systems", [])]))
    if len(systems) < 2:
        return None
    return float(m.group(1)) * (1000 if m.group(2).startswith("t") else 1), systems


def _for_system(reading: Reading, system: str) -> Reading:
    """The reading as it stands for ONE of several cable systems: only that system is named, so only its landing stations are used."""
    routing = {**reading.routing, "must_include_systems": [system] if system in reading.routing.get("must_include_systems", []) else []}
    chips = [c for c in reading.chips if c.get("what") != "system" or system in (c.get("ids") or [c.get("id")])]
    return Reading(list(reading.places), [system], routing, chips, list(reading.unresolved), list(reading.countries))


def propose_text(text: str, gaz: Gazetteer, rfs_quarter: Optional[str] = None, *, rfs_from=None, source: str = "free text") -> list[dict]:
    """Solution proposals read from one piece of free text: places paired in reading order, then units, protection,
    commercial terms. Used for a deal's CRM text (rfs_quarter = its close quarter) and for the Solution Parser
    (typed text: `rfs_from` also reads an RFS quarter, and a target price, out of the text itself).
    "N each on A, B and C" is one solution per cable system, each of size N."""
    split = _each_split(text, gaz)
    if split:
        gbps, systems = split
        return [p for sid in systems for p in _propose_one(text, gaz, rfs_quarter, rfs_from, source, system=sid, each_gbps=gbps)]
    return _propose_one(text, gaz, rfs_quarter, rfs_from, source)


# Does the work of propose_text for one reading. Steps: read the text, take named cables to their
# landing stations, collapse repeats, read units and terms, pair the places up, then build a
# proposal per pair.
def _propose_one(text: str, gaz: Gazetteer, rfs_quarter: Optional[str], rfs_from, source: str, *, system: Optional[str] = None,
                 each_gbps: Optional[float] = None) -> list[dict]:
    reading = gaz.read(text)
    if system:
        reading = _for_system(reading, system)
    systems = reading.soft_systems
    # Step 1: the end points, with named cables taken to their landing stations.
    ends = _land_ends(gaz, reading)
    places: list[Mention] = []
    for m in ends:
        # The same place twice in a row counts once, so it does not throw off the pairing by
        # position below.
        if places and places[-1].place.endpoint == m.place.endpoint:
            continue
        places.append(m)
    units, terms = read_units(text), read_terms(text)
    # "N each on A, B and C": the size is stated outright, so it is exact, and there is no quantity.
    if each_gbps:
        units.update(bandwidth_gbps=each_gbps, quantity=None, service_type="lit")
        units["conf"] = {**units["conf"], "size": "exact", "service_type": "exact"}
    if reading.routing.get("diversity") not in (None, "none"):
        terms["protected"] = True            # asking for a diversity type implies a protect path
    # Only typed text (the Solution Parser) reads an RFS quarter and a price out of itself. CRM text
    # uses the deal's close quarter instead.
    typed_rfs = rfs_from(text) if rfs_from else None
    price = read_price(text) if rfs_from else None
    # Step 2: pair places in reading order: 1st with 2nd, 3rd with 4th. The same corridor named
    # twice, either way round, is one pair.
    pairs = []
    seen_pairs: set = set()
    for i in range(0, len(places) - 1, 2):
        a_m, z_m = places[i], places[i + 1]
        key = frozenset((a_m.place.endpoint.model_dump_json(), z_m.place.endpoint.model_dump_json()))
        if key in seen_pairs:
            continue              # the same corridor named again (deal name and description), either way round
        seen_pairs.add(key)
        pairs.append((a_m, z_m))
    # A single place is a half-read pair: we have an A end and the Z end is missing.
    if not pairs and places:
        pairs = [(places[0], None)]
    out: list[dict] = []
    for a, z in pairs:
        p = _proposal(a, z, units, terms, systems, typed_rfs or rfs_quarter, text[:400], None,
                      source if len(pairs) == 1 else f"{source}, paired in reading order")
        # No quarter typed, so the close quarter was used. That is a guess, or missing if there is
        # no close quarter either.
        if typed_rfs is None and rfs_from:
            p["confidence"]["rfs_quarter"] = "guessed" if rfs_quarter else "missing"
        if price is not None:
            p["target_price"] = price
        # One size in the text but several corridors, so it is no longer certain the size is for
        # each. It drops from exact to guessed.
        if len(pairs) > 1:
            p["confidence"]["size"] = "guessed" if p["confidence"]["size"] == "exact" else p["confidence"]["size"]
        out.append(_attach(p, reading, typed_rfs if rfs_from else None))
    return out


# ── Route options (ALG-09 step 6) ────────────────────────────────────────────

def candidate_nodes(ep: Optional[ForecastEndpoint], nodes: list[Node], sites: dict, connected: set,
                    systems: Optional[set] = None, node_systems: Optional[dict] = None) -> list[Node]:
    """Python twin of the frontend's forecastUi.candidateNodes (ALG-06). A city with no PoP named ends at a cable landing
    station (CLS): its landing stations come first and are the only ones offered when it has any. Naming cable systems
    prefers the CLS those systems land at — in the city, else the nearest of theirs in the same country."""
    if ep is None:
        return []
    if ep.level == "pop":
        return [n for n in nodes if n.id == ep.node_id]
    systems, node_systems = systems or set(), node_systems or {}

    # A cable landing station (CLS) is where a subsea cable comes ashore.
    def is_cls(n: Node) -> bool:
        return str(getattr(n.type, "value", n.type)) == "landing_station"

    # Keep only the nodes the named cable systems touch, the ones touched by most of them first.
    # Nothing named gives an empty list.
    def on_systems(pool: list[Node]) -> list[Node]:
        return sorted([n for n in pool if node_systems.get(n.id, set()) & systems],
                      key=lambda n: -len(node_systems[n.id] & systems)) if systems else []

    # Connected nodes in a country, landing stations first, then nearest first.
    def nearby(country: str, lat: float, lng: float) -> list[Node]:
        pool = [n for n in nodes if n.id in connected and n.country == country]
        return sorted(pool, key=lambda n: (not is_cls(n), haversine_km(lat, lng, n.lat, n.lng)))

    if ep.level == "city":
        # Every node in the city (matching country too, when the end point has one).
        in_city = [n for n in nodes if (n.city or "").lower() == (ep.city or "").lower()
                   and (not ep.country or n.country == ep.country)]
        # The city's own nodes that are on the network, landing stations first.
        own = sorted([n for n in in_city if n.id in connected], key=lambda n: not is_cls(n))
        landing = [n for n in own if is_cls(n)]
        # The city has landing stations of its own: use only those, the ones on the named systems
        # first.
        if on_systems(landing):
            return on_systems(landing)[:8]
        if landing:
            return landing[:8]
        if not in_city:
            return []
        # No landing station in the city itself (Tokyo's are outside it): it ends at the nearest ones in the country — those of
        # the named systems first — with the city's own connected PoPs after them as a fallback.
        lat = sum(n.lat for n in in_city) / len(in_city)
        lng = sum(n.lng for n in in_city) / len(in_city)
        # Nearest landing stations in the country, measured from the middle of the city's nodes.
        near = [n for n in nearby(in_city[0].country, lat, lng) if is_cls(n)]
        seen = {n.id for n in (on_systems(near) or near)}
        # Landing stations first, then the city's own connected nodes not already listed. At most 8.
        return [*(on_systems(near) or near), *[n for n in own if n.id not in seen]][:8]
    # A Target Site end. A promoted site is its node. Otherwise the nearest connected nodes in its
    # country. The browser version also puts the nearest on-net PoP first, this one does not.
    site = sites.get(ep.target_site_id)
    if site is None:
        return []
    if site.promoted_to_node_id:
        return [n for n in nodes if n.id == site.promoted_to_node_id]
    return nearby(site.country, site.lat, site.lng)[:8]
