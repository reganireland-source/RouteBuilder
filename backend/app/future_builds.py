# ──────────────────────────────────────────────────────────────────
# future_builds.py — the rules for Future Build Capacity: scheduled upgrades to a segment's capacity. Shared by RouteBuilder (a badge on
# the segment and the route) and RouteForecaster (supply against demand over time).
#
# A build is extra capacity that does not exist yet. None of it can be used, and part of it may be reserved (held back). It lives in its own
# list, apart from the capacity file (Free / Total / Reserved / Spare), because the two come from different sources. Rules:
#   * A segment can have several builds. Each adds on top from its own timeframe onward.
#   * Timeframe is a quarter ("2027-Q3") or a month ("2027-05"). In a quarterly view a build counts from the END of the quarter that holds it,
#     the same way demand is shown as cumulative to the end of a quarter.
#   * The sellable part of a build is build capacity minus amount reserved.
#   * Once its quarter has passed a build is DUE: it stops adding supply and is flagged "due, not yet in the capacity file", so someone
#     updates one source or the other. Nothing is ever copied into the capacity file from here, so nothing can be counted twice.
# Capacity is in Tbps, as in the capacity file. Pure functions: nothing here reads or writes storage.
# ──────────────────────────────────────────────────────────────────
import hashlib
import re
from datetime import date
from typing import Iterable, Optional

_QUARTER = re.compile(r"^(\d{4})-Q([1-4])$")
_MONTH = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")
_MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}


def build_id(segment_id: str, timeframe: str) -> str:
    """The same segment and timeframe always give the same id, so loading a row again replaces it instead of adding a copy."""
    key = f"{str(segment_id).strip().upper()}|{timeframe}"
    return "fb-" + hashlib.sha1(key.encode()).hexdigest()[:12]


def parse_timeframe(text) -> Optional[str]:
    """Normalise what people type to "2027-Q3" or "2027-05". Understands 2027-Q3, Q3 2027, 2027 Q3, 2027-05, 2027/5, May 2027, 5/2027
    (a month is taken as month/year when it comes first). Returns None when it cannot be read."""
    t = str(text or "").strip()
    if not t:
        return None
    m = re.match(r"^(\d{4})\s*[-/ ]?\s*Q([1-4])$", t, re.I) or re.match(r"^Q([1-4])\s*[-/ ]?\s*(\d{4})$", t, re.I)
    if m:
        a, b = m.groups()
        year, q = (a, b) if len(a) == 4 else (b, a)
        return f"{year}-Q{q}"
    m = re.match(r"^(\d{4})\s*[-/ ]\s*(\d{1,2})$", t)
    if m and 1 <= int(m.group(2)) <= 12:
        return f"{m.group(1)}-{int(m.group(2)):02d}"
    m = re.match(r"^(\d{1,2})\s*[-/ ]\s*(\d{4})$", t)
    if m and 1 <= int(m.group(1)) <= 12:
        return f"{m.group(2)}-{int(m.group(1)):02d}"
    m = re.match(r"^([A-Za-z]{3})[A-Za-z]*\.?\s*[-/ ,]?\s*(\d{4})$", t)
    if m and m.group(1).lower() in _MONTHS:
        return f"{m.group(2)}-{_MONTHS[m.group(1).lower()]:02d}"
    return None


def quarter_of(timeframe: str) -> str:
    """The quarter a timeframe falls in: a quarter is itself, a month gives the quarter that holds it."""
    q = _QUARTER.match(timeframe)
    if q:
        return timeframe
    m = _MONTH.match(timeframe)
    if not m:
        raise ValueError(f"Not a timeframe: {timeframe!r}")
    return f"{m.group(1)}-Q{(int(m.group(2)) - 1) // 3 + 1}"


def _qi(q: str) -> int:
    y, n = q.split("-Q")
    return int(y) * 4 + int(n) - 1


def current_quarter(today: Optional[date] = None) -> str:
    d = today or date.today()
    return f"{d.year}-Q{(d.month - 1) // 3 + 1}"


def status_of(timeframe: str, today: Optional[date] = None) -> str:
    """"scheduled" while its quarter is this one or later, "due" once its quarter has passed."""
    return "due" if _qi(quarter_of(timeframe)) < _qi(current_quarter(today)) else "scheduled"


def sellable_t(build) -> float:
    """What a build adds that can be sold: the build less what is reserved. Never negative."""
    return max(0.0, build.build_capacity_t - build.reserved_capacity_t)


def counted(builds: Iterable, today: Optional[date] = None) -> list:
    """The builds that still add to future supply: those not yet due."""
    return [b for b in builds if status_of(b.timeframe, today) == "scheduled"]


def added_by(builds: Iterable, quarter: str, today: Optional[date] = None) -> dict:
    """What this segment's builds add by the END of `quarter` (cumulative): {build_t, sellable_t, reserved_t}. Due builds are left out."""
    qi = _qi(quarter)
    build = sellable = reserved = 0.0
    for b in counted(builds, today):
        if _qi(quarter_of(b.timeframe)) <= qi:
            build += b.build_capacity_t
            sellable += sellable_t(b)
            reserved += b.reserved_capacity_t
    return {"build_t": build, "sellable_t": sellable, "reserved_t": reserved}


def by_segment(builds: Iterable) -> dict:
    """Group builds by segment id, each list in date order."""
    out: dict = {}
    for b in builds:
        out.setdefault(b.segment_id, []).append(b)
    for sid in out:
        out[sid].sort(key=lambda x: _qi(quarter_of(x.timeframe)))
    return out


def supply_series(free_t: Optional[float], builds: Iterable, quarters: list[str], today: Optional[date] = None) -> list[dict]:
    """Free capacity over time for one segment, one entry per quarter: {quarter, free_t, sellable_build_t, supply_t}. `supply_t` is what could be
    sold by the end of that quarter: today's Free plus the sellable part of every build due by then. With no capacity record, `free_t` is 0 (the
    builds still show). The part of a build that is reserved is NOT in supply_t."""
    base = free_t or 0.0
    out = []
    for q in quarters:
        a = added_by(builds, q, today)
        out.append({"quarter": q, "free_t": base, "sellable_build_t": a["sellable_t"], "reserved_build_t": a["reserved_t"], "supply_t": base + a["sellable_t"]})
    return out
