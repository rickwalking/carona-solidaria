"""Approval-gate policy over the real route table (CLAUDE.md rule 2, plan section 7).

Every route must depend on `get_approved_user` or be listed in `PUBLIC_ROUTES`. The
check fails closed: a route kind it cannot inspect (mounts, plain Starlette routes,
WebSockets, static frontends) counts as ungated.
"""

from collections.abc import Iterator

from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts

GATE = ("app.modules.membership.deps", "get_approved_user")

# Reported when any static frontend is mounted, at any depth.
FRONTEND = ("*", "<frontend>")

# Routes open to callers who are not approved members. Entries are exact, and each one
# must exist in the app. Plan section 7 names the only routes that may be added here (the
# /auth and /me families and the public web pages); anything else needs an ADR.
PUBLIC_ROUTES = frozenset(
    {
        ("GET", "/health"),
        ("GET", "/ready"),
        ("GET", "/api/v1/config"),
        # CS-004
        ("POST", "/api/v1/auth/sso"),
        ("POST", "/api/v1/auth/onboarding"),
        ("POST", "/api/v1/auth/refresh"),
        ("POST", "/api/v1/auth/logout"),
        ("GET", "/api/v1/me"),
        ("PUT", "/api/v1/me/consents/{kind}"),
        ("DELETE", "/api/v1/me/consents/{kind}"),
        # CS-011
        ("PATCH", "/api/v1/me"),
        ("DELETE", "/api/v1/me"),
        ("POST", "/api/v1/me/restore"),
        ("GET", "/api/v1/me/export"),
        ("POST", "/api/v1/auth/apple/notifications"),
        ("GET", "/account-deletion"),
        ("GET", "/privacy"),
        ("GET", "/terms"),
    }
)


def _calls(dependant: Dependant) -> Iterator[object]:
    for child in dependant.dependencies:
        yield child.call
        yield from _calls(child)


def _is_gated(dependant: Dependant) -> bool:
    return any(
        (getattr(call, "__module__", None), getattr(call, "__qualname__", None)) == GATE
        for call in _calls(dependant)
    )


def ungated_routes(app: FastAPI) -> set[tuple[str, str]]:
    """(method, path) of every route without the gate, allowlisted or not."""
    # `app.routes` keeps included routers nested, so walk FastAPI's effective routes.
    # Frontend routes live in a separate low-priority list.
    ungated: set[tuple[str, str]] = set()
    if any(True for _ in app.router._iter_low_priority_routes()):
        ungated.add(FRONTEND)
    for route in iter_route_contexts(app.routes):
        path = route.path or repr(route.original_route)
        if not isinstance(route.original_route, APIRoute):
            ungated.add(("*", path))
        elif not _is_gated(route.dependant):
            ungated |= {(method, path) for method in route.methods or {"*"}}
    return ungated
