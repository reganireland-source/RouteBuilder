# ─────────────────────────────────────────────────────────────────────────────
# outage_reader/columns.py — work out which column is which.
#
# Outage tables never agree on headers or order: "Ref", "Fault Ref", "SNI / PN number", "ETR", "Est. Repair",
# "Expected restoration"... A column is mapped in three passes, each filling only what the one before left open:
#   1. HEADER  — the header row is found (the first row that reads like column names, wherever it sits under a
#                title or blank lines) and each header is scored against a synonym table, longest phrase first.
#   2. CONTENT — a column with no usable header is recognised by what is in it: dates, reference numbers,
#                yes/no impact words, long text, text that names cables and places.
#   3. OVERRIDE — whatever the person chose in the UI wins over both.
# What is left over and has a header is kept as a note appended to the description, so nothing is lost.
# ─────────────────────────────────────────────────────────────────────────────
import difflib
import re
from dataclasses import dataclass, field

from .dates import TBC_RE, day_first_for, has_numeric_dates, read_cell
from .segments import SegmentMatcher, tokens

# field key → label shown in the mapping dropdown, per record type
FIELDS_OUTAGE = {
    "ref": "Fault / reference ID", "cable": "Cable / system", "segment": "Segment", "fault_date": "Fault date",
    "repair_start": "Repair start", "etr": "Estimated repair date", "window": "Repair window (start – end)",
    "impact": "Service impact", "description": "Description / status", "note": "Add to description",
}
FIELDS_PLANNED = {
    "ref": "Reference / change ID", "cable": "Cable / system", "segment": "Segment", "fault_date": "Date raised",
    "planned_start": "Planned start", "planned_end": "Planned end", "window": "Planned window (start – end)",
    "description": "Description / reason", "note": "Add to description",
}
MULTI = {"description", "note"}                       # several columns may feed these
DATE_FIELDS = {"fault_date", "repair_start", "etr", "planned_start", "planned_end", "window"}

# `start` / `end` alone mean different things in the two tables; they are resolved per record type below.
_SYN: dict[str, list[str]] = {
    "ref": ["fault id", "fault ref", "fault reference", "fault no", "fault number", "fault ticket", "ref", "ref no", "ref number", "reference", "reference no",
            "reference number", "ticket", "ticket no", "ticket number", "trouble ticket", "tt", "tt number", "incident", "incident id", "incident number", "inc",
            "case", "case id", "case number", "pn", "pn number", "pn no", "change", "change ref", "change number", "change id", "change request", "cr", "cr number",
            "work order", "wo", "event id", "event ref", "event number", "outage id", "outage ref", "outage number", "id", "number", "no", "sni", "notification number",
            "notification ref", "job", "job number", "work ref", "planned event ref", "sr", "service request"],
    "cable": ["cable", "cable name", "cable system", "cable id", "system", "system name", "submarine cable", "sub cable", "network", "cable segment",
              "cable and segment", "cable segment name", "affected cable", "affected system", "impacted cable", "faulty cable", "cable affected"],
    "segment": ["segment", "segment name", "segment id", "seg", "section", "cable section", "span", "leg", "link", "affected segment", "affected section", "affected span",
                "route section", "sector", "between", "path", "route", "affected route", "segment affected", "section affected", "from to"],
    "fault_date": ["fault date", "date raised", "raised", "raised date", "raised on", "date reported", "reported", "reported date", "report date", "reported on",
                   "notification date", "date notified", "notified", "date logged", "logged", "logged date", "incident date", "date of fault", "fault reported",
                   "fault start", "fault start date", "outage start", "outage start date", "outage date", "date opened", "opened", "created", "date created",
                   "created date", "date", "fault occurred", "occurred", "date detected", "detected", "identified", "date identified", "date of outage"],
    "repair_start": ["repair start", "repair start date", "repair commence", "repair commencement", "repair commences", "repair commencing", "repair begin", "repair begins",
                     "repair date", "repair starts", "date repair starts", "start of repair", "mobilisation", "mobilisation date", "mobilization date", "ship mobilisation",
                     "vessel mobilisation", "vessel departure", "ship departure", "ship sail", "sail date", "estimated repair start", "est repair start", "eta repair start",
                     "expected repair start", "ship arrival", "ship on site", "repair ship start", "repair ship eta"],
    "etr": ["etr", "e t r", "estimated repair", "estimated repair date", "estimated repair time", "estimated time of repair", "est repair", "est repair date",
            "est repair completion", "est completion", "estimated completion", "estimated completion date", "expected completion", "expected repair", "expected repair date",
            "expected restoration", "expected restoration date", "estimated restoration", "estimated restoration date", "est restoration", "restoration", "restoration date",
            "restoration eta", "restore date", "estimated restore", "eta", "eta repair", "repair eta", "eta repair date", "repair completion", "repair complete",
            "repair completion date", "repair end", "repair end date", "repair finish", "ert", "estimated time to restore", "service restoration", "service restoration date",
            "target restoration", "target date", "target repair", "target completion", "fix date", "expected fix", "resolution date", "expected resolution",
            "estimated resolution", "eta restoration", "est repair date eta", "date repaired", "repaired"],
    "planned_start": ["planned start", "planned start date", "planned start time", "planned from", "scheduled start", "scheduled start date", "schedule start", "window start",
                      "maintenance start", "maintenance start date", "maintenance window start", "work start", "works start", "work start date", "start of works",
                      "start of work", "commence", "commencement", "commencement date", "start works", "outage window start", "from date", "start from", "planned begin",
                      "planned commencement", "activity start", "event start", "change start", "implementation start", "planned date"],
    "planned_end": ["planned end", "planned end date", "planned finish", "planned completion", "planned to", "scheduled end", "scheduled finish", "schedule end", "window end",
                    "maintenance end", "maintenance end date", "maintenance window end", "work end", "works end", "work end date", "end of works", "end of work", "end works",
                    "outage window end", "to date", "end by", "finish date", "activity end", "event end", "change end", "implementation end", "planned complete"],
    "window": ["window", "maintenance window", "planned window", "work window", "works window", "outage window", "schedule", "scheduled", "dates", "date range", "period",
               "planned dates", "maintenance dates", "planned period", "repair window"],
    "description": ["description", "desc", "details", "detail", "fault description", "fault details", "issue", "issue description", "problem", "comments", "comment", "remarks",
                    "notes", "note", "status", "current status", "latest status", "latest update", "update", "updates", "last update", "summary", "reason", "reason for work",
                    "work description", "scope", "scope of work", "scope of works", "activity", "work", "cause", "fault cause", "root cause", "critical path", "progress",
                    "action", "actions", "outage description", "event description", "event details", "title", "subject", "fault summary", "work details", "description of work",
                    "purpose", "maintenance reason", "nature of work", "nature of works", "type of work", "work type"],
    "impact": ["service impact", "service impacting", "service affecting", "impact", "impacting", "customer impact", "customer impacting", "customer affecting",
               "traffic impact", "traffic affecting", "si", "sia", "service affected", "service impact classification", "impact classification"],
}
_GENERIC = {"start": ["start", "start date", "start time", "starts", "from", "begin", "begins", "when"], "end": ["end", "end date", "end time", "ends", "to", "until", "finish"]}
_STOP = {"the", "of", "for", "a", "an"}


def norm_header(text: str) -> list[str]:
    toks = [t for t in tokens(text.replace("/", " ").replace("_", " ")) if t not in _STOP]
    return toks


def _score(header: list[str], phrase: list[str], base: int = 70) -> int:
    if not header or not phrase:
        return 0
    if header == phrase:
        return 100
    if set(phrase) <= set(header):
        return base + 4 * len(phrase) - 2 * (len(header) - len(phrase))
    return 0


def _phrases(planned: bool) -> list[tuple[str, list[str], int]]:
    """(field, phrase tokens, base score) for every synonym that applies to this record type."""
    out = []
    for fld, phrases in _SYN.items():
        if fld in ("repair_start", "etr", "impact") and planned:
            continue
        if fld in ("planned_start", "planned_end") and not planned:
            continue
        out += [(fld, norm_header(p), 70) for p in phrases]
    for kind, phrases in _GENERIC.items():
        fld = ("planned_start" if kind == "start" else "planned_end") if planned else ("fault_date" if kind == "start" else "etr")
        out += [(fld, norm_header(p), 55) for p in phrases]
    return out


def best_field(header: str, planned: bool) -> tuple[str | None, int]:
    """The field a header most likely names, with its score (0 when nothing fits)."""
    toks = norm_header(header)
    if not toks:
        return None, 0
    best: tuple[str | None, int] = (None, 0)
    for fld, phrase, base in _phrases(planned):
        s = _score(toks, phrase, base)
        if s > best[1]:
            best = (fld, s)
    if best[1] < 70 and len(" ".join(toks)) >= 5:                        # a typo: "Refrence", "Descripton"
        flat = " ".join(toks)
        pool = {" ".join(p): f for f, p, _ in _phrases(planned) if len(p) and len(" ".join(p)) >= 4}
        close = difflib.get_close_matches(flat, list(pool), n=1, cutoff=0.86)
        if close:
            best = (pool[close[0]], 66)
    return best


# ── result types ──────────────────────────────────────────────────────────────

@dataclass
class Column:
    index: int
    header: str
    field: str | None
    how: str                                  # 'header' | 'content' | 'you' | 'note' | ''
    sample: list[str] = field(default_factory=list)


@dataclass
class ColumnMap:
    header_row: int                           # -1 = the table has no header row
    columns: list[Column]
    day_first: dict[int, bool] = field(default_factory=dict)   # per date column
    day_first_certain: bool = True

    def field_of(self, index: int) -> str | None:
        return self.columns[index].field

    def indexes(self, fld: str) -> list[int]:
        return [c.index for c in self.columns if c.field == fld]


# ── header row ────────────────────────────────────────────────────────────────

def _header_hits(row: list[str], planned: bool) -> int:
    hits = 0
    for cell in row:
        if not cell or len(cell) > 40 or re.search(r"\d", cell) or len(norm_header(cell)) > 4:
            continue
        if best_field(cell, planned)[1] >= 66:
            hits += 1
    return hits


def find_header_row(grid: list[list[str]], planned: bool) -> int:
    """The first of the top rows that reads like column names (two or more recognised headers), else -1."""
    best, best_hits = -1, 1
    for i, row in enumerate(grid[:15]):
        hits = _header_hits(row, planned)
        if hits > best_hits:
            best, best_hits = i, hits
    return best


# ── content ───────────────────────────────────────────────────────────────────

_REF_RE = re.compile(r"^(?=.*\d)[A-Za-z0-9][A-Za-z0-9._/\-#]{3,28}$")
_IMPACT_WORDS = re.compile(r"^(?:yes|no|y|n|si|nsi|true|false|none|nil|partial|degraded|impacting|non[- ]?impacting|service[- ]impacting|non[- ]service[- ]impacting|"
                           r"service affecting|no impact|not impacting|customer impacting|protected|unprotected)\W*$", re.I)


@dataclass
class _Profile:
    index: int
    n: int
    dates: float
    refs: float
    impact: float
    long_text: float
    avg_len: float
    place: float                              # share of cells that name a system / segment / place
    systems: float                            # share that name a known system


def _profile(index: int, cells: list[str], matcher: SegmentMatcher) -> _Profile:
    filled = [c for c in cells if c]
    n = len(filled) or 1
    dated = sum(1 for c in filled if read_cell(c).dates)
    tbc = sum(1 for c in filled if TBC_RE.match(c))
    refs = sum(1 for c in filled if _REF_RE.match(c) and not read_cell(c).dates and not TBC_RE.match(c))
    imp = sum(1 for c in filled if _IMPACT_WORDS.match(c.strip()))
    placed = sum(1 for c in filled if len(c) < 120 and matcher.match(c).confidence != "none")
    sysd = sum(1 for c in filled if matcher.systems_in(c))
    return _Profile(index, len(filled), (dated + (tbc * 0.5 if dated else 0)) / n, refs / n, imp / n,
                    sum(1 for c in filled if len(c) >= 40) / n, sum(len(c) for c in filled) / n, placed / n, sysd / n)


# ── mapping ───────────────────────────────────────────────────────────────────

def map_columns(grid: list[list[str]], planned: bool, matcher: SegmentMatcher, override: dict | None = None) -> ColumnMap:
    override = override or {}
    width = len(grid[0]) if grid else 0
    hr = override["header_row"] if isinstance(override.get("header_row"), int) else find_header_row(grid, planned)
    hr = hr if -1 <= hr < len(grid) else -1
    body = grid[hr + 1:]
    headers = grid[hr] if hr >= 0 else [""] * width
    cols = [Column(i, headers[i], None, "", [c for c in (r[i] for r in body[:40]) if c][:3]) for i in range(width)]
    labels = FIELDS_PLANNED if planned else FIELDS_OUTAGE

    _assign_by_header(cols, planned)
    profiles = [_profile(i, [r[i] for r in body[:60]], matcher) for i in range(width) if not cols[i].field]
    _assign_by_content(cols, profiles, planned)
    for c in cols:                                          # left-over columns that have a name keep their text as a note
        if not c.field and c.header and c.sample:
            c.field, c.how = "note", "note"
    _apply_override(cols, override.get("columns") or {}, labels)

    cmap = ColumnMap(hr, cols)
    dated = [c.index for c in cols if c.field in DATE_FIELDS]
    everywhere, sure_everywhere = day_first_for([r[i] for i in dated for r in body])
    for i in dated:
        own, sure = day_first_for([r[i] for r in body])
        cmap.day_first[i] = own if sure else everywhere        # a column with nothing to prove its order follows the table's
    cmap.day_first_certain = sure_everywhere or not has_numeric_dates([r[i] for i in dated for r in body])
    if isinstance(override.get("day_first"), bool):
        cmap.day_first = {i: override["day_first"] for i in cmap.day_first}
        cmap.day_first_certain = True
    return cmap


def _assign_by_header(cols: list[Column], planned: bool) -> None:
    taken: set[str] = set()
    scored = sorted(((best_field(c.header, planned), c.index) for c in cols if c.header), key=lambda t: (-t[0][1], t[1]))
    for (fld, score), idx in scored:
        if not fld or score < 66:
            continue
        if fld in taken and fld not in MULTI:
            continue
        cols[idx].field, cols[idx].how = fld, "header"
        taken.add(fld)


def _first(profiles: list[_Profile], key, minimum: float, used: set[int]) -> _Profile | None:
    pool = [p for p in profiles if p.index not in used and p.n and key(p) >= minimum]
    return max(pool, key=lambda p: (key(p), -p.index), default=None)


def _assign_by_content(cols: list[Column], profiles: list[_Profile], planned: bool) -> None:
    have = {c.field for c in cols if c.field}
    used: set[int] = set()

    def give(p: _Profile | None, fld: str) -> None:
        if p is not None:
            cols[p.index].field, cols[p.index].how = fld, "content"
            used.add(p.index)
            have.add(fld)

    if not {"cable", "segment"} & have:
        named = sorted((p for p in profiles if p.place >= 0.5 and p.dates < 0.5), key=lambda p: p.index)[:2]
        if len(named) == 2 and named[0].systems >= 0.5 and named[1].systems < 0.5:
            give(named[0], "cable")
            give(named[1], "segment")
        elif named:
            give(max(named, key=lambda p: p.place), "cable")
    if "ref" not in have:
        give(_first(profiles, lambda p: p.refs, 0.6, used), "ref")
    if "impact" not in have and not planned:
        give(_first(profiles, lambda p: p.impact, 0.7, used), "impact")
    dated = sorted((p for p in profiles if p.dates >= 0.6 and p.index not in used), key=lambda p: p.index)
    wanted = [f for f in (["fault_date", "planned_start", "planned_end"] if planned else ["fault_date", "repair_start", "etr"]) if f not in have and f != "window"]
    if planned:
        order = ["planned_start", "planned_end", "fault_date"]
        wanted = [f for f in order if f not in have][:len(dated)]
        wanted.sort(key=lambda f: ["fault_date", "planned_start", "planned_end"].index(f))
    else:
        order = ["fault_date", "etr", "repair_start"]
        wanted = [f for f in order if f not in have][:len(dated)]
        wanted.sort(key=lambda f: ["fault_date", "repair_start", "etr"].index(f))
    for p, f in zip(dated, wanted):
        give(p, f)
    if "description" not in have:
        give(_first(profiles, lambda p: p.avg_len, 25, used), "description")


def _apply_override(cols: list[Column], chosen: dict, labels: dict) -> None:
    for key, value in chosen.items():
        try:
            idx = int(key)
        except (TypeError, ValueError):
            continue
        if not 0 <= idx < len(cols):
            continue
        fld = value if value in labels else None
        if fld and fld not in MULTI:
            for other in cols:
                if other.index != idx and other.field == fld:
                    other.field, other.how = None, ""
        cols[idx].field, cols[idx].how = fld, "you" if fld else "you"
