"""Offers, requests, bookings and the saved location over HTTP and the real database."""

import json
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import InstrumentedAttribute

from app.main import create_app
from app.modules.caronas.models import Booking, RideOffer, RideRequest
from app.modules.caronas.privacy import area_of
from app.modules.membership.models import MemberStatus
from app.shared.avatar import TILES
from app.shared.geo import GeoPoint
from tests.helpers.membership import make_member
from tests.helpers.rides import HOUR, ORIGIN, PICKUP, VENUE, Rides, problem, refused

FAR_AWAY = {"lat": VENUE.lat - 0.5, "lng": VENUE.lng}
MISSING = "00000000-0000-4000-8000-000000000001"


def area(point: dict[str, float]) -> dict[str, float]:
    centre = area_of(GeoPoint(**point))
    return {"lat": centre.lat, "lng": centre.lng}


# --- offers ---------------------------------------------------------------------------------


async def test_offer_lifecycle(rides: Rides) -> None:
    driver = await rides.member()
    created = await rides.try_offer(driver, notes="Passo pela avenida")
    assert created.status_code == 201
    offer = created.json()
    assert (offer["status"], offer["direction"]) == ("open", "round_trip")
    assert (offer["seats_total"], offer["seats_taken"], offer["bookings"]) == (3, 0, [])
    assert offer["origin_area_point"] == area(ORIGIN)

    path = f"/offers/{offer['id']}"
    changes = {"seats_total": 2, "vehicle_description": "Uno azul", "notes": None}
    edited = (await rides.send("PATCH", path, driver, changes)).json()
    assert (edited["seats_total"], edited["vehicle_description"]) == (2, "Uno azul")
    assert (edited["notes"], edited["departure_at"]) == (None, offer["departure_at"])
    kept = (await rides.send("PATCH", path, driver, {"direction": "to_event"})).json()
    assert (kept["direction"], kept["seats_total"]) == ("to_event", 2)

    assert (await rides.send("DELETE", path, driver)).status_code == 204
    assert await rides.status(RideOffer, offer["id"]) == "cancelled"
    assert await refused(rides.send("DELETE", path, driver)) == (409, "offer-closed")
    assert await rides.commitments() == 0
    assert await rides.published() == ["RideOfferCreated", "RideOfferCancelled"]


async def test_offers_of_others_do_not_exist(rides: Rides) -> None:
    driver, other = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    for method, path, body in (
        ("PATCH", f"/offers/{offer_id}", {"seats_total": 1}),
        ("DELETE", f"/offers/{offer_id}", None),
        ("PATCH", f"/offers/{MISSING}", {"seats_total": 1}),
    ):
        assert await refused(rides.send(method, path, other, body)) == (404, "offer-not-found")


async def test_departure_must_fit_the_event(rides: Rides) -> None:
    driver = await rides.member()
    for departure in (rides.event.ends_at, rides.clock.now(), rides.event.starts_at - 25 * HOUR):
        answer = rides.try_offer(driver, departure_at=departure.isoformat())
        assert await refused(answer) == (422, "invalid-departure")


async def test_no_second_commitment_on_a_leg(rides: Rides) -> None:
    driver, member = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    assert await refused(rides.try_offer(driver)) == (409, "role-conflict")
    await rides.accepted(driver, member, offer_id, direction="to_event")
    # Riding there: may drive back, but not there.
    assert await refused(rides.try_offer(member)) == (409, "role-conflict")
    back = await rides.offer(member, direction="from_event")
    widened = {
        "direction": "round_trip",
        "departure_at": (rides.event.starts_at - HOUR).isoformat(),
    }
    answer = rides.send("PATCH", f"/offers/{back}", member, widened)
    assert await refused(answer) == (409, "role-conflict")
    assert await refused(rides.try_request(member, direction="to_event")) == (409, "already-booked")
    assert await refused(rides.try_request(member, direction="from_event")) == (
        409,
        "role-conflict",
    )


async def test_edit_respects_accepted_bookings(rides: Rides) -> None:
    driver, member = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    await rides.accepted(driver, member, offer_id, direction="from_event", seats=2)
    path = f"/offers/{offer_id}"
    fewer = rides.send("PATCH", path, driver, {"seats_total": 1})
    assert await refused(fewer) == (409, "seats-below-accepted")
    shorter = rides.send("PATCH", path, driver, {"direction": "to_event"})
    assert await refused(shorter) == (409, "direction-in-use")
    full = (await rides.send("PATCH", path, driver, {"seats_total": 2})).json()
    assert (full["status"], full["seats_taken"]) == ("full", 2)
    later = (rides.event.starts_at - timedelta(minutes=30)).isoformat()
    await rides.send("PATCH", path, driver, {"departure_at": later})
    assert (await rides.published())[-1] == "RideOfferChanged"


# --- bookings: seats and answers ------------------------------------------------------------


async def test_direct_booking(rides: Rides) -> None:
    driver, passenger = await rides.member("Marcos Lima"), await rides.member("Ana Souza")
    offer_id = await rides.offer(driver)
    asked = await rides.try_book(passenger, offer_id, seats=3, accompanying_minors=2)
    booking = asked.json()
    assert (booking["status"], booking["role"]) == ("pending", "passenger")
    assert (booking["seats"], booking["accompanying_minors"]) == (3, 2)
    assert booking["counterpart"]["first_name"] == "Marcos"
    assert booking["pickup_area_point"] is None, "only for the driver"

    path = f"/bookings/{booking['id']}"
    seen = (await rides.send("GET", path, driver)).json()
    assert (seen["role"], seen["counterpart"]["first_name"]) == ("driver", "Ana")
    assert seen["pickup_area_point"] == area(PICKUP)

    assert await refused(rides.answer(passenger, booking["id"], "accept")) == (
        409,
        "invalid-booking-transition",
    )
    accepted = (await rides.answer(driver, booking["id"], "accept")).json()
    assert (accepted["status"], accepted["pickup_area_point"]) == ("accepted", area(PICKUP))
    assert await rides.status(RideOffer, offer_id) == "full"
    assert await rides.commitments() == 2
    late = rides.try_book(await rides.member(), offer_id)
    assert await refused(late) == (409, "offer-full")

    ended = (await rides.answer(passenger, booking["id"], "cancel")).json()
    assert ended["status"] == "cancelled_by_passenger"
    after = (await rides.send("GET", path, driver)).json()
    assert after["pickup_area_point"] is None, "the driver no longer serves the booking"
    assert await rides.status(RideOffer, offer_id) == "open"
    assert await rides.commitments() == 1
    assert await rides.published() == [
        "RideOfferCreated",
        "SeatRequested",
        "BookingAccepted",
        "BookingCancelled",
    ]


@pytest.mark.parametrize(
    ("verb", "status"), [("decline", "declined"), ("cancel", "cancelled_by_driver")]
)
async def test_driver_turns_a_booking_down(rides: Rides, verb: str, status: str) -> None:
    driver, passenger = await rides.member(), await rides.member()
    booking_id = await rides.book(passenger, await rides.offer(driver))
    assert (await rides.answer(driver, booking_id, verb)).json()["status"] == status
    for again in ("accept", "decline", "cancel"):
        assert await refused(rides.answer(driver, booking_id, again)) == (
            409,
            "invalid-booking-transition",
        )


async def test_one_total_of_seats_for_both_legs(rides: Rides) -> None:
    driver, there, back = [await rides.member() for _ in range(3)]
    offer_id = await rides.offer(driver, seats_total=3)
    await rides.accepted(driver, there, offer_id, direction="to_event", seats=3)
    answer = rides.try_book(back, offer_id, direction="from_event", seats=3)
    assert await refused(answer) == (409, "offer-full")


async def test_booking_legs_of_a_direct_booking(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    one_way = await rides.offer(driver, direction="to_event")
    for direction in ("from_event", "round_trip"):
        answer = rides.try_book(passenger, one_way, direction=direction)
        assert await refused(answer) == (422, "direction-mismatch")
    await rides.book(passenger, one_way, direction="to_event")


async def test_who_cannot_book(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    tester = await rides.member(is_test=True)
    offer_id = await rides.offer(driver)
    assert await refused(rides.try_book(driver, offer_id)) == (409, "own-offer")
    assert await refused(rides.try_book(tester, offer_id)) == (404, "offer-not-found")
    assert await refused(rides.try_book(passenger, MISSING)) == (404, "offer-not-found")
    await rides.book(passenger, offer_id)
    assert await refused(rides.try_book(passenger, offer_id)) == (409, "already-requested")


async def test_bookings_exist_only_for_their_parties(rides: Rides) -> None:
    driver, passenger, stranger = [await rides.member() for _ in range(3)]
    booking_id = await rides.book(passenger, await rides.offer(driver))
    not_found = (404, "booking-not-found")
    assert await refused(rides.send("GET", f"/bookings/{booking_id}", stranger)) == not_found
    assert await refused(rides.send("GET", f"/bookings/{MISSING}", driver)) == not_found
    for verb in ("accept", "decline", "cancel"):
        assert await refused(rides.answer(stranger, booking_id, verb)) == not_found


@pytest.mark.parametrize(
    "body",
    [
        {"direction": None},
        {"seats": None},
        {"seats": 0},
        {"seats": 9},
        {"accompanying_minors": 1},
        {"seats": 2, "accompanying_minors": -1},
        {"pickup_point": {"lat": 91, "lng": 0}},
        {"request_id": MISSING, "pickup_point": PICKUP},
        {"request_id": MISSING, "direction": "to_event"},
        {"request_id": MISSING, "seats": 1},
    ],
)
async def test_invalid_bookings(rides: Rides, body: dict[str, Any]) -> None:
    offer_id = await rides.offer(await rides.member())
    answer = rides.try_book(await rides.member(), offer_id, **body)
    assert await refused(answer) == (422, "validation-error")


async def test_acceptance_withdraws_the_other_requests(rides: Rides) -> None:
    """EC-B2, for the same legs only; and the open request is matched."""
    drivers = [await rides.member() for _ in range(4)]
    passenger = await rides.member()
    offers = [await rides.offer(driver) for driver in drivers]
    request_id = await rides.request(passenger, direction="to_event")
    chosen = await rides.book(passenger, offers[0], direction="to_event")
    same_leg = await rides.book(passenger, offers[1], direction="round_trip")
    other_leg = await rides.book(passenger, offers[2], direction="from_event")
    invited = (await rides.try_invite(drivers[3], request_id, offers[3])).json()["id"]

    assert (await rides.answer(drivers[0], chosen, "accept")).status_code == 200
    assert await rides.status(Booking, same_leg) == "cancelled_by_passenger"
    assert await rides.status(Booking, invited) == "cancelled_by_passenger"
    assert await rides.status(Booking, other_leg) == "pending"
    assert await rides.status(RideRequest, request_id) == "matched"
    assert await refused(rides.answer(drivers[1], same_leg, "accept")) == (409, "already-booked")
    assert (await rides.answer(drivers[2], other_leg, "accept")).status_code == 200
    assert await rides.commitments() == 6


# --- requests and invites -------------------------------------------------------------------


async def test_request_lifecycle(rides: Rides) -> None:
    passenger = await rides.member()
    created = await rides.try_request(
        passenger, seats_needed=3, accompanying_minors=2, notes="Com cadeirinha"
    )
    request = created.json()
    assert (request["status"], request["seats_needed"]) == ("open", 3)
    assert request["pickup_area_point"] == area(PICKUP)
    assert await refused(rides.try_request(passenger, direction="to_event")) == (
        409,
        "already-requested",
    )
    path = f"/requests/{request['id']}"
    stranger = await rides.member()
    assert await refused(rides.send("DELETE", path, stranger)) == (404, "request-not-found")
    assert (await rides.send("DELETE", path, passenger)).status_code == 204
    assert await refused(rides.send("DELETE", path, passenger)) == (409, "request-closed")
    await rides.request(passenger)
    assert await rides.published() == ["RideRequestCreated", "RideRequestCreated"]


async def test_cancelling_a_request_withdraws_its_bookings(rides: Rides) -> None:
    driver, other, passenger = [await rides.member() for _ in range(3)]
    offer_id, direct = await rides.offer(driver), await rides.offer(other)
    request_id = await rides.request(passenger)
    invited = (await rides.try_invite(driver, request_id, offer_id)).json()["id"]
    unrelated = await rides.book(passenger, direct)
    await rides.send("DELETE", f"/requests/{request_id}", passenger)
    assert await rides.status(Booking, invited) == "cancelled_by_passenger"
    assert await rides.status(Booking, unrelated) == "pending"


async def test_invite(rides: Rides) -> None:
    driver, passenger = await rides.member("Marcos Lima"), await rides.member("Ana Souza")
    offer_id = await rides.offer(driver)
    request_id = await rides.request(passenger, seats_needed=2, accompanying_minors=1)
    invited = await rides.try_invite(driver, request_id, offer_id, direction="from_event")
    booking = invited.json()
    assert (booking["status"], booking["initiated_by"]) == ("pending", "driver")
    assert (booking["direction"], booking["seats"]) == ("from_event", 2)
    assert booking["accompanying_minors"] == 1
    assert await refused(rides.answer(driver, booking["id"], "accept")) == (
        409,
        "invalid-booking-transition",
    )
    accepted = (await rides.answer(passenger, booking["id"], "accept")).json()
    assert (accepted["status"], accepted["role"]) == ("accepted", "passenger")
    assert await rides.status(RideRequest, request_id) == "matched"
    again = rides.try_invite(await rides.member(), request_id, offer_id)
    assert await refused(again) == (404, "offer-not-found")
    another = await rides.member()
    closed = rides.try_invite(another, request_id, await rides.offer(another))
    assert await refused(closed) == (409, "request-closed")


async def test_two_invites_can_share_a_request_by_leg(rides: Rides) -> None:
    there, back, passenger = [await rides.member() for _ in range(3)]
    request_id = await rides.request(passenger)
    invites = [
        (await rides.try_invite(driver, request_id, await rides.offer(driver), direction=leg))
        for driver, leg in ((there, "to_event"), (back, "from_event"))
    ]
    for invite in invites:
        answer = await rides.answer(passenger, invite.json()["id"], "accept")
        assert answer.status_code == 200, answer.text


async def test_invite_needs_an_own_offer_for_the_same_event(rides: Rides) -> None:
    driver, other, passenger = [await rides.member() for _ in range(3)]
    request_id = await rides.request(passenger)
    elsewhere = await rides.offer(driver, await rides.new_event())
    theirs = await rides.offer(other)
    for offer_id in (theirs, MISSING):
        for wanted in (request_id, MISSING):
            answer = rides.try_invite(driver, wanted, offer_id)
            assert await refused(answer) == (404, "offer-not-found")
    # Whether a request for another event exists stays unknown.
    for wanted in (request_id, MISSING):
        answer = rides.try_invite(driver, wanted, elsewhere)
        assert await refused(answer) == (404, "request-not-found")
    mine = await rides.offer(driver, direction="to_event")
    wrong = rides.try_invite(driver, request_id, mine, direction="round_trip")
    assert await refused(wrong) == (422, "direction-mismatch")
    missing = rides.try_invite(driver, MISSING, mine)
    assert await refused(missing) == (404, "request-not-found")


async def test_booking_from_an_own_request(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver, direction="to_event")
    request_id = await rides.request(passenger, seats_needed=2)
    not_mine = rides.try_book(await rides.member(), offer_id, request_id=request_id)
    assert await refused(not_mine) == (404, "request-not-found")
    booking = (await rides.try_book(passenger, offer_id, request_id=request_id)).json()
    assert (booking["direction"], booking["seats"]) == ("to_event", 2)
    assert await saved(rides, Booking.pickup_point) is None, "the point stays on the request"


async def test_booking_from_a_request_without_common_legs(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver, direction="to_event")
    request_id = await rides.request(passenger, direction="from_event")
    answer = rides.try_book(passenger, offer_id, request_id=request_id)
    assert await refused(answer) == (422, "direction-mismatch")


# --- pickup points and the saved location ---------------------------------------------------


async def saved(
    rides: Rides, column: InstrumentedAttribute[GeoPoint | None]
) -> dict[str, float] | None:
    async with rides.sessions() as session:
        point = await session.scalar(select(column))
        return None if point is None else {"lat": point.lat, "lng": point.lng}


async def test_booking_copies_the_saved_location(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    assert await refused(rides.try_book(passenger, offer_id, pickup_point=None)) == (
        409,
        "location-required",
    )
    await rides.send("PUT", "/me/location", passenger, {"point": PICKUP})
    await rides.book(passenger, offer_id, pickup_point=None)
    await rides.send("PUT", "/me/location", passenger, {"point": ORIGIN})
    assert await saved(rides, Booking.pickup_point) == PICKUP


async def test_offers_and_requests_default_to_the_saved_location(rides: Rides) -> None:
    member = await rides.member()
    for attempt in (
        rides.try_offer(member, origin_point=None),
        rides.try_request(member, pickup_point=None),
    ):
        assert await refused(attempt) == (409, "location-required")
    await rides.send("PUT", "/me/location", member, {"point": PICKUP})
    await rides.offer(member, origin_point=None, direction="to_event")
    await rides.request(member, pickup_point=None, direction="from_event")
    assert await saved(rides, RideOffer.origin_point) == PICKUP
    assert await saved(rides, RideRequest.pickup_point) == PICKUP


async def test_pickup_too_far_from_the_venue(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver, origin_point=FAR_AWAY)  # Drivers may come from afar.
    too_far = (422, "pickup-too-far")
    assert await refused(rides.try_book(passenger, offer_id, pickup_point=FAR_AWAY)) == too_far
    assert await refused(rides.try_request(passenger, pickup_point=FAR_AWAY)) == too_far
    await rides.send("PUT", "/me/location", passenger, {"point": FAR_AWAY})
    assert await refused(rides.try_book(passenger, offer_id, pickup_point=None)) == too_far
    # The limit is 50 km. A degree of latitude is 111.2 km.
    beyond = {"lat": VENUE.lat + 0.451, "lng": VENUE.lng}
    assert await refused(rides.try_book(passenger, offer_id, pickup_point=beyond)) == too_far
    await rides.book(passenger, offer_id, pickup_point=beyond | {"lat": VENUE.lat + 0.448})


async def test_saved_location(rides: Rides) -> None:
    member = await rides.member()
    empty = await rides.send("GET", "/me/location", member)
    assert empty.json() == {"area_point": None, "changes_left_today": 3}
    points = [{"lat": -10.5 - i / 100, "lng": -50.2} for i in range(4)]
    for left, point in zip((2, 1, 0), points, strict=False):
        answer = await rides.send("PUT", "/me/location", member, {"point": point})
        assert answer.json() == {"area_point": area(point), "changes_left_today": left}
    same = await rides.send("PUT", "/me/location", member, {"point": points[2]})
    assert same.status_code == 200
    fourth = rides.send("PUT", "/me/location", member, {"point": points[3]})
    assert await refused(fourth) == (429, "location-change-limit")
    kept = await rides.send("GET", "/me/location", member)
    assert kept.json() == {"area_point": area(points[2]), "changes_left_today": 0}
    rides.clock.advance(timedelta(days=1))
    tomorrow = await rides.send("PUT", "/me/location", member, {"point": points[3]})
    assert tomorrow.json()["changes_left_today"] == 2


# --- guards ---------------------------------------------------------------------------------


async def test_no_new_rides_for_a_cancelled_event(rides: Rides) -> None:
    """Gherkin 'Closed events': before the worker has handled `EventCancelled`."""
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    booking_id = await rides.book(passenger, offer_id)
    request_id = await rides.request(passenger)
    await rides.cancel_event()
    member = await rides.member()
    for attempt in (
        rides.try_offer(member),
        rides.try_request(member),
        rides.try_book(member, offer_id),
        rides.try_invite(driver, request_id, offer_id),
        rides.answer(driver, booking_id, "accept"),
        rides.send("PATCH", f"/offers/{offer_id}", driver, {"seats_total": 1}),
        rides.answer(driver, booking_id, "decline"),
        rides.answer(passenger, booking_id, "cancel"),
        rides.send("DELETE", f"/requests/{request_id}", passenger),
        rides.send("DELETE", f"/offers/{offer_id}", driver),
    ):
        assert await refused(attempt) == (409, "event-closed")


type Leave = Callable[[], Awaitable[httpx.Response]]


async def arrange(rides: Rides, what: str, direction: str) -> Leave:
    """A ride, and the way in which one of its people leaves it."""
    driver, passenger = await rides.member(), await rides.member()
    if what == "request":
        request_id = await rides.request(passenger, direction=direction)
        return lambda: rides.send("DELETE", f"/requests/{request_id}", passenger)
    offer_id = await rides.offer(driver, direction=direction)
    booking_id = await rides.book(passenger, offer_id, direction=direction)
    if what == "decline":
        return lambda: rides.answer(driver, booking_id, "decline")
    assert (await rides.answer(driver, booking_id, "accept")).status_code == 200
    if what == "offer":
        return lambda: rides.send("DELETE", f"/offers/{offer_id}", driver)
    return lambda: rides.answer(driver if what == "driver" else passenger, booking_id, "cancel")


# What the other party is told. Nobody was booked for the request.
LEAVING = {
    "offer": ["RideOfferCancelled"],
    "driver": ["BookingCancelled"],
    "passenger": ["BookingCancelled"],
    "decline": ["BookingDeclined"],
    "request": [],
}


@pytest.mark.parametrize("what", LEAVING)
@pytest.mark.parametrize("direction", ["to_event", "from_event", "round_trip"])
async def test_leaving_a_ride_after_the_event(rides: Rides, what: str, direction: str) -> None:
    """Until 24 h after the end if there is a way back (decided on 2026-12-21)."""
    at_the_end, at_last, too_late = [await arrange(rides, what, direction) for _ in range(3)]
    end, closed = rides.event.ends_at, (409, "event-closed")
    before = len(await rides.published())
    for leave, at in ((at_the_end, end), (at_last, end + timedelta(hours=24, seconds=-1))):
        rides.clock.current = at
        answer = await leave()
        if direction == "to_event":
            assert problem(answer) == closed
        else:
            assert answer.status_code in {200, 204}, answer.text
    told = [] if direction == "to_event" else LEAVING[what] * 2
    assert (await rides.published())[before:] == told
    rides.clock.current = end + timedelta(hours=24)
    assert problem(await too_late()) == closed


async def test_only_leaving_is_possible_after_the_event(rides: Rides) -> None:
    driver, there, passenger, member = [await rides.member() for _ in range(4)]
    offer_id = await rides.offer(driver)
    done = await rides.accepted(driver, there, offer_id, direction="to_event")
    booking_id = await rides.book(passenger, offer_id, direction="from_event")
    request_id = await rides.request(member, direction="from_event")
    rides.clock.current = rides.event.ends_at
    for attempt in (
        rides.try_offer(member),
        rides.try_request(member),
        rides.try_book(member, offer_id),
        rides.try_invite(driver, request_id, offer_id),
        rides.answer(driver, booking_id, "accept"),
        rides.send("PATCH", f"/offers/{offer_id}", driver, {"seats_total": 4}),
        rides.answer(there, done, "cancel"),
    ):
        assert await refused(attempt) == (409, "event-closed")
    assert (await rides.send("DELETE", f"/offers/{offer_id}", driver)).status_code == 204
    assert await rides.status(Booking, booking_id) == "cancelled_by_driver"
    assert await rides.status(Booking, done) == "accepted", "that ride has happened"


@pytest.mark.parametrize("what", LEAVING)
async def test_no_ride_can_be_left_once_the_event_is_cancelled(rides: Rides, what: str) -> None:
    """The worker ends them. Neither before the event nor in the 24 h after it."""
    leave = await arrange(rides, what, "round_trip")
    await rides.cancel_event()
    assert await refused(leave()) == (409, "event-closed")
    rides.clock.current = rides.event.ends_at + HOUR
    assert await refused(leave()) == (409, "event-closed")


async def test_nothing_is_booked_after_the_departure(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    booking_id = await rides.book(passenger, offer_id)
    rides.clock.advance(rides.event.starts_at - rides.clock.now())
    departed = (409, "offer-departed")
    assert await refused(rides.answer(driver, booking_id, "accept")) == departed
    assert await refused(rides.try_book(await rides.member(), offer_id)) == departed


async def block(rides: Rides, blocker: Any, blocked: Any) -> None:
    await rides.execute_as_owner(
        "INSERT INTO member_blocks VALUES (:blocker, :blocked, now())",
        blocker=blocker.id,
        blocked=blocked.id,
    )


async def test_a_closed_event_does_not_reveal_a_hidden_ride(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id, request_id = await rides.offer(driver), await rides.request(passenger)
    await rides.cancel_event()
    assert await refused(rides.try_book(passenger, offer_id)) == (409, "event-closed")
    await block(rides, driver, passenger)
    assert await refused(rides.try_book(passenger, offer_id)) == (404, "offer-not-found")
    invite = rides.try_invite(driver, request_id, offer_id)
    assert await refused(invite) == (404, "request-not-found")


@pytest.mark.parametrize("driver_blocks", [True, False])
async def test_blocked_pair_looks_like_a_missing_ride(rides: Rides, driver_blocks: bool) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id, request_id = await rides.offer(driver), await rides.request(passenger)
    booking_id = await rides.book(passenger, offer_id)
    await block(rides, *((driver, passenger) if driver_blocks else (passenger, driver)))
    accept = await rides.answer(driver, booking_id, "accept")
    missing = await rides.answer(driver, MISSING, "accept")
    assert problem(accept) == problem(missing) == (404, "booking-not-found")
    invite = rides.try_invite(driver, request_id, offer_id)
    assert await refused(invite) == (404, "request-not-found")
    # A second wrong id does not tell a hidden ride from a missing one.
    for request in (request_id, MISSING):
        invite = rides.try_invite(driver, request, MISSING)
        assert await refused(invite) == (404, "offer-not-found")
    for offer in (offer_id, MISSING):
        seat = rides.try_book(passenger, offer, request_id=MISSING)
        assert await refused(seat) == (404, "offer-not-found")
    assert (await rides.answer(passenger, booking_id, "cancel")).status_code == 200
    assert await refused(rides.try_book(passenger, offer_id)) == (404, "offer-not-found")


async def test_no_ride_with_a_suspended_member(rides: Rides) -> None:
    """Also before the worker has handled `MemberSuspended`."""
    driver, passenger, member = [await rides.member() for _ in range(3)]
    offer_id = await rides.offer(driver)
    booking_id = await rides.book(passenger, offer_id)
    await rides.suspend(passenger)
    assert await refused(rides.answer(driver, booking_id, "accept")) == (404, "booking-not-found")
    assert await refused(rides.answer(passenger, booking_id, "cancel")) == (
        403,
        "member-not-approved",
    )
    assert (await rides.answer(driver, booking_id, "decline")).status_code == 200
    await rides.suspend(driver)
    assert await refused(rides.try_book(member, offer_id)) == (404, "offer-not-found")


async def test_no_ride_with_a_member_who_withdrew_the_location_consent(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    booking_id = await rides.book(passenger, await rides.offer(driver))
    await rides.execute(
        "UPDATE consents SET revoked_at = now() WHERE kind = 'location' AND user_id = :id",
        id=passenger.id,
    )
    assert await refused(rides.answer(driver, booking_id, "accept")) == (404, "booking-not-found")


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/me/location"),
        ("PUT", "/me/location"),
        ("GET", "/me/rides"),
        ("POST", f"/events/{MISSING}/offers"),
        ("POST", f"/events/{MISSING}/requests"),
        ("GET", f"/bookings/{MISSING}"),
        ("POST", f"/bookings/{MISSING}/accept"),
    ],
)
async def test_pending_members_are_kept_out(rides: Rides, method: str, path: str) -> None:
    pending = make_member(rides.clock.now(), MemberStatus.PENDING)
    await rides.add(pending)
    assert await refused(rides.send(method, path, pending)) == (403, "member-not-approved")


async def test_double_tap(rides: Rides) -> None:
    """EC-B7: the key makes a repetition harmless, for a request and for an answer."""
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver)
    first, second = [await rides.try_book(passenger, offer_id, key="tap") for _ in range(2)]
    assert first.json() == second.json()
    path = f"/bookings/{first.json()['id']}/accept"
    accepted, again = [await rides.send("POST", path, driver, key="yes") for _ in range(2)]
    assert accepted.json() == again.json()
    assert again.headers["Idempotency-Replayed"] == "true"
    assert (await rides.published()).count("BookingAccepted") == 1


# --- my rides -------------------------------------------------------------------------------


async def test_my_rides_by_event(rides: Rides) -> None:
    me, driver, passenger = [
        await rides.member(name) for name in ("Eu Mesmo", "Rui Sá", "Bia Reis")
    ]
    later = await rides.new_event(starts_in=timedelta(days=3))
    mine = await rides.offer(me, direction="to_event")
    await rides.book(passenger, mine, seats=2, accompanying_minors=1)
    booked = await rides.book(me, await rides.offer(driver, later), direction="to_event")
    request_id = await rides.request(me, later, direction="from_event")

    page = (await rides.send("GET", "/me/rides", me)).json()
    first, second = page["items"]
    assert [first["event"]["id"], second["event"]["id"]] == [str(rides.event.id), str(later.id)]
    (offer,) = first["offers"]
    assert (offer["id"], first["requests"], first["bookings"]) == (mine, [], [])
    (asked,) = offer["bookings"]
    assert (asked["counterpart"]["first_name"], asked["seats"]) == ("Bia", 2)
    assert asked["pickup_area_point"] == area(PICKUP)
    assert second["offers"] == [], "somebody else's offer is not mine"
    assert [r["id"] for r in second["requests"]] == [request_id]
    assert [b["id"] for b in second["bookings"]] == [booked]
    assert second["bookings"][0]["counterpart"]["first_name"] == "Rui"

    # The other people see their own side only.
    theirs = (await rides.send("GET", "/me/rides", passenger)).json()["items"]
    assert [len(item["offers"]) for item in theirs] == [0]
    assert (await rides.send("GET", "/me/rides", await rides.member())).json() == {
        "items": [],
        "next_cursor": None,
    }


async def test_pickup_area_is_hidden_once_the_ride_is_over(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    booking_id = await rides.accepted(driver, passenger, await rides.offer(driver))

    async def seen(*, past: bool) -> list[Any]:
        booking = (await rides.send("GET", f"/bookings/{booking_id}", driver)).json()
        page = (await rides.send("GET", "/me/rides", driver, past=past)).json()
        return [
            b["pickup_area_point"] for b in (booking, page["items"][0]["offers"][0]["bookings"][0])
        ]

    assert await seen(past=False) == [area(PICKUP)] * 2
    rides.clock.current = rides.event.ends_at + timedelta(hours=23)
    assert await seen(past=True) == [area(PICKUP)] * 2, "the way back"
    rides.clock.current = rides.event.ends_at + timedelta(hours=24)
    assert await seen(past=True) == [None] * 2


async def test_my_rides_pages_and_history(rides: Rides) -> None:
    me = await rides.member()
    events = [rides.event] + [
        await rides.new_event(starts_in=timedelta(days=days)) for days in (2, 3, 100)
    ]
    for event in events:
        await rides.offer(me, event)
    await rides.cancel_event(events[1])

    async def listed(**params: Any) -> tuple[list[str], str | None]:
        page = (await rides.send("GET", "/me/rides", me, **params)).json()
        return [item["event"]["id"] for item in page["items"]], page["next_cursor"]

    ids = [str(event.id) for event in events]
    first, cursor = await listed(limit=1)
    rest, end = await listed(limit=2, cursor=cursor)
    assert (first + rest, end) == ([ids[0], ids[2], ids[3]], None)
    assert await listed(past=True) == ([ids[1]], None)
    rides.clock.advance(timedelta(days=4))
    latest, cursor = await listed(past=True, limit=2)
    oldest, end = await listed(past=True, limit=2, cursor=cursor)
    assert (latest + oldest, end) == ([ids[2], ids[1], ids[0]], None)
    rides.clock.advance(timedelta(days=88, hours=12))
    assert await listed(past=True) == ([ids[2]], None)
    bad = rides.send("GET", "/me/rides", me, cursor="x")
    assert await refused(bad) == (422, "invalid-cursor")


# --- privacy --------------------------------------------------------------------------------


async def test_no_answer_or_message_ever_has_an_exact_point(rides: Rides) -> None:
    """Every endpoint of the context, with known exact points, for each kind of caller."""
    driver, passenger = await rides.member("Marcos Lima"), await rides.member("Ana Souza")

    async def send(method: str, path: str, member: Any, body: Any = None) -> Any:
        """With a key, so that the answer is stored too."""
        response = await rides.send(method, path, member, body, key=str(len(rides.answers)))
        assert response.status_code < 300, response.text
        return response.json() if response.content else None

    for member in (driver, passenger):
        await send("PUT", "/me/location", member, {"point": PICKUP})
        await send("GET", "/me/location", member)
    offer_id = await rides.offer(driver)
    await send("PATCH", f"/offers/{offer_id}", driver, {"origin_point": PICKUP})
    request_id = await rides.request(passenger)
    invited = await send("POST", f"/requests/{request_id}/invite", driver, {"offer_id": offer_id})
    await send("POST", f"/bookings/{invited['id']}/decline", passenger)
    seat = {"direction": "to_event", "seats": 1, "pickup_point": PICKUP}
    booking_id = (await send("POST", f"/offers/{offer_id}/bookings", passenger, seat))["id"]
    await send("POST", f"/bookings/{booking_id}/accept", driver)
    around: dict[str, Any] = area(PICKUP) | {"radius_m": 10_000}
    spare = await rides.member("Rosa Prado")
    await rides.request(spare)
    for searcher, kind in ((passenger, "offers"), (driver, "requests")):
        found = await rides.send(
            "GET", f"/events/{rides.event.id}/{kind}/nearby", searcher, **around
        )
        assert len(found.json()["items"]) == 1, found.text
    for member in (driver, passenger):
        await send("GET", "/me/rides", member)
        await send("GET", f"/bookings/{booking_id}", member)
    await send("POST", f"/bookings/{booking_id}/cancel", driver)
    # A refusal does not repeat what was sent either.
    invalid = rides.send(
        "POST", f"/events/{rides.event.id}/offers", driver, {"origin_point": PICKUP}
    )
    assert await refused(invalid) == (422, "validation-error")

    messages = await rides.scalar("SELECT string_agg(message::text, ' ') FROM pgmq.q_domain_events")
    stored = await rides.scalar(
        "SELECT coalesce(string_agg(response_body::text, ' '), '') FROM idempotency_keys"
    )
    assert len(rides.answers) > 15
    assert "pickup_area_point" in stored
    for text in (*rides.answers, messages, stored):
        for point in (ORIGIN, PICKUP):
            assert str(point["lat"]) not in text
            assert str(point["lng"]) not in text
    # Neither do they identify the other person.
    for answer in rides.answers:
        for member in (driver, passenger):
            assert str(member.id) not in answer
            assert str(member.phone) not in answer
        assert "Lima" not in answer
        assert "Souza" not in answer
        assert "Prado" not in answer
        assert str(spare.id) not in answer


def test_another_person_is_a_first_name_and_a_tile() -> None:
    schemas = create_app().openapi()["components"]["schemas"]
    for name, person in [
        ("BookingRead", "counterpart"),
        ("NearbyOfferPublic", "driver"),
        ("NearbyRequestPublic", "passenger"),
    ]:
        assert person in schemas[name]["required"]
        assert schemas[name]["properties"][person]["$ref"].endswith("/Counterpart")
    shown = schemas["Counterpart"]
    assert set(shown["properties"]) == set(shown["required"]) == {"first_name", "tile"}
    tile = shown["properties"]["tile"]
    assert (tile["type"], tile["minimum"], tile["maximum"]) == ("integer", 0, TILES - 1)


def test_contract_has_an_exact_point_in_the_reveal_to_the_driver_only() -> None:
    """The structural half: what a response schema may contain, at any depth."""
    schema = create_app().openapi()
    schemas = schema["components"]["schemas"]

    def names(node: Any, seen: frozenset[str] = frozenset()) -> set[str]:
        found: set[str] = set()
        if isinstance(node, dict):
            found |= set(node.get("properties", {}))
            reference = str(node.get("$ref", "")).rpartition("/")[2]
            if reference and reference not in seen:
                found |= {reference} | names(schemas[reference], seen | {reference})
        for child in node.values() if isinstance(node, dict) else node:
            if isinstance(child, dict | list):
                found |= names(child, seen)
        return found

    # The member's own blocks name the members that the member chose (CS-010).
    own_blocks = {"BlockRead", "BlockExport"}
    assert {"member_id"} <= set(schemas["BlockRead"]["properties"])
    for name in own_blocks:
        schemas[name] = {"properties": {}}
    in_answers: set[str] = set()
    for path, operations in schema["paths"].items():
        for operation in operations.values():
            if path != "/api/v1/bookings/{booking_id}/reveal":
                in_answers |= names(json.loads(json.dumps(operation["responses"])))
    assert in_answers >= {"BookingRead", "NearbyOffers", "NearbyRequests"}
    assert set(schemas["RevealToDriver"]["properties"]) == {"role", "phone", "pickup_point"}
    assert set(schemas["RevealToPassenger"]["properties"]) == {
        "role",
        "name",
        "phone",
        "vehicle_description",
    }
    points = {name for name in in_answers if "point" in name.lower()}
    assert points == {
        "AreaPoint",
        "VenuePoint",
        "area_point",
        "origin_area_point",
        "pickup_area_point",
        "venue_point",
    }
    assert not in_answers & {"passenger_id", "driver_id", "member_id"}
