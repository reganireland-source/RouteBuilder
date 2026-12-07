# ─────────────────────────────────────────────────────────────────────────────
# forecast/feasibility.py — the feasibility import (docs/routeforecaster/feasibility-import.md).
#
# The "EPL Opportunities flat file" has one row per Engineering feasibility. This module reads it with plain rules (no AI, no
# LLM) and is pure logic — no HTTP, no storage — so every part can be tested on its own:
#
#   detect / read_table          is this file the feasibility profile (a 'Feasibility Number' header)? rows as lists, because the
#                                file repeats a header ('Created Date': the first is the feasibility's, the second the opportunity's)
#   read_profile                 rows → one IncomingOpp per Opportunity ID, carrying its Feasibility records (crm_import's planner
#                                then diffs them like any other CRM snapshot)
#   Catalog                      what names mean: our nodes, systems, segments, alias rules and earlier code resolutions
#   PathParser                   the cable path grammar (§4): plain, `+` sequence, `/` alternates, W:/P: roles, node-level notation
#                                (where `/` is only a separator), contingency text, numbered narrative, off-net, comments
#   Importer                     feasibilities → solutions with PoP-level ends and circuit options whose route snapshots are CHAINED
#                                from the named segments (no k-shortest search per feasibility; the route finder only fills gaps,
#                                capped per import), plus the Unmapped Node Codes store
#
# Whatever cannot be read is kept as text on the feasibility (resolved=False) and counted, never guessed.
# ─────────────────────────────────────────────────────────────────────────────
import csv
import io
import re
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Callable, Optional

from ..models import (
    CableSegment, CableSystem, Feasibility, ForecastEndpoint, ForecastSolution, Node, Project, ProjectCircuit,
    Route, RouteConstraints, RouteSegmentDetail, TargetSite, UnmappedCode,
)
from . import auto_enrich, crm_import, wizard
from .places import COUNTRY_NAMES

PIPE_STAGES = ("pre_opportunity", "opp_no_feasibility", "opp_with_feasibility")
MAX_OPPS_PER_CODE = 200          # stored opportunity ids per unmapped code (the count itself is exact)
DESCRIBED = "description"        # number of a feasibility read from the CRM description (never stored on the deal)
MAX_FALLBACKS = 600              # route-finder calls per import (gaps in a chain); the rest count at their ends only

# ── The file ─────────────────────────────────────────────────────────────────

# field → header names (normalised: lower case, letters and digits, single spaces)
COLS: dict[str, list[str]] = {
    "opportunity_id": ["opportunity id"],
    "customer": ["account name account name", "account name"],
    "name": ["opportunity name"],
    "description": ["description"],
    "owner": ["opportunity owner full name", "opportunity owner"],
    "architect": ["telstra global technical sales contact full name", "technical sales contact full name",
                  "telstra global technical sales contact"],
    "stage": ["stage"],
    "probability": ["probability", "probability %"],
    "confidence": ["confidence level"],
    "close_date": ["close date"],
    "products": ["products"],
    "product": ["product"],
    "feasibility": ["feasibility number"],
    "a_pop": ["a end pop"],
    "z_pop": ["z end pop p2p only", "z end pop"],
    "a_info": ["a end cls backhaul diversity info"],
    "z_info": ["z end cls backhaul diversity info"],
    "path": ["cable path tx platform only", "cable path"],
    "bandwidth": ["bandwidth type"],
    "asv": ["new asv converted", "asv", "annual sales value"],
    "asv_currency": ["new asv converted currency", "asv currency"],
    "order_type": ["order type"],
    "key_deal": ["key deal"],
    "segment": ["segment", "customer segment"],
    "vertical": ["vertical", "industry"],
    "term": ["contract term", "contract term months", "contract term in months", "term"],
}


def _norm_h(h) -> str:
    return crm_import.norm_header(h)


def detect(filename: str, content: bytes) -> bool:
    """True when the first row has a 'Feasibility Number' header (xlsx or csv)."""
    try:
        return any(_norm_h(h) == "feasibility number" for h in _first_row(filename, content))
    except Exception:  # noqa: BLE001 — unreadable files are the old reader's problem to report
        return False


def _first_row(filename: str, content: bytes) -> list:
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        try:
            for r in wb.worksheets[0].iter_rows(values_only=True, max_row=3):
                if any(c not in (None, "") for c in r):
                    return list(r)
        finally:
            wb.close()
        return []
    text = _decode(content)
    head = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(head, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    for r in csv.reader(io.StringIO(text), dialect):
        if any(c.strip() for c in r):
            return r
    return []


def _decode(content: bytes) -> str:
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return content.decode(enc)
        except UnicodeDecodeError:
            continue
    return content.decode("latin-1", "replace")


def read_table(filename: str, content: bytes) -> tuple[list[str], list[list]]:
    """Header and rows as lists (a duplicated header must keep both columns)."""
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")):
        from openpyxl import load_workbook
        try:
            wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        except Exception as exc:  # noqa: BLE001
            raise crm_import.CrmFileError(f"Could not read the workbook: {exc}") from exc
        try:
            rows = [list(r) for r in wb.worksheets[0].iter_rows(values_only=True) if any(c not in (None, "") for c in r)]
        finally:
            wb.close()
    else:
        text = _decode(content)
        try:
            dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        rows = [r for r in csv.reader(io.StringIO(text), dialect) if any(c.strip() for c in r)]
    if not rows:
        raise crm_import.CrmFileError("The file is empty.")
    header = [("" if h is None else str(h)).strip() for h in rows[0]]
    return header, rows[1:]


def column_map(header: list[str]) -> dict[str, int]:
    """field → column index. 'Created Date' appears twice: the first is the feasibility's ('feas_created'), the second the
    opportunity's ('opp_created'); a single one is the opportunity's."""
    by_norm: dict[str, list[int]] = {}
    for i, h in enumerate(header):
        by_norm.setdefault(_norm_h(h), []).append(i)
    out: dict[str, int] = {}
    for fld, names in COLS.items():
        for n in names:
            if n in by_norm:
                out[fld] = by_norm[n][0]
                break
    created = by_norm.get("created date", [])
    if len(created) >= 2:
        out["feas_created"], out["opp_created"] = created[0], created[1]
    elif created:
        out["opp_created"] = created[0]
    return out


def _cell(v) -> str:
    if v is None:
        return ""
    if isinstance(v, (datetime, date)):
        return v.isoformat()[:10]
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).replace("_x000D_", "\n").replace("\r", "\n").strip()


def parse_date(v) -> Optional[str]:
    """Day-first 'd/mm/yyyy' (or a real date) → ISO 'yyyy-mm-dd'."""
    if v in (None, ""):
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    s = str(v).strip()
    for fmt in ("%d/%m/%Y", "%d/%m/%y", "%Y-%m-%d", "%d-%m-%Y", "%d.%m.%Y", "%Y-%m-%d %H:%M:%S", "%d-%b-%Y", "%d %b %Y"):
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    return None


def parse_percent(v) -> Optional[float]:
    """'Probability (%)': always a percentage in this file → 0-1."""
    if v in (None, ""):
        return None
    try:
        f = float(str(v).replace("%", "").strip())
    except ValueError:
        return None
    return max(0.0, min(1.0, f / 100.0))


def parse_amount(v) -> Optional[float]:
    if v in (None, ""):
        return None
    m = re.search(r"-?\d[\d,]*(?:\.\d+)?", str(v))
    if not m:
        return None
    try:
        return float(m.group().replace(",", ""))
    except ValueError:
        return None


def parse_term(v) -> tuple[Optional[int], Optional[str]]:
    """'Contract Term' → whole months. '12', '24.0', '36 months', '1 year' → months; anything unclear → (None, warning)."""
    s = _cell(v).lower()
    if not s:
        return None, None
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(months?|mths?|mos?|m)?", s)
    if m:
        f = float(m.group(1))
        if f.is_integer() and f >= 1:
            return int(f), None
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(years?|yrs?|y)", s)
    if m:
        f = float(m.group(1)) * 12
        if f.is_integer() and f >= 1:
            return int(f), None
    return None, f"Contract term '{_cell(v)}' is not a clear number of months — left blank."


# ── Order type: which orders are new demand ──────────────────────────────────

COUNTED_ORDERS = {"new", "upgrade", "parallel change"}
NOT_COUNTED_ORDERS = {"renewal", "reconfiguration", "commercial change", "relocation", "downgrade"}
_INCREASE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*(t|tb|tbps|g|gb|gbps|ge|gbe)\b\s*(?:to|->|→|=>|up to)\s*(\d+(?:\.\d+)?)\s*(t|tb|tbps|g|gb|gbps|ge|gbe)\b",
    re.I)


def _gbps(value: str, unit: str) -> float:
    return float(value) * (1000 if unit.lower().startswith("t") else 1)


def readable_increase(text: str) -> Optional[float]:
    """'10G to 100G' → 90 (Gbps); the increase only, None when no increase is stated."""
    best = None
    for m in _INCREASE_RE.finditer(text or ""):
        old, new = _gbps(m.group(1), m.group(2)), _gbps(m.group(3), m.group(4))
        if new > old:
            best = max(best or 0.0, new - old)
    return best


def order_verdict(order_type: Optional[str], text: str = "") -> tuple[bool, Optional[str], Optional[float]]:
    """(counts as new demand, 'Not counted: …' reason, increase in Gbps for an upgrade-and-renewal).
    New, Upgrade and Parallel Change count; Renewal, Reconfiguration, Commercial Change and Relocation are imported but not
    counted; 'Upgrade and Renewal' counts only the increase when one is readable. Anything unrecognised counts (never hide demand)."""
    ot = " ".join(re.findall(r"[a-z]+", (order_type or "").lower()))
    if not ot:
        return True, None, None
    parts = [p.strip() for p in re.split(r"\band\b|&|\+|,", ot) if p.strip()]
    if "upgrade" in parts and "renewal" in parts:
        inc = readable_increase(text)
        if inc:
            return True, None, inc
        return False, "Not counted: upgrade and renewal (no increase readable)", None
    if any(p in COUNTED_ORDERS for p in parts):
        return True, None, None
    if parts and all(p in NOT_COUNTED_ORDERS for p in parts):
        return False, f"Not counted: {' and '.join(parts)}", None
    return True, None, None


def order_class(order_type: Optional[str], text: str = "") -> tuple[str, bool]:
    """(label for the preview, counted)."""
    counts, _, _ = order_verdict(order_type, text)
    return (order_type or "").strip() or "(blank)", counts


# ── Bandwidth ────────────────────────────────────────────────────────────────

BW_TYPES = {"100gigebaselan": 100.0, "otu4": 100.0, "10gigebaselan": 10.0, "10gigebasewan": 10.0, "otu2": 10.0,
            "otu2e": 10.0, "stm64": 10.0}


@dataclass
class Bw:
    service_type: str = "lit"            # lit | fibre | spectrum
    gbps: Optional[float] = None
    fraction: Optional[float] = None
    quantity: int = 1
    source: str = "type"                 # type | text


def _key(text) -> str:
    return re.sub(r"[^a-z0-9]", "", wizard.fold(str(text or "")))


def bandwidth_from_type(t: Optional[str]) -> Optional[Bw]:
    k = _key(t)
    if not k:
        return None
    if k in BW_TYPES:
        return Bw("lit", BW_TYPES[k], source="type")
    if k in ("fibrepair", "fiberpair"):
        return Bw("fibre", source="type")
    if k == "other":
        return None
    u = wizard.read_units(str(t))
    return _from_units(u, "type")


def _from_units(u: dict, source: str) -> Optional[Bw]:
    c = u["conf"]
    if u["service_type"] == "lit" and u["bandwidth_gbps"]:
        return Bw("lit", u["bandwidth_gbps"], quantity=u["quantity"] or 1, source=source)
    if u["service_type"] == "fibre":
        return Bw("fibre", quantity=u["quantity"] or 1, source=source)
    if u["service_type"] == "spectrum" and c.get("size") == "exact" and u["spectrum_fraction"]:
        return Bw("spectrum", fraction=u["spectrum_fraction"], source=source)
    return None


def bandwidth_from_text(text: str) -> Optional[Bw]:
    return _from_units(wizard.read_units(text or ""), "text")


def opportunity_bandwidth(types: list[Optional[str]], text: str) -> Optional[Bw]:
    """The opportunity's bandwidth: the most common readable Bandwidth Type of its feasibilities, else the text reader."""
    found = [b for b in (bandwidth_from_type(t) for t in types) if b is not None]
    if found:
        top = Counter((b.service_type, b.gbps, b.fraction) for b in found).most_common(1)[0][0]
        bw = next(b for b in found if (b.service_type, b.gbps, b.fraction) == top)
        # "2 x 10G" in the text multiplies a class that matches it
        t = bandwidth_from_text(text)
        if t is not None and t.service_type == bw.service_type and t.gbps == bw.gbps and t.quantity > 1:
            bw = Bw(bw.service_type, bw.gbps, bw.fraction, t.quantity, "type")
        return bw
    return bandwidth_from_text(text)


def fmt_gbps(g: Optional[float]) -> str:
    if not g:
        return ""
    return f"{g / 1000:g}T" if g >= 1000 else f"{g:g}G"


# ── Reading the rows into opportunities ──────────────────────────────────────

@dataclass
class ProfileRead:
    incoming: dict[str, crm_import.IncomingOpp]
    errors: list[str]
    warnings: list[str]
    columns: dict[str, str]                # field → the header that feeds it (recognised columns)
    unmapped_columns: list[str]
    rows: int
    feasibility_rows: int


def read_profile(header: list[str], rows: list[list], settings) -> ProfileRead:
    cols = column_map(header)
    if "opportunity_id" not in cols:
        raise crm_import.CrmFileError("No 'Opportunity ID' column found.")
    used = set(cols.values())
    unmapped = [h for i, h in enumerate(header) if h and i not in used]
    recognised = {f: header[i] for f, i in cols.items()}

    def get(row, fld) -> str:
        i = cols.get(fld)
        return _cell(row[i]) if i is not None and i < len(row) else ""

    def raw(row, fld):
        i = cols.get(fld)
        return row[i] if i is not None and i < len(row) else None

    opps: dict[str, crm_import.IncomingOpp] = {}
    errors: list[str] = []
    warnings: list[str] = []
    feas_rows = 0
    seen_numbers: set[str] = set()
    for n, row in enumerate(rows, start=2):
        crm_id = get(row, "opportunity_id")
        if not crm_id:
            errors.append(f"Row {n}: no opportunity ID — skipped.")
            continue
        inc = opps.get(crm_id)
        if inc is None:
            stage = get(row, "stage") or None
            name = get(row, "name") or crm_id
            prob = parse_percent(get(row, "probability"))
            if get(row, "probability") and prob is None:
                errors.append(f"Row {n} ({crm_id}): probability '{get(row, 'probability')}' is not a number — left blank.")
            close_raw = raw(row, "close_date")
            close_q = crm_import.parse_quarter(parse_date(close_raw) or close_raw)
            if close_raw not in (None, "") and close_q is None:
                errors.append(f"Row {n} ({crm_id}): close date '{_cell(close_raw)}' not understood — left blank.")
            asv = parse_amount(get(row, "asv"))
            term, term_warn = parse_term(raw(row, "term"))
            if term_warn:
                warnings.append(f"Row {n} ({crm_id}): {term_warn}")
            desc = get(row, "description") or None
            counts, reason, _inc = order_verdict(get(row, "order_type"), f"{name} {desc or ''}")
            fields = {
                "name": name, "opportunity_name": name, "customer": get(row, "customer") or None,
                "owner": get(row, "owner").lower() or None, "solution_architect": get(row, "architect").lower() or None,
                "crm_stage": stage, "crm_probability": prob, "close_quarter": close_q,
                "status": crm_import.status_from_stage(stage, settings), "crm_commit_status": get(row, "confidence") or None,
                "description": desc, "segment": get(row, "segment") or None, "vertical": get(row, "vertical") or None,
                "asv": asv, "asv_currency": (get(row, "asv_currency") or ("USD" if asv is not None else None)) or None,
                "contract_term_months": term, "not_counted_reason": reason, "in_forecast": counts,
            }
            crm_fields = {k: v for k, v in {
                "New ASV (converted)": get(row, "asv"), "Order Type": get(row, "order_type"), "Key Deal": get(row, "key_deal"),
                "Product": get(row, "product"), "Products": get(row, "products"),
                "Created Date": parse_date(raw(row, "opp_created")) or get(row, "opp_created"),
                "Contract Term": get(row, "term"),
            }.items() if v}
            inc = crm_import.IncomingOpp(crm_id=crm_id, fields=fields, nda=False, pre_opportunity_id=None, raw=crm_fields,
                                         lines=[])
            inc.feasibilities = []
            opps[crm_id] = inc
        number = get(row, "feasibility")
        if not number:
            continue
        feas_rows += 1
        if number in seen_numbers:
            continue          # the same feasibility twice (a repeated row) is one
        seen_numbers.add(number)
        inc.feasibilities.append(Feasibility(
            number=number, created=parse_date(raw(row, "feas_created")), a_code=get(row, "a_pop") or None,
            z_code=get(row, "z_pop") or None, path_text=get(row, "path") or None, a_info=get(row, "a_info") or None,
            z_info=get(row, "z_info") or None, bandwidth_type=get(row, "bandwidth") or None))
        fc = parse_date(raw(row, "feas_created"))
        if fc and (not inc.raw.get("Feasibility Created Date") or fc < inc.raw["Feasibility Created Date"]):
            inc.raw["Feasibility Created Date"] = fc
    for inc in opps.values():
        inc.feasibilities.sort(key=lambda f: f.number)
    return ProfileRead(opps, errors, warnings, recognised, unmapped, len(rows), feas_rows)


# ── Names: what our nodes, systems and segments are called ───────────────────

_SEG_WORDS = ("segments", "segment", "seg", "section")
_ISO2 = set(COUNTRY_NAMES) | {"SX", "CW", "BQ", "GM", "GN", "SL", "LR", "CI", "SN", "TG", "BJ", "CM", "GA", "CG", "CD", "NA", "MZ",
                              "TZ", "MG", "SC", "KM", "SO", "ER", "SD", "SS", "LY", "TN", "MT", "SI", "HR", "RS", "BA", "ME", "MK",
                              "AD", "MC", "LU", "LI", "SK", "LT", "LV", "BY", "MD", "GL", "FO", "PR", "DO", "JM", "CU", "BS", "HT",
                              "TT", "BB", "VE", "UY", "PY", "BO", "CR", "NI", "HN", "SV", "GT", "BZ", "UZ", "KG", "TJ", "TM", "BM"}


def _is_bh_id(t: str) -> bool:
    """A backhaul circuit id: a country code and digits ('AU06-02', 'JP24-14-12', 'SG04', 'US127', 'HK 19')."""
    m = re.fullmatch(r"([A-Za-z]{2})\s*-?\s*\d{1,3}(?:\s*-\s*\d{1,3}){0,3}", t.strip())
    return bool(m) and m.group(1).upper() in _ISO2


def _is_bh_word(t: str) -> bool:
    return bool(re.search(r"(?i)(?<![a-z])(?:bh|backhaul|back-haul|x-?connect|cross[\s-]?connect)(?![a-z])", t.replace("-", " ")))


NODE_CODE_RE = re.compile(r"[A-Z0-9]{4}")
_END_VIA_RE = re.compile(r"^(?P<node>[A-Z0-9]{4,6})\s*\(\s*[Vv]ia\s+(?P<cls>[A-Z0-9]{4})\s*\)$")
_END_CABLE_RE = re.compile(r"^(?P<node>[A-Z0-9]{4,6})\s+[Vv]ia\s+(?P<cable>.+)$")
_END_TEXT_RE = re.compile(r"^(?P<node>[A-Z0-9]{4})\b\s+(?P<rest>[A-Za-z].*)$")


def _coded(t: str) -> bool:
    """A 5–6 character code with a digit ('KIX56'): not one of our 4-character node ids, but plainly a site code."""
    return bool(re.fullmatch(r"[A-Z0-9]{5,6}", t)) and bool(re.search(r"\d", t)) and bool(re.search(r"[A-Z]", t)) and not _is_bh_id(t)


@dataclass
class Hop:
    system_id: str
    segment_ids: list[str] = field(default_factory=list)      # empty with level 'system'
    text: str = ""
    level: str = "segments"                                    # segments | system
    offnet: bool = False
    role: Optional[str] = None                                 # worker | protect (a tag on the cable)
    nodes: Optional[tuple] = None                              # (a, z) when the text gave the landing stations


class Catalog:
    """What the names in a cable path mean. Built once per import from the reference data and the learned rules."""

    def __init__(self, nodes: list[Node], segments: list[CableSegment], systems: list[CableSystem], rules: list,
                 sites: list[TargetSite], unmapped: list[UnmappedCode]):
        self.nodes = {n.id.upper(): n for n in nodes}
        self.systems = {s.id: s for s in systems}
        self.segments = {s.id: s for s in segments}
        self.sites = {s.id: s for s in sites if not s.deleted}
        self.seg_by_system: dict[str, list[CableSegment]] = {}
        for sg in segments:
            self.seg_by_system.setdefault(sg.system_id, []).append(sg)
        keys: dict[str, set] = {}

        def add(k: str, sid: str):
            if k:
                keys.setdefault(k, set()).add(sid)
        for sy in systems:
            add(_key(sy.id), sy.id)
            add(_key(sy.name), sy.id)
            add(_key(re.sub(r"(?i)\b(cable|system|network)\b", " ", sy.name)), sy.id)
        for r in rules:
            if r.kind == "system" and r.system_id in self.systems:
                add(_key(r.pattern), r.system_id)
        self.sys_keys: dict[str, Optional[str]] = {k: (next(iter(v)) if len(v) == 1 else None) for k, v in keys.items()}
        self.sys_key_order = sorted(self.sys_keys, key=len, reverse=True)
        seg_full: dict[str, set] = {}
        for sg in segments:
            seg_full.setdefault(_key(sg.id), set()).add(sg.id)
            seg_full.setdefault(_key(sg.name), set()).add(sg.id)
        self.seg_full = {k: next(iter(v)) for k, v in seg_full.items() if len(v) == 1 and k}
        self.suffix = {sid: self._suffix_keys(self.systems.get(sid), segs) for sid, segs in self.seg_by_system.items()
                       if sid in self.systems}
        # codes: alias rules (endpoint), earlier resolutions
        self.alias: dict[str, ForecastEndpoint] = {}
        for r in rules:
            if r.kind == "endpoint" and r.endpoint is not None:
                self.alias[_key(r.pattern)] = r.endpoint
        self.resolutions = {u.code.upper(): u for u in unmapped}

    @staticmethod
    def _suffix_keys(sy: Optional[CableSystem], segs: list[CableSegment]) -> dict[str, list[str]]:
        out: dict[str, list[str]] = {}
        sid = _key(sy.id) if sy else ""
        sname = wizard.tokens(sy.name) if sy else []

        def put(k: str, seg_id: str):
            if k and seg_id not in out.setdefault(k, []):
                out[k].append(seg_id)
        for sg in segs:
            k = _key(sg.id)
            if sid and k.startswith(sid) and len(k) > len(sid):
                rest = k[len(sid):]
                put(rest, sg.id)
                if len(rest) > 1 and rest[0] == "s":
                    put(rest[1:], sg.id)
                continue
            # id not built on the system id: the first short word after the system name in the segment's name ("EAC Segment A …")
            toks = wizard.tokens(sg.name)
            if toks[:len(sname)] == sname:
                toks = toks[len(sname):]
            toks = [t for t in toks if t not in _SEG_WORDS]
            if toks and len(toks[0]) <= 4 and not (len(toks) > 1 and len(toks[1]) <= 2):
                put(toks[0], sg.id)
        # "F" for the segments F1 and F2, "2B" for 2B1 and 2B2: a group key, unless a segment already has that exact key
        exact = set(out)
        for k in sorted(exact):
            if len(k) > 1 and k[-1].isdigit() and not (k[0] == "s" and k[1:] in exact) and k[:-1] not in exact:
                for sg_id in out[k]:
                    grp = out.setdefault(k[:-1], [])
                    if sg_id not in grp:
                        grp.append(sg_id)
        return out

    # ── system names
    def split_system(self, k: str):
        """('ok', system_id, rest) for the longest system name that starts the key, ('ambiguous',) when two systems share it, else None."""
        for sk in self.sys_key_order:
            if k.startswith(sk):
                sid = self.sys_keys[sk]
                if sid is None:
                    return ("ambiguous",)
                return ("ok", sid, k[len(sk):])
        return None

    # ── segment pieces
    def resolve_piece(self, system_id: str, piece: str) -> Optional[list[str]]:
        p = _key(piece)
        for w in _SEG_WORDS:
            if p.startswith(w):
                p = p[len(w):]
                break
        if not p:
            return None
        keys = self.suffix.get(system_id, {})
        hit = self._lookup(keys, p)
        if hit:
            return list(hit)
        return self._split(p, keys, "")

    @staticmethod
    def _lookup(keys: dict, p: str):
        if p in keys:
            return keys[p]
        if p.startswith("s") and len(p) > 1 and p[1:] in keys:
            return keys[p[1:]]
        return None

    def _split(self, s: str, keys: dict, prev_digits: str) -> Optional[list[str]]:
        if not s:
            return []
        for ln in range(len(s), 0, -1):
            piece = s[:ln]
            for cand in ((piece,) if not prev_digits or piece[0].isdigit() else (piece, prev_digits + piece)):
                hit = self._lookup(keys, cand)
                if hit:
                    digits = re.match(r"s?(\d*)", cand).group(1)
                    rest = self._split(s[ln:], keys, digits or prev_digits)
                    if rest is not None:
                        return [*hit, *[x for x in rest if x not in hit]]
        return None

    # ── codes
    def resolve_code(self, code: str) -> tuple[Optional[ForecastEndpoint], str]:
        """(end point, how). how: node | alias | target_site | mapped | error | restricted | open."""
        c = (code or "").strip()
        if not c:
            return None, "open"
        n = self.nodes.get(c.upper())
        if n is not None:
            if n.confidential:
                return None, "restricted"
            return ForecastEndpoint(level="pop", node_id=n.id), "node"
        ep = self.alias.get(_key(c))
        if ep is not None and self._endpoint_ok(ep):
            return ep, "alias"
        u = self.resolutions.get(c.upper())
        if u is not None:
            res = u.resolution or {}
            if u.status == "target_site" and res.get("target_site_id") in self.sites:
                return ForecastEndpoint(level="target_site", target_site_id=res["target_site_id"]), "target_site"
            if u.status == "mapped" and res.get("node_id") in {n.id for n in self.nodes.values() if not n.confidential}:
                return ForecastEndpoint(level="pop", node_id=res["node_id"]), "mapped"
            if u.status == "error":
                return None, "error"
        return None, "open"

    def _endpoint_ok(self, ep: ForecastEndpoint) -> bool:
        if ep.level == "pop":
            n = self.nodes.get((ep.node_id or "").upper())
            return n is not None and not n.confidential
        if ep.level == "target_site":
            return ep.target_site_id in self.sites
        return True


# ── Text helpers for the grammar ─────────────────────────────────────────────

def _mask(text: str) -> str:
    """The text with everything inside () and [] blanked out (same length), so separators in brackets are not separators."""
    depth, out = 0, []
    for ch in text:
        if ch in "([":
            depth += 1
            out.append("\x00")
        elif ch in ")]":
            depth = max(0, depth - 1)
            out.append("\x00")
        else:
            out.append(ch if depth == 0 else "\x00")
    return "".join(out)


def _fix_parens(text: str) -> str:
    """Unbalanced brackets ('C2C (3C') become spaces so the rest still reads."""
    stack, bad = [], set()
    for i, ch in enumerate(text):
        if ch == "(":
            stack.append(i)
        elif ch == ")":
            if stack:
                stack.pop()
            else:
                bad.add(i)
    bad |= set(stack)
    return "".join(" " if i in bad else ch for i, ch in enumerate(text))


def split_top(text: str, pattern: str) -> list[str]:
    m = _mask(text)
    out, last = [], 0
    for x in re.finditer(pattern, m):
        out.append(text[last:x.start()])
        last = x.end()
    out.append(text[last:])
    return out


_TAG_RE = re.compile(r"\(\s*(w|worker|working|p|protect|protection|protected)\s*\)\s*$", re.I)
_ROLE_RE = re.compile(
    r"(?<![A-Za-z0-9])(?:(?P<w>worker|working|primary)\b|(?P<p>protection|protected\s+path|protect)\b|(?P<w2>w)(?=\s*:)|(?P<p2>p)(?=\s*:))\s*[:\-]?",
    re.I)
_CONT_RE = re.compile(
    r"^(?P<main>.*?)[\s,;.]*\b(?:if|in\s+case)\b.*?\b(?:not\s+available|unavailable|not\s+possible|not\s+feasible|cannot\s+be\s+used)\b"
    r"[\s,;:.\-]*(?:then\s+)?(?:please\s+)?(?:reserve|use|go\s+with|route\s+via|revert\s+to|switch\s+to)\s+(?P<alt>.+)$", re.I | re.S)
_LEAD_RE = re.compile(r"(?i)^\s*(?:(?:existing\s+)?cable\s+path|(?:route|trail)\s*path|path|routing|route|trail|existing|via|using)\s*[:\-]?\s*(?:via\s+)?")
COMMENT_WORDS = {"keep", "existing", "proposed", "new", "replacement", "modification", "change", "migration", "temporary", "tbc",
                 "tbd", "confirmed", "approved", "required", "optional", "customer", "preferred"}


def _is_comment(inner: str) -> bool:
    """A bracket that is a note, not a segment list: several words, a lower-case word of 4+ letters, or a known note word."""
    s = inner.strip()
    if not s:
        return False
    words = re.findall(r"[A-Za-z]+", s)
    if len(re.split(r"\s+", s)) >= 3 and any(len(w) >= 3 for w in words):
        return True
    if any(w.lower() in COMMENT_WORDS for w in words):
        return True
    return any(len(w) >= 4 and w.islower() for w in words)


@dataclass
class Leg:
    hops: list[Hop] = field(default_factory=list)
    nodes: list[str] = field(default_factory=list)             # node codes in order (node-level notation)
    unresolved: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    protect_hint: bool = False
    end_via: dict = field(default_factory=dict)                # {"a": CLS code, "z": CLS code} from "KIX5 (via JOS1)"

    @property
    def segment_ids(self) -> list[str]:
        out: list[str] = []
        for h in self.hops:
            for s in h.segment_ids:
                if s not in out:
                    out.append(s)
        return out

    @property
    def system_ids(self) -> list[str]:
        return list(dict.fromkeys(h.system_id for h in self.hops if h.level == "system"))

    @property
    def offnet(self) -> bool:
        return any(h.offnet for h in self.hops)


@dataclass
class PathOption:
    worker: Leg
    protect: Optional[Leg] = None
    contingency: bool = False

    @property
    def resolved(self) -> bool:
        return not self.worker.unresolved and (self.protect is None or not self.protect.unresolved)

    def signature(self) -> tuple:
        def sig(leg: Optional[Leg]):
            return None if leg is None else (tuple(leg.segment_ids), tuple(leg.system_ids))
        return sig(self.worker), sig(self.protect)


@dataclass
class ParsedPath:
    raw: str
    shape: str = "empty"            # empty | plain | sequence | alternates | node_level
    options: list[PathOption] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    unresolved: list[str] = field(default_factory=list)
    flags: set = field(default_factory=set)       # labelled | bare_slash | contingency | narrative | offnet | tagged
    ends: tuple = (None, None)                    # first / last node code of a node-level path
    backhaul: list[str] = field(default_factory=list)

    @property
    def resolved(self) -> bool:
        return bool(self.options) and not self.unresolved and all(o.resolved for o in self.options)

    @property
    def protected(self) -> bool:
        return any(o.protect is not None for o in self.options)


class PathParser:
    """The cable path grammar (feasibility-import.md §4). Pure rules over a Catalog."""

    def __init__(self, cat: Catalog):
        self.cat = cat
        self._cache: dict[str, ParsedPath] = {}

    # ── entry point
    def parse(self, text: Optional[str]) -> ParsedPath:
        key = text or ""
        hit = self._cache.get(key)
        if hit is None:
            hit = self._parse(key)
            self._cache[key] = hit
        return hit

    def _parse(self, text: str) -> ParsedPath:
        t = re.sub(r"\s+", " ", (text or "").replace("_x000D_", " ")).strip()
        pp = ParsedPath(raw=text or "")
        if not t:
            return pp
        t = _fix_parens(t)
        t = re.sub(r"(?i)\s*\bor\s+any\s+equivalent\b\.?", "", t)
        # 4. contingency: the first clause is option 1, the contingency an extra option
        m = _CONT_RE.match(t)
        if m and m.group("main").strip():
            first = self._parse_body(m.group("main").strip(), pp)
            alt = self._parse_body(m.group("alt").strip().rstrip("."), pp)
            for o in alt:
                o.contingency = True
            pp.options = [*first, *alt]
            pp.flags.add("contingency")
        else:
            pp.options = self._parse_body(t, pp)
        pp.shape = pp.shape if pp.shape != "empty" else "plain"
        for o in pp.options:
            for leg in (o.worker, o.protect):
                if leg is None:
                    continue
                pp.unresolved += leg.unresolved
                pp.notes += leg.notes
                if leg.offnet:
                    pp.flags.add("offnet")
        pp.unresolved = list(dict.fromkeys(pp.unresolved))
        pp.notes = list(dict.fromkeys(pp.notes))
        return pp

    # ── structure of one clause
    def _parse_body(self, t: str, pp: ParsedPath) -> list[PathOption]:
        t = _LEAD_RE.sub("", t).strip() if not _ROLE_RE.match(t) else t
        # numbered narrative: "1. JPN … 2. Subsea: … 3. SNG …"
        if re.search(r"(?:^|\s)1\.\s+\S", t) and re.search(r"\s2\.\s+\S", t) and re.search(r"(?i)subsea", t):
            pp.flags.add("narrative")
            pp.shape = "node_level" if pp.shape == "empty" else pp.shape
            return [self._narrative(t)]
        # roles: Worker … / Protection …, W: … / P: …
        legs = self._labelled(t, pp)
        if legs is not None:
            pp.flags.add("labelled")
            w, p = legs
            wl, pl = self._leg(w, pp), self._leg(p, pp) if p is not None else None
            if pp.shape == "empty":
                pp.shape = "node_level" if self._is_node_level(w) else "alternates"
            return [PathOption(wl, pl)]
        if self._is_node_level(t):
            pp.shape = "node_level" if pp.shape in ("empty", "plain", "sequence") else pp.shape
            return [PathOption(self.parse_node_level(t))]
        alts = [a.strip(" ;") for a in split_top(t, r"/+") if a.strip(" ;")]
        if len(alts) >= 2:
            pp.flags.add("bare_slash")
            pp.shape = "alternates"
            legs_ = [self._cable_leg(a) for a in alts]
            if len(legs_) > 2:
                pp.notes.append(f"{len(legs_) - 2} further alternate path(s) not used")
            tags = [self._alt_tag(a) for a in alts]
            w, p = legs_[0], legs_[1]
            if tags[0] == "protect" and tags[1] in ("worker", None):
                w, p = p, w
            if "protect" in tags or "worker" in tags:
                pp.flags.add("tagged")
            return [PathOption(w, p)]
        leg = self._cable_leg(t)
        worker, protect = self._split_roles(leg)
        if protect is not None:
            pp.flags.add("tagged")
            pp.shape = "alternates"
            return [PathOption(worker, protect)]
        if pp.shape == "empty":
            pp.shape = "sequence" if len(split_top(t, r"\+")) > 1 else "plain"
        return [PathOption(leg)]

    def _leg(self, t: str, pp: ParsedPath) -> Leg:
        t = t.strip(" /;,")
        if self._is_node_level(t):
            return self.parse_node_level(t)
        alts = [a for a in split_top(t, r"/+") if a.strip()]
        if len(alts) > 1:
            pp.notes.append("a '/' inside a worker or protect path read as the first alternative only")
            t = alts[0]
        return self._cable_leg(t)

    def _labelled(self, t: str, pp: ParsedPath):
        m = _mask(t)
        marks = [(x.start(), x.end(), "worker" if (x.group("w") or x.group("w2")) else "protect") for x in _ROLE_RE.finditer(m)]
        if marks and all(k == "worker" for _, _, k in marks):
            # "Worker ASC / Protected AJC": a bare "Protected" after a worker label names the protect path
            extra = [(x.start(), x.end(), "protect") for x in re.finditer(r"(?i)(?<![A-Za-z0-9])protected\b\s*[:\-]?", m)]
            marks = sorted([*marks, *extra])
        if not marks or not any(k == "protect" for _, _, k in marks):
            if marks and all(k == "worker" for _, _, k in marks):
                return t[marks[0][1]:].strip(" /;"), None
            return None
        parts: dict[str, str] = {}
        pre = t[:marks[0][0]].strip(" /;:-")
        if pre:
            pp.notes.append(f"text before the roles not read: {pre[:80]}")
        for i, (_s, e, k) in enumerate(marks):
            end = marks[i + 1][0] if i + 1 < len(marks) else len(t)
            seg = t[e:end].strip(" /;,")
            if k in parts:
                pp.notes.append(f"a second {k} path not used")
                continue
            parts[k] = seg
        if "protect" not in parts or not parts.get("protect"):
            return None
        return parts.get("worker", ""), parts["protect"]

    @staticmethod
    def _alt_tag(a: str) -> Optional[str]:
        m = _TAG_RE.search(a.strip())
        if not m:
            return None
        return "worker" if m.group(1).lower() in ("w", "worker", "working") else "protect"

    @staticmethod
    def _split_roles(leg: Leg):
        roles = {h.role for h in leg.hops if h.role}
        if len(roles) < 2 and not (roles == {"protect"} and any(h.role is None for h in leg.hops)):
            return leg, None
        w = [h for h in leg.hops if h.role != "protect"]
        p = [h for h in leg.hops if h.role == "protect"]
        if not w or not p:
            return leg, None
        return (Leg(w, [], list(leg.unresolved), list(leg.notes)), Leg(p, [], [], []))

    # ── plain names and `+` sequences
    def _cable_leg(self, t: str) -> Leg:
        leg = Leg()
        t = t.strip(" ;,")
        alt_tag = None
        m = _TAG_RE.search(t)
        if m and not t.endswith(")" + ")"):
            # one tag on the whole path: "AAG+AJC (Worker)"
            if len(split_top(t, r"\+")) > 1 or "(" not in t[:m.start()]:
                alt_tag = "worker" if m.group(1).lower() in ("w", "worker", "working") else "protect"
        prev_sys = None
        for part in split_top(t, r"\+"):
            part = part.strip()
            if not part:
                continue
            tag = alt_tag
            tm = _TAG_RE.search(part)
            if tm:
                tag = "worker" if tm.group(1).lower() in ("w", "worker", "working") else "protect"
                part = part[:tm.start()].strip()
            if alt_tag and not tm and part is not None:
                pass
            hops, bad, notes = self.read_cable_part(part, prev_sys)
            leg.notes += notes
            if bad:
                leg.unresolved.append(bad)
                continue
            for h in hops:
                h.role = tag
                if leg.hops and leg.hops[-1].system_id == h.system_id and leg.hops[-1].level == "segments" == h.level and not part_is_new_system(part, self.cat):
                    for s in h.segment_ids:
                        if s not in leg.hops[-1].segment_ids:
                            leg.hops[-1].segment_ids.append(s)
                else:
                    leg.hops.append(h)
                prev_sys = h.system_id
        if alt_tag:
            for h in leg.hops:
                h.role = None            # a whole-path tag only says which side the path is on
            leg.protect_hint = alt_tag == "protect"
        return leg

    def read_cable_part(self, raw: str, prev_sys: Optional[str]) -> tuple[list[Hop], Optional[str], list[str]]:
        """One cable name with its segments → hops, or the text that could not be read, and notes (comments)."""
        cat = self.cat
        notes: list[str] = []
        t = raw.strip()
        t = _LEAD_RE.sub("", t).strip()
        offnet = False
        mo = re.search(r"(?i)\boff[\s-]?net\b.*?\(\s*([^()]+?)\s+via\s+([^()]+)\)", t)
        if mo:
            offnet = True
            notes.append(f"off-net (leased) via {mo.group(2).strip()}")
            t = mo.group(1).strip()
        elif re.search(r"(?i)\boff[\s-]?net\b", t):
            offnet = True
            notes.append("off-net (leased) link")
            t = re.sub(r"(?i)\boff[\s-]?net\b|\bbearer\b|\bleased\b", " ", t).strip()
        # trailing "- existing & no change" / "proposed replacement to …"
        mc = re.search(r"\s+-\s+(?=[A-Za-z])", t)
        if mc and re.match(r"(?i)(existing|proposed|replace|no\s|keep|new|subject|tbc|will|please|this|migration|to avoid)", t[mc.end():]):
            notes.append(t[mc.end():].strip())
            t = t[:mc.start()].strip()
        mc = re.search(r"(?i)\s+(?:proposed\s+replacement|subject\s+to|please\s+)", t)
        if mc:
            notes.append(t[mc.start():].strip())
            t = t[:mc.start()].strip()
        t = _fix_parens(t)
        inner = None
        while True:
            m = re.match(r"^(?P<name>.*?)\s*\((?P<inner>[^()]*)\)\s*$", t)
            if not m:
                break
            name, content = m.group("name").strip(), m.group("inner").strip()
            if _is_comment(content) and not self._pieces_ok(name, content, prev_sys):
                notes.append(content)
                t = name
                continue
            if name or prev_sys:
                inner, t = content, name
            break
        if not t and not inner:
            return [], None, notes
        pieces = None if inner is None else [x for x in re.split(r"[+,&]|\band\b|/", inner) if x.strip()]
        k = _key(t)
        for w in _SEG_WORDS:
            if pieces is not None and k.endswith(w):
                k = k[:-len(w)]
                break
        # 1. a whole segment id or name
        if pieces is None and k in cat.seg_full:
            sg = cat.segments[cat.seg_full[k]]
            return [Hop(sg.system_id, [sg.id], raw.strip(), "segments", offnet)], None, notes
        # 2. a new cable, or a continuation of the previous one
        sp = cat.split_system(k) if k else None
        if sp is not None and sp[0] == "ambiguous":
            return [], raw.strip(), notes
        if sp is None and prev_sys and k and pieces is None and self._short_code(t):
            segs = cat.resolve_piece(prev_sys, t)
            if segs:
                return [Hop(prev_sys, segs, raw.strip(), "segments", offnet)], None, notes
            return [], raw.strip(), notes
        if sp is None and not k and pieces is not None and prev_sys:
            segs = self._pieces(prev_sys, pieces)
            return ([Hop(prev_sys, segs, raw.strip(), "segments", offnet)], None, notes) if segs else ([], raw.strip(), notes)
        if sp is None and pieces:
            joined = k + _key("".join(pieces))
            if joined in cat.sys_keys and cat.sys_keys[joined]:        # "PC-1 (S)" is the system PC-1 S
                sid = cat.sys_keys[joined]
                segs = [s.id for s in cat.seg_by_system.get(sid, [])]
                return [Hop(sid, segs if len(segs) == 1 else [], raw.strip(), "segments" if len(segs) == 1 else "system", offnet)], None, notes
        if sp is None:
            return [], raw.strip(), notes
        _, sys_id, rest = sp
        for w in _SEG_WORDS:
            if rest.startswith(w):
                rest = rest[len(w):]
                break
        if rest == "s" and pieces:
            rest = ""                    # "C2C S(3C+4)": the S only introduces the list
        all_pieces: list[str] = ([rest] if rest else []) + (pieces or [])
        if not all_pieces:
            segs = [s.id for s in cat.seg_by_system.get(sys_id, [])]
            if len(segs) == 1:
                return [Hop(sys_id, segs, raw.strip(), "segments", offnet)], None, notes
            return [Hop(sys_id, [], raw.strip(), "system", offnet)], None, notes
        segs = self._pieces(sys_id, all_pieces)
        if not segs:
            return [], raw.strip(), notes
        return [Hop(sys_id, segs, raw.strip(), "segments", offnet)], None, notes

    def _pieces(self, sys_id: str, pieces: list[str]) -> Optional[list[str]]:
        out: list[str] = []
        for p in pieces:
            r = self.cat.resolve_piece(sys_id, p)
            if not r:
                return None
            out += [x for x in r if x not in out]
        return out

    def _pieces_ok(self, name: str, content: str, prev_sys: Optional[str]) -> bool:
        sp = self.cat.split_system(_key(name)) if name else None
        sys_id = sp[1] if sp and sp[0] == "ok" else prev_sys
        if not sys_id:
            return False
        return self._pieces(sys_id, [x for x in re.split(r"[+,&]|\band\b|/", content) if x.strip()]) is not None

    @staticmethod
    def _short_code(t: str) -> bool:
        """A segment-looking code: up to 3 letters / digits, with an optional S or 'Seg' in front."""
        s = re.sub(r"(?i)^\s*(?:seg(?:ment)?s?\.?\s*)", "", t.strip())
        s = re.sub(r"(?i)^s(?=[0-9a-z])", "", s) if len(s) > 1 else s
        return bool(re.fullmatch(r"[0-9A-Za-z]{1,3}", s))

    # ── node-level notation: nodes and links in order
    def _is_node_level(self, t: str) -> bool:
        if re.search(r"<[^<>]*>", t) or re.search(r"--+\s*[^-].*?--+", t):
            return True
        if re.search(r"(?<![A-Za-z0-9])[A-Z]{2}\d{2}-\d{2}(?![A-Za-z0-9])", t):
            return True
        parts = [p.strip() for p in split_top(t, r"/+") if p.strip()]
        if len(parts) >= 3:
            codes = sum(1 for p in parts if NODE_CODE_RE.fullmatch(p) and not _is_bh_id(p))
            others = [p for p in parts if not NODE_CODE_RE.fullmatch(p) or _is_bh_id(p)]
            return codes >= 2 and all(_is_bh_id(p) or _is_bh_word(p) for p in others)
        return False

    def parse_node_level(self, text: str) -> Leg:
        leg = Leg()
        t = _fix_parens(_LEAD_RE.sub("", text.strip()))
        items = [i.strip() for i in split_top(t, r"<<|>>|<|>|-{2,}|/+")]
        items = [i for i in items if i]
        prev_sys = None
        for idx, it in enumerate(items):
            edge = idx in (0, len(items) - 1)
            it, cls, cable = self._split_end(it)
            if cls:
                leg.end_via["a" if idx == 0 else "z"] = cls
            kind, val, notes = self._classify(it, prev_sys, edge=edge)
            leg.notes += notes
            if kind == "node":
                leg.nodes.append(val)
            elif kind == "cable":
                leg.hops += val
                prev_sys = val[-1].system_id
            elif kind == "bad":
                leg.unresolved.append(val)
            if cable and kind == "node":
                hops, bad, cnotes = self._cable_seq(cable, prev_sys)
                leg.notes += cnotes
                if bad:
                    leg.unresolved.append(bad)
                else:
                    leg.hops += hops
                    prev_sys = hops[-1].system_id if hops else prev_sys
        return leg

    def _split_end(self, item: str) -> tuple[str, Optional[str], Optional[str]]:
        """'KIX56 (via JOS1)' → the node and the landing station it is reached through; 'KSGG via C2C 3C+4' → the node and the
        cable text that follows it; 'MRBC protected backhaul JP17' → the node (the words after it are not part of the path)."""
        t = item.strip().rstrip(".;,")
        m = _END_VIA_RE.match(t)
        if m:
            return m.group("node"), m.group("cls"), None
        m = _END_CABLE_RE.match(t)
        if m and (m.group("node") in self.cat.nodes or _coded(m.group("node"))):
            return m.group("node"), None, m.group("cable").strip()
        m = _END_TEXT_RE.match(t)
        if m and (m.group("node") in self.cat.nodes or m.group("rest")[0].islower()):
            return m.group("node"), None, None
        return item, None, None

    def _classify(self, item: str, prev_sys, edge: bool):
        cat = self.cat
        t = item.strip()
        head = re.sub(r"\s*\([^()]*\)\s*$", "", t).strip()
        if cat.nodes.get(head.upper()) is not None:
            return "node", head.upper(), []
        if _is_bh_word(t):
            return "backhaul", t, [f"backhaul {t}"]
        parts = [p.strip() for p in re.split(r"\+", head) if p.strip()]
        if parts and all(_is_bh_id(p) for p in parts):
            return "backhaul", head, [f"backhaul {head}"]
        if re.fullmatch(r"\(\s*[^()]{1,12}\s*\)", t) and edge:
            return "label", t, [f"site label {t.strip('() ')}"]
        notes: list[str] = []
        cable_like = not (NODE_CODE_RE.fullmatch(head) and head == head.upper())
        if not cable_like and _key(head) in cat.sys_keys:
            cable_like = True
        if cable_like or NODE_CODE_RE.fullmatch(head):
            h, b, n = self._cable_seq(t, prev_sys)
            if not b and h:
                return "cable", h, n
        if NODE_CODE_RE.fullmatch(head) and head == head.upper():
            return "node", head, []
        if edge and _coded(head):
            return "node", head, []                    # 'KIX56': a code of ours we do not have yet — kept as an unmapped code
        if edge and not re.search(r"\d\s*[+,]|\bseg\b", t, re.I):
            return "label", t, [f"end label {t[:40]}"]
        return "bad", t, notes

    def _cable_seq(self, t: str, prev_sys):
        hops, notes = [], []
        for part in split_top(t, r"\+"):
            if not part.strip():
                continue
            h, bad, n = self.read_cable_part(part, prev_sys)
            notes += n
            if bad:
                return [], bad, notes
            for x in h:
                if hops and hops[-1].system_id == x.system_id and hops[-1].level == "segments" == x.level and not part_is_new_system(part, self.cat):
                    hops[-1].segment_ids += [s for s in x.segment_ids if s not in hops[-1].segment_ids]
                else:
                    hops.append(x)
                prev_sys = x.system_id
        return hops, None, notes

    # ── numbered narrative: wet segments with their landing stations in (A-B) brackets
    def _narrative(self, t: str) -> PathOption:
        leg = Leg()
        m = re.search(r"(?i)subsea\s*:?\s*(.*?)(?=\s\d\.\s|$)", t)
        sub = m.group(1) if m else ""
        for via in re.findall(r"(?i)\bvia\s+([A-Z]{2}\d{1,3}(?:\s*[+,]\s*[A-Z]{2}\d{1,3})*)", t):
            leg.notes.append(f"backhaul {via}")
        pos = 0
        prev_sys = None
        for x in re.finditer(r"\(\s*([A-Z0-9]{4})\s*-\s*([A-Z0-9]{4})\s*\)", sub):
            text = sub[pos:x.start()].strip(" -–,;")
            pos = x.end()
            if not text:
                continue
            hops, bad, notes = self._cable_seq(text, prev_sys)
            leg.notes += notes
            if bad:
                leg.unresolved.append(bad)
                continue
            for h in hops:
                h.nodes = (x.group(1), x.group(2))
                leg.hops.append(h)
                prev_sys = h.system_id
            leg.nodes += [n for n in (x.group(1), x.group(2)) if not leg.nodes or leg.nodes[-1] != n]
        if not leg.hops and not leg.unresolved:
            leg.unresolved.append(sub.strip()[:80] or "numbered text")
        return PathOption(leg)


def part_is_new_system(part: str, cat: Catalog) -> bool:
    """A '+' part that names a cable (not a bare segment code): it starts a new hop rather than extending the previous one."""
    k = _key(part)
    return bool(k) and cat.split_system(k) is not None


# ── What an A / Z info cell says ─────────────────────────────────────────────

@dataclass
class InfoRead:
    cls: Optional[str] = None
    backhaul: list[str] = field(default_factory=list)
    protected_backhaul: bool = False
    diverse_from: Optional[str] = None


def read_info(text: Optional[str], pop_code: Optional[str], cat: Catalog) -> InfoRead:
    """'A End CLS / Backhaul / Diversity info': a bare code is the landing station at that end; 'PoP<BH>CLS' is the backhaul from
    the PoP to it; 'protected backhaul' and 'diverse from …' are flags."""
    out = InfoRead()
    t = re.sub(r"\s+", " ", (text or "").replace("_x000D_", " ")).strip()
    if not t or t.lower() in ("n/a", "na", "none", "-"):
        return out
    m = re.search(r"(?i)\bdiverse\s+from\b\s*(.*)", t)
    if m:
        out.diverse_from = (m.group(0).strip())[:200]
    if re.search(r"(?i)\bprotect(?:ed|ion)?\s+(?:back\s?haul|bh)\b|\b(?:back\s?haul|bh)\s+protect", t):
        out.protected_backhaul = True
    if NODE_CODE_RE.fullmatch(t) and (t.upper() in cat.nodes or not _is_bh_id(t)):
        out.cls = t.upper()
        return out
    m = re.fullmatch(r"([A-Z0-9]{4})\s*<+\s*([^<>]*?)\s*>+\s*([A-Z0-9]{4})", t)
    if m:
        out.cls = m.group(3)
        if m.group(2):
            out.backhaul = [x.strip() for x in re.split(r"[+,]", m.group(2)) if x.strip()]
    return out


def end_codes(f: Feasibility, cat: Catalog) -> list[str]:
    """Every node code a feasibility carries: its two PoPs and the landing stations its info cells name."""
    out = [c.strip().upper() for c in (f.a_code, f.z_code) if c and c.strip()]
    for info, pop in ((f.a_info, f.a_code), (f.z_info, f.z_code)):
        c = read_info(info, pop, cat).cls
        if c and c not in out:
            out.append(c)
    return out


# ── Routes: chain the named segments; the finder only fills gaps ─────────────

def chain_nodes(segs: list[CableSegment], start: str, end: str) -> Optional[list[tuple[CableSegment, str, str]]]:
    """Order the segments into one trail from `start` to `end` that uses each exactly once (either direction); None if they do not
    form one. [(segment, from node, to node)]"""
    if not segs or start == end:
        return None
    n = len(segs)
    used = [False] * n

    def dfs(cur: str, acc: list) -> Optional[list]:
        if len(acc) == n:
            return acc if cur == end else None
        for i, sg in enumerate(segs):
            if used[i]:
                continue
            for a, b in ((sg.start_node_id, sg.end_node_id), (sg.end_node_id, sg.start_node_id)):
                if a == cur:
                    used[i] = True
                    r = dfs(b, [*acc, (sg, a, b)])
                    used[i] = False
                    if r:
                        return r
        return None
    return dfs(start, [])


def build_route(trail: list[tuple[CableSegment, str, str]], route_id: str) -> Route:
    nodes = [trail[0][1]] + [b for _, _, b in trail]
    details, cost, km, rel, lat = [], 0.0, 0.0, 1.0, 0.0
    for sg, _a, _b in trail:
        details.append(RouteSegmentDetail(segment_id=sg.id, system_id=sg.system_id, start_node_id=sg.start_node_id,
                                          end_node_id=sg.end_node_id, type=sg.type, length_km=sg.length_km,
                                          reliability=sg.reliability, cost_weight=sg.cost_weight, ownership=sg.ownership,
                                          latency=sg.latency))
        cost += sg.cost_weight
        km += sg.length_km
        rel *= sg.reliability
        lat += sg.latency or 0.0
    return Route(id=route_id, nodes=nodes, segments=details, total_cost=round(cost, 2), total_length_km=round(km, 1),
                 total_latency=round(lat, 2), end_to_end_reliability=round(rel, 6), diversity_group=1)


# ── Cable paths typed into the CRM description (deals with no feasibility) ───

_BH_BIT = r"(?:[A-Za-z]{2}[ -]?\d{1,3}(?:-\d{1,3}){0,2}|[A-Za-z]{2}[ -]BH)"
_PATH_START_RE = re.compile(r"(?<![A-Za-z0-9/])(?:[A-Z0-9]{4,6}\s*/\s*" + _BH_BIT + r"\s*/\s*)*[A-Z0-9]{3,6}\s*(?:<|-{2,})")
_PATH_LABEL_RE = re.compile(r"(?i)^[^<>\n]{0,40}?\b(?:cable\s+path|trail\s*path|route\s*path|path|routing|route|trail)\s*:\s*")
_ROLE_LINE_RE = re.compile(r"(?i)^\s*(?:worker|working|primary|protection|protect(?:ed)?(?:\s+path)?)\s*[:\-]")
_PROTECT_LINE_RE = re.compile(r"(?i)^\s*protect")
_NOT_A_PATH_RE = re.compile(r"(?i)@|\[email|^\s*(?:from|to|cc|sent|subject)\s*:")
MAX_DESCRIBED = 4


def description_paths(text: Optional[str]) -> list[str]:
    """Lines of a CRM description that look like a node-level cable path ('PUCC<C2C 3C>KIX56 (via JOS1)'), each cut down to the
    path itself. A worker line and a protect line are joined so the reader sees one protected path. Pure text rules."""
    lines: list[str] = []
    for raw in re.split(r"(?:_x000D_|\r|\n)+", text or ""):
        line = raw.strip()
        if not line or _NOT_A_PATH_RE.search(line) or not re.search(r"<[^<>]*>|-{2,}[^-]+-{2,}", line):
            continue
        role = _ROLE_LINE_RE.match(line)
        label = _PATH_LABEL_RE.match(line)
        if label and not role:
            line = line[label.end():]
        elif not role:
            start = _PATH_START_RE.search(line)
            if start is None:
                continue
            line = line[start.start():]
        line = line.strip()
        if line and line not in lines:
            lines.append(line)
    protect = [x for x in lines if _PROTECT_LINE_RE.match(x)]
    worker = [x for x in lines if x not in protect]
    if protect and worker:
        first = next((x for x in worker if _ROLE_LINE_RE.match(x)), worker[0])
        return [f"{first} / {protect[0]}"]
    return lines[:MAX_DESCRIBED]


# ── The importer ─────────────────────────────────────────────────────────────

@dataclass
class FeasRead:
    f: Feasibility                       # with resolved / notes / flags filled in
    a: Optional[ForecastEndpoint]
    z: Optional[ForecastEndpoint]
    a_cls: Optional[str]
    z_cls: Optional[str]
    parsed: Optional[ParsedPath]
    unresolved_codes: list[str]


RouteSearch = Callable[[dict], Optional[Route]]


class Importer:
    """Reads feasibilities into solutions and options. One per import / re-read: it holds the catalog, the parser's cache, the route
    cache and the per-import counters."""

    def __init__(self, cat: Catalog, gaz: wizard.Gazetteer, finder: Optional[auto_enrich.RouteFinder], today: str,
                 route_search: Optional[RouteSearch] = None, max_fallbacks: int = MAX_FALLBACKS):
        self.cat = cat
        self.gaz = gaz
        self.finder = finder
        self.today = today
        self.parser = PathParser(cat)
        self.route_search = route_search or _default_route_search
        self.max_fallbacks = max_fallbacks
        self._route_cache: dict = {}
        self._comp: Optional[dict] = None
        self.stats = {"chained": 0, "fallbacks": 0, "fallback_found": 0, "fallback_failed": 0, "fallback_skipped": 0,
                      "options": 0, "solutions": 0, "structured": 0, "described": 0, "text_fallback": 0, "no_bandwidth": 0, "no_pair": 0}

    # ── one feasibility
    def read_feasibility(self, f: Feasibility) -> FeasRead:
        cat = self.cat
        notes: list[str] = []
        a_ep, a_how = cat.resolve_code(f.a_code) if f.a_code else (None, "open")
        z_ep, z_how = cat.resolve_code(f.z_code) if f.z_code else (None, "open")
        ai, zi = read_info(f.a_info, f.a_code, cat), read_info(f.z_info, f.z_code, cat)
        bad_codes: list[str] = []
        for code, how in ((f.a_code, a_how), (f.z_code, z_how)):
            if code and how in ("open", "error"):
                bad_codes.append(code.strip().upper())
        cls_nodes = []
        for info in (ai, zi):
            node = None
            if info.cls:
                ep, how = cat.resolve_code(info.cls)
                if ep is not None and ep.level == "pop":
                    node = ep.node_id
                elif how in ("open", "error"):
                    bad_codes.append(info.cls)
            cls_nodes.append(node)
        parsed = self.parser.parse(f.path_text) if f.path_text else None
        # an end the cells leave blank may be named by a node-level path
        if parsed is not None and parsed.options:
            w = parsed.options[0].worker
            if a_ep is None and not f.a_code and w.nodes:
                ep, how = cat.resolve_code(w.nodes[0])
                a_ep = ep if ep is not None else a_ep
                if ep is None and how in ("open", "error"):
                    bad_codes.append(w.nodes[0].upper())
            if z_ep is None and not f.z_code and len(w.nodes) > 1:
                ep, how = cat.resolve_code(w.nodes[-1])
                z_ep = ep if ep is not None else z_ep
                if ep is None and how in ("open", "error"):
                    bad_codes.append(w.nodes[-1].upper())
        if parsed is not None and parsed.options:
            for i, side in enumerate(("a", "z")):
                via = parsed.options[0].worker.end_via.get(side)
                if via and cls_nodes[i] is None:
                    ep, _how = cat.resolve_code(via)
                    if ep is not None and ep.level == "pop":
                        cls_nodes[i] = ep.node_id
        if parsed is not None:
            notes += parsed.notes
            if parsed.unresolved:
                notes.append("could not read: " + "; ".join(parsed.unresolved)[:200])
        for c in dict.fromkeys(bad_codes):
            notes.append(f"code {c} is not mapped")
        for info in (ai, zi):
            if info.backhaul:
                notes.append("backhaul " + "+".join(info.backhaul))
        resolved = (a_ep is not None and z_ep is not None and not bad_codes
                    and (parsed is None or parsed.resolved or not f.path_text))
        out = f.model_copy(update={
            "resolved": bool(resolved), "notes": "; ".join(dict.fromkeys(n for n in notes if n))[:600] or None,
            "protected_backhaul": ai.protected_backhaul or zi.protected_backhaul,
            "diverse_from": ai.diverse_from or zi.diverse_from})
        return FeasRead(out, a_ep, z_ep, cls_nodes[0], cls_nodes[1], parsed, list(dict.fromkeys(bad_codes)))

    # ── a deal with no feasibility: the cable path may be typed into its description
    def described(self, p: Project) -> list[Feasibility]:
        """Feasibilities made up from the node-level cable paths in the description (never stored on the deal): the ends are the
        path's first and last node. Only paths that name two ends are kept."""
        out: list[Feasibility] = []
        for i, line in enumerate(description_paths(p.description), 1):
            pp = self.parser.parse(line)
            if not pp.options:
                continue
            nodes = pp.options[0].worker.nodes
            if len(nodes) < 2 or nodes[0] == nodes[-1]:
                continue
            out.append(Feasibility(number=f"{DESCRIBED}-{i}", a_code=nodes[0], z_code=nodes[-1], path_text=line))
        return out

    def codes_of(self, p: Project) -> list[str]:
        """Every node code the deal's feasibilities (or, without any, its description's cable path) carry."""
        out: list[str] = []
        for f in p.feasibilities or self.described(p):
            for c in end_codes(f, self.cat):
                if c not in out:
                    out.append(c)
        return out

    # ── an opportunity
    def enrich(self, p: Project) -> Optional[Project]:
        """The project with fresh automatic solutions and circuit options, or None when an architect owns it (BR-19)."""
        if auto_enrich.has_verified(p):
            return None
        stored = bool(p.feasibilities)
        feas_in = p.feasibilities if stored else self.described(p)
        if not feas_in:
            return self._text_enrich(p, None)
        text = f"{p.name or ''} {p.description or ''}"
        reads = [self.read_feasibility(f) for f in feas_in]
        feas = [r.f for r in reads] if stored else []
        counts, _reason, increase = order_verdict((p.crm_fields or {}).get("Order Type"), text)
        bw = opportunity_bandwidth([f.bandwidth_type for f in feas], text)
        if bw is not None and increase and bw.service_type == "lit":
            bw = Bw("lit", increase, quantity=1, source=bw.source)
        orphans = [c for c in p.circuits if c.solution_id not in {s.solution_id for s in p.solutions}]
        if bw is None and not stored:
            return self._text_enrich(p, None)
        if bw is None:
            self.stats["no_bandwidth"] += 1
            return p.model_copy(update={"feasibilities": feas, "solutions": [], "circuits": orphans, "updated_at": self.today})
        pairs: dict[tuple, list[FeasRead]] = {}
        for r in reads:
            if r.a is None or r.z is None or r.unresolved_codes:
                continue
            if r.a == r.z:
                continue
            pairs.setdefault((r.a.model_dump_json(), r.z.model_dump_json()), []).append(r)
        if not pairs and not stored:
            return self._text_enrich(p, bw)
        if not pairs:
            self.stats["no_pair"] += 1
            out = self._text_enrich(p.model_copy(update={"feasibilities": feas}), bw)
            return out
        self.stats["structured" if stored else "described"] += 1
        commercial = "iru" if (p.crm_fields or {}).get("Products", "").strip().lower() == "iru" else "lease"
        terms = wizard.read_terms(text)
        sols: list[ForecastSolution] = []
        circuits = list(orphans)
        for group in pairs.values():
            sol, opts = self._solution(p, group, bw, commercial, terms["protected"])
            sols.append(sol)
            for o in opts:
                circuits.append(o.model_copy(update={"solution_id": sol.solution_id, "order": len(circuits)}))
        self.stats["solutions"] += len(sols)
        self.stats["options"] += len(circuits) - len(orphans)
        return p.model_copy(update={"feasibilities": feas, "solutions": sols, "circuits": circuits, "updated_at": self.today})

    def _label(self, ep: ForecastEndpoint) -> str:
        if ep.level == "pop":
            n = self.cat.nodes.get((ep.node_id or "").upper())
            return (n.city or n.name or n.id) if n else str(ep.node_id)
        if ep.level == "target_site":
            s = self.cat.sites.get(ep.target_site_id)
            return s.city if s else str(ep.target_site_id)
        return ep.city or "?"

    def _solution(self, p: Project, group: list[FeasRead], bw: Bw, commercial: str, text_protected: bool):
        a_ep, z_ep = group[0].a, group[0].z
        # distinct option signatures, in file order
        options: list[tuple[FeasRead, PathOption]] = []
        seen = set()
        for r in group:
            if r.parsed is None:
                continue
            for o in r.parsed.options:
                if not o.resolved:
                    continue
                sig = o.signature()
                if sig in seen:
                    continue
                seen.add(sig)
                options.append((r, o))
        protected = text_protected or any(o.protect is not None for _, o in options)
        circuits: list[ProjectCircuit] = []
        if a_ep.level == "pop" and z_ep.level == "pop":
            for r, o in options:
                if protected and o.protect is None:
                    continue
                prim = self._route(o.worker, a_ep.node_id, z_ep.node_id, r.a_cls, r.z_cls)
                if prim is None:
                    continue
                prot = None
                if protected:
                    prot = self._route(o.protect, a_ep.node_id, z_ep.node_id, r.a_cls, r.z_cls)
                    if prot is None:
                        continue
                circuits.append(self._circuit(o, prim, prot, a_ep.node_id, z_ep.node_id))
        size = (fmt_gbps(bw.gbps) if bw.service_type == "lit" else "Dark Fibre" if bw.service_type == "fibre"
                else f"{wizard._fraction_label(bw.fraction)} Spectrum")
        name = f"{self._label(a_ep)}–{self._label(z_ep)}{' Protected' if protected else ''} {size}".strip()
        first = group[0].f
        src = " · ".join(x for x in ("Cable path in the CRM description" if first.number.startswith(DESCRIBED)
                                     else f"Feasibility {first.number}", f"{group[0].f.a_code or ''} → {group[0].f.z_code or ''}",
                                     (group[0].f.path_text or "")[:200]) if x)
        sol = ForecastSolution(
            solution_id=f"auto-{uuid.uuid4().hex[:8]}", name=name, a_end=a_ep, z_end=z_ep, service_type=bw.service_type,
            bandwidth_gbps=bw.gbps if bw.service_type == "lit" else None,
            spectrum_fraction=bw.fraction if bw.service_type == "spectrum" else None, quantity=bw.quantity, protected=protected,
            commercial=commercial, rfs_quarter=p.close_quarter, routing=RouteConstraints(),
            enrichment="auto_high", auto_source=src[:500],
            auto_confidence={"a_end": "exact", "z_end": "exact", "size": "exact", "service_type": "exact",
                             "quantity": "exact" if bw.quantity > 1 else "guessed", "protected": "exact" if protected else "guessed",
                             "commercial": "exact", "rfs_quarter": "exact" if p.close_quarter else "missing"})
        return sol, circuits

    def _circuit(self, o: PathOption, prim: Route, prot: Optional[Route], a: str, z: str) -> ProjectCircuit:
        names = self.cat.systems

        def label(r: Route):
            return " → ".join(dict.fromkeys(names[s.system_id].name if s.system_id in names else s.system_id for s in r.segments
                                            if not s.segment_id.startswith("LOOP:")))
        lab = label(prim) + (f" / protect {label(prot)}" if prot is not None else "")
        off = o.worker.offnet or (o.protect.offnet if o.protect else False)
        desc = "Off-net (leased) link on this cable: demand counts on the cable; ownership as in the network data." if off else None
        return ProjectCircuit(
            circuit_id=uuid.uuid4().hex[:8], label=("Off-net · " if off else "") + (lab or "Backhaul only"),
            search_label=f"{a} → {z}", route_snapshot=prim.model_dump(mode="json"),
            protect_route_snapshot=prot.model_dump(mode="json") if prot is not None else None, circuit_description=desc)

    # ── a route for one leg
    def _route(self, leg: Optional[Leg], a: str, z: str, a_cls: Optional[str], z_cls: Optional[str]) -> Optional[Route]:
        if leg is None or a == z:
            return None
        seg_ids, systems = leg.segment_ids, leg.system_ids
        if not seg_ids and not systems:
            return None                     # backhaul only: nothing named to route over
        key = (a, z, tuple(seg_ids), tuple(systems), a_cls, z_cls)
        if key in self._route_cache:
            return self._route_cache[key]
        route = None
        if seg_ids and not systems:
            segs = [self.cat.segments[s] for s in seg_ids if s in self.cat.segments]
            for x in dict.fromkeys((a, a_cls) if a_cls else (a,)):
                for y in dict.fromkeys((z, z_cls) if z_cls else (z,)):
                    if x == a and y == z:
                        trail = chain_nodes(segs, a, z)
                        if trail:
                            route = build_route(trail, f"feas-{uuid.uuid4().hex[:6]}")
                            self.stats["chained"] += 1
        if route is None:
            route = self._fallback(a, z, seg_ids, systems, [c for c in (a_cls, z_cls) if c and c not in (a, z)])
        self._route_cache[key] = route
        return route

    def _components(self) -> dict:
        """node → connected-component id over every segment, plus every node of one city (an assumed local loop can join them). A
        necessary condition for a route: a search between nodes in different components cannot succeed, so it is never run."""
        if self._comp is None:
            parent: dict[str, str] = {}

            def find(x: str) -> str:
                parent.setdefault(x, x)
                while parent[x] != x:
                    parent[x] = parent[parent[x]]
                    x = parent[x]
                return x

            def union(x: str, y: str) -> None:
                parent[find(x)] = find(y)
            for sg in self.cat.segments.values():
                union(sg.start_node_id, sg.end_node_id)
            by_city: dict = {}
            for n in self.cat.nodes.values():
                if n.city:
                    by_city.setdefault((n.city.lower(), n.country), []).append(n.id)
            for ids in by_city.values():
                for x in ids[1:]:
                    union(ids[0], x)
            self._comp = {n: find(n) for n in list(parent)}
        return self._comp

    def _connected(self, a: str, z: str, seg_ids: list[str], via: list[str]) -> bool:
        comp = self._components()
        need = [a, z, *via]
        for sid in seg_ids:
            sg = self.cat.segments.get(sid)
            if sg is not None:
                need += [sg.start_node_id, sg.end_node_id]
        return len({comp.get(n, f"?{n}") for n in need}) == 1

    def _fallback(self, a: str, z: str, seg_ids: list[str], systems: list[str], via: list[str]) -> Optional[Route]:
        if not self._connected(a, z, seg_ids, via):
            self.stats["fallback_unreachable"] = self.stats.get("fallback_unreachable", 0) + 1
            return None
        if self.stats["fallbacks"] >= self.max_fallbacks:
            self.stats["fallback_skipped"] += 1
            return None
        self.stats["fallbacks"] += 1
        route = self.route_search({"start_node_id": a, "end_node_id": z, "must_include_segments": seg_ids,
                                   "must_include_systems": systems, "must_include_nodes": via})
        self.stats["fallback_found" if route is not None else "fallback_failed"] += 1
        return route

    # ── the text path (ends from the name and description; bandwidth from the class when there is one)
    def _text_enrich(self, p: Project, bw: Optional[Bw]) -> Optional[Project]:
        products = ((p.crm_fields or {}).get("Products") or "").strip().lower()
        counts, _r, increase = order_verdict((p.crm_fields or {}).get("Order Type"), f"{p.name or ''} {p.description or ''}")

        def tweak(prop: dict) -> None:
            if products:
                prop["commercial"] = "iru" if products == "iru" else "lease"
                prop["confidence"]["commercial"] = "exact"
            if bw is not None and bw.service_type == "lit" and (bw.source == "type" or increase):
                gbps = increase or bw.gbps
                prop["service_type"], prop["bandwidth_gbps"], prop["spectrum_fraction"] = "lit", gbps, None
                prop["confidence"].update(size="exact", service_type="exact")
                if bw.quantity > 1 and not prop.get("quantity_read"):
                    prop["quantity"] = bw.quantity
                a, z = (wizard._short(prop["a_end"]["label"]), wizard._short(prop["z_end"]["label"]))
                prop["name"] = f"{a}–{z}{' Protected' if prop['protected'] else ''} {fmt_gbps(gbps)}".strip()
        self.stats["text_fallback"] += 1
        return auto_enrich.auto_enrich(p, self.gaz, self.finder, self.today, tweak=tweak)

    # ── the preview (no routes, no writes)
    def analyse(self, incoming: dict) -> dict:
        stages = {s: 0 for s in PIPE_STAGES}
        feas = {"rows": 0, "with_path": 0, "with_both_pops": 0, "empty": 0}
        paths = {"plain": 0, "sequence": 0, "alternates": 0, "node_level": 0, "narrative": 0, "contingency": 0,
                 "off_net": 0, "resolved": 0, "unresolved": 0}
        code_uses: Counter = Counter()
        unresolved_names: Counter = Counter()
        bw = {"readable": 0, "unknown": 0}
        status = {"open": 0, "won": 0, "lost": 0}
        orders = {"counted": Counter(), "not_counted": Counter()}
        for inc in incoming.values():
            fs = getattr(inc, "feasibilities", None) or []
            stages["opp_with_feasibility" if fs else "opp_no_feasibility"] += 1
            status[inc.fields.get("status") if inc.fields.get("status") in status else "open"] += 1
            text = f"{inc.fields.get('name') or ''} {inc.fields.get('description') or ''}"
            label, counted = order_class(inc.raw.get("Order Type"), text)
            orders["counted" if counted else "not_counted"][label] += 1
            if opportunity_bandwidth([f.bandwidth_type for f in fs], text) is not None:
                bw["readable"] += 1
            else:
                bw["unknown"] += 1
            for f in fs:
                feas["rows"] += 1
                feas["with_path"] += bool(f.path_text)
                feas["with_both_pops"] += bool(f.a_code and f.z_code)
                feas["empty"] += not (f.a_code or f.z_code or f.path_text)
                r = self.read_feasibility(f)
                for c in end_codes(f, self.cat):
                    ep, how = self.cat.resolve_code(c)
                    code_uses[(c, how in ("node", "alias", "target_site", "mapped"))] += 1
                if r.parsed is not None and f.path_text:
                    pp = r.parsed
                    paths["narrative" if "narrative" in pp.flags else pp.shape if pp.shape in paths else "plain"] += 1
                    paths["contingency"] += "contingency" in pp.flags
                    paths["off_net"] += "offnet" in pp.flags
                    if pp.resolved:
                        paths["resolved"] += 1
                    else:
                        paths["unresolved"] += 1
                        for n in pp.unresolved or ["(nothing readable)"]:
                            unresolved_names[n.strip()[:60]] += 1
        mapped = {c for (c, ok) in code_uses if ok}
        unmapped = Counter()
        for (c, ok), n in code_uses.items():
            if not ok:
                unmapped[c] += n
        distinct = {c for (c, _) in code_uses}
        return {
            "stages": stages, "feasibilities": feas,
            "codes": {"distinct": len(distinct), "mapped": len(mapped), "unmapped": [{"code": c, "uses": n} for c, n in unmapped.most_common()]},
            "paths": paths, "unresolved_names": [{"name": n, "uses": k} for n, k in unresolved_names.most_common(25)],
            "bandwidth": bw, "status": status,
            "order_types": {"counted": dict(orders["counted"]), "not_counted": dict(orders["not_counted"])},
        }

    # ── the Unmapped Node Codes store
    def registry(self, projects: list[Project], existing: list[UnmappedCode]) -> list[UnmappedCode]:
        """The documents to write: one per code that is (or was) not resolvable, with exact use counts from every stored deal."""
        by_code = {u.code.upper(): u for u in existing}
        uses: dict[str, list] = {}
        for p in projects:
            if p.status == "merged":
                continue
            for c in self.codes_of(p):
                e = uses.setdefault(c, [0, {}])
                e[0] += 1
                e[1][p.opportunity_id or p.id] = None
        out: list[UnmappedCode] = []
        for c, (n, ids) in uses.items():
            doc = by_code.get(c)
            _ep, how = self.cat.resolve_code(c)
            if doc is None and how in ("node", "alias", "target_site", "mapped", "restricted"):
                continue
            if doc is None:
                doc = UnmappedCode(id=c, code=c, status="open", first_seen=self.today)
            upd = {"uses": n, "opportunity_count": len(ids), "opportunity_ids": list(ids)[:MAX_OPPS_PER_CODE],
                   "last_seen": self.today, "first_seen": doc.first_seen or self.today}
            if doc.status == "open" and how in ("node", "alias"):
                upd.update(status="mapped", resolution={"action": "auto", "node_id": getattr(_ep, "node_id", None),
                                                        "by": "import", "at": self.today,
                                                        "note": "the code is now one of our nodes or has an alias rule"})
            out.append(doc.model_copy(update=upd))
        return out


def _default_route_search(req: dict) -> Optional[Route]:
    """The existing route finder with the named segments / systems as must-include, a small candidate pool, assumed local loops on."""
    from fastapi import HTTPException
    from ..api.routes import search_routes
    from ..models import RouteRequest
    try:
        res = search_routes(RouteRequest(**req, include_assumed_loops=True, candidate_pool=20))
    except HTTPException:
        return None
    return res.routes[0] if res.routes else None


