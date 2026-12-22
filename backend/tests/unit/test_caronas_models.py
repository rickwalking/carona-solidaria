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
    TRAVEL_WINDOW,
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
    NoShowTooEarlyError,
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
from app.shared.orm import Base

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


# --- late cancellations, no-shows and completion (EC-B8) ------------------------------------

DEPARTURE = NOW + 5 * HOUR


@pytest.mark.parametrize(
    ("hours_before", "late"), [(3, False), (2, False), (1.99, True), (0, True), (-30, True)]
)
def test_leaving_an_accepted_ride_late_is_flagged(hours_before: float, late: bool) -> None:
    offer = make_offer()
    booking = book(offer)
    accept(offer, booking)
    offer.cancel_booking(booking, Party.PASSENGER, DEPARTURE - hours_before * HOUR)
    assert booking.late_cancellation is late


def test_late_flags_only_accepted_bookings_that_count() -> None:
    offer = make_offer()
    pending, accepted, suspended = book(offer), book(offer), book(offer)
    accept(offer, accepted, suspended)
    after = DEPARTURE + HOUR
    offer.cancel_booking(pending, Party.PASSENGER, after)
    offer.cancel_booking(suspended, Party.PASSENGER, after, counts=False)
    offer.cancel_booking(accepted, Party.DRIVER, after)
    assert [b.late_cancellation for b in (pending, suspended, accepted)] == [False, False, True]


@pytest.mark.parametrize(("hours_before", "late"), [(3, False), (1, True), (-1, True)])
def test_a_driver_who_cancels_late_flags_the_accepted_bookings(
    hours_before: int, late: bool
) -> None:
    offer = make_offer()
    pending, accepted = book(offer), book(offer)
    accept(offer, accepted)
    offer.cancel(DEPARTURE - hours_before * HOUR)
    assert statuses(pending, accepted) == ["cancelled_by_driver"] * 2
    assert (pending.late_cancellation, accepted.late_cancellation) == (False, late)


def test_cancellations_that_do_not_count_are_never_late() -> None:
    offer = make_offer()
    booking = book(offer)
    accept(offer, booking)
    offer.cancel(DEPARTURE, counts=False)
    assert booking.late_cancellation is False
    other = make_offer()
    accept(other, closed := book(other))
    other.close(DEPARTURE)  # A cancelled event.
    assert closed.late_cancellation is False


ENDS_AT = DEPARTURE + 3 * HOUR


@pytest.mark.parametrize("by", list(Party))
def test_either_party_marks_the_other_as_missing(by: Party) -> None:
    offer = make_offer()
    booking = book(offer)
    accept(offer, booking)
    assert offer.mark_no_show(booking, by, DEPARTURE, ENDS_AT) is True
    assert (booking.no_show_by, booking.no_show_at) == (by, DEPARTURE)
    assert booking.missing_party is (Party.PASSENGER if by is Party.DRIVER else Party.DRIVER)
    assert booking.status is BookingStatus.ACCEPTED
    assert types(offer)[-1:] == [BookingAccepted]  # The service tells coordinators.


def test_one_no_show_mark_per_booking() -> None:
    offer = make_offer()
    booking = book(offer)
    accept(offer, booking)
    assert offer.mark_no_show(booking, Party.DRIVER, DEPARTURE, ENDS_AT)
    for by in Party:
        assert offer.mark_no_show(booking, by, DEPARTURE + HOUR, ENDS_AT) is False
    assert (booking.no_show_by, booking.no_show_at) == (Party.DRIVER, DEPARTURE)


def test_no_show_window() -> None:
    offer = make_offer()
    booking = book(offer)
    accept(offer, booking)
    assert booking.missing_party is None
    with pytest.raises(NoShowTooEarlyError):
        offer.mark_no_show(booking, Party.DRIVER, DEPARTURE - timedelta(seconds=1), ENDS_AT)
    with pytest.raises(InvalidBookingTransitionError):
        offer.mark_no_show(booking, Party.DRIVER, ENDS_AT + TRAVEL_WINDOW + HOUR, ENDS_AT)
    assert offer.mark_no_show(booking, Party.DRIVER, ENDS_AT + TRAVEL_WINDOW, ENDS_AT)


@pytest.mark.parametrize("status", ["pending", "cancelled", "completed"])
def test_no_show_only_while_accepted(status: str) -> None:
    offer = make_offer()
    booking = book(offer)
    if status != "pending":
        accept(offer, booking)
    if status == "cancelled":
        offer.cancel_booking(booking, Party.PASSENGER, NOW)
    if status == "completed":
        offer.complete()
    with pytest.raises(InvalidBookingTransitionError):
        offer.mark_no_show(booking, Party.DRIVER, DEPARTURE, ENDS_AT)


def test_completion_ends_the_accepted_bookings_and_the_running_offer() -> None:
    offer = make_offer()
    accepted, declined = book(offer), book(offer)
    accept(offer, accepted)
    offer.decline(declined, Party.DRIVER, NOW)
    offer.complete()
    assert statuses(accepted, declined) == ["completed", "declined"]
    assert offer.status is OfferStatus.COMPLETED
    with pytest.raises(InvalidBookingTransitionError):
        offer.cancel_booking(accepted, Party.PASSENGER, NOW)


def test_completion_of_a_cancelled_offer_keeps_it_cancelled() -> None:
    """Cancelled after the event, it kept the rides to the event, which did happen."""
    offer = make_offer()
    there, back = book(offer, TO), book(offer, FROM)
    accept(offer, there, back)
    offer.cancel(ENDS_AT + HOUR, only_way_back=True)
    assert statuses(there, back) == ["accepted", "cancelled_by_driver"]
    offer.complete()
    assert statuses(there, back) == ["completed", "cancelled_by_driver"]
    assert offer.status is OfferStatus.CANCELLED


# --- moderation -----------------------------------------------------------------------------


@pytest.mark.parametrize("make", [make_offer, lambda: make_request(make_offer())])
def test_a_coordinator_hides_notes(make: Callable[[], RideOffer | RideRequest]) -> None:
    ride, coordinator = make(), new_id()
    ride.notes = "Saio da praça"
    assert (ride.notes_hidden, ride.public_notes) == (False, "Saio da praça")
    assert ride.hide_notes(coordinator, NOW) is True
    assert ride.hide_notes(new_id(), NOW + HOUR) is False
    assert (ride.notes_hidden_at, ride.hidden_by) == (NOW, coordinator)
    ride.notes = "Edited by the author"
    assert (ride.notes_hidden, ride.public_notes) == (True, None)
    assert ride.show_notes() is True
    assert ride.show_notes() is False
    assert (ride.notes_hidden_at, ride.hidden_by, ride.public_notes) == (
        None,
        None,
        "Edited by the author",
    )


def test_each_table_names_its_own_hidden_constraint() -> None:
    names = {
        table: {c.name for c in Base.metadata.tables[table].constraints}
        for table in ("ride_offers", "ride_requests")
    }
    for table, found in names.items():
        assert f"ck_{table}_hidden" in found


def test_lateness_is_measured_against_what_was_agreed() -> None:
    """EC-B5 and EC-B8: moving the departure neither dodges nor causes a late cancellation."""
    starts = DEPARTURE + HOUR
    offer = make_offer()
    by_driver, by_passenger, moved_event = book(offer), book(offer), book(offer)
    for booking in (by_driver, by_passenger, moved_event):
        offer.accept(booking, Party.DRIVER, NOW, event_starts_at=starts)
    assert by_driver.agreed_departure_at == DEPARTURE
    edit(offer, departure_at=DEPARTURE + 5 * HOUR, now=NOW)
    now = DEPARTURE - HOUR  # Late for what was agreed, early for the new departure.
    assert offer.is_late(by_driver, Party.DRIVER, now, starts) is True
    assert offer.is_late(by_passenger, Party.PASSENGER, now, starts) is False
    assert offer.is_late(moved_event, Party.DRIVER, now, starts + HOUR) is False
    edit(offer, departure_at=DEPARTURE, now=NOW)
    assert offer.is_late(by_passenger, Party.PASSENGER, now, starts) is True
    # Once the ride has left, leaving it is late whatever moved, and whatever excuse.
    edit(offer, departure_at=DEPARTURE + 5 * HOUR, now=NOW)
    gone = DEPARTURE + timedelta(minutes=1)
    assert offer.is_late(by_passenger, Party.PASSENGER, gone, starts) is True
    assert offer.is_late(moved_event, Party.DRIVER, gone, starts + HOUR) is True
    assert offer.is_late(by_driver, Party.PASSENGER, gone, starts, excused=True) is True
    assert offer.is_late(by_driver, Party.PASSENGER, now, starts, excused=True) is False


def test_a_later_departure_does_not_postpone_the_no_show() -> None:
    offer = make_offer()
    booking = book(offer)
    accept(offer, booking)
    edit(offer, departure_at=DEPARTURE + 5 * HOUR, now=NOW)
    assert offer.departure_of(booking) == DEPARTURE
    assert offer.mark_no_show(booking, Party.PASSENGER, DEPARTURE + HOUR, ENDS_AT + 5 * HOUR)
