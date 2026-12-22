"""Approval-gate policy over the real route table (CLAUDE.md rule 2, plan section 7).

Every route must depend on `get_approved_user` or be listed in `PUBLIC_ROUTES`. The
check fails closed: a route kind it cannot inspect (mounts, plain Starlette routes,
WebSockets, static frontends) counts as ungated.
"""

from collections.abc import Iterator

from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts

from app.core.system.idempotency import SAFE_METHODS, IdempotentRoute

GATE = ("app.modules.membership.deps", "get_approved_user")
MUTATION_GUARD = ("app.modules.membership.deps", "guard_mutation")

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
        # CS-006, ADR 0013: the admin console has its own sessions and its own default-deny
        # test (`tests/integration/test_admin_gate.py`).
        ("*", "/admin"),
        # CS-009
        ("POST", "/api/v1/me/devices"),
        ("DELETE", "/api/v1/me/devices"),
        ("GET", "/api/v1/me/notification-preferences"),
        ("PATCH", "/api/v1/me/notification-preferences"),
    }
)


def _calls(dependant: Dependant) -> Iterator[object]:
    for child in dependant.dependencies:
        yield child.call
        yield from _calls(child)


def _depends_on(dependant: Dependant, target: tuple[str, str]) -> bool:
    return any(
        (getattr(call, "__module__", None), getattr(call, "__qualname__", None)) == target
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
        elif not _depends_on(route.dependant, GATE):
            ungated |= {(method, path) for method in route.methods or {"*"}}
    return ungated


def unguarded_mutations(app: FastAPI) -> set[tuple[str, str]]:
    """Member mutations without the rate limit or the `Idempotency-Key` support (plan
    section 6). Routes that `ungated_routes` reports are its business, not repeated here."""
    unguarded: set[tuple[str, str]] = set()
    for route in iter_route_contexts(app.routes):
        original = route.original_route
        if not isinstance(original, APIRoute) or not _depends_on(route.dependant, GATE):
            continue
        if not isinstance(original, IdempotentRoute) or not _depends_on(
            route.dependant, MUTATION_GUARD
        ):
            unguarded |= {(m, route.path or "") for m in (route.methods or {"*"}) - SAFE_METHODS}
    return unguarded
