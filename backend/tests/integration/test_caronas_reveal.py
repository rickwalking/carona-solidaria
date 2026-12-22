"""The one way out for an exact point: who gets what, and when (ADR 0005, EC-T2)."""

from datetime import timedelta
from typing import Any

import httpx
import pytest

from app.modules.caronas import service
from app.modules.caronas.models import Booking
from app.modules.membership.models import Member
from app.modules.membership.service import MemberBlockedMember
from tests.helpers.rides import HOUR, ORIGIN, PICKUP, Rides, problem, refused
from tests.integration.test_caronas_races import first_wins

SECOND = timedelta(seconds=1)
GONE = (404, "booking-not-found")
DRIVER_PHONE, PASSENGER_PHONE = "+5511911110001", "+5511922220002"


async def people(rides: Rides) -> tuple[Member, Member]:
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    for member, phone in ((driver, DRIVER_PHONE), (passenger, PASSENGER_PHONE)):
        await rides.execute(
            "UPDATE users SET phone = :phone WHERE id = :id", phone=phone, id=member.id
        )
    return driver, passenger


async def reveal(rides: Rides, member: Member, booking_id: str) -> httpx.Response:
    return await rides.send("GET", f"/bookings/{booking_id}/reveal", member)


async def both_refused(rides: Rides, booking_id: str, *members: Member) -> None:
    for member in members:
        assert await refused(reveal(rides, member, booking_id)) == GONE


async def test_each_party_gets_only_what_the_ride_needs(rides: Rides) -> None:
    driver, passenger = await people(rides)
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    to_driver = await reveal(rides, driver, booking)
    assert to_driver.json() == {
        "role": "driver",
        "phone": PASSENGER_PHONE,
        "pickup_point": PICKUP,
    }
    to_passenger = await reveal(rides, passenger, booking)
    assert to_passenger.json() == {
        "role": "passenger",
        "name": "Rui Dias",
        "phone": DRIVER_PHONE,
        "vehicle_description": "Gol prata",
    }
    for answer in (to_driver, to_passenger):
        assert answer.headers["Cache-Control"] == "no-store"
        for secret in (ORIGIN["lat"], ORIGIN["lng"], driver.id, passenger.id):
            assert str(secret) not in answer.text


@pytest.mark.parametrize("started_by", ["driver", "passenger"])
async def test_point_of_a_booking_from_a_request(rides: Rides, started_by: str) -> None:
    driver, passenger = await people(rides)
    offer, request = await rides.offer(driver), await rides.request(passenger)
    if started_by == "driver":
        booking = (await rides.try_invite(driver, request, offer)).json()["id"]
        accepting = passenger
    else:
        booking, accepting = await rides.book(passenger, offer, request_id=request), driver
    await both_refused(rides, booking, driver, passenger)
    assert (await rides.answer(accepting, booking, "accept")).status_code == 200
    assert (await reveal(rides, driver, booking)).json()["pickup_point"] == PICKUP


@pytest.mark.parametrize(
    ("direction", "lasts"),
    [("to_event", 0 * HOUR), ("from_event", 2 * HOUR), ("round_trip", 2 * HOUR)],
)
async def test_reveal_window(rides: Rides, direction: str, lasts: timedelta) -> None:
    """The legs of the booking decide, not the ones of the offer."""
    driver, passenger = await people(rides)
    offer = await rides.offer(driver)
    booking = await rides.book(passenger, offer, direction=direction)
    await both_refused(rides, booking, driver, passenger)
    await rides.answer(driver, booking, "accept")
    closes = rides.event.ends_at + lasts
    for moment in (rides.clock.now(), rides.event.starts_at, closes - SECOND):
        rides.clock.current = moment
        for member in (driver, passenger):
            assert (await reveal(rides, member, booking)).status_code == 200
    for moment in (closes, closes + SECOND, closes + 30 * HOUR):
        rides.clock.current = moment
        await both_refused(rides, booking, driver, passenger)


@pytest.mark.parametrize(
    ("who", "verb"), [("driver", "cancel"), ("passenger", "cancel"), ("driver", "decline")]
)
async def test_nothing_is_revealed_once_the_booking_has_ended(
    rides: Rides, who: str, verb: str
) -> None:
    driver, passenger = await people(rides)
    booking = await rides.book(passenger, await rides.offer(driver))
    if verb == "cancel":
        await rides.answer(driver, booking, "accept")
        assert (await reveal(rides, driver, booking)).status_code == 200
    ended = await rides.answer(driver if who == "driver" else passenger, booking, verb)
    assert ended.status_code == 200
    await both_refused(rides, booking, driver, passenger)


@pytest.mark.parametrize(
    "status", ["expired", "declined", "cancelled_by_driver", "cancelled_by_passenger", "completed"]
)
async def test_only_accepted_bookings_are_revealed(rides: Rides, status: str) -> None:
    driver, passenger = await people(rides)
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    await rides.execute(
        "UPDATE bookings SET status = CAST(:status AS booking_status)", status=status
    )
    await both_refused(rides, booking, driver, passenger)


async def test_nothing_is_revealed_to_others(rides: Rides) -> None:
    driver, passenger = await people(rides)
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer)
    fellow = await rides.member()
    await rides.accepted(driver, fellow, offer)
    others: list[Any] = [fellow, await rides.member(), await rides.member(is_test=True)]
    await both_refused(rides, booking, *others)
    missing = "00000000-0000-4000-8000-000000000001"
    assert await refused(reveal(rides, driver, missing)) == GONE


async def test_nothing_is_revealed_once_the_event_is_cancelled(rides: Rides) -> None:
    """At once: the worker has not cancelled the booking yet."""
    driver, passenger = await people(rides)
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    await rides.cancel_event()
    await both_refused(rides, booking, driver, passenger)


async def test_event_cancelled_then_reveal(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> None:
    """A reveal that comes during the cancellation waits for it, and then shows nothing."""
    driver, passenger = await people(rides)
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    _, answer = await first_wins(
        rides, monkeypatch, rides.cancel_event, lambda: reveal(rides, driver, booking)
    )
    assert problem(answer) == GONE


@pytest.mark.parametrize("how", ["blocks", "blocked", "suspend", "delete_account"])
@pytest.mark.parametrize("who", ["driver", "passenger"])
async def test_nothing_is_revealed_about_a_hidden_person(rides: Rides, who: str, how: str) -> None:
    """At once: the worker, or CS-010 for blocks, cancels the booking later."""
    driver, passenger = await people(rides)
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    hidden, other = (driver, passenger) if who == "driver" else (passenger, driver)
    if how in ("blocks", "blocked"):
        await rides.block(*((hidden, other) if how == "blocks" else (other, hidden)))
    else:
        await getattr(rides, how)(hidden)
    assert await refused(reveal(rides, other, booking)) == GONE


@pytest.mark.parametrize("who_blocks", ["driver", "passenger"])
async def test_a_ride_under_way_of_a_blocked_pair_reveals_nothing(
    rides: Rides, who_blocks: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A block after the departure hides each one's contact at once, and the worker then ends
    the ride (CS-010), so nothing accepted is left that the reveal refuses."""
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    driver, passenger = await people(rides)
    offer_id = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer_id)
    rides.clock.advance(await rides.offer_departure(offer_id) - rides.clock.now())
    assert (await reveal(rides, driver, booking)).status_code == 200
    blocker = driver if who_blocks == "driver" else passenger
    assert (await rides.block_from(blocker, booking)).status_code == 204
    for member in (driver, passenger):
        assert await refused(reveal(rides, member, booking)) == GONE
    blocked = passenger if blocker is driver else driver
    await rides.work(
        service.on_member_blocked,
        MemberBlockedMember(blocker_id=blocker.id, blocked_id=blocked.id),
    )
    assert await rides.status(Booking, booking) == f"cancelled_by_{who_blocks}"
    for member in (driver, passenger):
        assert await refused(reveal(rides, member, booking)) == GONE


async def test_the_point_is_not_revealed_after_it_was_forgotten(rides: Rides) -> None:
    driver, passenger = await people(rides)
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    await rides.execute("UPDATE bookings SET pickup_point = NULL")
    assert await refused(reveal(rides, driver, booking)) == GONE
