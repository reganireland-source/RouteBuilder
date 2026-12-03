# ─────────────────────────────────────────────────────────────────────────────
# outage_reader/segments.py — which cable segment does "C2C Segment 3C (Korea - Japan)" mean?
#
# The pasted tables name a segment in a person's words. This scores every segment in the network against the
# words and keeps the best, with how sure it is. Evidence, strongest first:
#   · the segment id written out ("C2C-S3C")                    · the system named in the cable column
#   · the segment code ("Segment 3C", "S3C", "2A1", "SIN-HKG")  · the endpoints — a node, a city or a country
# A system named in the table narrows the choice to that system's segments. A segment is never invented: the
# answer is an id in the catalogue, or nothing. "high" = one clear winner, "low" = a best guess with other
# plausible candidates, "none" = nothing fits.
# ─────────────────────────────────────────────────────────────────────────────
import re
from dataclasses import dataclass, field

from ..forecast.places import country_phrases
from ..forecast.wizard import fold

_TOKEN = re.compile(r"[a-z0-9]+")
#: Words in a node or segment name that carry no place information.
_NOISE = {
    "cls", "cable", "landing", "station", "stati", "sta", "cs", "ls", "bu", "branching", "unit", "pop", "data", "centre", "center",
    "terrestrial", "segment", "seg", "section", "the", "of", "and", "to", "metro", "hub", "exchange", "dc", "ix",
}
#: Spellings the tables use that the node list does not.
_SYNONYMS = {"pusan": "busan", "hongkong": "hong kong", "kowloon": "hong kong", "phillipines": "philippines", "singapur": "singapore", "taipei": "taipei"}
#: Other ways to write a system's name that cannot be derived from it.
_SYSTEM_ALIASES = {
    "SMW3": ["sea me we 3", "seamewe3", "sea me we iii", "smw 3", "sm3"], "SMW4": ["sea me we 4", "seamewe4", "sea me we iv", "smw 4", "sm4"],
    "AAG": ["asia america gateway"], "APG": ["asia pacific gateway"], "EAC": ["east asia crossing", "eac c2c", "eac pacnet"],
    "C2C": ["city to city", "city 2 city", "c 2 c"], "SEAUS": ["sea us", "south east asia us"], "PC1N": ["pc 1 north", "pc1 north"],
    "PC1S": ["pc 1 south", "pc1 south"], "SCC_N": ["southern cross north", "scc north", "southern cross cable north"],
    "SCC_S": ["southern cross south", "scc south", "southern cross cable south"], "SXNEXT": ["southern cross next", "sx next", "scn"],
    "AAE1": ["aae 1", "asia africa europe 1"], "SJC2": ["sjc 2", "sjc2"], "AJC": ["australia japan cable"], "TGA": ["tasman global access"],
    "ADC": ["asia direct cable"], "BBG": ["bay of bengal gateway"], "INDIGO_C": ["indigo central"], "INDIGO_W": ["indigo west"],
    "PPC1": ["ppc 1", "pipe pacific cable 1", "pipe pacific cable"], "JGA": ["japan guam australia"],
}
#: Systems that are also ordinary words — a mention of one only counts when it is in a cable column.
_WORD_SYSTEMS = {"ECHO", "UNITY", "TOPAZ", "JUNO", "JUPITER", "APRICOT", "FASTER", "PROA", "TABUA", "TERRESTRIAL", "BIFROST"}


def tokens(text: str) -> list[str]:
    return _TOKEN.findall(fold(text))


def _compact_windows(toks: list[str], longest: int = 4) -> set[str]:
    """Every run of 1–4 adjacent tokens joined with no space ("sea me we 3" → "seamewe3"), so one spelling of a
    name finds another. Runs of several tokens must total four characters or more."""
    out = set(toks)
    for n in range(2, longest + 1):
        for i in range(len(toks) - n + 1):
            joined = "".join(toks[i:i + n])
            if len(joined) >= 4:
                out.add(joined)
    return out


def _has_run(toks: list[str], run: list[str]) -> bool:
    n = len(run)
    return n > 0 and any(toks[i:i + n] == run for i in range(len(toks) - n + 1))


def _place_phrase(name: str) -> str:
    """A node or segment-name part reduced to the words that name a place ('Chung Hom Kok CLS' → 'chung hom kok')."""
    toks = [t for t in tokens(name) if t not in _NOISE]
    return " ".join(_SYNONYMS.get(t, t) for t in toks)


@dataclass
class _End:
    node_phrases: set[str]               # the node's own name(s)
    city: str
    country: str                         # ISO code or ''
    name_part: str                       # this end's part of the segment's name


@dataclass
class _Seg:
    id: str
    system: str
    code: list[str]                      # tokens of the id after the system prefix
    code_bare: str | None                # the same without a leading 'S' ("S3C" → "3c")
    ends: tuple[_End, _End]


@dataclass
class Match:
    segment_id: str
    confidence: str                      # 'high' | 'low' | 'none'
    candidates: list[str] = field(default_factory=list)
    why: str = ""
    score: int = 0


class SegmentMatcher:
    def __init__(self, nodes, systems, segments):
        self._nodes = {n.id: n for n in nodes}
        self._system_names = {s.id: s.name for s in systems}
        self._countries = country_phrases()
        self._country_by_phrase: dict[str, str] = dict(self._countries)
        self._segs: list[_Seg] = []
        self._by_system: dict[str, list[_Seg]] = {}
        for seg in segments:
            s = self._index(seg)
            self._segs.append(s)
            self._by_system.setdefault(s.system, []).append(s)
        self._system_forms = self._system_alias_table()
        self._id_forms = {s.id: _compact_form(s.id) for s in self._segs}
        self._cities = {e.city for s in self._segs for e in s.ends if e.city}

    # ── index ─────────────────────────────────────────────────────────────────
    def _index(self, seg) -> _Seg:
        tail = re.sub(rf"^{re.escape(seg.system_id)}[-_]?", "", seg.id, flags=re.I)
        code = tokens(tail)
        bare = None
        if len(code) == 1 and re.fullmatch(r"s\d\w*", code[0]):
            bare = code[0][1:]
        parts = self._name_parts(seg, code, bare)
        ends = []
        for i, nid in enumerate((seg.start_node_id, seg.end_node_id)):
            n = self._nodes.get(nid)
            phrases = {p for p in (_place_phrase(n.name), _place_phrase(n.city or ""), _place_phrase(getattr(n, "trading_name", "") or "")) if p} if n else set()
            ends.append(_End(phrases, _place_phrase(n.city or "") if n else "", (n.country or "") if n else "", parts[i] if len(parts) == 2 else ""))
        return _Seg(seg.id, seg.system_id, code, bare, (ends[0], ends[1]))

    def _name_parts(self, seg, code: list[str], bare: str | None) -> list[str]:
        """'C2C Segment S3C Pusan–Shima' → ['pusan', 'shima']: the two ends as the segment's own name spells them."""
        halves = re.split(r"\s*[–—-]\s*|\s+to\s+", seg.name.strip())
        if len(halves) != 2:
            return []
        skip = set(tokens(seg.system_id)) | set(tokens(self._system_names.get(seg.system_id, ""))) | set(code) | {"segment", "section", "seg"}
        if bare:
            skip.add(bare)
        first = tokens(halves[0])
        while first and first[0] in skip:
            first.pop(0)
        return [_place_phrase(" ".join(first)), _place_phrase(halves[1])]

    def _system_alias_table(self) -> dict[str, set[str]]:
        table: dict[str, set[str]] = {}
        for sid, name in self._system_names.items():
            forms = {_compact_form(sid), _compact_form(name)}
            forms.update(_compact_form(a) for a in _SYSTEM_ALIASES.get(sid, []))
            table[sid] = {f for f in forms if len(f) >= 3}
        return table

    # ── reading the text ──────────────────────────────────────────────────────
    def systems_in(self, text: str) -> list[str]:
        toks = tokens(text)
        windows = _compact_windows(toks)
        return [sid for sid, forms in self._system_forms.items() if forms & windows]

    def _mentions(self, text: str) -> tuple[set[str], set[str], set[str]]:
        """(cities, countries, node-name phrases) the text mentions."""
        toks = [_SYNONYMS.get(t, t) for t in tokens(text)]
        flat = " ".join(" ".join(t.split()) for t in toks)
        padded = f" {flat} "
        countries = {code for phrase, code in self._country_by_phrase.items() if f" {phrase} " in padded}
        countries |= {t.upper() for t in toks if len(t) == 2 and t.upper() in set(self._country_by_phrase.values()) and t not in {"to", "of", "in", "no", "is", "at", "on", "or", "it", "be", "by", "as", "an", "us"}}
        cities = {c for c in self._cities if f" {c} " in padded}
        nodes = {p for s in self._segs for e in s.ends for p in (e.node_phrases | ({e.name_part} if e.name_part else set())) if p and f" {p} " in padded}
        return cities, countries, nodes

    # ── scoring ───────────────────────────────────────────────────────────────
    def match(self, cable_text: str, segment_text: str = "") -> Match:
        full = f"{cable_text} {segment_text}".strip()
        toks = tokens(full)
        if not toks:
            return Match("", "none", why="nothing to match")
        cable_systems = [s for s in self.systems_in(cable_text or full) if s not in _WORD_SYSTEMS or cable_text]
        cities, countries, nodes = self._mentions(full)
        compact_full = "".join(toks)
        scored: list[tuple[int, _Seg, list[str]]] = []
        for seg in self._segs:
            score, why = 0, []
            if self._id_forms[seg.id] and self._id_forms[seg.id] in compact_full and len(self._id_forms[seg.id]) >= 5:
                score += 80
                why.append(seg.id)
            if cable_systems:
                if seg.system in cable_systems:
                    score += 35
                    why.append(f"system {seg.system}")
                else:
                    score -= 35
            score += self._code_score(seg, toks, why)
            score += self._place_score(seg, cities, countries, nodes, why)
            scored.append((score, seg, why))
        scored.sort(key=lambda r: -r[0])
        return self._verdict(scored, bool(cable_systems), bool((cable_text or "").strip()))

    @staticmethod
    def _code_score(seg: _Seg, toks: list[str], why: list[str]) -> int:
        if not seg.code or seg.system == "TERRESTRIAL":
            return 0
        if _has_run(toks, seg.code):
            why.append(f"code {' '.join(seg.code).upper()}")
            return 45
        if seg.code_bare:
            for i, t in enumerate(toks):
                if t == seg.code_bare and i > 0 and toks[i - 1] in {"segment", "seg", "section", "sector", "leg", "s"}:
                    why.append(f"segment {seg.code_bare.upper()}")
                    return 45
            if seg.code_bare in toks:
                why.append(f"code {seg.code_bare.upper()}")
                return 22
        return 0

    @staticmethod
    def _place_score(seg: _Seg, cities: set[str], countries: set[str], nodes: set[str], why: list[str]) -> int:
        total, levels, used = 0, [], set()
        for e in seg.ends:
            named = (e.node_phrases | ({e.name_part} if e.name_part else set())) & nodes
            if named:
                key, points, level, label = ("n", min(named)), 30, 3, min(named).title()
            elif e.city and e.city in cities:
                key, points, level, label = ("c", e.city), 22, 2, e.city.title()
            elif e.country and e.country in countries:
                key, points, level, label = ("k", e.country), 9, 1, e.country
            else:
                levels.append(0)
                continue
            if key in used:                    # one mention of "Shima" does not name both ends of Shima–Shima
                points = 4
            used.add(key)
            total += points
            levels.append(level)
            why.append(label)
        if all(levels):
            total += 10 + (10 if min(levels) >= 2 else 0)
        stray = len(cities - {e.city for e in seg.ends}) + len(countries - {e.country for e in seg.ends})
        return total - 5 * min(stray, 3)

    def _verdict(self, scored: list[tuple[int, _Seg, list[str]]], system_named: bool, cable_given: bool) -> Match:
        top, seg, why = scored[0]
        if top < 20:
            return Match("", "none", why="no cable, segment or place in the text matches the network")
        rivals = [(s, g) for s, g, _ in scored[1:] if s >= max(top - 20, int(top * 0.7)) and s >= 20]
        tied = [g for s, g in rivals if s >= top - 8]
        sure = top >= 55 and not tied
        names_segment = any(w.startswith(("code", "segment")) or w == seg.id for w in why)
        if cable_given and not system_named and not names_segment:
            sure = False                       # a cable was named that is not one of ours: the places alone are a guess
        reason = ", ".join(dict.fromkeys(why))
        return Match(seg.id, "high" if sure else "low", [g.id for _, g in rivals[:4]], reason, top)


def _compact_form(text: str) -> str:
    """'SEA-ME-WE 3' → 'seamewe3'."""
    return "".join(tokens(text))
