"""A browser that uses the admin console, against the fake providers and with real commits."""

import itertools
import re
import secrets
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from app.admin.session import SESSION_COOKIE, csrf_token
from app.core.identity import Provider
from app.core.system.models import AuditEntry
from app.main import create_app
from app.modules.membership.models import (
    AdminSession,
    Identity,
    Member,
    MemberStatus,
    Role,
)
from app.modules.membership.service import hash_token
from tests.helpers.clock import FakeClock
from tests.helpers.database import Database
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.providers import (
    WEB,
    FakeProviders,
    apple_claims,
    google_claims,
    make_auth,
    make_auth_settings,
    sign,
)
from tests.helpers.server import Server, clean_database

ORIGIN = "https://admin.test"
SERVICES_ID = "org.church.carona.web"
FRESH = timedelta(minutes=1)
STALE = timedelta(minutes=6)


def admin_settings() -> dict[str, Any]:
    # Generated: nothing here may look like a credential in the repository.
    return {
        "admin_base_url": f"{ORIGIN}/admin",
        "google_web_client_secret": secrets.token_hex(16),
        "apple_services_id": SERVICES_ID,
    }


class Console:
    """Members, their console sessions, and requests as one of them."""

    def __init__(self, server: Server) -> None:
        self.server, self.client = server, server.client
        self.providers, self.clock = FakeProviders(), FakeClock()
        self._numbers = itertools.count(20_000_000)
        self.reset_limits()

    def reset_limits(self) -> None:
        self.server.app.state.auth = make_auth(self.providers, self.clock, **admin_settings())

    @property
    def app(self) -> FastAPI:
        return self.server.app

    # --- members ------------------------------------------------------------------------

    async def member(
        self,
        role: Role = Role.MEMBER,
        status: MemberStatus = MemberStatus.APPROVED,
        *,
        is_test: bool = False,
        **values: Any,
    ) -> Member:
        member = make_member(self.clock.now(), status, role)
        member.is_test, member.phone = is_test, f"+55119{next(self._numbers)}"
        for name, value in values.items():
            setattr(member, name, value)
        await self.server.add(member)
        return member

    async def reload(self, member: Member) -> Member:
        async with self.server.sessions() as session:
            return await session.get_one(Member, member.id)

    async def with_identity(
        self, member: Member, subject: str, provider: Provider = Provider.GOOGLE
    ) -> None:
        await self.server.add(Identity(provider=provider, subject=subject, user_id=member.id))

    # --- sessions -----------------------------------------------------------------------

    async def session(self, member: Member, signed_in_ago: timedelta | None = FRESH) -> str:
        """The cookie of a live session, without going through a provider."""
        token, now = secrets.token_urlsafe(16), self.clock.now()
        authenticated_at = None if signed_in_ago is None else now - signed_in_ago
        await self.server.add(
            AdminSession.open(member.id, hash_token(token), authenticated_at, now)
        )
        return token

    async def operator(
        self, role: Role = Role.COORDINATOR, *, is_test: bool = False
    ) -> tuple[Member, str]:
        member = await self.member(role, is_test=is_test)
        return member, await self.session(member)

    async def drive(self, event_id: uuid.UUID, driver: Member) -> None:
        """A ride offer, whatever the ride rules say."""
        await self.server.execute(
            "INSERT INTO ride_offers (id, event_id, driver_id, is_test, direction, seats_total,"
            " departure_at, vehicle_description, status, created_at) VALUES (uuidv7(), :event,"
            " :driver, false, 'to_event', 3, now(), 'Gol', 'open', now())",
            event=event_id,
            driver=driver.id,
        )

    # --- requests -----------------------------------------------------------------------

    async def get(self, path: str, token: str | None = None) -> httpx.Response:
        self.client.cookies.clear()
        cookies = {SESSION_COOKIE: token} if token else {}
        return await self.client.get(f"/admin{path}", headers=_cookie(cookies))

    async def post(
        self, path: str, token: str | None, data: dict[str, str] | None = None, **headers: str
    ) -> httpx.Response:
        """As the console's own forms do. `data` may replace the CSRF token."""
        self.client.cookies.clear()
        cookies = {SESSION_COOKIE: token} if token else {}
        form = {"csrf": csrf_token(token or "")} | (data or {})
        return await self.client.post(
            f"/admin{path}", data=form, headers=_cookie(cookies) | {"Origin": ORIGIN} | headers
        )

    async def act(self, target: Member, name: str, token: str, **data: str) -> httpx.Response:
        return await self.post(f"/members/{target.id}/{name}", token, data)

    # --- sign-in ------------------------------------------------------------------------

    async def start(self, provider: Provider = Provider.GOOGLE, query: str = "") -> dict[str, str]:
        """The parameters that the provider gets. The browser keeps its cookies."""
        response = await self.client.get(f"/admin/login/{provider}{query}")
        assert response.status_code == 303, response.text
        parameters = parse_qs(urlsplit(response.headers["location"]).query)
        return {name: values[0] for name, values in parameters.items()}

    def answer(
        self,
        asked: dict[str, str],
        subject: str,
        auth_time: datetime | None,
        /,
        provider: Provider = Provider.GOOGLE,
        **claims: Any,
    ) -> None:
        """What the provider will answer to the code exchange."""
        values: dict[str, Any] = {
            "sub": subject,
            "nonce": asked["nonce"],
            "auth_time": int(auth_time.timestamp()) if auth_time else None,
        } | claims
        self.providers.web_id_token = sign(
            google_claims(azp=WEB, **values)
            if provider is Provider.GOOGLE
            else apple_claims(**({"aud": SERVICES_ID} | values))
        )

    async def sign_in(
        self,
        subject: str,
        *,
        provider: Provider = Provider.GOOGLE,
        signed_in_ago: timedelta | None = FRESH,
        query: str = "",
    ) -> httpx.Response:
        asked = await self.start(provider, query)
        at = None if signed_in_ago is None else self.clock.now() - signed_in_ago
        self.answer(asked, subject, at, provider)
        return await self.client.get(
            f"/admin/login/{provider}/callback", params={"code": "c", "state": asked["state"]}
        )

    # --- results ------------------------------------------------------------------------

    async def audit(self) -> list[AuditEntry]:
        async with self.server.sessions() as session:
            rows = await session.scalars(select(AuditEntry).order_by(AuditEntry.id))
            return list(rows)

    async def audited(self) -> list[tuple[str, uuid.UUID | None, uuid.UUID | None, dict[str, Any]]]:
        return [(e.action, e.actor_id, e.target_id, e.payload) for e in await self.audit()]


def _cookie(cookies: dict[str, str]) -> dict[str, str]:
    return {"Cookie": "; ".join(f"{k}={v}" for k, v in cookies.items())} if cookies else {}


def text_of(response: httpx.Response) -> str:
    """The page without its markup."""
    return " ".join(re.sub(r"<[^>]+>", " ", response.text).split())


@asynccontextmanager
async def open_console(database: Database, engine: Any) -> AsyncIterator[Console]:
    settings = make_auth_settings(database_url=database.url("carona_app"), **admin_settings())
    app = create_app(settings)
    async with clean_database(database), client_for(app, ORIGIN) as client:
        yield Console(Server(app, client, engine))
