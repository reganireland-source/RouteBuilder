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
# Where it sits: api/forecast_analytics.py (GET /forecast/demand/projection) builds the records for
# one group and hands them to simulate(). The settings (runs, slip, low and high percentile) come
# from ForecastSettings. The one idea: the normal bars show an AVERAGE (demand x probability). This
# file instead plays the future out many times, where each deal either happens in full or not at
# all, and reports the spread. The mean of those runs is the same weighted figure the bars show,
# nudged by slippage.
import math
import random
from typing import Iterable

from . import logic
from .demand import METRICS, Record, q_index

# Rough cap on the work done for one request. The number of runs is cut down when there are many
# solutions or metrics, so a big slice does not make the page wait.
WORK_BUDGET = 600_000          # runs × (solutions × metrics) per request: keeps one group under about a second
# Never go below this many runs, whatever the budget says.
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


# One solution inside a deal: its own probability, and the demand lines it would add if it happens.
class _Solution:
    __slots__ = ("p", "entries")

    def __init__(self, p: float):
        self.p = p
        self.entries: list[tuple[int, list[float]]] = []      # (absolute quarter index, per-metric value if it happens)


# Steps:
#   1. Read the records once. Won deals are certain, so they go straight into fixed arrays. Every
#      other deal is stored as: deal probability, then its solutions, then their demand lines.
#   2. Choose how many runs fit in the work budget.
#   3. Run the dice many times (see the loop). Each run builds one possible future.
#   4. For each quarter, metric and mode, sort the runs and read off the low, median, high and
#      mean.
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
        # Demand that starts after the window cannot affect any bar we draw, so skip it.
        if qi > last:
            continue
        vals = r.values()
        vec = [vals[m] for m in metrics]
        opp, sol = r.svc.opp, r.svc.sol
        p_opp, p_sol = logic.opportunity_probability(opp), sol.probability
        # Won: counted in full in every run, and it does not slip (it already happened).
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
        # The record values are already weighted by probability. Dividing the weight back out gives
        # the size of the demand IF it happens, which is what each run needs to add up.
        unit = [v / weight for v in vec]                    # what it is if it happens
        d = deals.setdefault(opp.id, (p_opp, {}))
        d[1].setdefault(sol.solution_id, _Solution(p_sol)).entries.append((qi, unit))
    n_sol = sum(len(s) for _, s in deals.values())
    runs = max(MIN_RUNS, min(runs, WORK_BUDGET // max(1, n_sol * max(1, nm))))
    # The seed is built from the grouping, key and metrics by the caller. So the same data and the
    # same request always draw the same picture, and the shaded band does not jump around on every
    # refresh.
    rng = random.Random(seed)
    rnd = rng.random
    # samples[mode][metric][quarter][run]: one number per run, kept so we can sort them later.
    samples = {mode: [[[0.0] * runs for _ in range(nq)] for _ in range(nm)] for mode in ("new", "cumulative")}
    plan = [(p_opp, [(s.p, s.entries) for s in sols.values()]) for p_opp, sols in deals.values()]
    for run in range(runs):
        # Every run starts from the certain (won) demand.
        new = [row[:] for row in fixed_new]
        carry = fixed_carry[:]
        for p_opp, sols in plan:
            # The deal wins with probability p_opp. If it does not, none of its solutions happen in
            # this run.
            if rnd() >= p_opp:
                continue
            # k is how many quarters this deal slips. With chance `slip` it slips, and of the
            # slipped ones 30% slip two quarters and the rest one.
            k = 0
            if slip > 0 and rnd() < slip:
                k = 2 if rnd() < SLIP_TWO_SHARE else 1
            for p_sol, entries in sols:
                # Then each solution of a winning deal happens with its own probability.
                if rnd() >= p_sol:
                    continue
                for qi, unit in entries:
                    # Demand that started before the window is not moved by slippage.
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
            # Cumulative = what carried in from before the window plus each quarter's new demand,
            # added up as we go.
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
                # The mean is the "expected" line. The low and high are percentiles of the runs
                # (settings, default 10% and 90%).
                band["mean"].append(round(sum(xs) / runs, 4))
            out["series"][m][mode] = band
    return out
