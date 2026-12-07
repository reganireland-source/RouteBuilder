# ─────────────────────────────────────────────────────────────────────────────
# forecast/projection.py — the Projection overlay on the analytics bars (spec: business-rules BR-90).
#
# The bars show the probability-WEIGHTED demand: a $/Gbps expectation. Real outcomes are lumpy — one big deal is in or out — and
# deals slip. The projection simulates that, many times, and reports a spread:
#
#   per run   every open deal wins or loses as a whole (its probability), then each of its solutions is in or out (the solution's
#             probability); a deal that wins slips later by 1 or 2 quarters with the configured chance; a won deal is certain and
#             does not slip (it already counts in full, as the bars show it).
#   result    per quarter, per metric: the mean (the "expected" line), and the low / high percentiles (the shaded band), for both
#             the new-each-quarter and the cumulative bars. The mean is the weighted figure the bars stack, adjusted for slip.
#
# Pure Python (no numpy), seeded so the same data always gives the same picture. Tunable in Settings (projection_*).
# ─────────────────────────────────────────────────────────────────────────────
import math
import random
from typing import Iterable

from . import logic
from .demand import METRICS, Record, q_index

WORK_BUDGET = 600_000          # runs × (solutions × metrics) per request: keeps one group under about a second
MIN_RUNS = 200
SLIP_TWO_SHARE = 0.3           # of the deals that slip, the share that slip two quarters rather than one


def _percentile(sorted_vals: list[float], p: float) -> float:
    """Linear interpolation between order statistics (the usual definition)."""
    if not sorted_vals:
        return 0.0
    k = (len(sorted_vals) - 1) * p
    lo, hi = math.floor(k), math.ceil(k)
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (k - lo)


class _Solution:
    __slots__ = ("p", "entries")

    def __init__(self, p: float):
        self.p = p
        self.entries: list[tuple[int, list[float]]] = []      # (absolute quarter index, per-metric value if it happens)


def simulate(recs: Iterable[Record], quarters: list[str], metrics: list[str], *, runs: int, slip: float,
             low: float, high: float, seed: str) -> dict:
    """The projection of one set of records over `quarters`. See the module note."""
    metrics = [m for m in metrics if m in METRICS]
    nq, first = len(quarters), q_index(quarters[0])
    last = first + nq - 1
    nm = len(metrics)
    zero = lambda: [[0.0] * nq for _ in range(nm)]      # noqa: E731
    fixed_new, fixed_carry = zero(), [0.0] * nm        # certain demand: won deals
    deals: dict[str, tuple[float, dict[str, _Solution]]] = {}
    for r in recs:
        qi = q_index(r.svc.quarter)
        if qi > last:
            continue
        vals = r.values()
        vec = [vals[m] for m in metrics]
        opp, sol = r.svc.opp, r.svc.sol
        p_opp, p_sol = logic.opportunity_probability(opp), sol.probability
        if opp.status == "won":
            for j, v in enumerate(vec):
                if qi < first:
                    fixed_carry[j] += v
                else:
                    fixed_new[j][qi - first] += v
            continue
        weight = p_opp * p_sol
        if weight <= 0:
            continue
        unit = [v / weight for v in vec]                    # what it is if it happens
        d = deals.setdefault(opp.id, (p_opp, {}))
        d[1].setdefault(sol.solution_id, _Solution(p_sol)).entries.append((qi, unit))
    n_sol = sum(len(s) for _, s in deals.values())
    runs = max(MIN_RUNS, min(runs, WORK_BUDGET // max(1, n_sol * max(1, nm))))
    rng = random.Random(seed)
    rnd = rng.random
    samples = {mode: [[[0.0] * runs for _ in range(nq)] for _ in range(nm)] for mode in ("new", "cumulative")}
    plan = [(p_opp, [(s.p, s.entries) for s in sols.values()]) for p_opp, sols in deals.values()]
    for run in range(runs):
        new = [row[:] for row in fixed_new]
        carry = fixed_carry[:]
        for p_opp, sols in plan:
            if rnd() >= p_opp:
                continue
            k = 0
            if slip > 0 and rnd() < slip:
                k = 2 if rnd() < SLIP_TWO_SHARE else 1
            for p_sol, entries in sols:
                if rnd() >= p_sol:
                    continue
                for qi, unit in entries:
                    q = qi + k if qi >= first else qi          # demand that started before the window is not moved
                    if q > last:
                        continue
                    if q < first:
                        for j in range(nm):
                            carry[j] += unit[j]
                    else:
                        for j in range(nm):
                            new[j][q - first] += unit[j]
        for j in range(nm):
            running = carry[j]
            for i in range(nq):
                running += new[j][i]
                samples["new"][j][i][run] = new[j][i]
                samples["cumulative"][j][i][run] = running
    out: dict = {"quarters": quarters, "runs": runs, "slip": slip, "low": low, "high": high, "series": {}}
    for j, m in enumerate(metrics):
        out["series"][m] = {}
        for mode in ("new", "cumulative"):
            band = {"low": [], "mean": [], "median": [], "high": []}
            for i in range(nq):
                xs = sorted(samples[mode][j][i])
                band["low"].append(round(_percentile(xs, low), 4))
                band["median"].append(round(_percentile(xs, 0.5), 4))
                band["high"].append(round(_percentile(xs, high), 4))
                band["mean"].append(round(sum(xs) / runs, 4))
            out["series"][m][mode] = band
    return out
