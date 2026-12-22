from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

import pytest
from pydantic import ValidationError

from app.core.errors import AppError
from app.modules.events.models import EventAlreadyStartedError, InvalidEventScheduleError
from app.modules.events.service import (
    EventCancelled,
    EventClosedError,
    EventNotFoundError,
    EventsService,
)
from app.modules.membership.models import NotACoordinatorError
from app.shared.ids import new_id
from tests.helpers.clock import FakeClock
from tests.helpers.events import FakeCoordinators, FakeEventsRepository, event_data, make_event

HOUR = timedelta(hours=1)
clock = FakeClock(datetime(2027, 3, 1, 12, tzinfo=UTC))
NOW = clock.now()
UPCOMING: dict[str, Any] = {}
ONGOING: dict[str, Any] = {"starts_in": -HOUR}
ENDED: dict[str, Any] = {"starts_in": -2 * HOUR}  # It ends exactly now.
CANCELLED = {"is_active": False}


def service(repository: FakeEventsRepository) -> EventsService:
    return EventsService(repository, FakeCoordinators(repository.calls), clock)


@pytest.mark.parametrize("state", [UPCOMING, ONGOING])
async def test_require_open_accepts(state: dict[str, Any]) -> None:
    event = make_event(NOW, **state)
    repository = FakeEventsRepository(event)
    guard = await service(repository).require_open(event.id, is_test=False)
    assert (guard.id, guard.starts_at, guard.ends_at) == (event.id, event.starts_at, event.ends_at)
    assert (guard.venue_point, guard.is_test) == (event.venue_point, False)
    # Locked, and left to the caller's transaction.
    assert repository.calls == ["share event"]


@pytest.mark.parametrize("state", [ENDED, CANCELLED])
async def test_closed_events_refuse_rides_edits_and_cancellation(state: dict[str, Any]) -> None:
    event = make_event(NOW, **state)
    repository = FakeEventsRepository(event)
    events = service(repository)
    with pytest.raises(EventClosedError) as refusal:
        await events.require_open(event.id, is_test=False)
    assert (refusal.value.status, refusal.value.code) == (409, "event-closed")
    with pytest.raises(EventClosedError):
        await events.update(event.id, event_data(NOW), by=new_id())
    with pytest.raises(EventClosedError):
        await events.cancel(event.id, by=new_id())
    assert repository.messages == []
    assert "commit" not in repository.calls


async def test_the_other_cohort_does_not_exist() -> None:
    event = make_event(NOW, is_test=True)
    events = service(FakeEventsRepository(event))
    with pytest.raises(EventNotFoundError):
        await events.get(event.id, is_test=False)
    with pytest.raises(EventNotFoundError):
        await events.require_open(event.id, is_test=False)


async def test_cancel_publishes_in_the_same_transaction() -> None:
    event = make_event(NOW)
    repository = FakeEventsRepository(event)
    await service(repository).cancel(event.id, by=new_id())
    assert event.is_active is False
    (message,) = repository.messages
    assert isinstance(message, EventCancelled)
    assert message.church_event_id == event.id
    # The fixed lock order (plan section 4), then the message, then the commit.
    assert repository.calls == ["lock event", "lock member", "publish", "commit"]


@pytest.mark.parametrize(
    "action",
    [
        lambda events, event_id: events.create(event_data(NOW), by=new_id()),
        lambda events, event_id: events.update(event_id, event_data(NOW), by=new_id()),
        lambda events, event_id: events.cancel(event_id, by=new_id()),
    ],
    ids=["create", "update", "cancel"],
)
async def test_only_coordinators_manage_events(
    action: Callable[[EventsService, object], Awaitable[object]],
) -> None:
    event = make_event(NOW)
    repository = FakeEventsRepository(event)
    coordinators = FakeCoordinators(repository.calls)
    coordinators.refuse = True
    with pytest.raises(NotACoordinatorError):
        await action(EventsService(repository, coordinators, clock), event.id)
    assert (event.is_active, len(repository.events)) == (True, 1)
    assert "commit" not in repository.calls


async def test_managing_an_unknown_event() -> None:
    events = service(FakeEventsRepository())
    with pytest.raises(EventNotFoundError):
        await events.cancel(new_id(), by=new_id())


async def test_create_stores_utc_and_the_creator() -> None:
    repository = FakeEventsRepository()
    creator, local = new_id(), timezone(-3 * HOUR)
    data = event_data(NOW.astimezone(local), is_test=True)
    created = await service(repository).create(data, by=creator)
    event = repository.events[created.id]
    assert (event.created_by, event.is_test, event.is_active) == (creator, True, True)
    assert (event.starts_at, event.starts_at.tzinfo) == (NOW + timedelta(days=1), UTC)
    assert repository.calls == ["lock member", "commit"]


@pytest.mark.parametrize(
    ("starts_in", "ends_in"),
    [(HOUR, HOUR), (2 * HOUR, HOUR), (timedelta(0), HOUR), (-HOUR, HOUR)],
    ids=["empty", "backwards", "starts-now", "already-started"],
)
async def test_invalid_schedules(starts_in: timedelta, ends_in: timedelta) -> None:
    data = event_data(NOW, starts_at=NOW + starts_in, ends_at=NOW + ends_in)
    event = make_event(NOW)
    events = service(FakeEventsRepository(event))
    with pytest.raises(InvalidEventScheduleError):
        await events.create(data, by=new_id())
    with pytest.raises(InvalidEventScheduleError):
        await events.update(event.id, data, by=new_id())


async def test_update_replaces_details_and_schedule() -> None:
    event = make_event(NOW)
    data = event_data(NOW, title="Vigília", description=None, starts_at=NOW + HOUR)
    edited = await service(FakeEventsRepository(event)).update(event.id, data, by=new_id())
    assert (edited.event.title, edited.event.description) == ("Vigília", None)
    # For the audit log: names only, and only of what changed.
    assert edited.change.fields == {"title", "starts_at"}
    assert event.starts_at == NOW + HOUR


async def test_a_started_event_keeps_its_times() -> None:
    event = make_event(NOW, **ONGOING)
    events = service(FakeEventsRepository(event))
    same_times = {"starts_at": event.starts_at, "ends_at": event.ends_at}
    updated = await events.update(
        event.id, event_data(NOW, title="Novo título", **same_times), by=new_id()
    )
    assert updated.event.title == "Novo título"
    later = same_times | {"ends_at": event.ends_at + HOUR}
    with pytest.raises(EventAlreadyStartedError) as refusal:
        await events.update(event.id, event_data(NOW, **later), by=new_id())
    assert isinstance(refusal.value, AppError)
    assert refusal.value.code == "event-already-started"


@pytest.mark.parametrize(
    "invalid",
    [
        {"title": "  "},
        {"title": "two\nlines"},
        {"title": "x" * 121},
        {"description": "bell\x07"},
        {"venue_point": {"lat": 91, "lng": 0}},
        {"starts_at": datetime(2027, 3, 2)},  # noqa: DTZ001 -- a naive time is the case (CS-007)
    ],
)
def test_invalid_input(invalid: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        event_data(NOW, **invalid)
