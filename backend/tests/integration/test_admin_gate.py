"""Default deny for the admin console (ADR 0012).

`/admin` is one entry in the allowlist of the approval gate, so this file is what protects the
routes inside the mount: each one, with each of its methods, needs a live admin session.
"""

from collections.abc import Awaitable, Callable
from datetime import timedelta

import httpx
import pytest
from fastapi import FastAPI
from starlette.responses import PlainTextResponse
from starlette.routing import BaseRoute, Mount, Route

from app.admin.routing import Rule
from app.main import create_app
from app.modules.membership.models import ADMIN_SESSION_TTL, MemberStatus, Role
from app.shared.ids import new_id
from tests.helpers.admin import STALE, Console, text_of

# Everything that answers without a session. Exact: adding a route here needs a review like a
# change to `PUBLIC_ROUTES`.
WITHOUT_SESSION = {
    ("*", "/statics"),
    ("GET", "/login"),
    ("GET", "/login/{provider}"),
    ("GET", "/login/{provider}/callback"),
}
# The actions that do not need a sign-in of the last 5 minutes. The plan (OPEN-6) names the
# others: role grants, suspend and reactivate, dead letters, and bulk actions (there are none).
WITHOUT_FRESH_SIGN_IN = {
    "/members/{member_id:uuid}/approve",
    "/members/{member_id:uuid}/reject",
    "/members/{member_id:uuid}/reset",
    "/members/{member_id:uuid}/revoke-sessions",
    "/events/new",
    "/events/{event_id:uuid}",
}
ADMINS_ONLY = {
    ("POST", "/members/{member_id:uuid}/role"),
    ("POST", "/members/{member_id:uuid}/cohort"),
    ("POST", "/members/{member_id:uuid}/revoke-sessions"),
    ("POST", "/events/{event_id:uuid}/cohort"),
    ("GET", "/audit"),
}
# They post a form, but change no data.
PLAIN_POSTS = {"/members/search", "/logout"}


def routes_of(app: FastAPI) -> list[BaseRoute]:
    routes: list[BaseRoute] = app.state.console.admin.router.routes
    return routes


def endpoints(app: FastAPI) -> set[tuple[str, str]]:
    """(method, path). What cannot be looked into, or takes any method, is ("*", path)."""
    found: set[tuple[str, str]] = set()
    for route in routes_of(app):
        path = getattr(route, "path", repr(route))
        methods = getattr(route, "methods", None) or {"*"}
        # Starlette adds HEAD to GET, and runs the same function.
        found |= {(method, path) for method in methods - {"HEAD"}}
    return found


def rules(app: FastAPI) -> dict[tuple[str, str], Rule]:
    return {
        (rule.methods[0], route.path): rule
        for route in routes_of(app)
        if isinstance(route, Route) and (rule := getattr(route.endpoint, "rule", None))
    }


def url_of(path: str) -> str:
    return (
        path.replace("{member_id:uuid}", str(new_id()))
        .replace("{event_id:uuid}", str(new_id()))
        .replace("{queue}", "jobs_dlq")
        .replace("{number:int}", "1")
        .replace("{provider}", "google")
    )


async def answers_without_session(console: Console, token: str | None) -> set[tuple[str, str]]:
    """Every endpoint that does anything but send the browser to the sign-in page."""
    open_ones: set[tuple[str, str]] = set()
    for method, path in endpoints(console.app):
        if method == "*":
            open_ones.add((method, path))
            continue
        console.reset_limits()
        call = console.post if method == "POST" else console.get
        assert method in {"GET", "POST"}, "teach this test the new method"
        response = await call(url_of(path), token)
        if (response.status_code, response.headers.get("location")) != (303, "/admin/login"):
            open_ones.add((method, path))
    return open_ones


async def _nothing(_console: Console) -> str | None:
    return None


async def _made_up(_console: Console) -> str | None:
    return "made-up"


async def _expired(console: Console) -> str | None:
    _, token = await console.operator(Role.ADMIN)
    console.clock.advance(ADMIN_SESSION_TTL)
    return token


async def _signed_out(console: Console) -> str | None:
    _, token = await console.operator(Role.ADMIN)
    assert (await console.post("/logout", token)).status_code == 303
    return token


async def _demoted(console: Console) -> str | None:
    """Even if the session itself had been left alive."""
    _, token = await console.operator(Role.ADMIN)
    await console.server.execute("UPDATE users SET role = 'member'")
    return token


async def _suspended(console: Console) -> str | None:
    _, token = await console.operator(Role.ADMIN)
    await console.server.execute(
        "UPDATE users SET status = 'suspended', suspension_reason = 'coordinator'"
    )
    return token


@pytest.mark.parametrize(
    "cookie", [_nothing, _made_up, _expired, _signed_out, _demoted, _suspended]
)
async def test_every_route_needs_a_live_admin_session(
    console: Console, cookie: Callable[[Console], Awaitable[str | None]]
) -> None:
    token = await cookie(console)
    before = await console.audited()
    assert await answers_without_session(console, token) == WITHOUT_SESSION
    assert await console.audited() == before


async def _plain(_request: object) -> PlainTextResponse:
    return PlainTextResponse("")


@pytest.mark.parametrize(
    ("planted", "expected"),
    [
        (Route("/planted", _plain), ("GET", "/planted")),
        (Route("/planted", _plain, methods=["POST"]), ("POST", "/planted")),
        (Route("/planted", PlainTextResponse("")), ("*", "/planted")),
        (Mount("/planted", app=FastAPI()), ("*", "/planted")),
    ],
    ids=["get", "post", "any-method", "mount"],
)
async def test_a_new_unlisted_route_is_reported(
    console: Console, planted: BaseRoute, expected: tuple[str, str]
) -> None:
    routes_of(console.app).append(planted)
    assert await answers_without_session(console, None) == WITHOUT_SESSION | {expected}


def test_no_route_edits_tables_directly() -> None:
    """SQLAdmin's own pages for models are gone: `/{identity}/edit` and the like."""
    assert not any(path.startswith("/{") for _, path in endpoints(create_app()))


def test_what_each_route_asks_for() -> None:
    found = rules(create_app())
    assert set(found) == endpoints(create_app()) - WITHOUT_SESSION
    actions = {path for (_, path), rule in found.items() if rule.is_action}
    assert {path for (method, path) in found if method == "POST"} == actions | PLAIN_POSTS
    assert {p for p in actions if not found["POST", p].fresh} == WITHOUT_FRESH_SIGN_IN
    assert {key for key, rule in found.items() if rule.admin_only} == ADMINS_ONLY


async def _posts(console: Console) -> list[str]:
    return [path for method, path in endpoints(console.app) if method == "POST"]


def refused(response: httpx.Response, words: str) -> bool:
    return response.status_code == 403 and words in text_of(response)


@pytest.mark.parametrize(
    ("data", "origin"),
    [
        ({"csrf": "wrong"}, "https://admin.test"),
        ({"csrf": ""}, "https://admin.test"),
        ({}, "https://evil.test"),
        ({}, "null"),
    ],
    ids=["wrong-token", "no-token", "other-origin", "null-origin"],
)
async def test_every_post_needs_the_csrf_token_and_our_origin(
    console: Console, data: dict[str, str], origin: str
) -> None:
    _, token = await console.operator(Role.ADMIN)
    for path in await _posts(console):
        console.reset_limits()
        response = await console.post(url_of(path), token, data, Origin=origin)
        assert refused(response, "ficou aberta por muito tempo"), path
    assert await console.audited() == []
    assert (await console.get("/members", token)).status_code == 200, "still signed in"


@pytest.mark.parametrize("signed_in_ago", [STALE, None], ids=["6-minutes-ago", "unknown"])
async def test_high_impact_actions_need_a_fresh_sign_in(
    console: Console, signed_in_ago: timedelta | None
) -> None:
    admin = await console.member(Role.ADMIN)
    token = await console.session(admin, signed_in_ago)
    for (_, path), rule in rules(console.app).items():
        if rule.fresh:
            console.reset_limits()
            assert refused(await console.post(url_of(path), token), "Confirme que é você"), path
    assert await console.audited() == []


async def test_coordinators_do_not_get_what_is_for_admins(console: Console) -> None:
    _, token = await console.operator(Role.COORDINATOR)
    for method, path in ADMINS_ONLY:
        call = console.post if method == "POST" else console.get
        assert refused(await call(url_of(path), token), "Só um administrador"), path


async def test_plain_members_cannot_use_a_session(console: Console) -> None:
    member = await console.member(Role.MEMBER, MemberStatus.APPROVED)
    token = await console.session(member)
    assert (await console.get("/members", token)).headers["location"] == "/admin/login"
