"""Church events for tests, and an in-memory repository."""

import uuid
from collections.abc import Collection, Iterable, Sequence
from datetime import datetime, timedelta
from typing import Any

from app.core.pagination import Cursor
from app.modules.events.models import ChurchEvent
from app.modules.events.schemas import EventCreate, VenuePoint
from app.modules.membership.models import NotACoordinatorError
from app.shared.events import Message
from app.shared.geo import GeoPoint
from app.shared.ids import new_id


def event_data(now: datetime, **overrides: Any) -> EventCreate:
    """A two-hour event that starts in a day."""
    values: dict[str, Any] = {
        "title": "Culto de Domingo",
        "description": "Primeira linha\nSegunda linha",
        "starts_at": now + timedelta(days=1),
        "ends_at": now + timedelta(days=1, hours=2),
        "venue_name": "Templo de Teste",
        "venue_point": VenuePoint(lat=-10.5, lng=-50.25),
    }
    return EventCreate(**(values | overrides))


def make_event(
    now: datetime,
    created_by: uuid.UUID | None = None,
    *,
    starts_in: timedelta = timedelta(days=1),
    lasts: timedelta = timedelta(hours=2),
    is_test: bool = False,
    is_active: bool = True,
) -> ChurchEvent:
    return ChurchEvent(
        id=new_id(),
        title="Culto de Domingo",
        description=None,
        starts_at=now + starts_in,
        ends_at=now + starts_in + lasts,
        venue_name="Templo de Teste",
        venue_point=GeoPoint(lat=-10.5, lng=-50.25),
        is_active=is_active,
        is_test=is_test,
        created_by=created_by or new_id(),
    )


class FakeEventsRepository:
    """`calls` records what must happen in order: locks, messages and commits."""

    def __init__(self, *events: ChurchEvent) -> None:
        self.events = {event.id: event for event in events}
        self.calls: list[str] = []
        self.messages: list[Message] = []

    async def commit(self) -> None:
        self.calls.append("commit")

    async def publish(self, messages: Iterable[Message]) -> None:
        self.calls.append("publish")
        self.messages += messages

    def add(self, event: ChurchEvent) -> None:
        self.events[event.id] = event

    async def find(self, event_id: uuid.UUID, *, is_test: bool) -> ChurchEvent | None:
        event = self.events.get(event_id)
        return event if event and event.is_test == is_test else None

    async def list_upcoming(
        self, *, is_test: bool, now: datetime, after: Cursor | None, limit: int
    ) -> Sequence[ChurchEvent]:
        raise NotImplementedError("covered on the real database")

    async def share(self, event_id: uuid.UUID, *, is_test: bool) -> ChurchEvent | None:
        self.calls.append("share event")
        return await self.find(event_id, is_test=is_test)

    async def lock(self, event_id: uuid.UUID) -> ChurchEvent | None:
        self.calls.append("lock event")
        return self.events.get(event_id)

    async def list_managed(
        self, cohorts: Collection[bool], after: Cursor | None, limit: int
    ) -> Sequence[ChurchEvent]:
        raise NotImplementedError("covered on the real database")

    async def change_cohort(self, event: ChurchEvent, *, is_test: bool) -> bool:
        raise NotImplementedError("covered on the real database")


class FakeCoordinators:
    """Everybody is a coordinator, unless `refuse` is set."""

    def __init__(self, calls: list[str]) -> None:
        self.calls, self.refuse = calls, False

    async def require_coordinator(self, member_id: uuid.UUID, *, is_test: bool) -> None:
        self.calls.append("lock member")
        if self.refuse:
            raise NotACoordinatorError

    async def require_admin(self, member_id: uuid.UUID) -> None:
        raise NotImplementedError("covered on the real database")
