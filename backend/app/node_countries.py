# ─────────────────────────────────────────────────────────────────────────────
# node_countries.py — find and fill the two-letter country code of nodes that lack one.
#
# Why: demand, prices and Network Value all talk about countries by their two-letter code (AU, US, SG). A node whose country is blank, or typed as a
# name ("Australia") or in lower case, can never be matched to a deal or a price, so the cable that lands there seems not to count.
#
# This is rule-based, never a guess from a model. For each node whose country is not already a clean two-letter code, in this order:
#   1. its country text is a country we know by name or alias ("Australia", "USA", "Korea")  → that code;
#   2. a two-letter code in the wrong case ("au")                                          → upper case;
#   3. its city is the city of other nodes that all agree on one code                       → that code;
#   4. its own name or city names a country ("Guam Landing", "Singapore")                    → that code.
# Anything left over is listed as "unresolved" so a person can type it. Nothing is changed unless `apply` is asked for.
# ─────────────────────────────────────────────────────────────────────────────
import re
from typing import Iterable

from .forecast import places, prices

_CLEAN = re.compile(r"^[A-Z]{2}$")


def _phrases() -> dict[str, str]:
    return places.country_phrases()


def _from_text(text: str) -> str | None:
    """A country named in `text` as a whole phrase (longest name first, so "papua new guinea" wins over "guinea"), else None."""
    low = f" {re.sub(r'[^a-z]+', ' ', (text or '').lower()).strip()} "
    if not low.strip():
        return None
    for phrase in sorted(_phrases(), key=len, reverse=True):
        if f" {phrase} " in low:
            return _phrases()[phrase]
    return None


def suggest(nodes: Iterable) -> dict:
    """{fixes: [{id, name, city, current, proposed, how}], unresolved: [{id, name, city, current}]} for every node without a clean two-letter code."""
    nodes = list(nodes)
    clean_by_city: dict[str, set] = {}
    for n in nodes:
        c = (n.country or "").strip()
        if _CLEAN.match(c) and (n.city or "").strip():
            clean_by_city.setdefault(n.city.strip().lower(), set()).add(c)
    fixes, unresolved = [], []
    for n in nodes:
        cur = (n.country or "").strip()
        # A branching unit sits at sea, in no country, so it is neither filled nor listed.
        if _CLEAN.match(cur) or str(getattr(getattr(n, "type", None), "value", getattr(n, "type", ""))) == "branching_unit":
            continue
        code, how = None, ""
        named = prices.iso_of(cur) if cur else None
        if cur and not named:
            named = _from_text(cur)
        if named:
            code, how = named, f'"{cur}" is the country {places.country_name(named)}'
        elif len(cur) == 2 and cur.isalpha():
            code, how = cur.upper(), "code was in lower case"
        else:
            same = clean_by_city.get((n.city or "").strip().lower(), set()) if (n.city or "").strip() else set()
            if len(same) == 1:
                code, how = next(iter(same)), f"other nodes in {n.city.strip()} are in {places.country_name(next(iter(same)))}"
            else:
                code = _from_text(n.city or "") or _from_text(n.name or "")
                if code:
                    how = f"its name or city says {places.country_name(code)}"
        if code:
            fixes.append({"id": n.id, "name": n.name, "city": n.city or "", "current": cur, "proposed": code, "how": how})
        else:
            unresolved.append({"id": n.id, "name": n.name, "city": n.city or "", "current": cur})
    return {"fixes": fixes, "unresolved": unresolved}
