"""Ride reminders (CS-012): who gets one, when, and never twice."""

import asyncio
import uuid
from datetime import datetime, timedelta

import pytest

from app.modules.caronas import service as caronas
from app.modules.events.models import ChurchEvent
from app.modules.membership.models import Member
from app.modules.membership.service import MemberBlockedMember
from app.shared.clock import LOCAL_TIME
from tests.helpers.notices import MINUTE, Notices
from tests.helpers.push import FakePush, ProcessDiedError, no_answer, out_of_reach
from tests.helpers.rides import HOUR, Rides

SECOND = timedelta(seconds=1)
RIDE, DRIVE = "Lembrete de carona", "Lembrete da sua oferta"


@pytest.fixture
async def notices(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> Notices:
    """At noon, with an event at 18:00 in two days."""
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    notices = await Notices.at_noon(rides)
    rides.event = await event_at(notices, 18)
    return notices


async def event_at(notices: Notices, hour: int, *, days: int = 2, hours: int = 2) -> ChurchEvent:
    starts_in = notices.local(hour, days=days) - notices.clock.now()
    return await notices.rides.new_event(starts_in=starts_in, lasts=hours * HOUR)


async def remind(notices: Notices, at: datetime | None = None) -> list[tuple[str, str]]:
    """Run the task, and return the reminders that left since the last call."""
    if at is not None:
        notices.clock.current = at
    before = len(notices.push.messages)
    await notices.run(notices.tasks.remind)
    return sorted((m.token[18:-1], m.title) for m in notices.push.messages[before:])


def to(*reminders: tuple[Member, str]) -> list[tuple[str, str]]:
    return sorted((str(member.id), title) for member, title in reminders)


async def move(rides: Rides, driver: Member, offer: str, departure: datetime) -> None:
    body = {"departure_at": departure.isoformat()}
    answer = await rides.send("PATCH", f"/offers/{offer}", driver, body)
    assert answer.status_code == 200, answer.text


async def test_everybody_of_a_ride_is_reminded_once(rides: Rides, notices: Notices) -> None:
    driver, one, other, waiting = [await notices.member() for _ in range(4)]
    offer = await rides.offer(driver, seats_total=4)
    bookings = [await rides.accepted(driver, member, offer) for member in (one, other)]
    await rides.book(waiting, offer)
    due = rides.event.starts_at - HOUR - 2 * HOUR
    assert await remind(notices, due - SECOND) == []
    assert await remind(notices, due) == to((driver, DRIVE), (one, RIDE), (other, RIDE))
    assert await notices.inbox() == {
        (driver.id, "drive_reminder", uuid.UUID(offer)),
        (one.id, "ride_reminder", uuid.UUID(bookings[0])),
        (other.id, "ride_reminder", uuid.UUID(bookings[1])),
    }
    refs = {(m.data["ref_type"], m.data["ref_id"]) for m in notices.push.messages}
    assert refs == {("offer", offer), *(("booking", booking) for booking in bookings)}
    # Not again: at the next run, after a restart, or on a phone that is new since.
    await notices.phone(one, "new-phone")
    assert await remind(notices, due + MINUTE) == []
    notices.use(FakePush())
    assert await remind(notices, due + 40 * MINUTE) == []
    assert len(await notices.inbox()) == 3


async def test_three_reminders_and_one_row_in_the_inbox(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    departure = rides.event.starts_at - HOUR
    both = to((driver, DRIVE), (passenger, RIDE))
    rows = set()
    for left, said in ((120, "2 horas"), (60, "1 hora"), (30, "30 minutos")):
        at = departure - left * MINUTE
        assert await remind(notices, at - MINUTE) == []
        assert await remind(notices, at) == both
        assert await remind(notices, at) == []
        assert all(f"em cerca de {said}" in m.body for m in notices.push.messages[-2:])
        items = await notices.inbox_items()
        assert [(item.created_at, item.read_at) for item in items] == [(at, None)] * 2
        rows |= {item.id for item in items}
        # Read, but the next one is news again.
        await rides.execute("UPDATE notifications_inbox SET read_at = now()")
    assert len(rows) == 2
    assert {m.data["inbox_id"] for m in notices.push.messages} == {str(row) for row in rows}


async def test_two_runs_at_once(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    for left in (120, 60):
        notices.clock.current = rides.event.starts_at - HOUR - left * MINUTE
        before = len(notices.push.messages)
        await asyncio.gather(*(notices.run(notices.tasks.remind) for _ in range(4)))
        assert len(notices.push.messages) - before == 2
        assert len(await notices.inbox_items()) == 2


async def test_a_worker_that_was_down_sends_only_the_latest(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    departure = rides.event.starts_at - HOUR
    # 45 minutes before: the one of an hour, in words that are true.
    assert len(await remind(notices, departure - 45 * MINUTE)) == 2
    assert not any("cerca de" in m.body for m in notices.push.messages)
    assert await remind(notices, departure - 44 * MINUTE) == []
    assert len(await remind(notices, departure - 20 * MINUTE)) == 2
    assert await remind(notices, departure - 19 * MINUTE) == []


async def test_a_driver_without_passengers(rides: Rides, notices: Notices) -> None:
    driver, waiting = await notices.member(), await notices.member()
    await rides.book(waiting, await rides.offer(driver))
    assert await remind(notices, rides.event.starts_at - 2 * HOUR) == []
    assert await notices.inbox() == set()


# --- the night ---------------------------------------------------------------------------


async def test_an_early_ride_is_told_the_evening_before(rides: Rides, notices: Notices) -> None:
    rides.event = await event_at(notices, 8)
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))  # Leaves at 7:00.
    evening = notices.local(21, days=1)
    assert await remind(notices, evening - MINUTE) == []
    assert await remind(notices, evening) == to((driver, DRIVE), (passenger, RIDE))
    assert not any("cerca de" in m.body for m in notices.push.messages)


async def test_a_reminder_time_at_night_is_left_out(rides: Rides, notices: Notices) -> None:
    rides.event = await event_at(notices, 9)
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))  # Leaves at 8:00.
    seven = rides.event.starts_at - 2 * HOUR
    for at in (seven - 10 * HOUR, seven - HOUR, seven - MINUTE):
        assert await remind(notices, at) == []
    assert len(await remind(notices, seven)) == 2
    assert all("1 hora" in m.body for m in notices.push.messages)


async def test_a_worker_that_slept_through_the_evening(rides: Rides, notices: Notices) -> None:
    rides.event = await event_at(notices, 8)
    driver, passenger = await notices.member(), await notices.member()
    departure = rides.event.starts_at - 45 * MINUTE  # At 7:15.
    offer = await rides.offer(driver, departure_at=departure.isoformat())
    await rides.accepted(driver, passenger, offer)
    for at in (notices.local(22, days=1), notices.local(6, days=2) + 59 * MINUTE):
        assert await remind(notices, at) == []
    assert await remind(notices, notices.local(7, days=0)) == to((driver, DRIVE), (passenger, RIDE))


async def test_a_ride_that_has_left_is_dropped(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    assert await remind(notices, rides.event.starts_at - HOUR) == []
    assert await notices.inbox() == set()


# --- who has none ------------------------------------------------------------------------


async def test_a_late_ride_has_only_the_reminders_ahead(rides: Rides, notices: Notices) -> None:
    driver, late = await notices.member(), await notices.member()
    offer = await rides.offer(driver)
    due = rides.event.starts_at - 3 * HOUR
    notices.clock.current = due + SECOND
    await rides.accepted(driver, late, offer)
    assert await remind(notices, due + MINUTE) == []
    assert await remind(notices, due + HOUR) == to((driver, DRIVE), (late, RIDE))


async def test_a_late_passenger_does_not_change_the_others(rides: Rides, notices: Notices) -> None:
    driver, early, late = [await notices.member() for _ in range(3)]
    offer = await rides.offer(driver)
    await rides.accepted(driver, early, offer)
    due = rides.event.starts_at - 3 * HOUR
    notices.clock.current = due + SECOND
    await rides.accepted(driver, late, offer)
    assert await remind(notices) == to((driver, DRIVE), (early, RIDE))


@pytest.mark.parametrize("how", ["booking", "offer", "event", "block", "suspension"])
@pytest.mark.parametrize("cleaned_up", [True, False])
async def test_a_ride_that_has_ended(
    rides: Rides, notices: Notices, how: str, cleaned_up: bool
) -> None:
    """Also while the worker has not yet cleaned up after a block, a suspension or a cancelled
    event."""
    driver, passenger = await notices.member(), await notices.member()
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer)
    await notices.forget_queue()
    match how:
        case "booking":
            await rides.answer(passenger, booking, "cancel")
        case "offer":
            await rides.send("DELETE", f"/offers/{offer}", driver)
        case "event":
            await rides.cancel_event()
        case "block":
            await notices.block(passenger, driver)
            event = MemberBlockedMember(blocker_id=passenger.id, blocked_id=driver.id)
            if cleaned_up:
                await rides.work(caronas.on_member_blocked, event)
        case "suspension":
            await rides.suspend(driver)
    if cleaned_up and how == "event":
        await notices.deliver()
    assert await remind(notices, rides.event.starts_at - 3 * HOUR) == []
    kinds = {kind for _, kind, _ in await notices.inbox()}
    assert not kinds & {"ride_reminder", "drive_reminder"}


async def test_a_blocked_passenger_leaves_the_others(rides: Rides, notices: Notices) -> None:
    driver, blocked, other = [await notices.member() for _ in range(3)]
    offer = await rides.offer(driver)
    for passenger in (blocked, other):
        await rides.accepted(driver, passenger, offer)
    await notices.block(driver, blocked)
    assert await remind(notices, rides.event.starts_at - 3 * HOUR) == to(
        (driver, DRIVE), (other, RIDE)
    )


async def test_an_event_that_has_ended(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    departure = rides.event.ends_at + 14 * HOUR
    offer = await rides.offer(driver, direction="from_event", departure_at=departure.isoformat())
    await rides.accepted(driver, passenger, offer, direction="from_event")
    assert await remind(notices, departure - 2 * HOUR) == []


async def test_an_offer_left_behind_by_its_event(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    due = rides.event.starts_at - 3 * HOUR
    await rides.execute(
        "UPDATE church_events SET starts_at = starts_at + interval '7 days',"
        " ends_at = ends_at + interval '7 days' WHERE id = :id",
        id=rides.event.id,
    )
    assert await remind(notices, due) == []


# --- the way back ------------------------------------------------------------------------


async def test_who_only_comes_back_leaves_when_the_event_ends(
    rides: Rides, notices: Notices
) -> None:
    """The departure of a round trip is the way there, which is not theirs."""
    rides.event = await event_at(notices, 14, hours=5)
    driver, both, back = [await notices.member() for _ in range(3)]
    offer = await rides.offer(driver)
    await rides.accepted(driver, both, offer, direction="round_trip")
    await rides.accepted(driver, back, offer, direction="from_event")
    assert await remind(notices, rides.event.starts_at - 3 * HOUR) == to(
        (driver, DRIVE), (both, RIDE)
    )
    assert await remind(notices, rides.event.ends_at - 2 * HOUR - SECOND) == []
    assert await remind(notices, rides.event.ends_at - 2 * HOUR) == to((back, RIDE))


async def test_a_way_back_follows_the_end_of_its_event(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    offer = await rides.offer(
        driver, direction="from_event", departure_at=rides.event.ends_at.isoformat()
    )
    await rides.accepted(driver, passenger, offer, direction="from_event")
    # An hour earlier: the time that the offer was made with is after everybody has left.
    await rides.execute(
        "UPDATE church_events SET ends_at = ends_at - interval '1 hour' WHERE id = :id",
        id=rides.event.id,
    )
    end = rides.event.ends_at - HOUR
    assert await remind(notices, end - 2 * HOUR) == to((driver, DRIVE), (passenger, RIDE))
    assert await remind(notices, end) == []


async def test_an_event_that_ends_earlier_repeats_nothing(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    end = rides.event.ends_at
    offer = await rides.offer(driver, direction="from_event", departure_at=end.isoformat())
    await rides.accepted(driver, passenger, offer, direction="from_event")
    assert len(await remind(notices, end - 2 * HOUR)) == 2
    await rides.execute(
        "UPDATE church_events SET ends_at = ends_at - interval '10 minutes' WHERE id = :id",
        id=rides.event.id,
    )
    end -= 10 * MINUTE
    assert await remind(notices, end - 105 * MINUTE) == []
    assert len(await remind(notices, end - HOUR)) == 2


# --- a departure that changes ------------------------------------------------------------


async def test_a_new_departure_before_the_reminder(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    offer = await rides.offer(driver)
    await rides.accepted(driver, passenger, offer)
    later = rides.event.starts_at - 15 * MINUTE
    await move(rides, driver, offer, later)
    assert await remind(notices, rides.event.starts_at - 3 * HOUR) == []
    assert len(await remind(notices, later - 2 * HOUR)) == 2


async def test_a_new_departure_has_its_own_reminders(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    offer = await rides.offer(driver)
    await rides.accepted(driver, passenger, offer)
    assert len(await remind(notices, rides.event.starts_at - 3 * HOUR)) == 2
    later = rides.event.starts_at + 30 * MINUTE
    await move(rides, driver, offer, later)
    assert await remind(notices, later - 2 * HOUR - MINUTE) == []
    assert len(await remind(notices, later - 2 * HOUR)) == 2
    assert await remind(notices, later - 2 * HOUR + MINUTE) == []


async def test_only_what_is_ahead_of_an_earlier_departure(rides: Rides, notices: Notices) -> None:
    """The change itself was told, so the reminder that it skipped is not sent after it."""
    driver, passenger = await notices.member(), await notices.member()
    offer = await rides.offer(driver)
    await rides.accepted(driver, passenger, offer)
    old = rides.event.starts_at - HOUR
    earlier = old - 2 * HOUR
    notices.clock.current = earlier - 90 * MINUTE
    await move(rides, driver, offer, earlier)
    assert await remind(notices, earlier - 89 * MINUTE) == []
    assert len(await remind(notices, earlier - HOUR)) == 2
    # And back: nothing of the old departure is told twice.
    await move(rides, driver, offer, old)
    assert await remind(notices, earlier - HOUR + MINUTE) == []
    assert len(await remind(notices, old - 2 * HOUR)) == 2


# --- crashes and outages -----------------------------------------------------------------


@pytest.mark.parametrize("trouble", ["before", "after", "no-answer"])
async def test_an_unknown_outcome_is_not_repeated(
    rides: Rides, notices: Notices, trouble: str
) -> None:
    """Whoever may have been told is not told twice. The inbox has it in any case."""
    driver, passenger = await rides.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    due = rides.event.starts_at - 3 * HOUR
    if trouble == "no-answer":
        notices.push.answer = no_answer
        await remind(notices, due)
    else:
        setattr(notices.push, f"crash_{trouble}", True)
        with pytest.raises(ProcessDiedError):
            await remind(notices, due)
    assert len(await notices.inbox()) == 2
    notices.use(FakePush())
    assert await remind(notices, due + 3 * MINUTE) == []
    await notices.run(notices.tasks.resolve_stale)
    row = await notices.delivery()
    assert (row.status.value, row.last_error) == ("abandoned", "no-answer")
    assert notices.push.messages == []


async def test_a_push_that_never_left_goes_later(rides: Rides, notices: Notices) -> None:
    driver, passenger = await rides.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    due = rides.event.starts_at - 3 * HOUR
    notices.push.answer = out_of_reach
    await remind(notices, due)
    for minutes in (3, 6):
        notices.clock.current = due + minutes * MINUTE
        notices.use(FakePush())
        notices.push.answer = out_of_reach if minutes == 3 else None
        await notices.run(notices.tasks.resolve_stale)
    assert await notices.statuses() == ["sent"]
    assert notices.push.titles == [RIDE]
    assert "2 horas" in notices.push.messages[0].body


async def test_only_the_latest_leaves_after_an_outage(rides: Rides, notices: Notices) -> None:
    driver, passenger = await rides.member(), await notices.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    due = rides.event.starts_at - 3 * HOUR
    notices.push.answer = out_of_reach
    await remind(notices, due)
    notices.clock.current = due + HOUR
    notices.use(FakePush())
    await notices.run(notices.tasks.remind)
    await notices.run(notices.tasks.resolve_stale)
    assert sorted(await notices.statuses()) == ["abandoned", "sent"]
    assert len(notices.push.messages) == 1
    assert "1 hora" in notices.push.messages[0].body


@pytest.mark.parametrize("why", ["left", "cancelled", "night"])
async def test_a_push_that_never_left_and_has_no_use_any_more(
    rides: Rides, notices: Notices, why: str
) -> None:
    if why == "night":
        rides.event = await event_at(notices, 8)
    driver, passenger = await rides.member(), await notices.member()
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    notices.push.answer = out_of_reach
    if why == "night":
        await remind(notices, notices.local(21, days=1))
        later = notices.clock.now() + HOUR
    else:
        await remind(notices, rides.event.starts_at - 3 * HOUR)
        later = rides.event.starts_at - HOUR if why == "left" else notices.clock.now() + 3 * MINUTE
    assert await notices.statuses() == ["sending"]
    if why == "cancelled":
        await rides.answer(driver, booking, "cancel")
    notices.clock.current = later
    notices.use(FakePush())
    await notices.run(notices.tasks.resolve_stale)
    row = await notices.delivery()
    assert (row.status.value, row.last_error) == ("abandoned", "not-wanted")
    assert notices.push.messages == []


async def test_a_reminder_has_no_personal_data(rides: Rides, notices: Notices) -> None:
    driver, passenger = [
        await notices.member(name=name) for name in ("Raimunda Canaria", "Osvaldo Canario")
    ]
    await rides.accepted(driver, passenger, await rides.offer(driver, notes="Perto do coreto"))
    await remind(notices, rides.event.starts_at - 3 * HOUR)
    sent = "\n".join(map(repr, notices.push.messages))
    local = (rides.event.starts_at - HOUR).astimezone(LOCAL_TIME)
    for secret in ("Canari", "coreto", "Gol", "Templo", "Culto", f"{local:%H:%M}", "+55"):
        assert secret not in sent
