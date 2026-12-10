"""
RouteForecaster endpoint matrix (security sweep): every /api/forecast* route is called by an anonymous caller and by a plain Sales user with
empty / nonsense input. None may answer 5xx, and no write may succeed. Persona-restricted endpoints (docs/routeforecaster/api.md) refuse a
Sales user, and the InfraDev-NDA-only ones refuse a Forecasting user, with a 403 — not a 404 or a 422 that merely hides the missing check.
Run with:  pytest backend/tests/test_forecast_endpoint_matrix.py -v
"""
import importlib
import pkgutil
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest
from fastapi.routing import APIRoute

import app.api as api_pkg
from tests.test_forecast_phase1 import FORECASTING, INFRADEV, SALES_A, client  # noqa: F401


def _routes() -> list[tuple[str, str]]:
    out = []
    for m in pkgutil.iter_modules(api_pkg.__path__):
        if m.name.startswith("forecast"):
            for rt in importlib.import_module(f"app.api.{m.name}").router.routes:
                if isinstance(rt, APIRoute):
                    out += [(me, "/api" + rt.path) for me in sorted(rt.methods - {"HEAD", "OPTIONS"})]
    return sorted(out)


ROUTES = _routes()
CALLERS = {"anonymous": {}, "sales": SALES_A}


def test_the_matrix_covers_every_forecast_route():
    assert len(ROUTES) >= 80 and ("GET", "/api/forecast/me") in ROUTES


@pytest.mark.parametrize("who", sorted(CALLERS))
def test_no_forecast_endpoint_errors_and_no_write_succeeds_for_an_unprivileged_caller(client, who):  # noqa: F811
    problems = []
    for method, path in ROUTES:
        kw: dict = {"headers": CALLERS[who]}
        if method in ("POST", "PUT"):
            kw["json"] = {}
        r = client.request(method, re.sub(r"\{[^}]+\}", "x", path), **kw)
        if r.status_code >= 500:
            problems.append(f"{method} {path} -> {r.status_code}")
        elif method != "GET" and 200 <= r.status_code < 300:
            problems.append(f"{method} {path} -> {r.status_code} (a write succeeded)")
    assert not problems, problems


# (method, path) refused with 403 to a plain Sales user. PUT /forecast/settings is given the real current settings so a 403 is the guard, not validation.
SALES_REFUSED = [
    ("GET", "/api/forecast/import/history"), ("GET", "/api/forecast/audit"), ("GET", "/api/forecast/sample-data"),
    ("GET", "/api/forecast/sample-data/crm-snapshot"), ("GET", "/api/forecast/enrichment/runs"),
    ("POST", "/api/forecast/sample-data"), ("DELETE", "/api/forecast/sample-data"), ("POST", "/api/forecast/auto-enrich"),
    ("POST", "/api/forecast/market"), ("DELETE", "/api/forecast/market"), ("PUT", "/api/forecast/settings"),
]
# InfraDev-NDA-only: a Forecasting user is refused too.
FORECASTING_REFUSED = [("POST", "/api/forecast/sample-data"), ("DELETE", "/api/forecast/sample-data")]


def _call(client, method, path, headers):
    kw: dict = {"headers": headers}
    if method == "PUT" and path.endswith("/settings"):
        kw["json"] = client.get("/api/forecast/settings", headers=INFRADEV).json()
    elif method == "POST" and path.endswith("/market"):
        kw["files"] = {"file": ("tg.xlsx", b"not a workbook")}       # an upload endpoint is validated before its guard if no file is sent
    elif method in ("POST", "PUT"):
        kw["json"] = {}
    return client.request(method, path, **kw)


@pytest.mark.parametrize("method,path", SALES_REFUSED)
def test_persona_restricted_endpoints_refuse_a_sales_user(client, method, path):  # noqa: F811
    assert _call(client, method, path, SALES_A).status_code == 403, (method, path)


@pytest.mark.parametrize("method,path", FORECASTING_REFUSED)
def test_infradev_only_endpoints_refuse_a_forecasting_user(client, method, path):  # noqa: F811
    assert _call(client, method, path, FORECASTING).status_code == 403, (method, path)
