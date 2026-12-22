"""`require_open` against a concurrent cancellation, on separate connections (plan section 4)."""

import asyncio
from collections.abc import AsyncIterator

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.settings import ConsentVersions
from app.main import create_app
from app.modules.events.models import ChurchEvent
from app.modules.events.repository import EventsRepository
from app.modules.events.service import EventClosedError, EventsService
from app.modules.membership.models import Member, Role
from app.modules.membership.repository import MembershipRepository
from app.modules.membership.service import MembershipService
from app.shared.clock import SystemClock
from tests.helpers.database import Database
from tests.helpers.events import make_event
from tests.helpers.http import client_for
from tests.helpers.membership import make_member
from tests.helpers.providers import FakeProviders, make_auth
from tests.helpers.server import Server, clean_database
from tests.helpers.settings import make_settings


class Scene:
    def __init__(self, server: Server) -> None:
        now = SystemClock().now()
        self.server = server
        self.coordinator: Member = make_member(now, role=Role.COORDINATOR)
        self.event: ChurchEvent = make_event(now, self.coordinator.id)

    def events(self, session: AsyncSession) -> EventsService:
        membership = MembershipService(
            MembershipRepository(session), make_auth(FakeProviders()), ConsentVersions()
        )
        return EventsService(EventsRepository(session), membership, SystemClock())

    async def cancel(self) -> None:
        async with self.server.sessions() as session:
            await self.events(session).cancel(self.event.id, by=self.coordinator.id)

    async def guard(self) -> None:
        async with self.server.sessions() as session:
            await self.events(session).require_open(self.event.id, is_test=False)

    async def is_active(self) -> bool:
        return bool(await self.server.scalar("SELECT is_active FROM church_events"))


@pytest.fixture
async def scene(database: Database, app_engine: AsyncEngine) -> AsyncIterator[Scene]:
    app = create_app(make_settings(database_url=database.url("carona_app")))
    async with clean_database(database), client_for(app) as client:
        scene = Scene(Server(app, client, app_engine))
        await scene.server.add(scene.coordinator, scene.event)
        yield scene


async def test_cancellation_waits_for_the_ride_in_progress(scene: Scene) -> None:
    async with scene.server.sessions() as ride:
        await scene.events(ride).require_open(scene.event.id, is_test=False)
        await scene.guard()  # Guards do not block each other.
        cancelling = asyncio.create_task(scene.cancel())
        await scene.server.until_blocked()
        assert await scene.is_active()
        await ride.commit()
    await cancelling
    assert not await scene.is_active()
    with pytest.raises(EventClosedError):
        await scene.guard()


async def test_ride_that_waited_for_the_cancellation_is_refused(scene: Scene) -> None:
    """It reads the event as of the lock, not as of when it started to wait."""
    async with scene.server.sessions() as session:
        event = await EventsRepository(session).lock(scene.event.id)
        assert event is not None
        riding = asyncio.create_task(scene.guard())
        await scene.server.until_blocked()
        event.cancel(SystemClock().now())
        await session.commit()
    with pytest.raises(EventClosedError):
        await riding
