"""
Demand Forecasting — markets (forecast/markets.py, BR-91): demand is grouped by the node's MARKET (Greater Tokyo, US West Coast North…),
not by the physical town, so a landing at Chikura and a PoP in Tokyo are one market.

Run with:  pytest backend/tests/test_forecast_markets.py -v
"""
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.data_loader import load_nodes
from app.forecast import demand, markets, search
from app.models import ForecastEndpoint

Q = "2027-Q1"


def _node(i, city, country, market=None):
    return SimpleNamespace(id=i, name=i, city=city, country=country, market=market)


def _net(*nodes, sites=()):
    return demand.Network(nodes={n.id: n for n in nodes}, segments={}, systems={}, sites={s.id: s for s in sites}, capacity={})


NODES = (_node("TKY1", "Tokyo", "JP", markets.GREATER_TOKYO), _node("CHK1", "Chikura", "JP", markets.GREATER_TOKYO),
         _node("LAX1", "Los Angeles", "US", markets.US_WEST_SOUTH), _node("SEA1", "Seattle", "US", markets.US_WEST_NORTH),
         _node("SIN1", "Singapore", "SG"), _node("LAN1", "Lantau", "HK", "Hong Kong"), _node("HKG1", "Hong Kong", "HK"))


def _pop(i):
    return ForecastEndpoint(level="pop", node_id=i)


def test_a_landing_town_and_its_metro_are_one_market():
    net = _net(*NODES)
    assert demand.resolve_end(_pop("CHK1"), net).city == demand.resolve_end(_pop("TKY1"), net).city == "Greater Tokyo"
    assert demand.resolve_end(_pop("LAN1"), net).city == demand.resolve_end(_pop("HKG1"), net).city == "Hong Kong"


def test_a_node_with_no_market_reads_as_its_city():
    assert demand.resolve_end(_pop("SIN1"), _net(*NODES)).city == "Singapore"


def test_the_west_coast_is_two_markets():
    net = _net(*NODES)
    assert demand.resolve_end(_pop("SEA1"), net).city == "US West Coast North"
    assert demand.resolve_end(_pop("LAX1"), net).city == "US West Coast South"


def test_a_city_typed_in_a_deal_finds_its_market():
    net = _net(*NODES)
    la = demand.resolve_end(ForecastEndpoint(level="city", city="Los Angeles", country="US"), net)
    assert la.city == "US West Coast South"
    assert demand.resolve_end(ForecastEndpoint(level="city", city="Tokyo", country="JP"), net).city == "Greater Tokyo"
    assert demand.resolve_end(ForecastEndpoint(level="city", city="Perth", country="AU"), net).city == "Perth"      # no node names a market: unchanged


def test_a_target_site_city_finds_its_market():
    site = SimpleNamespace(id="TS1", name="Hall", city="Seattle", country="US", promoted_to_node_id=None, lat=0, lng=0)
    assert demand.resolve_end(ForecastEndpoint(level="target_site", target_site_id="TS1"), _net(*NODES, sites=[site])).city == "US West Coast North"


def test_two_circuits_between_the_same_two_markets_are_one_city_pair():
    net = _net(*NODES)
    ends = [(demand.resolve_end(_pop(a), net), demand.resolve_end(_pop(b), net)) for a, b in (("CHK1", "LAX1"), ("TKY1", "LAX1"))]
    keys = {demand._pair(a.city, b.city)[0] for a, b in ends}
    assert keys == {"Greater Tokyo|US West Coast South"}


def test_the_deal_search_reads_the_same_market():
    ref = {"nodes": {n.id: n for n in NODES}, "sites": {}, "markets": markets.lookup(NODES)}
    assert search._end_place(ref, _pop("CHK1")) == ("Greater Tokyo", "JP")
    assert search._end_place(ref, ForecastEndpoint(level="city", city="Seattle", country="US")) == ("US West Coast North", "US")


def test_the_seed_gives_every_listed_town_its_market():
    nodes = load_nodes()
    listed = [n for n in nodes if (n.country, (n.city or "").strip()) in markets.TOWN_MARKETS]
    assert len(listed) >= 60 and all(n.market == markets.TOWN_MARKETS[(n.country, n.city.strip())] for n in listed)
    japan = {n.market or n.city for n in nodes if n.country == "JP" and n.city}
    assert {"Greater Tokyo", "Greater Osaka"} <= japan and "Chikura" not in japan and "Osaka" not in japan
    us = {n.market or n.city for n in nodes if n.country == "US" and n.city}
    assert {"US West Coast North", "US West Coast South"} <= us and "Los Angeles" not in us and "Seattle" not in us


def test_a_confidential_landing_shows_its_market_but_never_its_town():
    """The market is the level the business can share (BR-91): it lets the work progress without exposing the exact landing or town."""
    from app.forecast.redaction import Cloak
    from app.models import Node
    node = Node(id="SECRET1", name="Real Name", lat=1.0, lng=2.0, type="landing_station", country="JP", city="Chikura", market=markets.GREATER_TOKYO, confidential=True)
    shown = Cloak(nodes=[node], active=True).nodes([node])[0]
    assert shown.name == "NDA landing" and shown.city == "Greater Tokyo" and shown.market == "Greater Tokyo"
    assert markets.place_of(node) == "Greater Tokyo"
    bare = node.model_copy(update={"market": None})
    assert markets.place_of(bare) == "Chikura"                              # no market set: the city, as before (decision D1) — set a market to share less
    assert Cloak(nodes=[bare], active=True).nodes([bare])[0].city == "NDA"
    assert markets.place_of(bare.model_copy(update={"city": None})) == "JP"
    plain = node.model_copy(update={"confidential": False, "market": None})
    assert markets.place_of(plain) == "Chikura"                             # an ordinary node with no market reads as its city


def test_a_redacted_deal_shows_the_market_of_a_confidential_landing():
    from app.forecast import logic
    node = SimpleNamespace(id="SECRET1", name="Real", city="Chikura", country="JP", market=markets.GREATER_TOKYO, confidential=True)
    end = logic._city_end(_pop("SECRET1"), {"SECRET1": node}, {})
    assert end == {"level": "city", "node_id": None, "target_site_id": None, "city": "Greater Tokyo", "country": "JP"}
