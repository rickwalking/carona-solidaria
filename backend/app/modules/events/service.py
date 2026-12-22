"""Church event use cases: catalog, guard for rides, and coordinator actions."""

import uuid
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from http import HTTPStatus
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.pagination import Cursor
from app.core.system.audit import AuditAction, AuditTarget, Change
from app.modules.events.events import EventCancelled, EventPublished, EventRescheduled
from app.modules.events.models import ChurchEvent, EventClosedError, EventCohortLockedError
from app.modules.events.repository import EventsRepository
from app.modules.events.schemas import EventCreate, EventPage, EventRead, EventUpdate, ManagedEvent
from app.modules.membership.service import PersonalData
from app.shared.clock import Clock
from app.shared.events import Message
from app.shared.geo import GeoPoint
from app.shared.ids import new_id

__all__ = [
    "PERSONAL_DATA",
    "EventCancelled",
    "EventCatalog",
    "EventClosedError",
    "EventNotFoundError",
    "EventPublished",
    "EventRescheduled",
    "EventsService",
    "OpenEvent",
]


# How far back members see their rides.
HISTORY = timedelta(days=90)


class EventNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "event-not-found"


def _to_page(events: Sequence[ChurchEvent], limit: int) -> EventPage:
    """`events` holds one more than `limit` when there is a next page."""
    page = events[:limit]
    more = len(events) > limit
    return EventPage(
        items=[EventRead.model_validate(event) for event in page],
        next_cursor=Cursor(page[-1].starts_at, page[-1].id).encode() if more else None,
    )


@dataclass(frozen=True, slots=True)
class OpenEvent:
    """What a ride needs to know about its event."""

    id: uuid.UUID
    starts_at: datetime
    ends_at: datetime
    venue_point: GeoPoint
    is_test: bool


def _to_open(event: ChurchEvent) -> OpenEvent:
    return OpenEvent(event.id, event.starts_at, event.ends_at, event.venue_point, event.is_test)


class CatalogRepository(Protocol):
    async def list_among(
        self,
        event_ids: Collection[uuid.UUID],
        *,
        upcoming: bool,
        now: datetime,
        since: datetime,
        after: Cursor | None,
        limit: int,
    ) -> Sequence[ChurchEvent]: ...
    async def list_unfinished(
        self, event_ids: Collection[uuid.UUID], now: datetime
    ) -> Sequence[uuid.UUID]: ...


class EventCatalog:
    """Events that another context already refers to. The worker can use it too."""

    def __init__(self, repository: CatalogRepository, clock: Clock) -> None:
        self._repository, self._clock = repository, clock

    @classmethod
    def on(cls, session: AsyncSession, clock: Clock) -> EventCatalog:
        return cls(EventsRepository(session), clock)

    async def page(
        self, event_ids: Collection[uuid.UUID], *, upcoming: bool, cursor: str | None, limit: int
    ) -> EventPage:
        """Upcoming events, the soonest first; or cancelled and past ones, the latest first,
        for `HISTORY`."""
        now = self._clock.now()
        events = await self._repository.list_among(
            event_ids,
            upcoming=upcoming,
            now=now,
            since=now - HISTORY,
            after=None if cursor is None else Cursor.decode(cursor),
            limit=limit + 1,  # One more, to know whether there is a next page.
        )
        return _to_page(events, limit)

    async def unfinished(
        self, event_ids: Collection[uuid.UUID], *, grace: timedelta = timedelta(0)
    ) -> frozenset[uuid.UUID]:
        """Those that have not ended yet, or not longer than `grace` ago, cancelled or not."""
        since = self._clock.now() - grace
        return frozenset(await self._repository.list_unfinished(event_ids, since))

    async def open_among(self, event_ids: Collection[uuid.UUID]) -> dict[uuid.UUID, bool]:
        """Those that are neither cancelled nor over, each with its `is_test`."""
        return {event.id: event.is_test for event in await self.open_events(event_ids)}

    async def open_events(self, event_ids: Collection[uuid.UUID]) -> list[OpenEvent]:
        """Those that are neither cancelled nor over."""
        now = self._clock.now()
        events = await self._repository.list_among(
            event_ids, upcoming=True, now=now, since=now, after=None, limit=len(event_ids)
        )
        return [_to_open(event) for event in events]


class Repository(Protocol):
    async def commit(self) -> None: ...
    async def publish(self, messages: Iterable[Message]) -> None: ...
    def add(self, event: ChurchEvent) -> None: ...
    async def find(self, event_id: uuid.UUID, *, is_test: bool) -> ChurchEvent | None: ...
    async def list_upcoming(
        self, *, is_test: bool, now: datetime, after: Cursor | None, limit: int
    ) -> Sequence[ChurchEvent]: ...
    async def share(self, event_id: uuid.UUID, *, is_test: bool) -> ChurchEvent | None: ...
    async def lock(self, event_id: uuid.UUID) -> ChurchEvent | None: ...
    async def list_managed(
        self, cohorts: Collection[bool], after: Cursor | None, limit: int
    ) -> Sequence[ChurchEvent]: ...
    async def change_cohort(self, event: ChurchEvent, *, is_test: bool) -> bool: ...


class Coordinators(Protocol):
    """The part of `MembershipService` that this context needs, on the same session."""

    async def require_coordinator(self, member_id: uuid.UUID, *, is_test: bool) -> None: ...
    async def require_admin(self, member_id: uuid.UUID) -> None: ...


class EventsService:
    def __init__(self, repository: Repository, coordinators: Coordinators, clock: Clock) -> None:
        self._repository, self._coordinators, self._clock = repository, coordinators, clock

    # --- members ------------------------------------------------------------------------
    # `is_test` is the caller's cohort. An event of the other one does not exist for them.

    async def list_upcoming(self, *, is_test: bool, cursor: str | None, limit: int) -> EventPage:
        events = await self._repository.list_upcoming(
            is_test=is_test,
            now=self._clock.now(),
            after=None if cursor is None else Cursor.decode(cursor),
            limit=limit + 1,  # One more, to know whether there is a next page.
        )
        return _to_page(events, limit)

    async def get(self, event_id: uuid.UUID, *, is_test: bool) -> EventRead:
        """Any event of the cohort: a cancelled or past one can still be opened."""
        event = await self._repository.find(event_id, is_test=is_test)
        if event is None:
            raise EventNotFoundError
        return EventRead.model_validate(event)

    async def require_open(
        self, event_id: uuid.UUID, *, is_test: bool, grace: timedelta = timedelta(0)
    ) -> OpenEvent:
        """The guard of every ride mutation: call it first, in the mutation's transaction.

        The event cannot be cancelled or moved until that transaction ends. Lock order: the
        event, members by id, ride requests by id, offers by id (plan section 4). With a
        `grace`, an event that ended not longer ago passes too, but never a cancelled one.
        """
        event = await self._repository.share(event_id, is_test=is_test)
        if event is None:
            raise EventNotFoundError
        event.check_open(self._clock.now(), grace)  # After the lock: waiting for it takes time.
        return _to_open(event)

    # --- coordinator actions (the admin console calls them) -----------------------------

    async def list_managed(
        self, cohorts: Collection[bool], cursor: str | None, limit: int
    ) -> tuple[list[ManagedEvent], str | None]:
        events = await self._repository.list_managed(
            cohorts, None if cursor is None else Cursor.decode(cursor), limit + 1
        )
        page = events[:limit]
        more = len(events) > limit
        return (
            [ManagedEvent.model_validate(event) for event in page],
            Cursor(page[-1].starts_at, page[-1].id).encode() if more else None,
        )

    async def get_managed(self, event_id: uuid.UUID, cohorts: Collection[bool]) -> ManagedEvent:
        for is_test in cohorts:
            if event := await self._repository.find(event_id, is_test=is_test):
                return ManagedEvent.model_validate(event)
        raise EventNotFoundError

    async def change_cohort(self, event_id: uuid.UUID, is_test: bool, by: uuid.UUID) -> Change:
        """Admins only, and only for an event without rides, whatever their state: the database
        keeps rides and events in one cohort, so it refuses the rest (plan section 10). The
        cohort that sees the event from now on is told about it."""
        event = await self._repository.lock(event_id)
        if event is None:
            raise EventNotFoundError
        await self._coordinators.require_admin(by)
        before = event.is_test
        if not await self._repository.change_cohort(event, is_test=is_test):
            raise EventCohortLockedError
        if before is not is_test:
            event.announce(self._clock.now())
            await self._repository.publish(event.pull_events())
        await self._repository.commit()
        return Change(
            AuditAction.EVENT_COHORT_CHANGED,
            AuditTarget.EVENT,
            event_id,
            before={"is_test": before},
            after={"is_test": is_test},
        )

    async def create(self, data: EventCreate, by: uuid.UUID) -> EventRead:
        await self._coordinators.require_coordinator(by, is_test=data.is_test)
        event = ChurchEvent(id=new_id(), is_active=True, is_test=data.is_test, created_by=by)
        event.schedule(data.starts_at, data.ends_at, self._clock.now())
        self._describe(event, data)
        self._repository.add(event)
        await self._repository.publish(event.pull_events())
        await self._repository.commit()
        return EventRead.model_validate(event)

    async def update(self, event_id: uuid.UUID, data: EventUpdate, by: uuid.UUID) -> Change:
        """Edit an open event. Its times can only change before it starts. The result names the
        fields that changed, never their values."""
        event = await self._lock(event_id, by)
        now = self._clock.now()
        event.check_open(now)
        before = EventUpdate.model_validate(event, from_attributes=True)
        if (data.starts_at, data.ends_at) != (event.starts_at, event.ends_at):
            event.schedule(data.starts_at, data.ends_at, now)
        self._describe(event, data)
        after = EventUpdate.model_validate(event, from_attributes=True)
        await self._repository.publish(event.pull_events())
        await self._repository.commit()
        changed = {n for n in EventUpdate.model_fields if getattr(before, n) != getattr(after, n)}
        return Change(AuditAction.EVENT_EDITED, AuditTarget.EVENT, event_id, fields=changed)

    async def cancel(self, event_id: uuid.UUID, by: uuid.UUID) -> Change:
        """For good. The rides end with it: Caronas handles `EventCancelled`."""
        event = await self._lock(event_id, by)
        event.cancel(self._clock.now())
        await self._repository.publish(event.pull_events())
        await self._repository.commit()
        return Change(AuditAction.EVENT_CANCELLED, AuditTarget.EVENT, event_id)

    # --- helpers ------------------------------------------------------------------------

    async def _lock(self, event_id: uuid.UUID, by: uuid.UUID) -> ChurchEvent:
        event = await self._repository.lock(event_id)
        if event is None:
            raise EventNotFoundError
        # Locks the member, so it comes after the event.
        await self._coordinators.require_coordinator(by, is_test=event.is_test)
        return event

    @staticmethod
    def _describe(event: ChurchEvent, data: EventUpdate) -> None:
        point = GeoPoint(lat=data.venue_point.lat, lng=data.venue_point.lng)
        event.describe(data.title, data.description, data.venue_name, point)


async def _export_events(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    """The events that a coordinator created."""
    return {
        "created": [
            ManagedEvent.model_validate(event).model_dump(mode="json")
            for event in await EventsRepository(session).created_by(member_id)
        ]
    }


async def _keep_events(session: AsyncSession, member_id: uuid.UUID) -> None:
    """The events belong to the church. `created_by` points at the tombstone, which has no
    personal data."""


PERSONAL_DATA = PersonalData(name="events", export=_export_events, purge=_keep_events)
