"""Rules of the ride aggregates, without a database."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.modules.caronas.events import (
    BookingAccepted,
    BookingCancelled,
    BookingDeclined,
    RideInvited,
    RideOfferCancelled,
    RideOfferChanged,
    RideOfferCreated,
    SeatRequested,
)
from app.modules.caronas.models import (
    AlreadyRequestedError,
    Booking,
    BookingStatus,
    Direction,
    DirectionInUseError,
    DirectionMismatchError,
    InvalidBookingTransitionError,
    InvalidDepartureError,
    LocationChangeLimitError,
    MemberLocation,
    OfferClosedError,
    OfferDepartedError,
    OfferFullError,
    OfferStatus,
    OwnOfferError,
    Party,
    RequestClosedError,
    RequestStatus,
    RideOffer,
    RideRequest,
    SeatsBelowAcceptedError,
    check_departure,
)
from app.modules.caronas.privacy import area_of
from app.shared.geo import GeoPoint
from app.shared.ids import new_id

NOW = datetime(2026, 5, 10, 12, tzinfo=UTC)
HOUR = timedelta(hours=1)
HOME = GeoPoint(-10.51, -50.26)
TO, FROM, BOTH = Direction.TO_EVENT, Direction.FROM_EVENT, Direction.ROUND_TRIP


def make_offer(direction: Direction = BOTH, seats: int = 3) -> RideOffer:
    offer = RideOffer(
        id=new_id(),
        event_id=new_id(),
        driver_id=new_id(),
        is_test=False,
        direction=direction,
        seats_total=seats,
        departure_at=NOW + 5 * HOUR,
        vehicle_description="Gol prata",
        notes=None,
        bookings=[],
    )
    offer.place_origin(HOME)
    offer.publish_offer(NOW)
    offer.pull_events()
    return offer


def make_request(offer: RideOffer, direction: Direction = BOTH, seats: int = 1) -> RideRequest:
    request = RideRequest(
        id=new_id(),
        event_id=offer.event_id,
        passenger_id=new_id(),
        is_test=False,
        direction=direction,
        seats_needed=seats,
        accompanying_minors=seats - 1,
        notes=None,
    )
    request.publish_request(HOME, NOW)
    return request


def book(offer: RideOffer, direction: Direction = TO, seats: int = 1, **options: Any) -> Booking:
    passenger = options.pop("passenger", None) or new_id()
    return offer.request_seat(
        passenger, direction, seats=seats, minors=0, pickup=HOME, now=options.pop("now", NOW)
    )


def accept(offer: RideOffer, *bookings: Booking) -> None:
    for booking in bookings:
        offer.accept(booking, Party.DRIVER, NOW)


def edit(offer: RideOffer, **changes: Any) -> None:
    values: dict[str, Any] = {
        "direction": offer.direction,
        "departure_at": offer.departure_at,
        "seats_total": offer.seats_total,
        "origin": None,
        "now": NOW,
    }
    offer.edit(**(values | changes))


# --- directions ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("one", "other", "common"),
    [
        (BOTH, TO, TO),
        (TO, BOTH, TO),
        (BOTH, BOTH, BOTH),
        (FROM, FROM, FROM),
        (TO, FROM, None),
    ],
)
def test_common_legs(one: Direction, other: Direction, common: Direction | None) -> None:
    assert one.common(other) is common
    assert one.covers(other) is (common is other)


@pytest.mark.parametrize(
    ("direction", "hours", "valid"),
    [
        (TO, -24, True),
        (TO, -25, False),
        (BOTH, 1, True),
        (BOTH, 2, False),
        (FROM, -1, False),
        (FROM, 0, True),
        (FROM, 26, True),
        (FROM, 27, False),
    ],
)
def test_departure_window(direction: Direction, hours: int, valid: bool) -> None:
    """For an event from hour 0 to hour 2."""
    try:
        check_departure(direction, NOW + hours * HOUR, NOW, NOW + 2 * HOUR)
    except InvalidDepartureError:
        assert not valid
    else:
        assert valid


# --- offers -------------------------------------------------------------------------------


def types(ride: RideOffer | RideRequest) -> list[type[object]]:
    return [type(event) for event in ride.pull_events()]


def statuses(*bookings: Booking) -> list[str]:
    return [booking.status.value for booking in bookings]


def test_new_offer() -> None:
    offer = make_offer()
    offer.publish_offer(NOW)
    (event,) = offer.pull_events()
    assert isinstance(event, RideOfferCreated)
    assert event.offer_id == offer.id
    assert offer.status is OfferStatus.OPEN
    assert (offer.origin_point, offer.origin_area_point) == (HOME, area_of(HOME))
    with pytest.raises(InvalidDepartureError):
        offer.publish_offer(offer.departure_at)


def test_offer_is_full_when_its_seats_are_taken() -> None:
    offer = make_offer(seats=3)
    first, second = book(offer, seats=2), book(offer, FROM, seats=1)
    accept(offer, first)
    assert (offer.status, offer.seats_taken) == (OfferStatus.OPEN, 2)
    accept(offer, second)
    assert (offer.status, offer.seats_taken) == (OfferStatus.FULL, 3)
    with pytest.raises(OfferFullError):
        book(offer)
    offer.cancel_booking(first, Party.PASSENGER, NOW)
    assert (offer.status, offer.seats_taken) == (OfferStatus.OPEN, 1)


def test_seats_count_for_the_whole_trip() -> None:
    """One total per offer: seats taken only on the way there are not free on the way back."""
    offer = make_offer(seats=3)
    accept(offer, book(offer, TO, seats=3))
    with pytest.raises(OfferFullError):
        book(offer, FROM, seats=3)


def test_acceptance_cannot_exceed_the_seats() -> None:
    offer = make_offer(seats=2)
    first, second = book(offer, seats=2), book(offer, seats=1)
    accept(offer, first)
    with pytest.raises(OfferFullError):
        accept(offer, second)
    assert second.status is BookingStatus.PENDING


@pytest.mark.parametrize(("offered", "chosen"), [(TO, FROM), (TO, BOTH), (FROM, TO), (FROM, BOTH)])
def test_direct_booking_stays_within_the_offer(offered: Direction, chosen: Direction) -> None:
    with pytest.raises(DirectionMismatchError):
        book(make_offer(offered), chosen)


def test_who_may_book() -> None:
    offer = make_offer()
    with pytest.raises(OwnOfferError):
        book(offer, passenger=offer.driver_id)
    first = book(offer)
    with pytest.raises(AlreadyRequestedError):
        book(offer, FROM, passenger=first.passenger_id)
    offer.cancel_booking(first, Party.PASSENGER, NOW)
    book(offer, passenger=first.passenger_id)


def test_nothing_new_after_the_departure() -> None:
    offer = make_offer()
    booking = book(offer)
    late = offer.departure_at
    refused: list[Callable[[], object]] = [
        lambda: book(offer, now=late),
        lambda: offer.accept(booking, Party.DRIVER, late),
        lambda: edit(offer, now=late),
    ]
    for change in refused:
        with pytest.raises(OfferDepartedError):
            change()
    offer.cancel_booking(booking, Party.PASSENGER, late)


def test_pending_bookings_expire_at_the_departure() -> None:
    offer = make_offer()
    pending, accepted = book(offer), book(offer)
    accept(offer, accepted)
    offer.expire_pending(offer.departure_at - timedelta(seconds=1))
    assert pending.status is BookingStatus.PENDING
    offer.expire_pending(offer.departure_at)
    assert (pending.status, accepted.status) == (BookingStatus.EXPIRED, BookingStatus.ACCEPTED)
    with pytest.raises(InvalidBookingTransitionError):
        accept(offer, pending)


# --- requests and invites -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("offered", "wanted", "legs"), [(BOTH, TO, TO), (FROM, BOTH, FROM), (BOTH, BOTH, BOTH)]
)
def test_booking_from_a_request_takes_the_common_legs(
    offered: Direction, wanted: Direction, legs: Direction
) -> None:
    offer = make_offer(offered)
    request = make_request(offer, wanted, seats=2)
    booking = offer.request_seat_for(request, NOW)
    assert (booking.direction, booking.seats, booking.accompanying_minors) == (legs, 2, 1)
    assert booking.pickup_point is None
    assert booking.pickup_area_point == request.pickup_area_point
    assert types(offer) == [SeatRequested]


def test_booking_from_a_request_without_common_legs() -> None:
    offer = make_offer(TO)
    with pytest.raises(DirectionMismatchError):
        offer.request_seat_for(make_request(offer, FROM), NOW)


def test_invite_may_narrow_the_legs() -> None:
    offer = make_offer(BOTH)
    assert offer.invite(make_request(offer), None, NOW).direction is BOTH
    assert offer.invite(make_request(offer), TO, NOW).direction is TO
    with pytest.raises(DirectionMismatchError):
        offer.invite(make_request(offer, TO), BOTH, NOW)
    with pytest.raises(DirectionMismatchError):
        offer.invite(make_request(offer, TO), FROM, NOW)
    assert types(offer) == [RideInvited, RideInvited]


def test_only_open_requests_are_booked() -> None:
    offer = make_offer()
    matched, cancelled = make_request(offer), make_request(offer)
    matched.mark_matched()
    cancelled.cancel()
    assert (matched.status, cancelled.status) == (RequestStatus.MATCHED, RequestStatus.CANCELLED)
    for request in (matched, cancelled):
        with pytest.raises(RequestClosedError):
            offer.invite(request, None, NOW)
        with pytest.raises(RequestClosedError):
            request.cancel()


# --- answers ----------------------------------------------------------------------------------


@pytest.mark.parametrize("act", [RideOffer.accept, RideOffer.decline])
def test_only_the_other_party_answers(
    act: Callable[[RideOffer, Booking, Party, datetime], None],
) -> None:
    offer = make_offer()
    asked, invited = book(offer), offer.invite(make_request(offer), None, NOW)
    with pytest.raises(InvalidBookingTransitionError):
        act(offer, asked, Party.PASSENGER, NOW)
    with pytest.raises(InvalidBookingTransitionError):
        act(offer, invited, Party.DRIVER, NOW)
    act(offer, asked, Party.DRIVER, NOW)
    act(offer, invited, Party.PASSENGER, NOW)
    assert asked.decided_at == invited.decided_at == NOW
    with pytest.raises(InvalidBookingTransitionError):
        act(offer, asked, Party.DRIVER, NOW)


@pytest.mark.parametrize(
    ("by", "status"),
    [
        (Party.DRIVER, BookingStatus.CANCELLED_BY_DRIVER),
        (Party.PASSENGER, BookingStatus.CANCELLED_BY_PASSENGER),
    ],
)
def test_either_party_leaves(by: Party, status: BookingStatus) -> None:
    offer = make_offer()
    pending, accepted = book(offer), book(offer)
    accept(offer, accepted)
    offer.pull_events()
    for booking in (pending, accepted):
        offer.cancel_booking(booking, by, NOW)
        assert (booking.status, booking.cancelled_at) == (status, NOW)
        with pytest.raises(InvalidBookingTransitionError):
            offer.cancel_booking(booking, by, NOW)
    assert types(offer) == [BookingCancelled, BookingCancelled]


def test_events_of_the_answers() -> None:
    offer = make_offer()
    first, second = book(offer), book(offer)
    offer.pull_events()
    offer.accept(first, Party.DRIVER, NOW)
    offer.decline(second, Party.DRIVER, NOW)
    assert types(offer) == [BookingAccepted, BookingDeclined]


def test_withdraw_only_overlapping_pending_bookings_of_the_passenger() -> None:
    offer = make_offer()
    mine, theirs = book(offer, TO), book(offer, TO)
    offer.withdraw(mine.passenger_id, FROM, NOW)
    assert statuses(mine, theirs) == ["pending", "pending"]
    offer.withdraw(mine.passenger_id, BOTH, NOW)
    assert statuses(mine, theirs) == ["cancelled_by_passenger", "pending"]


# --- editing and cancelling an offer ------------------------------------------------------------


def test_edit_respects_the_bookings() -> None:
    offer = make_offer(BOTH, seats=3)
    accept(offer, book(offer, TO, seats=2))
    book(offer, FROM)
    with pytest.raises(DirectionInUseError):
        edit(offer, direction=TO)
    with pytest.raises(SeatsBelowAcceptedError):
        edit(offer, seats_total=1)
    with pytest.raises(InvalidDepartureError):
        edit(offer, departure_at=NOW)
    for seats, status in ((2, OfferStatus.FULL), (4, OfferStatus.OPEN)):
        edit(offer, seats_total=seats)
        assert offer.status is status


def test_passengers_hear_of_a_new_time_or_origin() -> None:
    offer = make_offer()
    later, elsewhere = offer.departure_at + HOUR, GeoPoint(-10.52, -50.27)
    book(offer)
    offer.pull_events()
    edit(offer, departure_at=later)
    assert types(offer) == [], "nobody was accepted yet"
    accept(offer, *offer.bookings)
    offer.pull_events()
    edit(offer, seats_total=5, origin=HOME)
    assert types(offer) == [], "nothing moved"
    edit(offer, departure_at=later + HOUR)
    edit(offer, origin=elsewhere)
    assert types(offer) == [RideOfferChanged, RideOfferChanged]
    assert offer.origin_area_point == area_of(elsewhere)


def test_cancelled_offer_takes_its_bookings_with_it() -> None:
    offer = make_offer()
    pending, accepted, declined = book(offer), book(offer), book(offer)
    accept(offer, accepted)
    offer.decline(declined, Party.DRIVER, NOW)
    offer.pull_events()
    offer.cancel(NOW + HOUR)
    assert types(offer) == [RideOfferCancelled]
    assert offer.status is OfferStatus.CANCELLED
    assert {pending.status, accepted.status} == {BookingStatus.CANCELLED_BY_DRIVER}
    assert pending.cancelled_at == accepted.cancelled_at == offer.cancelled_at == NOW + HOUR
    assert declined.status is BookingStatus.DECLINED
    refused: list[Callable[[], object]] = [
        lambda: offer.cancel(NOW),
        lambda: book(offer),
        lambda: edit(offer),
    ]
    for change in refused:
        with pytest.raises(OfferClosedError):
            change()


# --- saved location -------------------------------------------------------------------------------


def test_three_changes_a_day() -> None:
    location = MemberLocation(changes=0, changed_on=NOW.date())
    points = [GeoPoint(-10.5 - i / 100, -50.2) for i in range(4)]
    for left, point in zip((2, 1, 0), points, strict=False):
        location.move(point, NOW)
        assert location.changes_left(NOW) == left
    location.move(points[2], NOW)  # The same place is not a change.
    with pytest.raises(LocationChangeLimitError):
        location.move(points[3], NOW)
    assert (location.point, location.area_point) == (points[2], area_of(points[2]))


def test_the_day_is_the_local_one() -> None:
    before_midnight = datetime(2026, 5, 11, 2, 59, tzinfo=UTC)
    location = MemberLocation(changes=3, changed_on=before_midnight.date() - timedelta(days=1))
    assert location.changes_left(before_midnight) == 0
    assert location.changes_left(before_midnight + timedelta(minutes=1)) == 3
