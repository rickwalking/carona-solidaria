"""Signing in to the console with Google and Apple, faked at the HTTP transport."""

import asyncio
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import text

from app.admin.session import ATTEMPT_COOKIE, SESSION_COOKIE
from app.core.identity import APPLE_TOKEN_URL, Provider
from app.core.rate_limit import ADMIN_SIGN_IN_LIMIT
from app.core.web_sign_in import GOOGLE_TOKEN_URL
from app.main import create_app
from app.modules.membership.models import ADMIN_SESSION_TTL, MemberStatus, Role
from tests.helpers.admin import ORIGIN, SERVICES_ID, STALE, Console, text_of
from tests.helpers.http import client_for
from tests.helpers.providers import WEB, make_auth_settings, unreachable

SESSIONS = "SELECT count(*) FROM admin_sessions"
LIVE = "SELECT count(*) FROM admin_sessions WHERE revoked_at IS NULL"
CALLBACK = "/admin/login/google/callback"


@pytest.mark.parametrize("provider", Provider)
@pytest.mark.parametrize("role", [Role.COORDINATOR, Role.ADMIN])
async def test_coordinators_and_admins_sign_in(
    console: Console, provider: Provider, role: Role
) -> None:
    member = await console.member(role)
    await console.with_identity(member, "s-1", provider)
    response = await console.sign_in("s-1", provider=provider)
    assert (response.status_code, response.headers["location"]) == (303, "/admin/")
    cookie = next(
        c for c in response.headers.get_list("set-cookie") if c.startswith(SESSION_COOKIE)
    )
    for attribute in ("Secure", "HttpOnly", "SameSite=lax", "Path=/", "Max-Age=43200"):
        assert attribute in cookie
    assert "Domain" not in cookie

    page = await console.client.get("/admin/members")
    assert page.status_code == 200
    assert page.headers["cache-control"] == "no-store"
    assert "frame-ancestors 'none'" in page.headers["content-security-policy"]
    assert await console.audited() == [("signed_in", member.id, member.id, {})]


async def test_the_request_to_the_provider(console: Console) -> None:
    google = await console.start()
    assert (google["client_id"], google["redirect_uri"]) == (WEB, ORIGIN + CALLBACK)
    assert (google["scope"], google["max_age"]) == ("openid", "300")
    assert google["code_challenge_method"] == "S256"
    assert '"auth_time": {"essential": true}' in google["claims"]
    apple = await console.start(Provider.APPLE)
    assert (apple["client_id"], apple["response_mode"]) == (SERVICES_ID, "query")
    # Name and email would make Apple answer with a cross-site POST.
    assert "scope" not in apple


@pytest.mark.parametrize(
    ("role", "status"),
    [
        (Role.MEMBER, MemberStatus.APPROVED),
        (Role.COORDINATOR, MemberStatus.PENDING),
        (Role.ADMIN, MemberStatus.REJECTED),
    ],
)
async def test_nobody_else_gets_in(console: Console, role: Role, status: MemberStatus) -> None:
    await console.with_identity(await console.member(role, status), "s-1")
    response = await console.sign_in("s-1")
    assert response.status_code == 403
    assert "não tem acesso" in text_of(response)
    assert await console.server.scalar(SESSIONS) == 0


async def test_an_unknown_account_is_refused_and_not_created(console: Console) -> None:
    assert (await console.sign_in("stranger")).status_code == 403
    assert await console.server.scalar("SELECT count(*) FROM users") == 0


@pytest.mark.parametrize(
    "tampered",
    [
        {"state": "other"},
        {"state": ""},
        {"code": ""},
        {"error": "access_denied", "code": ""},
    ],
)
async def test_an_answer_that_was_not_asked_for(console: Console, tampered: dict[str, str]) -> None:
    await console.with_identity(await console.member(Role.ADMIN), "s-1")
    asked = await console.start()
    console.answer(asked, "s-1", console.clock.now())
    response = await console.client.get(
        CALLBACK, params={"code": "c", "state": asked["state"]} | tampered
    )
    assert response.status_code == 400
    assert console.providers.count(GOOGLE_TOKEN_URL) == 0
    assert await console.server.scalar(SESSIONS) == 0


@pytest.mark.parametrize("cookie", ["", "%%%", "e30=", "bnVsbA=="])
async def test_a_browser_that_did_not_start_the_sign_in(console: Console, cookie: str) -> None:
    """Login CSRF: the attacker's link carries a state that this browser does not know."""
    asked = await console.start()
    console.client.cookies.clear()
    response = await console.client.get(
        CALLBACK,
        params={"code": "c", "state": asked["state"]},
        headers={"Cookie": f"{ATTEMPT_COOKIE}={cookie}"},
    )
    assert response.status_code == 400


async def test_an_answer_for_the_other_provider(console: Console) -> None:
    asked = await console.start(Provider.APPLE)
    response = await console.client.get(CALLBACK, params={"code": "c", "state": asked["state"]})
    assert response.status_code == 400


@pytest.mark.parametrize(
    "claims",
    [
        {"nonce": "0" * 64},
        {"aud": "ios.test"},
        {"iss": "https://evil.test"},
        {"auth_time": "yesterday"},
        {"auth_time": 32503680000},
        {"auth_time": 1e300},
    ],
    ids=["nonce", "audience", "issuer", "bad-time", "future-time", "huge-time"],
)
async def test_forged_or_foreign_tokens(console: Console, claims: dict[str, Any]) -> None:
    await console.with_identity(await console.member(Role.ADMIN), "s-1")
    asked = await console.start()
    console.answer(asked, "s-1", console.clock.now(), **claims)
    response = await console.client.get(CALLBACK, params={"code": "c", "state": asked["state"]})
    assert response.status_code == 401
    assert await console.server.scalar(SESSIONS) == 0


async def test_provider_failures(console: Console) -> None:
    asked = await console.start(Provider.APPLE)
    path, params = "/admin/login/apple/callback", {"code": "c", "state": asked["state"]}
    console.providers.token_response = (400, {"error": "invalid_grant"})
    assert (await console.client.get(path, params=params)).status_code == 401
    console.providers.token_response = (200, {"id_token": 1})
    assert (await console.client.get(path, params=params)).status_code == 503
    console.providers.outage = unreachable
    assert (await console.client.get(path, params=params)).status_code == 503
    assert console.providers.count(APPLE_TOKEN_URL) == 3


async def test_the_session_ends_after_12_hours(console: Console) -> None:
    _, token = await console.operator()
    console.clock.advance(ADMIN_SESSION_TTL - timedelta(seconds=1))
    assert (await console.get("/members", token)).status_code == 200
    console.clock.advance(timedelta(seconds=1))
    assert (await console.get("/members", token)).status_code == 303


async def test_signing_in_again_replaces_the_session(console: Console) -> None:
    """Also how an identity is confirmed: the old cookie stops working."""
    member, old = await console.operator(Role.ADMIN)
    await console.with_identity(member, "s-1")
    console.client.cookies.set(SESSION_COOKIE, old)
    back = f"/admin/members/{member.id}"
    response = await console.sign_in("s-1", query=f"?fresh=1&return_to={back}")
    assert response.headers["location"] == back
    assert await console.server.scalar(LIVE) == 1
    assert (await console.get("/members", old)).status_code == 303


@pytest.mark.parametrize("signed_in_ago", [STALE, None], ids=["6-minutes-ago", "not-told"])
async def test_a_confirmation_that_the_provider_does_not_vouch_for(
    console: Console, signed_in_ago: timedelta | None
) -> None:
    """Coming back from the provider proves nothing by itself: it may not have asked."""
    member = await console.member(Role.ADMIN)
    target = await console.member()
    await console.with_identity(member, "s-1")
    response = await console.sign_in("s-1", signed_in_ago=signed_in_ago, query="?fresh=1")
    assert response.headers["location"] == "/admin/not-confirmed"
    token = response.cookies[SESSION_COOKIE]
    assert "não confirmou" in text_of(await console.get("/not-confirmed", token))
    assert (await console.act(target, "suspend", token)).status_code == 403
    assert (await console.reload(target)).status is MemberStatus.APPROVED


async def test_freshness_lasts_5_minutes(console: Console) -> None:
    member = await console.member(Role.ADMIN)
    first, second = await console.member(), await console.member()
    token = await console.session(member, timedelta())
    console.clock.advance(timedelta(minutes=5))
    assert (await console.act(first, "suspend", token)).status_code == 303
    console.clock.advance(timedelta(seconds=1))
    assert (await console.act(second, "suspend", token)).status_code == 403


@pytest.mark.parametrize(
    "elsewhere",
    ["https://evil.test", "//evil.test", "/admin//evil.test", "/admin/../x", "/api/v1/me", "/%0A"],
)
async def test_the_return_path_stays_in_the_console(console: Console, elsewhere: str) -> None:
    await console.with_identity(await console.member(Role.ADMIN), "s-1")
    response = await console.sign_in("s-1", query=f"?return_to={elsewhere}")
    assert response.headers["location"] == "/admin/"


async def test_sign_ins_are_limited_per_client(console: Console) -> None:
    for _ in range(ADMIN_SIGN_IN_LIMIT):
        await console.start()
    assert (await console.client.get("/admin/login/google")).status_code == 429
    assert (await console.client.get(CALLBACK)).status_code == 429


@pytest.mark.parametrize(
    "missing",
    [
        {},
        {"google_web_client_secret": "x" * 20},
        {"admin_base_url": f"{ORIGIN}/admin"},
        {"admin_base_url": f"{ORIGIN}/admin", "apple_services_id": None},
    ],
    ids=["nothing", "no-address", "no-provider", "no-provider-either"],
)
async def test_the_console_is_off_until_it_is_configured(missing: dict[str, Any]) -> None:
    async with client_for(create_app(make_auth_settings(**missing)), ORIGIN) as client:
        for path in ("/", "/login", "/login/google", "/members", "/statics/css/main.css"):
            assert (await client.get(f"/admin{path}")).status_code == 404


async def test_a_provider_without_credentials_is_not_offered() -> None:
    settings = make_auth_settings(
        admin_base_url=f"{ORIGIN}/admin", google_web_client_secret="x" * 20
    )
    async with client_for(create_app(settings), ORIGIN) as client:
        page = await client.get("/admin/login")
        assert "/admin/login/google" in page.text
        assert "/admin/login/apple" not in page.text
        assert (await client.get("/admin/login/apple")).status_code == 400
        assert (await client.get("/admin/login/other")).status_code == 400
        assert (await client.get("/admin")).status_code in (303, 307)


async def test_a_sign_in_takes_the_member_before_the_old_session(console: Console) -> None:
    """As a suspension does. The other order would deadlock with it."""
    member, old = await console.operator(Role.ADMIN)
    await console.with_identity(member, "s-1")
    asked = await console.start()
    console.answer(asked, "s-1", console.clock.now())
    cookies = dict(console.client.cookies.items())
    header = "; ".join(f"{k}={v}" for k, v in (cookies | {SESSION_COOKIE: old}).items())
    console.client.cookies.clear()
    async with console.server.sessions.begin() as session:
        await session.execute(
            text("SELECT 1 FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": member.id}
        )
        running = asyncio.create_task(
            console.client.get(
                CALLBACK,
                params={"code": "c", "state": asked["state"]},
                headers={"Cookie": header},
            )
        )
        await console.server.until_blocked()
        await session.execute(text("UPDATE admin_sessions SET revoked_at = now()"))
    assert (await running).status_code == 303
    assert await console.server.scalar(LIVE) == 1
