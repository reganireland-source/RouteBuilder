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
# ─────────────────────────────────────────────────────────────────────────────
import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Optional

from ..models import AliasRule, CableSystem, ForecastEndpoint, Node, Project, TargetSite
from .logic import haversine_km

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

PROTECT_RE = re.compile(r"\b(protected|protection|diverse|diversity|1\s*\+\s*1|dual\s+path|resilient|redundant|ring)\b")
IRU_RE = re.compile(r"\biru\b")
LEASE_RE = re.compile(r"\b(lease|leased|leasing|mrc|monthly|rental)\b")
FIBRE_RE = re.compile(r"\b(dark\s+fib(?:re|er)|fib(?:re|er)\s+pairs?|\d+\s*fps?\b|fps?\s*x\s*\d+|df)\b")
FP_COUNT_RE = re.compile(r"\b(\d+)\s*(?:x\s*)?(?:fps?|fib(?:re|er)\s+pairs?|pairs?)\b|\b(?:fps?|pairs?)\s*x\s*(\d+)\b")
SPECTRUM_RE = re.compile(r"\b(spectrum|oss|open\s+spectrum|managed\s+spectrum|ghz)\b")
GHZ_RE = re.compile(r"\b(\d+(?:\.\d+)?)\s*ghz\b")
FRACTIONS = [
    (re.compile(r"\b(three\s+quarters?|3\s*/\s*4|75\s*%)\b"), 0.75),
    (re.compile(r"\b(half|1\s*/\s*2|50\s*%)\b"), 0.5),
    (re.compile(r"\b(third|1\s*/\s*3)\b"), 1 / 3),
    (re.compile(r"\b(quarter|1\s*/\s*4|25\s*%)\b"), 0.25),
    (re.compile(r"\b(eighth|1\s*/\s*8|12\.5\s*%)\b"), 0.125),
    (re.compile(r"\b(full\s+spectrum|whole\s+spectrum|100\s*%)\b"), 1.0),
]
C_BAND_GHZ = 4800.0   # usable C-band per fibre pair, for "N GHz" spectrum requests
BW_RE = re.compile(
    r"(?:\b(\d+)\s*[x×*]\s*)?\b(\d+(?:\.\d+)?)\s*(tbps|tb|t|gbps|gbe|ge|gb|g|gig|mbps|mb|m)\b(?:\s*[x×*]\s*(\d+)\b)?")
TERM_RE = re.compile(r"\b(\d+)\s*(?:-\s*)?(years?|yrs?|y|months?|mths?|mo)\b")


def fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", text or "") if not unicodedata.combining(c)).lower()


def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", fold(text))


# ── Gazetteer ────────────────────────────────────────────────────────────────

@dataclass
class Place:
    endpoint: ForecastEndpoint
    label: str
    confidence: str       # alias | exact | fuzzy
    priority: int         # lower wins when two phrases tie on length


@dataclass
class Mention:
    start: int
    end: int
    place: Place
    text: str


class Gazetteer:
    def __init__(self, nodes: list[Node], sites: list[TargetSite], systems: list[CableSystem],
                 rules: list[AliasRule]):
        self.phrases: dict[tuple, Place] = {}
        self.ignore: set[tuple] = set()
        self.system_phrases: dict[tuple, str] = {}
        self.cities: dict[str, Place] = {}
        live_sites = [s for s in sites if not s.deleted]

        def add(phrase: str, place: Place):
            key = tuple(tokens(phrase))
            if not key or (len(key) == 1 and (key[0] in STOPWORDS or key[0].isdigit())):
                return
            cur = self.phrases.get(key)
            if cur is None or place.priority < cur.priority:
                self.phrases[key] = place

        for r in rules:
            key = tuple(tokens(r.pattern))
            if r.kind == "ignore":
                self.ignore.add(key)
            elif r.kind == "system" and r.system_id:
                self.system_phrases[key] = r.system_id
            elif r.kind == "endpoint" and r.endpoint:
                add(r.pattern, Place(r.endpoint, self._label(r.endpoint, nodes, live_sites), "alias", 0))
        for n in nodes:
            ep = ForecastEndpoint(level="pop", node_id=n.id)
            add(n.id, Place(ep, f"{n.id} · {n.name}", "exact", 1))
            add(n.name, Place(ep, f"{n.id} · {n.name}", "exact", 4))
        for s in live_sites:
            if s.promoted_to_node_id:
                continue
            ep = ForecastEndpoint(level="target_site", target_site_id=s.id)
            add(s.id, Place(ep, f"{s.id} · {s.name}", "exact", 2))
            add(s.name, Place(ep, f"{s.id} · {s.name}", "exact", 2))
            if s.facility:
                add(s.facility, Place(ep, f"{s.id} · {s.name}", "exact", 2))
        for n in nodes:
            # A waypoint such as a branching unit may carry a city but no country; it is not a place
            # anyone buys service to, and a city end point needs both.
            if n.city and n.country and n.city.lower() not in self.cities:
                place = Place(ForecastEndpoint(level="city", city=n.city, country=n.country),
                              f"{n.city} (city)", "exact", 3)
                self.cities[n.city.lower()] = place
                add(n.city, place)
        for abbr, city in ABBREVIATIONS.items():
            place = self.cities.get(city.lower())
            if place:
                add(abbr, Place(place.endpoint, place.label, "exact", 5))
        for sy in systems:
            for phrase in {sy.id, sy.name}:
                key = tuple(tokens(phrase))
                if key and not (len(key) == 1 and key[0] in STOPWORDS):
                    self.system_phrases.setdefault(key, sy.id)
        self.max_len = max((len(k) for k in [*self.phrases, *self.system_phrases, *self.ignore]), default=1)
        self.city_words = {k: p for k, p in self.cities.items()}

    @staticmethod
    def _label(ep: ForecastEndpoint, nodes: list[Node], sites: list[TargetSite]) -> str:
        if ep.level == "pop":
            n = next((x for x in nodes if x.id == ep.node_id), None)
            return f"{ep.node_id} · {n.name}" if n else str(ep.node_id)
        if ep.level == "target_site":
            s = next((x for x in sites if x.id == ep.target_site_id), None)
            return f"{ep.target_site_id} · {s.name}" if s else str(ep.target_site_id)
        return f"{ep.city} (city)"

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


# ── Units and terms ──────────────────────────────────────────────────────────

def read_units(text: str) -> dict:
    """service_type, bandwidth_gbps, spectrum_fraction, quantity (+ how sure)."""
    t = fold(text)
    out = {"service_type": "lit", "bandwidth_gbps": None, "spectrum_fraction": None, "quantity": None,
           "conf": {"service_type": "guessed", "size": "missing", "quantity": "guessed"}}
    if SPECTRUM_RE.search(t):
        out["service_type"] = "spectrum"
        out["conf"]["service_type"] = "exact"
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
        if out["spectrum_fraction"] is None:
            out["spectrum_fraction"] = 0.25
            out["conf"]["size"] = "guessed"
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
            value, unit = float(m.group(2)), m.group(3)
            gbps = value * 1000 if unit.startswith("t") else value / 1000 if unit.startswith("m") else value
            if gbps > 0:
                out["bandwidth_gbps"] = gbps
                out["conf"]["size"] = "exact"
                out["conf"]["service_type"] = "exact"
                qty = m.group(1) or m.group(4)
                if qty:
                    out["quantity"] = int(qty)
                    out["conf"]["quantity"] = "exact"
    return out


def read_terms(text: str) -> dict:
    t = fold(text)
    commercial = "iru" if IRU_RE.search(t) else "lease" if LEASE_RE.search(t) else "unknown"
    term = TERM_RE.search(t)
    term_text = f"{term.group(1)} {term.group(2)}" if term else None
    return {"protected": bool(PROTECT_RE.search(t)), "commercial": commercial, "term": term_text}


def parse_price(v) -> Optional[float]:
    m = re.search(r"\d[\d,]*(?:\.\d+)?", str(v or ""))
    return float(m.group().replace(",", "")) if m else None


def parse_int(v) -> Optional[int]:
    m = re.search(r"\d+", str(v or ""))
    return int(m.group()) if m else None


# ── Proposals ────────────────────────────────────────────────────────────────

def _ep_dict(m: Optional[Mention]) -> dict:
    if m is None:
        return {"endpoint": None, "label": None, "confidence": "missing", "matched": None}
    return {"endpoint": m.place.endpoint.model_dump(), "label": m.place.label,
            "confidence": m.place.confidence, "matched": m.text}


def _short(label: Optional[str]) -> str:
    if not label:
        return "?"
    return label.split(" · ")[-1].replace(" (city)", "")


def _proposal(a: Optional[Mention], z: Optional[Mention], units: dict, terms: dict, systems: list[str],
              rfs: Optional[str], source: str, qty_default: Optional[int], pairing: str) -> dict:
    qty = units["quantity"] or qty_default or 1
    conf = dict(units["conf"])
    if qty_default and not units["quantity"]:
        conf["quantity"] = "exact"
    size = (f"{_fmt_gbps(units['bandwidth_gbps'])}" if units["service_type"] == "lit" and units["bandwidth_gbps"]
            else "Dark Fibre" if units["service_type"] == "fibre"
            else f"{_fraction_label(units['spectrum_fraction'])} Spectrum" if units["service_type"] == "spectrum" else "")
    name = f"{_short(_ep_dict(a)['label'])}–{_short(_ep_dict(z)['label'])}{' Protected' if terms['protected'] else ''} {size}".strip()
    return {
        "name": name, "source_text": source, "pairing": pairing,
        "a_end": _ep_dict(a), "z_end": _ep_dict(z),
        "service_type": units["service_type"], "bandwidth_gbps": units["bandwidth_gbps"],
        "spectrum_fraction": units["spectrum_fraction"], "quantity": qty,
        "protected": terms["protected"], "commercial": terms["commercial"], "term": terms["term"],
        "rfs_quarter": rfs, "systems_hint": systems, "target_price": None,
        "confidence": {**conf, "protected": "exact" if terms["protected"] else "guessed",
                       "commercial": "guessed" if terms["commercial"] == "unknown" else "exact",
                       "rfs_quarter": "exact" if rfs else "missing"},
        "options": [],
    }


def _fmt_gbps(g: float) -> str:
    return f"{g / 1000:g}T" if g >= 1000 else f"{g:g}G"


def _fraction_label(f: Optional[float]) -> str:
    return {0.25: "¼", 0.5: "½", 0.75: "¾", 1.0: "Full", 0.125: "⅛"}.get(f or 0, f"{round((f or 0) * 100)}%")


def propose(project: Project, gaz: Gazetteer, rfs_from) -> list[dict]:
    """Solution proposals for an opportunity (ALG-09 steps 1–5)."""
    out: list[dict] = []
    for line in project.crm_lines or []:
        text = " ".join(str(line.get(k, "")) for k in ("product", "bandwidth", "path", "term"))
        a_list, sys_a = gaz.scan(line.get("a_end", ""))
        z_list, sys_z = gaz.scan(line.get("z_end", ""))
        path_list, sys_p = gaz.scan(line.get("path", ""))
        if not a_list and not z_list and len(path_list) >= 2:
            a_list, z_list = path_list[:1], path_list[1:2]
        units = read_units(text)
        terms = read_terms(text)
        systems = list(dict.fromkeys([*sys_a, *sys_z, *sys_p]))
        prop = _proposal(a_list[0] if a_list else None, z_list[0] if z_list else None, units, terms, systems,
                         rfs_from(line.get("rfs")) or project.close_quarter,
                         " · ".join(f"{k}: {v}" for k, v in line.items() if v), parse_int(line.get("quantity")),
                         "line item")
        prop["target_price"] = parse_price(line.get("target_price"))
        out.append(prop)
    if out:
        return out
    pieces = [project.name or "", project.opportunity_name or "", project.description or ""]
    pieces += [str(v) for k, v in (project.crm_fields or {}).items() if isinstance(v, str) and len(v) > 2]
    pieces.append(project.notes or "")
    text = " · ".join(dict.fromkeys(p for p in pieces if p))
    mentions, systems = gaz.scan(text)
    places: list[Mention] = []
    for m in mentions:
        if places and places[-1].place.endpoint == m.place.endpoint:
            continue
        places.append(m)
    units, terms = read_units(text), read_terms(text)
    pairs = []
    seen_pairs: set = set()
    for i in range(0, len(places) - 1, 2):
        a_m, z_m = places[i], places[i + 1]
        key = frozenset((a_m.place.endpoint.model_dump_json(), z_m.place.endpoint.model_dump_json()))
        if key in seen_pairs:
            continue              # the same corridor named again (deal name and description), either way round
        seen_pairs.add(key)
        pairs.append((a_m, z_m))
    if not pairs and places:
        pairs = [(places[0], None)]
    for a, z in pairs:
        p = _proposal(a, z, units, terms, systems, project.close_quarter, text[:400], None,
                      "free text" if len(pairs) == 1 else "free text, paired in reading order")
        if len(pairs) > 1:
            p["confidence"]["size"] = "guessed" if p["confidence"]["size"] == "exact" else p["confidence"]["size"]
        out.append(p)
    return out


# ── Route options (ALG-09 step 6) ────────────────────────────────────────────

def candidate_nodes(ep: Optional[ForecastEndpoint], nodes: list[Node], sites: dict, connected: set) -> list[Node]:
    """Python twin of the frontend's forecastUi.candidateNodes (ALG-06)."""
    if ep is None:
        return []
    if ep.level == "pop":
        return [n for n in nodes if n.id == ep.node_id]

    def nearby(country: str, lat: float, lng: float) -> list[Node]:
        pool = [n for n in nodes if n.id in connected and n.country == country]
        return sorted(pool, key=lambda n: (str(getattr(n.type, "value", n.type)) != "landing_station",
                                           haversine_km(lat, lng, n.lat, n.lng)))

    if ep.level == "city":
        in_city = [n for n in nodes if (n.city or "").lower() == (ep.city or "").lower()
                   and (not ep.country or n.country == ep.country)]
        own = sorted([n for n in in_city if n.id in connected],
                     key=lambda n: str(getattr(n.type, "value", n.type)) != "landing_station")
        if own or not in_city:
            return own[:8]
        lat = sum(n.lat for n in in_city) / len(in_city)
        lng = sum(n.lng for n in in_city) / len(in_city)
        return nearby(in_city[0].country, lat, lng)[:8]
    site = sites.get(ep.target_site_id)
    if site is None:
        return []
    if site.promoted_to_node_id:
        return [n for n in nodes if n.id == site.promoted_to_node_id]
    return nearby(site.country, site.lat, site.lng)[:8]
