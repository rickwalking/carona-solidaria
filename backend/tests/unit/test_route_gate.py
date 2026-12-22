"""Structural approval-gate test (epic AC-3)."""

from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi import APIRouter, Depends, FastAPI, WebSocket
from fastapi.routing import APIRoute
from starlette.responses import PlainTextResponse
from starlette.routing import Mount, Route

from app.core.system.idempotency import IdempotentRoute
from app.main import create_app
from app.modules.membership.deps import get_approved_user, guard_mutation
from tests.helpers.route_gate import (
    FRONTEND,
    GATE,
    PUBLIC_ROUTES,
    ungated_routes,
    unguarded_mutations,
)


def test_every_route_is_gated_or_allowlisted() -> None:
    assert ungated_routes(create_app()) - PUBLIC_ROUTES == set()


def test_allowlist_has_no_stale_entries() -> None:
    assert ungated_routes(create_app()) >= PUBLIC_ROUTES


def _dependency(module: str, name: str) -> Callable[[], None]:
    def dependency() -> None:
        return None

    dependency.__module__, dependency.__qualname__ = module, name
    return dependency


def _endpoint() -> None:
    return None


async def _websocket(websocket: WebSocket) -> None:
    await websocket.close()


def _plain(_request: object) -> PlainTextResponse:
    return PlainTextResponse("")


def _nested(app: FastAPI) -> None:
    inner = APIRouter()
    inner.add_api_route("/planted", _endpoint, methods=["GET"])
    outer = APIRouter(prefix="/outer")
    outer.include_router(inner)
    app.include_router(outer, prefix="/api/v1")


def _nested_frontend(app: FastAPI) -> None:
    router = APIRouter()
    router.frontend("/planted", directory=Path(__file__).parent)
    app.include_router(router, prefix="/api/v1")


PLANTED: dict[str, tuple[Callable[[FastAPI], object], tuple[str, str]]] = {
    "direct": (lambda app: app.add_api_route("/planted", _endpoint), ("GET", "/planted")),
    "nested-router": (_nested, ("GET", "/api/v1/outer/planted")),
    "other-method-of-a-public-path": (
        lambda app: app.add_api_route("/api/v1/config", _endpoint, methods=["POST"]),
        ("POST", "/api/v1/config"),
    ),
    "hidden-from-schema": (
        lambda app: app.add_api_route("/planted", _endpoint, include_in_schema=False),
        ("GET", "/planted"),
    ),
    "same-name-from-another-module": (
        lambda app: app.add_api_route(
            "/planted", _endpoint, dependencies=[Depends(_dependency("app.evil", GATE[1]))]
        ),
        ("GET", "/planted"),
    ),
    "websocket": (
        lambda app: app.add_api_websocket_route("/planted", _websocket),
        ("*", "/planted"),
    ),
    "starlette-route": (
        lambda app: app.router.routes.append(Route("/planted", _plain)),
        ("*", "/planted"),
    ),
    "frontend": (
        lambda app: app.frontend("/planted", directory=Path(__file__).parent),
        FRONTEND,
    ),
    "nested-frontend": (_nested_frontend, FRONTEND),
    "mount": (
        lambda app: app.router.routes.append(Mount("/planted", app=FastAPI())),
        ("*", "/planted"),
    ),
}


@pytest.mark.parametrize("name", PLANTED)
def test_planted_ungated_route_is_reported(name: str) -> None:
    app = create_app()
    plant, expected = PLANTED[name]
    plant(app)
    assert ungated_routes(app) - PUBLIC_ROUTES == {expected}


@pytest.mark.parametrize("nested", [False, True], ids=["direct", "through-another-dependency"])
def test_route_behind_the_gate_passes(nested: bool) -> None:
    gate = _dependency(*GATE)

    def wrapper(_user: None = Depends(gate)) -> None:
        return None

    app = create_app()
    router = APIRouter(dependencies=[Depends(wrapper if nested else gate)])
    router.add_api_route("/members-only", _endpoint)
    app.include_router(router, prefix="/api/v1")
    assert ungated_routes(app) - PUBLIC_ROUTES == set()


def test_every_member_mutation_is_guarded() -> None:
    assert unguarded_mutations(create_app()) == set()


@pytest.mark.parametrize(
    ("route_class", "dependency", "method", "reported"),
    [
        (IdempotentRoute, guard_mutation, "POST", False),
        (IdempotentRoute, get_approved_user, "POST", True),
        (APIRoute, guard_mutation, "DELETE", True),
        (APIRoute, get_approved_user, "GET", False),
    ],
)
def test_planted_member_mutation(
    route_class: type[APIRoute], dependency: Callable[..., object], method: str, reported: bool
) -> None:
    app = create_app()
    router = APIRouter(route_class=route_class, dependencies=[Depends(dependency)])
    router.add_api_route("/planted", _endpoint, methods=[method])
    outer = APIRouter(prefix="/outer")
    outer.include_router(router)
    app.include_router(outer)
    assert unguarded_mutations(app) == ({(method, "/outer/planted")} if reported else set())
    assert ungated_routes(app) - PUBLIC_ROUTES == set()
