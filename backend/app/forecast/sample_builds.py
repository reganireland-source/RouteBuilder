# ──────────────────────────────────────────────────────────────────
# sample_builds.py — simulated Future Build Capacity (BR-100), for demos and for trying the supply-over-time views.
#
# Builds a believable spread of scheduled upgrades on the segments of the loaded network: wet segments we OWN, share in a CONSORTIUM, or hold an
# IRU on (never an NDA cable), a few per cable across about two dozen cables, sized from 200G to 2T (a mix, with plenty at each end), spaced over
# the NEXT FOUR QUARTERS, some dated by month and some by quarter, and about half with part of the build reserved. East Asia Crossing (EAC) and City to
# City (C2C) get extra attention: several segments each, two of them with a second, later build, so their capacity-over-time charts step up twice. It is deterministic: the same
# network and the same date always give the same rows, so the file and the seeded data match.
# Used by: the "Simulated future builds" buttons in Settings (api/future_builds.py loads them tagged updated_by "sample-data" and removes them
# again; they are separate from the simulated demand) and scripts/make_future_builds_csv.py (writes the same rows as a CSV to upload).
# ──────────────────────────────────────────────────────────────────
import random
from datetime import date
from typing import Iterable, Optional

from .. import future_builds as fb
from ..models import FutureBuild

WET_OWNERSHIP = ("owned", "consortium", "iru")
# In Tbps: 200G, 400G, 800G, 1T, 2T. Weighted so both ends (200G and 2T) are common, with some in between.
SIZES_T = [0.2, 0.2, 0.2, 0.4, 0.8, 1.0, 2.0, 2.0, 2.0]
RESERVE_SHARES = [0.1, 0.25, 0.5]
MAX_ROWS = 26
# Cables that get extra attention, so their supply-over-time chart has something to show: how many different segments get a build, on top of the
# general spread. Two segments of each also get a SECOND build in a later quarter, so the supply line steps up twice.
FOCUS = {"EAC": 8, "C2C": 6}
STACKED_PER_FOCUS = 2


def _next_quarters(today: date, n: int = 4) -> list[str]:
    """The n quarters AFTER the current one (a build lands in the future), as 2027-Q1 style labels."""
    y, q = today.year, (today.month - 1) // 3 + 1
    out = []
    for _ in range(n):
        q += 1
        if q == 5:
            y, q = y + 1, 1
        out.append(f"{y}-Q{q}")
    return out


def _candidates(segments: Iterable, systems: Iterable) -> dict:
    """Wet, owned / consortium / IRU segments of cables that are not confidential, grouped by cable and sorted so the pick is repeatable."""
    secret = {s.id for s in systems if getattr(s, "confidential", False)}
    by: dict = {}
    for s in segments:
        own = str(getattr(s.ownership, "value", s.ownership))
        if s.type == "wet" and own in WET_OWNERSHIP and s.system_id not in secret and not s.id.startswith("SIM-"):
            by.setdefault(s.system_id, []).append(s)
    return {k: sorted(v, key=lambda x: x.id) for k, v in sorted(by.items())}


def simulated_builds(segments: Iterable, systems: Iterable, today: Optional[date] = None, updated_by: str = "sample-data") -> list[FutureBuild]:
    today = today or date.today()
    rng = random.Random(f"future-builds|{today.year}-{(today.month - 1) // 3}")
    by = _candidates(list(segments), list(systems))
    picks: list = []
    # One segment from every cable, then a second from the cables with five or more, until the cap.
    for _system, segs in by.items():
        picks.append(rng.choice(segs))
    for _system, segs in by.items():
        if len(segs) >= 5:
            rest = [s for s in segs if s not in picks]
            if rest:
                picks.append(rng.choice(rest))
    rng.shuffle(picks)
    picks = picks[:MAX_ROWS]
    quarters = _next_quarters(today)
    # Spread the rows evenly over the four quarters, then shuffle which segment gets which.
    slots = [quarters[i % 4] for i in range(len(picks))]
    rng.shuffle(slots)
    sizes = [SIZES_T[i % len(SIZES_T)] for i in range(len(picks))]
    rng.shuffle(sizes)
    out: dict = {}

    def add(seg, q: str, size: float) -> None:
        year, qn = q.split("-Q")
        timeframe = f"{year}-{(int(qn) - 1) * 3 + rng.randint(1, 3):02d}" if rng.random() < 0.4 else q          # some by month, some by quarter
        reserved = round(size * rng.choice(RESERVE_SHARES), 3) if rng.random() < 0.5 else 0.0
        b = FutureBuild(id=fb.build_id(seg.id, timeframe), segment_id=seg.id, build_capacity_t=size, reserved_capacity_t=reserved, timeframe=timeframe, updated_by=updated_by)
        out.setdefault(b.id, b)

    for seg, q, size in zip(picks, slots, sizes):
        add(seg, q, size)
    # The focus cables: several different segments each, quarters and sizes cycled so both ends of the 200G to 2T range and all four quarters show,
    # and the first few segments get a second, later build.
    for system, count in FOCUS.items():
        segs = by.get(system, [])
        chosen = rng.sample(segs, min(count, len(segs)))
        for i, seg in enumerate(chosen):
            add(seg, quarters[(i + rng.randint(0, 3)) % 4], SIZES_T[(i * 4 + rng.randint(0, 8)) % len(SIZES_T)])
        for i, seg in enumerate(chosen[:STACKED_PER_FOCUS]):
            first = next(b for b in out.values() if b.segment_id == seg.id)
            later = [q for q in quarters if q > fb.quarter_of(first.timeframe)]
            if later:
                add(seg, later[min(i, len(later) - 1)], rng.choice([0.2, 1.0, 2.0]))
    return sorted(out.values(), key=lambda b: (fb.quarter_of(b.timeframe), b.timeframe, b.segment_id))
