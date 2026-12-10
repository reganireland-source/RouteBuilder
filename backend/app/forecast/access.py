# ─────────────────────────────────────────────────────────────────────────────
# forecast/access.py — who is asking, and which forecasting personas they hold.
#
# Personas (spec §3, docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md):
#   sales         — enter and edit their OWN deals; forecast totals only.
#   forecasting   — see and edit every normal deal; NDA deals as quantities only.
#   infradev_nda  — see and edit everything, including NDA deal detail.
#
# Where roles come from depends on the app's AUTH_MODE:
#
#   okta / entra (SSO)  The user is the signed-in identity. Roles come from the
#       token's groups (Okta) / roles (Entra) claim matched against
#       FORECAST_GROUP_SALES / _FORECASTING / _INFRADEV (comma-separated), plus
#       the in-app fallback list (forecast_roles table) until IT creates the
#       groups. A signed-in user with no forecasting role is Sales by default
#       (FORECAST_DEFAULT_SALES=false turns that off).
#
#   admin_key (POC)  There is no per-user identity. Whoever holds the admin key
#       (or every user, in ALLOW_OPEN_WRITES dev mode) holds all three
#       personas; everyone else is Sales, identified by a self-declared name
#       (X-Forecast-User header). That makes ownership advisory in this mode,
#       but NDA detail still only reaches admin-key holders. Documented as a
#       POC limitation in the spec.
#
# "View as" (X-Forecast-View-As) lets someone check what a lesser persona
# sees. It can only REMOVE roles — never add one.
#
# main.py's auth_guard lets /api/forecast/* writes through its admin-only gate
# because these handlers apply the persona rules themselves (spec §3).
# ─────────────────────────────────────────────────────────────────────────────
# The idea to hold on to: everything here is about WHO IS ASKING, not about what they may do with a
# particular deal. A request comes in, `viewer_from_request` turns it into a Viewer (a name plus a
# set of roles), and every forecasting endpoint passes that Viewer to the rules in logic.py
# (can_view, can_edit) and to require_role / require_identity below. The browser is never trusted to
# hide things, so these checks run on the server for every write.
import os
import secrets
from urllib.parse import unquote
from dataclasses import dataclass, field

from fastapi import HTTPException, Request

from ..auth.oidc import auth_mode
from ..data_loader import load_forecast_roles

# The three persona names. They are stored and compared as these exact strings.
SALES = "sales"
FORECASTING = "forecasting"
INFRADEV = "infradev_nda"
ALL_ROLES = frozenset({SALES, FORECASTING, INFRADEV})

# The environment variable that holds the SSO group names for each role. Each one can list several
# groups, comma separated.
_ROLE_ENV = {
    SALES: "FORECAST_GROUP_SALES",
    FORECASTING: "FORECAST_GROUP_FORECASTING",
    INFRADEV: "FORECAST_GROUP_INFRADEV",
}
# Longest self-declared name we keep (admin-key mode). Anything longer is cut.
_MAX_NAME = 80


@dataclass(frozen=True)
# Who is asking. Frozen, so a Viewer cannot be changed after it is built. "View as" builds a new
# one.
class Viewer:
    user: str                       # lower-cased identity; "" when unknown
    display: str                    # as shown in the UI
    roles: frozenset = field(default_factory=frozenset)
    mode: str = "admin_key"         # "sso" | "admin_key"
    app_admin: bool = False

    @property
    def sees_all(self) -> bool:
        """Can see other people's (non-NDA) deals in full."""
        return bool(self.roles & {FORECASTING, INFRADEV})

    @property
    # Only InfraDev NDA sees NDA deal detail. Forecasting sees NDA deals as quantities only.
    def sees_nda(self) -> bool:
        return INFRADEV in self.roles

    def as_dict(self) -> dict:
        return {
            "user": self.user, "display": self.display, "roles": sorted(self.roles),
            "mode": self.mode, "app_admin": self.app_admin,
        }


def _split(value: str) -> set[str]:
    return {v.strip() for v in (value or "").split(",") if v.strip()}


# Admin-key mode only: is this caller holding the admin key? The key is compared with
# secrets.compare_digest so the comparison time does not depend on how many characters matched. With
# ALLOW_OPEN_WRITES=true (dev mode) everyone counts as a holder.
def _admin_key_holder(request: Request) -> bool:
    if os.getenv("ALLOW_OPEN_WRITES", "") == "true":
        return True
    key = os.getenv("ADMIN_KEY", "").strip()
    token = request.headers.get("x-admin-token", "")
    return bool(key) and secrets.compare_digest(token.encode(), key.encode())


# Steps for a signed-in user (Okta or Entra):
#   1. Work out who they are from the token claims. The first of email, preferred_username, upn or
#      sub that exists is the user name, lower-cased.
#   2. Collect their groups and roles from the token, and give them each role whose configured
#      group name is in that set.
#   3. Add any roles given to them in the in-app list (forecast_roles table). That list is a stop-
#      gap
#      until IT creates the groups.
#   4. If they still have no role, they are Sales, unless FORECAST_DEFAULT_SALES is "false".
def _sso_viewer(request: Request) -> Viewer:
    claims = getattr(request.state, "sso_claims", None) or {}
    user = str(claims.get("email") or claims.get("preferred_username")
               or claims.get("upn") or claims.get("sub") or "").strip().lower()
    display = str(claims.get("name") or user)
    values = {str(v) for v in (claims.get("groups") or [])} | {str(v) for v in (claims.get("roles") or [])}
    roles = {role for role, env in _ROLE_ENV.items() if values & _split(os.getenv(env, ""))}
    if user:
        for record in load_forecast_roles():
            if record.user.strip().lower() == user:
                roles |= set(record.roles)
    if not roles and user and os.getenv("FORECAST_DEFAULT_SALES", "true").lower() != "false":
        roles.add(SALES)
    return Viewer(user=user, display=display, roles=frozenset(roles), mode="sso",
                  app_admin=bool(getattr(request.state, "sso_is_admin", False)))


def _admin_key_viewer(request: Request) -> Viewer:
    # The browser URL-encodes the name (header values must be Latin-1).
    name = unquote(request.headers.get("x-forecast-user", "")).strip()[:_MAX_NAME]
    # A key holder gets all three roles and is an app admin. Anyone else is just Sales, under
    # whatever name they typed. Nothing proves that name, so ownership is only advisory in this
    # mode.
    if _admin_key_holder(request):
        return Viewer(user=(name or "admin").lower(), display=name or "Admin",
                      roles=ALL_ROLES, mode="admin_key", app_admin=True)
    return Viewer(user=name.lower(), display=name, roles=frozenset({SALES}), mode="admin_key")


# Entry point used by the forecasting endpoints. Steps: build the viewer for the current auth mode,
# then apply "view as" if the request has it. "View as" keeps only roles the person already has (an
# intersection), so it can lower what they see but never raise it.
def viewer_from_request(request: Request) -> Viewer:
    """The caller, with "view as" applied (downgrade only)."""
    viewer = _sso_viewer(request) if auth_mode() in ("okta", "entra") else _admin_key_viewer(request)
    view_as = request.headers.get("x-forecast-view-as", "").strip()
    if view_as:
        # Keep only the roles the person really has AND asked for.
        wanted = _split(view_as) & ALL_ROLES
        viewer = Viewer(user=viewer.user, display=viewer.display, roles=viewer.roles & wanted,
                        mode=viewer.mode, app_admin=viewer.app_admin)
    return viewer


# Two different failures. No name at all is a 400 (the person has not typed one yet). A name but no
# role is a 403.
def require_identity(viewer: Viewer) -> None:
    """Writes need someone to own them."""
    if not viewer.user:
        raise HTTPException(status_code=400, detail="Enter your name in Demand Forecast before saving.")
    if not viewer.roles:
        raise HTTPException(status_code=403, detail="You have no Demand Forecasting role.")


# For endpoints that only some personas may use. The viewer needs at least one of the roles listed.
def require_role(viewer: Viewer, *roles: str) -> None:
    if not viewer.roles & set(roles):
        raise HTTPException(status_code=403, detail="Your Demand Forecasting role does not allow this.")
