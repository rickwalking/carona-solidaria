"""The API on a test's session, with fake providers and one member-only route."""

from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.identity import Provider, SsoCredentials
from app.modules.membership.models import REQUIRED_CONSENTS, Member, Role
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.service import MembershipService
from tests.helpers.clock import FakeClock
from tests.helpers.membership import make_member
from tests.helpers.providers import (
    CODE,
    NONCE,
    FakeProviders,
    apple_claims,
    google_claims,
    make_auth,
    sign,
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

    async def apple_sign_in(self) -> dict[str, Any]:
        body = {
            "provider": "apple",
            "id_token": sign(apple_claims()),
            "nonce": NONCE,
            "authorization_code": CODE,
        }
        response = await self.call("POST", "/auth/sso", body=body)
        assert response.status_code == 200, response.text
        session: dict[str, Any] = response.json()
        return session


def problem(response: httpx.Response) -> tuple[int, str]:
    assert response.headers["content-type"] == "application/problem+json"
    return response.status_code, response.json()["type"]
