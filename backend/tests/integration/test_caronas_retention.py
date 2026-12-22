"""How long exact points live (EC-T6), the hard cap, and the nightly checks, on real rows."""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.caronas import service as caronas
from app.modules.caronas.models import (
    Booking,
    BookingStatus,
    OfferStatus,
    RequestStatus,
    RideOffer,
    RideRequest,
)
from app.modules.events.service import EventCancelled
from tests.helpers.clock import FakeClock
from tests.helpers.rides import HOUR, PICKUP, Rides
from tests.integration.test_caronas_races import first_wins

SECOND = timedelta(seconds=1)
EXACT = (RideOffer.origin_point, RideRequest.pickup_point, Booking.pickup_point)
AREAS = (RideOffer.origin_area_point, RideRequest.pickup_area_point, Booking.pickup_area_point)


@pytest.fixture(autouse=True)
def clock(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    monkeypatch.setattr(caronas, "_CLOCK", rides.clock)
    return rides.clock


async def exact(rides: Rides) -> set[str]:
    """Ids of the rides that still have their exact point."""
    async with rides.sessions() as session:
        return {
            str(ride_id)
            for point in EXACT
            for ride_id in await session.scalars(select(point.class_.id).where(point.is_not(None)))
        }


async def areas(rides: Rides) -> int:
    async with rides.sessions() as session:
        counts = [
            await session.scalar(select(func.count()).where(area.is_not(None))) for area in AREAS
        ]
    return sum(count or 0 for count in counts)


async def expire(rides: Rides) -> set[str]:
    await rides.work(caronas.expire_exact_points)
    return await exact(rides)


async def test_points_of_running_rides_stay_until_the_event_ends(rides: Rides) -> None:
    driver, asking, pending, there, back = [await rides.member() for _ in range(5)]
    offer = await rides.offer(driver, seats_total=8)
    request = await rides.request(asking)
    waiting = await rides.book(pending, offer, direction="round_trip")
    one_way = await rides.accepted(driver, there, offer, direction="to_event")
    returning = await rides.accepted(driver, back, offer, direction="from_event")
    everything = {offer, request, waiting, one_way, returning}
    end = rides.event.ends_at
    for moment in (rides.clock.now(), rides.event.starts_at, end - SECOND):
        rides.clock.current = moment
        assert await expire(rides) == everything
    before = await areas(rides)
    # The way there is over with the event, and the rest two hours later.
    for moment in (end, end + 2 * HOUR - SECOND):
        rides.clock.current = moment
        assert await expire(rides) == everything - {one_way}
    rides.clock.current = end + 2 * HOUR
    assert await expire(rides) == set()
    assert await areas(rides) == before, "the areas are the history"
    assert await rides.status(Booking, one_way) == "accepted"


@pytest.mark.parametrize("verb", ["cancel", "decline"])
async def test_points_of_ended_bookings_go_at_the_next_run(rides: Rides, verb: str) -> None:
    driver, passenger, other = [await rides.member() for _ in range(3)]
    offer = await rides.offer(driver)
    booking, kept = await rides.book(passenger, offer), await rides.book(other, offer)
    await rides.answer(driver, booking, verb)
    assert await expire(rides) == {offer, kept}


async def test_points_of_expired_bookings_go_at_the_next_run(rides: Rides) -> None:
    offer = await rides.offer(await rides.member())
    await rides.book(await rides.member(), offer)
    rides.clock.current = rides.event.starts_at - HOUR
    await rides.work(caronas.expire_pending_bookings)
    assert await expire(rides) == {offer}


async def test_points_of_a_cancelled_offer_and_request(rides: Rides) -> None:
    driver, passenger, asking = [await rides.member() for _ in range(3)]
    offer, request = await rides.offer(driver), await rides.request(asking)
    await rides.accepted(driver, passenger, offer)
    invite = (await rides.try_invite(driver, request, offer)).json()["id"]
    await rides.send("DELETE", f"/offers/{offer}", driver)
    assert await rides.status(Booking, invite) == "cancelled_by_driver"
    assert await expire(rides) == {request}, "the request is still open"
    await rides.send("DELETE", f"/requests/{request}", asking)
    assert await expire(rides) == set()


async def test_points_of_a_cancelled_event(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    await rides.accepted(driver, passenger, await rides.offer(driver))
    await rides.request(await rides.member())
    await rides.cancel_event()
    await rides.work(caronas.on_event_cancelled, EventCancelled(church_event_id=rides.event.id))
    assert await expire(rides) == set()


async def test_point_of_a_request_lives_as_long_as_its_bookings(rides: Rides) -> None:
    one, other, passenger = [await rides.member() for _ in range(3)]
    request = await rides.request(passenger)
    offers = [await rides.offer(driver) for driver in (one, other)]
    there = await rides.try_invite(one, request, offers[0], direction="to_event")
    back = await rides.try_invite(other, request, offers[1], direction="from_event")
    ids = [invite.json()["id"] for invite in (there, back)]
    await rides.answer(passenger, ids[0], "accept")
    assert request in await expire(rides), "accepted there, pending back"
    await rides.answer(passenger, ids[0], "cancel")
    assert request in await expire(rides), "pending back"
    await rides.answer(passenger, ids[1], "accept")
    rides.clock.current = rides.event.ends_at + HOUR
    assert request in await expire(rides), "the way back is revealed for two hours"
    revealed = await rides.send("GET", f"/bookings/{ids[1]}/reveal", other)
    assert revealed.json()["pickup_point"] == PICKUP
    await rides.answer(passenger, ids[1], "cancel")
    assert request not in await expire(rides), "no booking needs it"


async def test_point_of_a_request_for_the_way_there_goes_with_the_event(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer, request = await rides.offer(driver), await rides.request(passenger, direction="to_event")
    invite = (await rides.try_invite(driver, request, offer)).json()["id"]
    await rides.answer(passenger, invite, "accept")
    rides.clock.current = rides.event.ends_at - SECOND
    assert await expire(rides) == {offer, request}
    rides.clock.current = rides.event.ends_at
    assert await expire(rides) == {offer}


async def test_accepted_ride_there_of_an_offer_that_was_cancelled(rides: Rides) -> None:
    """Its booking has happened and stays accepted, below a cancelled offer. So the status of the
    offer must not decide."""
    driver, there, back = [await rides.member() for _ in range(3)]
    offer = await rides.offer(driver)
    happened = await rides.accepted(driver, there, offer, direction="to_event")
    await rides.accepted(driver, back, offer, direction="from_event")
    rides.clock.current = rides.event.ends_at + HOUR / 60
    assert (await rides.send("DELETE", f"/offers/{offer}", driver)).status_code == 204
    assert await rides.status(RideOffer, offer) == "cancelled"
    assert await rides.status(Booking, happened) == "accepted"
    assert happened in await exact(rides)
    assert await expire(rides) == set()
    assert await rides.status(Booking, happened) == "accepted"


async def test_no_status_outlives_the_event(rides: Rides) -> None:
    """Every status of every table, also the ones that no path leads to today."""
    driver = await rides.member()
    offer = await rides.offer(driver, seats_total=8)
    statuses: list[tuple[type[RideOffer | RideRequest | Booking], str, str]] = []
    for booking_status in BookingStatus:
        booking = await rides.book(await rides.member(), offer, direction="round_trip")
        statuses.append((Booking, booking, booking_status))
    for request_status in RequestStatus:
        request = await rides.request(await rides.member())
        statuses.append((RideRequest, request, request_status))
    for offer_status in OfferStatus:
        statuses.append((RideOffer, await rides.offer(await rides.member()), offer_status))
    async with rides.sessions.begin() as session:
        for model, ride, status in statuses:
            await session.execute(
                update(model).where(model.id == uuid.UUID(ride)).values(status=status)
            )
    assert len(await exact(rides)) == len(statuses) + 1
    kept = await expire(rides)
    active = {"pending", "accepted", "open", "full"}
    assert kept == {offer} | {ride for _, ride, status in statuses if status in active}
    rides.clock.current = rides.event.ends_at + 2 * HOUR
    assert await expire(rides) == set()


async def test_other_events_are_left_alone(rides: Rides) -> None:
    later = await rides.new_event(starts_in=timedelta(days=3))
    driver, passenger = await rides.member(), await rides.member()
    offer = await rides.offer(driver, later)
    booking = await rides.accepted(driver, passenger, offer)
    await rides.offer(driver)
    rides.clock.current = rides.event.ends_at + 25 * HOUR
    assert await expire(rides) == {offer, booking}


# --- races (EC-T6 against the 24 h in which a return ride can be left) -------------------------


async def return_ride(rides: Rides) -> tuple[Any, Any, str, str]:
    driver, passenger = await rides.member(), await rides.member()
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer, direction="round_trip")
    return driver, passenger, offer, booking


CANCEL: dict[str, Callable[..., Awaitable[Any]]] = {
    "booking": lambda rides, driver, passenger, offer, booking: rides.answer(
        passenger, booking, "cancel"
    ),
    "offer": lambda rides, driver, passenger, offer, booking: rides.send(
        "DELETE", f"/offers/{offer}", driver
    ),
}


@pytest.mark.parametrize("what", ["booking", "offer"])
async def test_expiry_then_cancellation(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, what: str
) -> None:
    """The cancellation waits for the expiry, succeeds, and brings no point back."""
    ride = await return_ride(rides)
    rides.clock.current = rides.event.ends_at + 3 * HOUR
    _, answer = await first_wins(
        rides,
        monkeypatch,
        lambda: rides.work(caronas.expire_exact_points),
        lambda: CANCEL[what](rides, *ride),
    )
    assert answer.status_code < 300, answer.text
    assert (await rides.status(Booking, ride[3])).startswith("cancelled_by")
    assert await exact(rides) == set()
    assert await rides.commitments() == (1 if what == "booking" else 0)


@pytest.mark.parametrize("what", ["booking", "offer"])
@pytest.mark.parametrize("hours", [1, 3])
async def test_cancellation_then_expiry(
    rides: Rides, monkeypatch: pytest.MonkeyPatch, what: str, hours: int
) -> None:
    """The expiry never waits: it leaves the locked rows, and its next run gets them."""
    ride = await return_ride(rides)
    rides.clock.current = rides.event.ends_at + hours * HOUR
    release, cancelling = await hold_commit(monkeypatch, lambda: CANCEL[what](rides, *ride))
    try:
        await asyncio.wait_for(rides.work(caronas.expire_exact_points), 5)
        assert ride[3] in await exact(rides)
    finally:
        release.set()
    assert (await cancelling).status_code < 300
    assert ride[3] not in await expire(rides)
    assert (await rides.status(Booking, ride[3])).startswith("cancelled_by")


async def test_acceptance_racing_the_expiry_keeps_the_point(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The request stops being open at the moment its booking starts to need the point."""
    driver, passenger = await rides.member(), await rides.member()
    offer, request = await rides.offer(driver), await rides.request(passenger)
    booking = (await rides.try_invite(driver, request, offer)).json()["id"]
    release, accepting = await hold_commit(
        monkeypatch, lambda: rides.answer(passenger, booking, "accept")
    )
    try:
        assert await asyncio.wait_for(expire(rides), 5) == {offer, request}
    finally:
        release.set()
    assert (await accepting).status_code == 200
    assert await expire(rides) == {offer, request}
    revealed = await rides.send("GET", f"/bookings/{booking}/reveal", driver)
    assert revealed.json()["pickup_point"] == PICKUP


async def hold_commit(
    monkeypatch: pytest.MonkeyPatch, change: Callable[[], Awaitable[Any]]
) -> tuple[asyncio.Event, asyncio.Future[Any]]:
    """Start a change and stop it just before its commit, with its locks held."""
    commit, held, release = AsyncSession.commit, asyncio.Event(), asyncio.Event()

    async def first_waits(session: AsyncSession) -> None:
        if not held.is_set():
            held.set()
            await session.flush()
            await release.wait()
        await commit(session)

    monkeypatch.setattr(AsyncSession, "commit", first_waits)
    running = asyncio.ensure_future(change())
    await asyncio.wait_for(held.wait(), 10)
    return release, running


# --- nightly checks -------------------------------------------------------------------------


async def errors(
    rides: Rides, caplog: pytest.LogCaptureFixture, check: Callable[[AsyncSession], Awaitable[None]]
) -> list[dict[str, Any]]:
    caplog.clear()
    with caplog.at_level(logging.ERROR):
        await rides.work(check)
    return [vars(record) for record in caplog.records]


async def test_hard_cap_is_checked_on_real_rows(
    rides: Rides, caplog: pytest.LogCaptureFixture
) -> None:
    driver, passenger, asking = [await rides.member() for _ in range(3)]
    await rides.accepted(driver, passenger, await rides.offer(driver))
    await rides.request(asking)
    # The expiry has not run. That is a violation 24 hours after the event, and not before.
    rides.clock.current = rides.event.ends_at + 24 * HOUR - SECOND
    assert await errors(rides, caplog, caronas.check_exact_points) == []
    rides.clock.current = rides.event.ends_at + 24 * HOUR
    (error,) = await errors(rides, caplog, caronas.check_exact_points)
    assert error["rows"] == {"ride_offers": 1, "ride_requests": 1, "bookings": 1}
    assert error["events"] == [str(rides.event.id)]
    assert len(await exact(rides)) == 3, "it only reports"
    await expire(rides)
    assert await errors(rides, caplog, caronas.check_exact_points) == []


async def test_commitment_drift_is_reported_and_not_repaired(
    rides: Rides, caplog: pytest.LogCaptureFixture
) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer)
    cancelled = await rides.offer(await rides.member())
    owner = await rides.scalar(
        "SELECT driver_id FROM ride_offers WHERE id::text = :id", id=cancelled
    )
    await rides.execute(
        "UPDATE ride_offers SET status = 'cancelled' WHERE id::text = :id", id=cancelled
    )
    assert await errors(rides, caplog, caronas.check_commitments) == []

    # Missing, wrong and left over.
    await rides.execute_as_owner(
        "DELETE FROM event_commitments WHERE offer_id::text = :id", id=offer
    )
    await rides.execute_as_owner(
        "UPDATE event_commitments SET legs = '[1,2)' WHERE booking_id::text = :id", id=booking
    )
    await rides.execute_as_owner(
        "INSERT INTO event_commitments (id, event_id, member_id, legs, kind, offer_id)"
        " VALUES (uuidv7(), :event, :member, '[0,2)', 'driving', CAST(:offer AS uuid))",
        event=rides.event.id,
        member=owner,
        offer=cancelled,
    )
    for _ in range(2):
        (error,) = await errors(rides, caplog, caronas.check_commitments)
        assert error["count"] == 3
        assert set(error["offers"]) == {offer, cancelled}
        assert error["bookings"] == [booking]


async def test_expiry_leaves_a_drift_to_the_check(
    rides: Rides, caplog: pytest.LogCaptureFixture
) -> None:
    """It must neither repair a missing commitment, nor fail if the leg is taken meanwhile: one
    broken ride would then keep the exact points of everybody."""
    driver, passenger = await rides.member(), await rides.member()
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer, direction="round_trip")
    await rides.execute_as_owner("DELETE FROM event_commitments")
    second = await rides.offer(driver)
    rides.clock.current = rides.event.ends_at + 2 * HOUR
    assert await expire(rides) == set()
    (error,) = await errors(rides, caplog, caronas.check_commitments)
    assert (error["offers"], error["bookings"]) == ([offer], [booking])
    assert await rides.status(RideOffer, second) == "open"
