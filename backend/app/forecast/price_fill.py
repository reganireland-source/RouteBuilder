# ──────────────────────────────────────────────────────────────────
# price_fill.py — fill in target prices from the TeleGeography price book, so the price graph has something to draw.
#
# Used from Settings ("Fill target prices"). It goes through every solution that has a clear country pair (an A end and a Z end in two
# different countries, read from the solution's own end points), is a lit lease with a size, and has a TeleGeography price. It sets the solution's TARGET price, which is the
# monthly price (MRC) of one circuit, the same unit as the price book.
#
# The prices are made to spread around the market price on purpose, so a price graph for a country pair has some deals above the
# market, some about level and some below. Which group a solution falls in comes from a hash of its id, so running it twice gives the
# same answer. It is for demos, testing and getting the graph going; real target prices come from the customer.
# ──────────────────────────────────────────────────────────────────
import hashlib
from typing import Iterable, Optional

from ..models import Project
from . import demand, prices

# Where a price lands against the market price, as a multiple of it. Each group has a range, and the hash picks a spot in it.
HIGHER = (1.05, 1.20)       # a third of them: a little above the market
AROUND = (0.97, 1.03)       # a third: about level
LOWER = (0.75, 0.90)        # a third: below it


# 0..99 and 0..1 taken from the solution's key, the same every time.
def _spread(key: str) -> tuple[int, float]:
    h = int(hashlib.sha256(key.encode()).hexdigest()[:12], 16)
    return h % 100, ((h // 100) % 1000) / 999.0


def target_for(key: str, market_monthly: float) -> tuple[float, str]:
    """A target price for one circuit, and which group it is in ("higher", "around" or "lower")."""
    bucket, spot = _spread(key)
    name, (lo, hi) = ("higher", HIGHER) if bucket < 34 else (("around", AROUND) if bucket < 67 else ("lower", LOWER))
    price = market_monthly * (lo + (hi - lo) * spot)
    return (round(price, -1) if price >= 100 else round(price, 2)), name


# The two countries a solution runs between, from its own end points (not from the demand lines, which exist only for solutions that already
# count, so an unverified solution with clear ends would be missed). None unless both ends resolve to a country and the countries differ.
def country_pair(sol, net: demand.Network) -> Optional[tuple[str, str]]:
    a, z = demand.resolve_end(sol.a_end, net), demand.resolve_end(sol.z_end, net)
    if a is None or z is None or a.country in ("", "?") or z.country in ("", "?") or a.country == z.country:
        return None
    return a.country, z.country


def fill(projects: Iterable[Project], net: demand.Network, book: prices.PriceBook, *, replace: bool, include_nda: bool) -> tuple[list[Project], dict]:
    """Returns (the projects that changed, a count of what happened). Only the solution's `target_price` and `price_basis` are written: the
    CRM's own figures on the deal (its ASV, probability, close date…) are never touched, and nothing here feeds the Forecast Circuit ASV."""
    counts = {"filled": 0, "replaced": 0, "kept": 0, "no_price": 0, "nda_skipped": 0, "higher": 0, "around": 0, "lower": 0}
    changed: list[Project] = []
    for p in projects:
        sols, touched = [], False
        for sol in p.solutions:
            pair = country_pair(sol, net) if (sol.service_type == "lit" and sol.commercial == "lease" and sol.bandwidth_gbps) else None
            if pair is None:
                sols.append(sol)
                continue
            if p.nda and not include_nda:
                counts["nda_skipped"] += 1
                sols.append(sol)
                continue
            if sol.target_price is not None and not replace:
                counts["kept"] += 1
                sols.append(sol)
                continue
            quote: Optional[prices.Quote] = book.quote(pair[0], pair[1], sol.bandwidth_gbps)
            if quote is None:
                counts["no_price"] += 1
                sols.append(sol)
                continue
            price, group = target_for(f"{p.id}/{sol.solution_id}", quote.monthly)
            counts[group] += 1
            counts["replaced" if sol.target_price is not None else "filled"] += 1
            sols.append(sol.model_copy(update={"target_price": price, "price_basis": "monthly"}))
            touched = True
        if touched:
            changed.append(p.model_copy(update={"solutions": sols}))
    return changed, counts
