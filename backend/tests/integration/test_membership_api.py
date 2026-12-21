"""Membership over HTTP and the real database (plan section 12, "Approval gate")."""

import json
import logging
from collections.abc import AsyncIterator
from datetime import date, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.identity import Provider, SsoCredentials
from app.core.logging import JsonFormatter
from app.core.rate_limit import CLIENT_SESSION_LIMIT, DEVICE_RENEWAL_LIMIT
from app.main import create_app
from app.modules.membership.deps import ApprovedUser
from app.modules.membership.models import (
    REQUIRED_CONSENTS,
    Consent,
    ConsentKind,
    Identity,
    Member,
    MemberStatus,
    Role,
)
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.service import MembershipService
from tests.helpers.clock import FakeClock
from tests.helpers.database import Database
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.providers import (
    CODE,
    NONCE,
    FakeProviders,
    apple_claims,
    google_claims,
    google_ios_claims,
    make_auth,
    make_auth_settings,
    sign,
    unreachable,
)

ONBOARDING: dict[str, Any] = {
    "name": "Maria Silva",
    "phone": "+5511912345678",
    "birth_date": "1990-05-20",
    "consents": [{"kind": kind, "version": "1"} for kind in sorted(REQUIRED_CONSENTS)],
}
NO_CONTENT = 204
LIVE_TOKENS = "SELECT count(*) FROM refresh_tokens WHERE revoked_at IS NULL"


class Api:
    """The app on the test's session, with fake providers and one member-only route."""

    def __init__(self, app: FastAPI, client: httpx.AsyncClient, session: AsyncSession) -> None:
        self.app, self.client, self.session = app, client, session
        self.providers, self.clock = FakeProviders(), FakeClock()
        self.reset_limits()

    def reset_limits(self) -> None:
        self.app.state.auth = make_auth(self.providers, self.clock)

    @property
    def service(self) -> MembershipService:
        state = self.app.state
        return MembershipService(
            MembershipRepository(self.session), state.auth, state.settings.consent_versions
        )

    async def call(
        self, method: str, path: str, token: str | None = None, body: object = None
    ) -> httpx.Response:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        return await self.client.request(method, f"/api/v1{path}", headers=headers, json=body)

    async def sign_in(self, **claims: Any) -> dict[str, Any]:
        body = {"provider": "google", "id_token": sign(google_claims(**claims))}
        response = await self.call("POST", "/auth/sso", body=body)
        assert response.status_code == 200, response.text
        session: dict[str, Any] = response.json()
        return session

    async def device(self, number: int) -> str:
        """The refresh token of a new device, signed in without going through the limit."""
        credentials = SsoCredentials(sign(google_claims(sub=f"device-{number}")))
        session = await self.service.sign_in(Provider.GOOGLE, credentials)
        self.session.expunge_all()  # Keeps the shared session small, so many devices stay fast.
        return session.refresh_token

    async def renew(self, refresh_token: str) -> httpx.Response:
        return await self.call("POST", "/auth/refresh", body={"refresh_token": refresh_token})

    async def onboarded(self, **claims: Any) -> dict[str, Any]:
        session = await self.sign_in(**claims)
        response = await self.call("POST", "/auth/onboarding", session["access_token"], ONBOARDING)
        assert response.status_code == 200, response.text
        return session

    async def member(self, session: dict[str, Any]) -> Member:
        current = await self.service.authenticate(session["access_token"])
        member = await self.session.get(Member, current.id)
        assert member is not None
        return member

    async def approved(self, **claims: Any) -> dict[str, Any]:
        session = await self.onboarded(**claims)
        coordinator = make_member(self.clock.now(), role=Role.COORDINATOR)
        self.session.add(coordinator)
        await self.session.flush()
        await self.service.approve((await self.member(session)).id, by=coordinator.id)
        return session

    async def live_tokens(self) -> int:
        return await self.session.scalar(text(LIVE_TOKENS)) or 0

    async def gate(self, token: str) -> tuple[int, str | None]:
        response = await self.call("GET", "/member-only", token)
        return response.status_code, response.json().get("type")


@pytest.fixture
async def api(database: Database, db_session: AsyncSession) -> AsyncIterator[Api]:
    app = create_app(make_auth_settings(database_url=database.url("carona_app")))

    async def member_only(member: ApprovedUser) -> dict[str, str]:
        return {"id": str(member.id)}

    async def session() -> AsyncIterator[AsyncSession]:
        yield db_session
        await db_session.rollback()  # As in production: what was not committed is lost.

    app.add_api_route("/api/v1/member-only", member_only)
    app.dependency_overrides[get_session] = session
    async with client_for(app) as client:
        yield Api(app, client, db_session)


def problem(response: httpx.Response) -> tuple[int, str]:
    assert response.headers["content-type"] == "application/problem+json"
    return response.status_code, response.json()["type"]


# --- Gherkin: approval gate -------------------------------------------------------------


async def test_approved_member_passes_the_gate(api: Api) -> None:
    session = await api.approved()
    assert await api.gate(session["access_token"]) == (200, None)


async def test_pending_member_is_blocked(api: Api) -> None:
    unonboarded = await api.sign_in()
    assert await api.gate(unonboarded["access_token"]) == (403, "member-not-approved")
    onboarded = await api.onboarded(sub="subject-2")
    assert await api.gate(onboarded["access_token"]) == (403, "member-not-approved")


async def test_suspended_members_refresh_is_refused_and_the_family_revoked(api: Api) -> None:
    session = await api.approved()
    await api.sign_in()  # A second device.
    assert await api.live_tokens() == 2
    await api.service.suspend((await api.member(session)).id)
    # At once: no family may outlive the suspension and work again after a reactivation.
    assert await api.live_tokens() == 0

    me = (await api.call("GET", "/me", session["access_token"])).json()
    assert (me["status"], me["suspension_reason"]) == ("suspended", "coordinator")
    assert await api.gate(session["access_token"]) == (403, "member-not-approved")
    body = {"refresh_token": session["refresh_token"]}
    response = await api.call("POST", "/auth/refresh", body=body)
    assert problem(response) == (401, "invalid-refresh-token")

    # A sign-in after the suspension opens a family; its refresh is refused and revokes it.
    again = await api.sign_in()
    body = {"refresh_token": again["refresh_token"]}
    response = await api.call("POST", "/auth/refresh", body=body)
    assert problem(response) == (401, "invalid-refresh-token")
    assert await api.live_tokens() == 0


@pytest.mark.parametrize("token", [None, "garbage"])
async def test_no_valid_token_is_401_everywhere(api: Api, token: str | None) -> None:
    for method, path, body in (
        ("GET", "/member-only", None),
        ("GET", "/me", None),
        ("PUT", "/me/consents/terms", {"version": "1"}),
        ("DELETE", "/me/consents/terms", None),
        ("POST", "/auth/logout", None),
        ("POST", "/auth/onboarding", ONBOARDING),
    ):
        response = await api.call(method, path, token, body)
        assert problem(response) == (401, "not-authenticated"), path
        assert response.headers["www-authenticate"] == "Bearer"


# --- sign-in ----------------------------------------------------------------------------


async def test_google_ios_sign_in(api: Api) -> None:
    body = {"provider": "google", "id_token": sign(google_ios_claims()), "nonce": NONCE}
    response = await api.call("POST", "/auth/sso", body=body)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["needs_onboarding"] is True
    del body["nonce"]
    response = await api.call("POST", "/auth/sso", body=body)
    assert problem(response) == (401, "invalid-id-token")


async def test_apple_sign_in_stores_the_refresh_token_encrypted(api: Api) -> None:
    body = {
        "provider": "apple",
        "id_token": sign(apple_claims(email="x@privaterelay.appleid.com")),
        "nonce": NONCE,
        "authorization_code": CODE,
    }
    assert (await api.call("POST", "/auth/sso", body=body)).status_code == 200
    identity = await api.session.scalar(select(Identity))
    assert identity is not None
    assert identity.email_at_provider == "x@privaterelay.appleid.com"
    assert identity.apple_refresh_token_enc
    assert "apple-refresh" not in identity.apple_refresh_token_enc

    for required in ("nonce", "authorization_code"):
        partial = {name: value for name, value in body.items() if name != required}
        response = await api.call("POST", "/auth/sso", body=partial)
        assert problem(response) == (422, "validation-error")


async def test_provider_outage(api: Api) -> None:
    api.providers.outage = unreachable
    body = {"provider": "google", "id_token": sign(google_claims())}
    response = await api.call("POST", "/auth/sso", body=body)
    assert problem(response) == (503, "provider-unavailable")


async def test_sign_in_allows_ten_requests_a_minute(api: Api) -> None:
    responses = [await api.call("POST", "/auth/sso", body={}) for _ in range(11)]
    assert [r.status_code for r in responses[:10]] == [422] * 10
    assert problem(responses[10]) == (429, "rate-limited")
    assert responses[10].headers["retry-after"] == "60"
    # The other routes do not share that counter.
    for path in ("/auth/refresh", "/auth/logout", "/auth/onboarding"):
        assert (await api.call("POST", path, body={})).status_code in (401, 422)


async def test_each_client_address_has_its_own_limit(api: Api) -> None:
    async def status(address: str) -> int:
        transport = httpx.ASGITransport(app=api.app, client=(address, 1234))
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return (await client.post("/api/v1/auth/sso", json={})).status_code

    assert [await status("203.0.113.1") for _ in range(11)] == [422] * 10 + [429]
    assert await status("203.0.113.2") == 422


async def test_a_hundred_devices_behind_one_address_renew_together(api: Api) -> None:
    tokens = [await api.device(number) for number in range(100)]
    responses = [await api.renew(token) for token in tokens]
    assert {response.status_code for response in responses} == {200}


async def test_one_device_in_a_loop_is_limited_and_keeps_its_session(api: Api) -> None:
    looping, other = await api.device(1), await api.device(2)
    for _ in range(DEVICE_RENEWAL_LIMIT):
        response = await api.renew(looping)  # A new token each time, the same device.
        assert response.status_code == 200
        looping = response.json()["refresh_token"]
    for _ in range(3):
        limited = await api.renew(looping)
        assert problem(limited) == (429, "rate-limited")
        assert limited.headers["retry-after"] == "60"
    assert (await api.renew(other)).status_code == 200

    # The refused token was neither used nor revoked.
    api.reset_limits()
    assert (await api.renew(looping)).status_code == 200


async def test_a_limited_device_does_not_hide_the_reuse_of_a_token(api: Api) -> None:
    """Else a thief could keep the device at its limit and never be noticed."""
    old = current = await api.device(1)
    for _ in range(DEVICE_RENEWAL_LIMIT):
        current = (await api.renew(current)).json()["refresh_token"]
    assert (await api.renew(current)).status_code == 429
    assert problem(await api.renew(old)) == (401, "invalid-refresh-token")
    assert await api.live_tokens() == 0
    assert problem(await api.renew(current)) == (401, "invalid-refresh-token")


async def test_made_up_tokens_hit_the_backstop_and_sign_in_still_works(api: Api) -> None:
    device = await api.device(1)
    codes = [(await api.renew(f"made-up-{n}")).status_code for n in range(CLIENT_SESSION_LIMIT)]
    assert set(codes) == {401}
    assert problem(await api.renew("made-up")) == (429, "rate-limited")
    assert problem(await api.renew(device)) == (429, "rate-limited")
    await api.sign_in()

    api.reset_limits()
    assert (await api.renew(device)).status_code == 200


# --- sessions ---------------------------------------------------------------------------


async def test_refresh_rotation_and_reuse(api: Api) -> None:
    first = await api.sign_in()
    second = await api.call("POST", "/auth/refresh", body={"refresh_token": first["refresh_token"]})
    assert second.status_code == 200
    assert second.headers["cache-control"] == "no-store"
    for token in (first["refresh_token"], second.json()["refresh_token"]):
        response = await api.call("POST", "/auth/refresh", body={"refresh_token": token})
        assert problem(response) == (401, "invalid-refresh-token")


async def test_refresh_token_is_stored_hashed(api: Api) -> None:
    session = await api.sign_in()
    stored = await api.session.scalar(text("SELECT row_to_json(t)::text FROM refresh_tokens t"))
    assert session["refresh_token"] not in str(stored)


async def test_logout(api: Api) -> None:
    session = await api.sign_in()
    response = await api.call("POST", "/auth/logout", session["access_token"])
    assert (response.status_code, response.content) == (NO_CONTENT, b"")
    body = {"refresh_token": session["refresh_token"]}
    assert (await api.call("POST", "/auth/refresh", body=body)).status_code == 401


# --- onboarding -------------------------------------------------------------------------


async def test_onboarding_completes_the_profile(api: Api) -> None:
    session = await api.onboarded()
    me = (await api.call("GET", "/me", session["access_token"])).json()
    assert me["name"] == "Maria Silva"
    assert (me["status"], me["needs_onboarding"]) == ("pending", False)
    assert me["suspension_reason"] is None
    consents = {consent["kind"]: consent for consent in me["consents"]}
    assert set(consents) == set(ConsentKind)
    for kind in REQUIRED_CONSENTS:
        assert (consents[kind]["active"], consents[kind]["version"]) == (True, "1")
        assert consents[kind]["accepted_at"]
    assert consents["analytics"] == {
        "kind": "analytics",
        "required": False,
        "current_version": "1",
        "active": False,
        "version": None,
        "accepted_at": None,
        "revoked_at": None,
    }
    again = await api.call("POST", "/auth/onboarding", session["access_token"], ONBOARDING)
    assert problem(again) == (409, "already-onboarded")


async def test_under_18_onboarding_is_refused_and_keeps_nothing(api: Api) -> None:
    session = await api.sign_in()
    today = date.today()  # noqa: DTZ011 -- 17 whatever the time zone (CS-004)
    birth_date = today.replace(year=today.year - 18, day=1) + timedelta(days=62)
    body = {**ONBOARDING, "birth_date": birth_date.isoformat()}
    response = await api.call("POST", "/auth/onboarding", session["access_token"], body)
    assert problem(response) == (422, "age-below-minimum")
    member = await api.member(session)
    await api.session.refresh(member)
    assert (member.name, member.phone, member.birth_date) == (None, None, None)
    assert await api.session.scalar(select(Consent)) is None


@pytest.mark.parametrize(
    ("field", "value", "code"),
    [
        ("phone", "11912345678", "validation-error"),
        ("phone", "+55119\uff112345678", "validation-error"),
        ("name", " ", "validation-error"),
        ("name", "Maria\x00Silva", "validation-error"),
        ("birth_date", "20/05/1990", "validation-error"),
        ("consents", [], "consents-missing"),
        ("consents", ONBOARDING["consents"][1:], "consents-missing"),
        ("consents", [{"kind": "terms", "version": "0"}], "consent-version-outdated"),
        ("consents", [{"kind": "marketing", "version": "1"}], "validation-error"),
    ],
)
async def test_invalid_onboarding(api: Api, field: str, value: object, code: str) -> None:
    session = await api.sign_in()
    body = {**ONBOARDING, field: value}
    response = await api.call("POST", "/auth/onboarding", session["access_token"], body)
    assert problem(response) == (422, code)
    assert (await api.call("GET", "/me", session["access_token"])).json()["needs_onboarding"]


# --- consents ---------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["terms", "privacy", "location"])
async def test_withdrawing_a_required_consent_closes_the_gate_until_granted(
    api: Api, kind: str
) -> None:
    token = (await api.approved())["access_token"]
    path = f"/me/consents/{kind}"
    assert (await api.call("DELETE", path, token)).status_code == NO_CONTENT
    assert await api.gate(token) == (403, "consent-required")
    me = (await api.call("GET", "/me", token)).json()
    assert (me["status"], me["suspension_reason"]) == ("approved", None)

    outdated = await api.call("PUT", path, token, {"version": "0"})
    assert problem(outdated) == (422, "consent-version-outdated")
    granted = await api.call("PUT", path, token, {"version": "1"})
    assert (granted.status_code, granted.json()["active"]) == (200, True)
    assert await api.gate(token) == (200, None)


async def test_withdrawing_church_membership_deactivates_the_account(api: Api) -> None:
    session = await api.approved()
    token = session["access_token"]
    path = "/me/consents/church_membership"
    await api.sign_in()  # A second device.
    assert (await api.call("DELETE", path, token)).status_code == NO_CONTENT
    assert await api.live_tokens() == 0
    assert await api.gate(token) == (403, "member-not-approved")
    body = {"refresh_token": session["refresh_token"]}
    assert (await api.call("POST", "/auth/refresh", body=body)).status_code == 401

    # They can still sign in, see why, and consent again. Only a coordinator reactivates.
    token = (await api.sign_in())["access_token"]
    me = (await api.call("GET", "/me", token)).json()
    assert (me["status"], me["suspension_reason"]) == ("suspended", "consent_withdrawn")
    assert (await api.call("PUT", path, token, {"version": "1"})).status_code == 200
    assert await api.gate(token) == (403, "member-not-approved")
    me = (await api.call("GET", "/me", token)).json()
    assert (me["status"], me["suspension_reason"]) == ("suspended", "consent_withdrawn")


async def test_analytics_is_optional(api: Api) -> None:
    token = (await api.approved())["access_token"]
    path = "/me/consents/analytics"
    assert (await api.call("PUT", path, token, {"version": "1"})).json()["active"] is True
    assert (await api.call("DELETE", path, token)).status_code == NO_CONTENT
    assert await api.gate(token) == (200, None)


@pytest.mark.parametrize("status", [s for s in MemberStatus if s is not MemberStatus.PURGED])
async def test_consents_work_in_any_status(api: Api, status: MemberStatus) -> None:
    session = await api.onboarded()
    member_id = str((await api.member(session)).id)
    reason = "'coordinator'" if status is MemberStatus.SUSPENDED else "NULL"
    await api.session.execute(
        text(f"UPDATE users SET status = '{status}', suspension_reason = {reason}")  # noqa: S608 -- enum values (CS-004)
    )
    await api.session.commit()
    token, path = session["access_token"], "/me/consents/analytics"
    if status is not MemberStatus.APPROVED:
        assert await api.gate(token) == (403, "member-not-approved")
    assert (await api.call("GET", "/me", token)).json()["id"] == member_id
    assert (await api.call("PUT", path, token, {"version": "1"})).status_code == 200
    assert (await api.call("DELETE", path, token)).status_code == NO_CONTENT


# --- personal data ----------------------------------------------------------------------


async def test_no_personal_data_in_logs_or_errors(
    api: Api, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    session = await api.approved(sub="subject-canary")
    token, refresh_token = session["access_token"], session["refresh_token"]
    apple = {
        "provider": "apple",
        "id_token": sign(apple_claims(sub="subject-canary")),
        "nonce": NONCE,
        "authorization_code": "code-canary",
    }
    api.providers.token_response = (400, {"error": "invalid_grant"})
    errors = [
        await api.call("POST", "/auth/sso", body=apple),
        await api.call("POST", "/auth/onboarding", token, ONBOARDING),
        await api.call("POST", "/auth/onboarding", token, {**ONBOARDING, "phone": "11912345678"}),
    ]
    api.reset_limits()
    for _ in range(2):  # The second one is the reuse.
        errors.append(
            await api.call("POST", "/auth/refresh", body={"refresh_token": refresh_token})
        )
    assert [e.status_code for e in errors] == [401, 409, 422, 200, 401]

    output = "\n".join(JsonFormatter().format(record) for record in caplog.records)
    output += "".join(error.text for error in errors if error.status_code >= 400)
    assert "refresh token family revoked" in output
    canaries = ("Maria", "912345678", "1990-05-20", "maria@example.com", "canary", NONCE)
    assert [c for c in (*canaries, token, refresh_token, apple["id_token"]) if c in output] == []
    assert json.dumps(ONBOARDING["name"]) not in output


# --- database guarantees ----------------------------------------------------------------


@pytest.mark.parametrize("table", ["users", "identities", "consents", "refresh_tokens"])
async def test_app_role_cannot_delete(db_session: AsyncSession, table: str) -> None:
    with pytest.raises(DBAPIError, match="permission denied"):
        await db_session.execute(text(f"DELETE FROM {table}"))  # noqa: S608 -- literals (CS-004)


async def test_is_test_can_be_the_target_of_a_composite_foreign_key(
    db_session: AsyncSession,
) -> None:
    definitions = await db_session.scalars(
        text(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint"
            " WHERE conrelid = 'users'::regclass AND contype = 'u'"
        )
    )
    assert "UNIQUE (id, is_test)" in definitions.all()


async def test_database_rejects_inconsistent_members(db_session: AsyncSession) -> None:
    for change in ("phone = NULL", "status = 'suspended'"):
        member = make_member(FakeClock().now())
        db_session.add(member)
        await db_session.flush()
        with pytest.raises(IntegrityError):
            async with db_session.begin_nested():
                await db_session.execute(text(f"UPDATE users SET {change}"))  # noqa: S608 -- literals (CS-004)
