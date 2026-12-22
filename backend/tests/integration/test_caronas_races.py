"""Concurrent changes of rides, on separate connections with real commits.

`first_wins` makes the order certain: the first change stops just before its commit, with its
locks held, until the second one waits for them. `test_*_at_once` leave the order to chance and
check that whatever happened is consistent.
"""

import asyncio
import itertools
from collections.abc import Awaitable, Callable, Coroutine
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.caronas.models import Booking, RideOffer
from app.modules.caronas.repository import CaronasRepository
from app.modules.caronas.service import (
    complete_bookings,
    expire_pending_bookings,
    on_event_cancelled,
    on_member_suspended,
)
from app.modules.events.service import EventCancelled
from app.modules.membership.models import Member
from app.modules.membership.service import MemberSuspended, SafetyService
from tests.helpers.clock import FakeClock
from tests.helpers.rides import HOUR, Rides, problem

ROUNDS = 5


async def first_wins(
    rides: Rides,
    monkeypatch: pytest.MonkeyPatch,
    first: Callable[[], Awaitable[Any]],
    second: Callable[[], Awaitable[Any]],
) -> tuple[Any, Any]:
    """`second` starts while `first` holds its locks, and has to wait for them."""
    commit = AsyncSession.commit
    about_to_commit, may_commit = asyncio.Event(), asyncio.Event()

    async def held(session: AsyncSession) -> None:
        if not about_to_commit.is_set():
            about_to_commit.set()
            await may_commit.wait()
        await commit(session)

    monkeypatch.setattr(AsyncSession, "commit", held)
    leading = asyncio.ensure_future(first())
    await asyncio.wait_for(about_to_commit.wait(), 10)
    following = asyncio.ensure_future(second())
    try:
        await rides.until_blocked()
    finally:
        may_commit.set()
    return await leading, await following


async def pair(rides: Rides) -> tuple[Member, Member, str, str]:
    """A driver, a passenger, and a pending booking on an offer with one seat."""
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    offer_id = await rides.offer(driver, seats_total=1)
    return driver, passenger, offer_id, await rides.book(passenger, offer_id)


# --- against the ones that close things -----------------------------------------------------


async def test_event_cancelled_then_accept(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    driver, _, _, booking_id = await pair(rides)
    _, answer = await first_wins(
        rides, monkeypatch, rides.cancel_event, lambda: rides.answer(driver, booking_id, "accept")
    )
    assert problem(answer) == (409, "event-closed")
    assert await rides.status(Booking, booking_id) == "pending"


async def test_accept_then_event_cancelled(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    """The cancellation waits, so the clean-up that follows it sees the booking."""
    driver, _, _, booking_id = await pair(rides)
    answer, _ = await first_wins(
        rides, monkeypatch, lambda: rides.answer(driver, booking_id, "accept"), rides.cancel_event
    )
    assert answer.status_code == 200
    assert (await rides.published())[-2:] == ["BookingAccepted", "EventCancelled"]
    await rides.work(on_event_cancelled, EventCancelled(church_event_id=rides.event.id))
    assert await rides.status(Booking, booking_id) == "cancelled_by_driver"
    assert await rides.commitments() == 0


@pytest.mark.parametrize("who", ["driver", "passenger"])
async def test_accept_then_member_suspended(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, who: str
) -> None:
    driver, passenger, _, booking_id = await pair(rides)
    leaving = driver if who == "driver" else passenger
    answer, _ = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.answer(driver, booking_id, "accept"),
        lambda: rides.suspend(leaving),
    )
    assert answer.status_code == 200
    await rides.work(on_member_suspended, MemberSuspended(member_id=leaving.id))
    assert await rides.status(Booking, booking_id) == f"cancelled_by_{who}"
    assert await rides.commitments() == (0 if who == "driver" else 1)


async def test_event_cancelled_then_offer(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    driver = await rides.member()
    _, answer = await first_wins(
        rides, monkeypatch, rides.cancel_event, lambda: rides.try_offer(driver)
    )
    assert problem(answer) == (409, "event-closed")
    assert await rides.commitments() == 0


@pytest.mark.parametrize("closing", ["suspend", "delete_account"])
@pytest.mark.parametrize("who", ["driver", "passenger"])
async def test_member_leaves_then_accept(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, closing: str, who: str
) -> None:
    driver, passenger, _, booking_id = await pair(rides)
    leaving = driver if who == "driver" else passenger
    leave: Callable[[Member], Awaitable[None]] = getattr(rides, closing)
    _, answer = await first_wins(
        rides,
        monkeypatch,
        lambda: leave(leaving),
        lambda: rides.answer(driver, booking_id, "accept"),
    )
    expected = (403, "member-not-approved") if who == "driver" else (404, "booking-not-found")
    assert problem(answer) == expected
    assert await rides.status(Booking, booking_id) == "pending"


@pytest.mark.parametrize("closing", ["suspend", "delete_account"])
@pytest.mark.parametrize("ride", ["try_offer", "try_request"])
async def test_member_leaves_then_new_ride(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, closing: str, ride: str
) -> None:
    """The step that cancels the rides runs after this, so a later ride would survive it."""
    member = await rides.member()
    leave: Callable[[Member], Awaitable[None]] = getattr(rides, closing)
    create: Callable[[Member], Awaitable[httpx.Response]] = getattr(rides, ride)
    _, answer = await first_wins(rides, monkeypatch, lambda: leave(member), lambda: create(member))
    assert problem(answer) == (403, "member-not-approved")
    left = "SELECT (SELECT count(*) FROM ride_offers) + (SELECT count(*) FROM ride_requests)"
    assert await rides.scalar(left) == 0


@pytest.mark.parametrize("closing", ["suspend", "delete_account"])
@pytest.mark.parametrize("ride", ["book", "invite", "edit"])
async def test_member_leaves_then_change_with_another_ride(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, closing: str, ride: str
) -> None:
    member, other = await rides.member(), await rides.member()
    theirs = await rides.offer(other, direction="to_event")
    wanted = await rides.request(other, direction="from_event")
    own = await rides.offer(member) if ride != "book" else ""
    changes: dict[str, Callable[[], Awaitable[httpx.Response]]] = {
        "book": lambda: rides.try_book(member, theirs),
        "invite": lambda: rides.try_invite(member, wanted, own),
        "edit": lambda: rides.send("PATCH", f"/offers/{own}", member, {"seats_total": 8}),
    }
    leave: Callable[[Member], Awaitable[None]] = getattr(rides, closing)
    _, answer = await first_wins(rides, monkeypatch, lambda: leave(member), changes[ride])
    assert problem(answer) == (403, "member-not-approved")
    assert await rides.scalar("SELECT count(*) FROM bookings") == 0


async def test_new_ride_then_member_leaves(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    """The deletion waits for the ride, so its step finds it."""
    member = await rides.member()
    offer, _ = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.try_offer(member),
        lambda: rides.delete_account(member),
    )
    (caronas,) = [h for h in rides.app.state.personal_data if h.name == "caronas"]
    await rides.work(caronas.on_deletion_requested, member.id)
    assert await rides.status(RideOffer, offer.json()["id"]) == "cancelled"
    assert await rides.commitments() == 0


async def block(rides: Rides, blocker: Member, blocked: Member) -> None:
    """As the app does it: both members locked, by id, before the row is written."""
    async with rides.sessions() as session:
        await SafetyService.on(session, rides.clock).block(blocker.id, blocked.id)
        await session.commit()


@pytest.mark.parametrize("driver_blocks", [True, False])
async def test_block_then_accept(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, driver_blocks: bool
) -> None:
    driver, passenger, _, booking_id = await pair(rides)
    blocker, blocked = (driver, passenger) if driver_blocks else (passenger, driver)
    _, answer = await first_wins(
        rides,
        monkeypatch,
        lambda: block(rides, blocker, blocked),
        lambda: rides.answer(driver, booking_id, "accept"),
    )
    assert problem(answer) == (404, "booking-not-found")
    assert await rides.status(Booking, booking_id) == "pending"


async def test_blocks_of_each_other_at_once(rides: Rides) -> None:
    """Locks in id order, `FOR NO KEY UPDATE`: no deadlock, and both blocks are kept."""
    one, other = await rides.member(), await rides.member()
    for _ in range(ROUNDS):
        await asyncio.gather(block(rides, one, other), block(rides, other, one))
        assert await rides.scalar("SELECT count(*) FROM member_blocks") == 2
        await rides.execute("DELETE FROM member_blocks")


# --- the completion job against a late cancellation (CS-010) --------------------------------


async def returning_ride(rides: Rides) -> tuple[Member, str]:
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    offer_id = await rides.offer(driver)
    return passenger, await rides.accepted(driver, passenger, offer_id, direction="from_event")


def worker_clock(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    """The worker's own clock, just after the no-show window, while the API's is just before."""
    clock = FakeClock(rides.event.ends_at + timedelta(hours=24, seconds=1))
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", clock)
    return clock


async def test_late_cancellation_then_completion(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    passenger, booking_id = await returning_ride(rides)
    rides.clock.advance(rides.event.ends_at + timedelta(hours=24, seconds=-1) - rides.clock.now())
    worker_clock(rides, monkeypatch)
    answer, _ = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.answer(passenger, booking_id, "cancel"),
        lambda: rides.work(complete_bookings),
    )
    assert answer.status_code == 200
    assert await rides.status(Booking, booking_id) == "cancelled_by_passenger"
    assert await rides.scalar("SELECT late_cancellation FROM bookings") is True


async def test_completion_then_late_cancellation(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`completed` is terminal: the cancellation that waited for it is refused."""
    passenger, booking_id = await returning_ride(rides)
    rides.clock.advance(rides.event.ends_at + timedelta(hours=24, seconds=-1) - rides.clock.now())
    worker_clock(rides, monkeypatch)
    _, answer = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.work(complete_bookings),
        lambda: rides.answer(passenger, booking_id, "cancel"),
    )
    assert problem(answer) == (409, "invalid-booking-transition")
    assert await rides.status(Booking, booking_id) == "completed"
    assert await rides.scalar("SELECT late_cancellation FROM bookings") is False


async def test_no_show_then_completion(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    passenger, booking_id = await returning_ride(rides)
    rides.clock.advance(rides.event.ends_at + timedelta(hours=24, seconds=-1) - rides.clock.now())
    worker_clock(rides, monkeypatch)
    answer, _ = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.no_show(passenger, booking_id),
        lambda: rides.work(complete_bookings),
    )
    assert answer.status_code == 204
    assert await rides.status(Booking, booking_id) == "completed"
    assert await rides.scalar("SELECT no_show_by::text FROM bookings") == "passenger"


async def test_two_no_show_marks_of_one_member_at_once(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The member marked as missing is locked too, so the second mark counts the first."""
    passenger = await rides.member("Nao Veio")
    marks = []
    for direction in ("to_event", "from_event"):
        driver = await rides.member()
        offer_id = await rides.offer(driver, direction=direction)
        marks.append(
            (driver, await rides.accepted(driver, passenger, offer_id, direction=direction))
        )
    rides.clock.advance(rides.event.starts_at + HOUR - rides.clock.now())
    first, second = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.no_show(*marks[0]),
        lambda: rides.no_show(*marks[1]),
    )
    assert (first.status_code, second.status_code) == (204, 204)
    assert (await rides.published())[-1] == "NoShowReported"


# --- seats and commitments ------------------------------------------------------------------


async def test_last_seat(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    """Two passengers accept invites for the only seat."""
    driver, one, other = [await rides.member() for _ in range(3)]
    offer_id = await rides.offer(driver, seats_total=1)
    first, second = [
        (await rides.try_invite(driver, await rides.request(p), offer_id)).json()["id"]
        for p in (one, other)
    ]
    won, lost = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.answer(one, first, "accept"),
        lambda: rides.answer(other, second, "accept"),
    )
    assert won.status_code == 200
    assert problem(lost) == (409, "offer-full")
    assert await rides.status(RideOffer, offer_id) == "full"


async def test_many_accept_the_last_seats_at_once(rides: Rides) -> None:
    driver, *passengers = [await rides.member() for _ in range(7)]
    offer_id = await rides.offer(driver, seats_total=2)
    bookings = [await rides.book(passenger, offer_id) for passenger in passengers]
    answers = await asyncio.gather(*(rides.answer(driver, b, "accept") for b in bookings))
    assert sorted(a.status_code for a in answers) == [200] * 2 + [409] * 4
    taken = "SELECT sum(seats) FROM bookings WHERE status = 'accepted'"
    assert await rides.scalar(taken) == 2


async def test_fewer_seats_racing_an_accept(rides: Rides) -> None:
    driver, one, other = [await rides.member() for _ in range(3)]
    offer_id = await rides.offer(driver, seats_total=2)
    await rides.accepted(driver, one, offer_id)
    booking_id = await rides.book(other, offer_id)
    edit, accept = await asyncio.gather(
        rides.send("PATCH", f"/offers/{offer_id}", driver, {"seats_total": 1}),
        rides.answer(driver, booking_id, "accept"),
    )
    codes = {(edit.status_code, accept.status_code)}
    assert codes <= {(200, 409), (409, 200)}
    overbooked = (
        "SELECT count(*) FROM ride_offers o WHERE seats_total <"
        " (SELECT sum(seats) FROM bookings b WHERE b.offer_id = o.id AND b.status = 'accepted')"
    )
    assert await rides.scalar(overbooked) == 0


async def test_one_passenger_accepted_by_two_drivers(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    drivers = [await rides.member(), await rides.member()]
    passenger = await rides.member()
    one, other = [await rides.book(passenger, await rides.offer(driver)) for driver in drivers]
    won, lost = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.answer(drivers[0], one, "accept"),
        lambda: rides.answer(drivers[1], other, "accept"),
    )
    assert won.status_code == 200
    # The first acceptance withdrew the other booking.
    assert problem(lost) == (409, "already-booked")
    assert await rides.status(Booking, other) == "cancelled_by_passenger"


async def test_one_passenger_accepted_by_two_drivers_at_once(rides: Rides) -> None:
    for _ in range(ROUNDS):
        drivers = [await rides.member() for _ in range(3)]
        passenger = await rides.member()
        bookings = [await rides.book(passenger, await rides.offer(d)) for d in drivers]
        answers = await asyncio.gather(
            *(rides.answer(d, b, "accept") for d, b in zip(drivers, bookings, strict=True))
        )
        assert sorted(a.status_code for a in answers) == [200, 409, 409]
        assert {problem(a) for a in answers if a.status_code == 409} == {(409, "already-booked")}


@pytest.mark.parametrize("ride", ["request", "book", "invite"])
async def test_accept_then_new_intention(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, ride: str
) -> None:
    """EC-B2: nothing stays open for a leg that was accepted meanwhile."""
    driver, passenger, _, booking_id = await pair(rides)
    other = await rides.member()
    elsewhere = await rides.offer(other)
    wanted = await rides.request(passenger) if ride == "invite" else ""
    changes: dict[str, Callable[[], Awaitable[httpx.Response]]] = {
        "request": lambda: rides.try_request(passenger),
        "book": lambda: rides.try_book(passenger, elsewhere),
        "invite": lambda: rides.try_invite(other, wanted, elsewhere),
    }
    won, lost = await first_wins(
        rides, monkeypatch, lambda: rides.answer(driver, booking_id, "accept"), changes[ride]
    )
    assert won.status_code == 200
    expected = "request-closed" if ride == "invite" else "already-booked"
    assert problem(lost) == (409, expected)
    left = (
        "SELECT (SELECT count(*) FROM ride_requests WHERE status = 'open')"
        " + (SELECT count(*) FROM bookings WHERE status = 'pending')"
    )
    assert await rides.scalar(left) == 0


@pytest.mark.parametrize("key", [None, "tap"])
@pytest.mark.parametrize(
    ("losses", "expected"), [(1, (409, "role-conflict")), (2, (503, "rides-busy"))]
)
async def test_change_that_breaks_the_constraint(
    rides: Rides,
    monkeypatch: pytest.MonkeyPatch,
    losses: int,
    expected: tuple[int, str],
    key: str | None,
) -> None:
    """If the check before it misses a commitment, the constraint refuses the change. It runs
    again, also in the savepoint of an `Idempotency-Key`, and then gives the reason."""
    driver = await rides.member()
    await rides.offer(driver)
    check, calls = CaronasRepository.commitment, itertools.count(1)

    async def misses(self: CaronasRepository, *args: Any, **kwargs: Any) -> Any:
        return None if next(calls) <= losses else await check(self, *args, **kwargs)

    monkeypatch.setattr(CaronasRepository, "commitment", misses)
    assert problem(await rides.try_offer(driver, key=key)) == expected
    assert next(calls) == 3, "it ran twice"
    assert await rides.scalar("SELECT count(*) FROM ride_offers") == 1
    assert await rides.scalar("SELECT count(*) FROM idempotency_keys") == 0


async def test_two_offers_of_one_driver_at_once(rides: Rides) -> None:
    for _ in range(ROUNDS):
        driver = await rides.member()
        answers = await asyncio.gather(*(rides.try_offer(driver) for _ in range(3)))
        assert sorted(a.status_code for a in answers) == [201, 409, 409]
        assert {problem(a) for a in answers if a.status_code == 409} == {(409, "role-conflict")}


async def test_two_offers_at_once_with_keys(rides: Rides) -> None:
    """The winner's answer is stored, and the losers' keys are free again."""
    driver = await rides.member()
    answers = await asyncio.gather(*(rides.try_offer(driver, key=key) for key in "abc"))
    assert sorted(a.status_code for a in answers) == [201, 409, 409]
    keys = "SELECT array_agg(response_status) FROM idempotency_keys"
    assert await rides.scalar(keys) == [201]


async def test_two_requests_of_one_passenger_at_once(rides: Rides) -> None:
    for _ in range(ROUNDS):
        passenger = await rides.member()
        answers = await asyncio.gather(*(rides.try_request(passenger) for _ in range(3)))
        assert sorted(a.status_code for a in answers) == [201, 409, 409]
        refused = {problem(a) for a in answers if a.status_code == 409}
        assert refused == {(409, "already-requested")}


async def test_offer_racing_an_acceptance_of_the_same_member(rides: Rides) -> None:
    """Driving and riding on one leg: exactly one of the two happens."""
    for _ in range(ROUNDS):
        driver, member = await rides.member(), await rides.member()
        booking_id = await rides.book(member, await rides.offer(driver))
        offer, accept = await asyncio.gather(
            rides.try_offer(member), rides.answer(driver, booking_id, "accept")
        )
        assert (offer.status_code, accept.status_code) in {(201, 409), (409, 200)}
        lost = offer if offer.status_code == 409 else accept
        assert problem(lost) == (409, "role-conflict")


async def test_crossed_acceptances_at_once(rides: Rides) -> None:
    """Two members ride with each other, on different legs, and accept at the same moment.
    Each change shares both members and adds commitments for the same event."""
    for _ in range(ROUNDS):
        one, other = await rides.member(), await rides.member()
        going = await rides.offer(one, direction="to_event")
        returning = await rides.offer(other, direction="from_event")
        first = await rides.book(other, going)
        second = await rides.book(one, returning, direction="from_event")
        answers = await asyncio.gather(
            rides.answer(one, first, "accept"), rides.answer(other, second, "accept")
        )
        assert [a.status_code for a in answers] == [200, 200]


# --- the same booking -----------------------------------------------------------------------


@pytest.mark.parametrize("expires_first", [True, False])
async def test_expiry_and_acceptance(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, expires_first: bool
) -> None:
    """A request that began in time but gets the lock after the expiry is refused; an
    acceptance that came first is never undone by it."""
    driver, _, offer_id, booking_id = await pair(rides)
    departure = rides.event.starts_at - HOUR
    # The worker is already past the departure. The API's clock is just before it.
    worker = type(rides.clock)(departure)
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", worker)
    rides.clock.current = departure - HOUR / 60

    def expire() -> Coroutine[Any, Any, None]:
        return rides.work(expire_pending_bookings)

    def accept() -> Coroutine[Any, Any, httpx.Response]:
        return rides.answer(driver, booking_id, "accept")

    if expires_first:
        _, answer = await first_wins(rides, monkeypatch, expire, accept)
        assert problem(answer) == (409, "invalid-booking-transition")
        assert await rides.status(Booking, booking_id) == "expired"
        assert await rides.status(RideOffer, offer_id) == "open"
        assert await rides.commitments() == 1, "the driver's"
    else:
        answer, _ = await first_wins(rides, monkeypatch, accept, expire)
        assert answer.status_code == 200
        assert await rides.status(Booking, booking_id) == "accepted"
        assert await rides.commitments() == 2


async def test_accept_racing_a_cancellation_by_the_passenger(rides: Rides) -> None:
    for _ in range(ROUNDS):
        driver, passenger, offer_id, booking_id = await pair(rides)
        accept, cancel = await asyncio.gather(
            rides.answer(driver, booking_id, "accept"),
            rides.answer(passenger, booking_id, "cancel"),
        )
        # An accepted booking can still be cancelled, so the cancellation always works.
        assert cancel.status_code == 200
        assert accept.status_code in {200, 409}
        assert await rides.status(Booking, booking_id) == "cancelled_by_passenger"
        assert await rides.status(RideOffer, offer_id) == "open"


async def test_offer_cancelled_while_a_seat_is_requested(rides: Rides) -> None:
    for _ in range(ROUNDS):
        driver, passenger = await rides.member(), await rides.member()
        offer_id = await rides.offer(driver)
        cancel, book = await asyncio.gather(
            rides.send("DELETE", f"/offers/{offer_id}", driver),
            rides.try_book(passenger, offer_id),
        )
        assert cancel.status_code == 204
        assert book.status_code in {201, 409}
        active = "SELECT count(*) FROM bookings WHERE status IN ('pending', 'accepted')"
        assert await rides.scalar(active) == 0


async def test_request_cancelled_while_invited(rides: Rides) -> None:
    for _ in range(ROUNDS):
        driver, passenger = await rides.member(), await rides.member()
        offer_id, request_id = await rides.offer(driver), await rides.request(passenger)
        cancel, invite = await asyncio.gather(
            rides.send("DELETE", f"/requests/{request_id}", passenger),
            rides.try_invite(driver, request_id, offer_id),
        )
        assert cancel.status_code == 204
        assert invite.status_code in {201, 409}
        active = "SELECT count(*) FROM bookings WHERE status IN ('pending', 'accepted')"
        assert await rides.scalar(active) == 0


async def test_double_tap_at_once(rides: Rides) -> None:
    """EC-B7: the same key at the same moment books one seat, and both get its answer."""
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    one, other = await asyncio.gather(
        *(rides.try_book(passenger, offer_id, key="tap") for _ in range(2))
    )
    assert (one.status_code, other.status_code) == (201, 201)
    assert one.json() == other.json()
    assert await rides.scalar("SELECT count(*) FROM bookings") == 1


async def test_fourth_location_change_at_once(rides: Rides) -> None:
    member = await rides.member()
    points = [{"lat": -10.5 - n / 100, "lng": -50.25} for n in range(5)]
    answers = await asyncio.gather(
        *(rides.send("PUT", "/me/location", member, {"point": p}) for p in points)
    )
    assert sorted(a.status_code for a in answers) == [200] * 3 + [429] * 2
