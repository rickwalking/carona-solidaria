"""Caronas aggregates: RideOffer (with its bookings), RideRequest and MemberLocation."""

import uuid
from collections.abc import Callable, Iterable
from datetime import date, datetime, timedelta
from enum import StrEnum
from http import HTTPStatus
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    UniqueConstraint,
    false,
    text,
)
from sqlalchemy.dialects.postgresql import INT4RANGE, ExcludeConstraint, Range
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator

from app.core.errors import AppError
from app.modules.caronas.events import (
    BookingAccepted,
    BookingCancelled,
    BookingDeclined,
    RideInvited,
    RideOfferCancelled,
    RideOfferChanged,
    RideOfferCreated,
    RideRequestCreated,
    SeatRequested,
)
from app.modules.caronas.privacy import area_of
from app.shared.clock import local_date
from app.shared.events import RecordsEvents
from app.shared.geo import GeoPoint, GeoPointType
from app.shared.ids import new_id
from app.shared.orm import Base, UUIDPrimaryKey

MAX_SEATS = 8
LOCATION_CHANGES_PER_DAY = 3
NEARBY_CALLS_PER_DAY = 200
# How long before the event people may leave for it, and how long after it they may return.
TRAVEL_WINDOW = timedelta(hours=24)
# Leaving an accepted ride less than this before its departure, or after it, is late (EC-B8).
LATE_CANCELLATION_WINDOW = timedelta(hours=2)
# Coordinators hear of a member marked as missing this many times within the period (EC-B8).
NO_SHOW_ALERT = 2
NO_SHOW_PERIOD = timedelta(days=90)


class OfferFullError(AppError):
    status = HTTPStatus.CONFLICT
    code = "offer-full"


class OfferClosedError(AppError):
    """Cancelled or completed."""

    status = HTTPStatus.CONFLICT
    code = "offer-closed"


class OfferDepartedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "offer-departed"


class OwnOfferError(AppError):
    status = HTTPStatus.CONFLICT
    code = "own-offer"


class AlreadyRequestedError(AppError):
    """There is an active booking on this offer, or an open request for this leg, already."""

    status = HTTPStatus.CONFLICT
    code = "already-requested"


class RequestClosedError(AppError):
    """Matched or cancelled."""

    status = HTTPStatus.CONFLICT
    code = "request-closed"


class InvalidBookingTransitionError(AppError):
    """The booking has moved on, or it is the other party's turn to answer."""

    status = HTTPStatus.CONFLICT
    code = "invalid-booking-transition"


class SeatsBelowAcceptedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "seats-below-accepted"


class DirectionInUseError(AppError):
    """An active booking needs a leg that the new direction leaves out."""

    status = HTTPStatus.CONFLICT
    code = "direction-in-use"


class DirectionMismatchError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "direction-mismatch"


class InvalidDepartureError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "invalid-departure"


class NoShowTooEarlyError(AppError):
    """Nobody can be missing before the departure."""

    status = HTTPStatus.CONFLICT
    code = "no-show-too-early"


class LocationRequiredError(AppError):
    status = HTTPStatus.CONFLICT
    code = "location-required"


class LocationChangeLimitError(AppError):
    status = HTTPStatus.TOO_MANY_REQUESTS
    code = "location-change-limit"


class NearbyLimitError(AppError):
    status = HTTPStatus.TOO_MANY_REQUESTS
    code = "nearby-limit"


class Direction(StrEnum):
    """Which legs of the trip: to the event, back from it, or both."""

    TO_EVENT = "to_event"
    FROM_EVENT = "from_event"
    ROUND_TRIP = "round_trip"

    @property
    def legs(self) -> frozenset[int]:
        return _LEGS[self]

    def common(self, other: Direction) -> Direction | None:
        """The legs that both have."""
        shared = self.legs & other.legs
        return next((d for d in Direction if d.legs == shared), None)

    def covers(self, other: Direction) -> bool:
        return self.legs >= other.legs

    @property
    def has_way_back(self) -> bool:
        return self is not Direction.TO_EVENT


_LEGS = {
    Direction.TO_EVENT: frozenset({0}),
    Direction.FROM_EVENT: frozenset({1}),
    Direction.ROUND_TRIP: frozenset({0, 1}),
}


class LegsType(TypeDecorator[Direction]):
    """A direction as the range of its legs: `[0,1)`, `[1,2)` or `[0,2)`, so that Postgres
    can tell when two of them overlap."""

    impl = INT4RANGE
    cache_ok = True

    def process_bind_param(self, value: Direction | None, dialect: Dialect) -> Any:
        return None if value is None else Range(min(value.legs), max(value.legs) + 1)

    def process_result_value(self, value: Any, dialect: Dialect) -> Direction | None:
        if value is None:
            return None
        return next(d for d in Direction if d.legs == set(range(value.lower, value.upper)))


class OfferStatus(StrEnum):
    OPEN = "open"
    FULL = "full"
    CANCELLED = "cancelled"
    COMPLETED = "completed"


class RequestStatus(StrEnum):
    OPEN = "open"
    MATCHED = "matched"
    CANCELLED = "cancelled"


class BookingStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    DECLINED = "declined"
    EXPIRED = "expired"
    CANCELLED_BY_DRIVER = "cancelled_by_driver"
    CANCELLED_BY_PASSENGER = "cancelled_by_passenger"
    COMPLETED = "completed"


class Party(StrEnum):
    DRIVER = "driver"
    PASSENGER = "passenger"


class CommitmentKind(StrEnum):
    DRIVING = "driving"
    RIDING = "riding"


RUNNING = frozenset({OfferStatus.OPEN, OfferStatus.FULL})
ACTIVE = frozenset({BookingStatus.PENDING, BookingStatus.ACCEPTED})


def _enum(enum: type[StrEnum], name: str) -> Enum:
    return Enum(enum, name=name, values_callable=lambda e: [member.value for member in e])


def _party(column: str) -> tuple[ForeignKeyConstraint, ForeignKeyConstraint]:
    """The event and the member belong to the row's cohort, so neither can be of the other
    cohort (tests, reviewers) than the rest of the ride."""
    return (
        ForeignKeyConstraint(
            ["event_id", "is_test"], ["church_events.id", "church_events.is_test"]
        ),
        ForeignKeyConstraint([column, "is_test"], ["users.id", "users.is_test"]),
    )


def _seats(column: str) -> tuple[CheckConstraint, CheckConstraint]:
    return (
        CheckConstraint(f"{column} BETWEEN 1 AND {MAX_SEATS}", name="seats"),
        # One of the seats is the adult's.
        CheckConstraint(f"accompanying_minors BETWEEN 0 AND {column} - 1", name="minors"),
    )


def fits_event(
    direction: Direction, departure_at: datetime, starts_at: datetime, ends_at: datetime
) -> bool:
    """An offer leaves for the event before it ends, or back from it once it has started."""
    if direction is Direction.FROM_EVENT:
        return starts_at <= departure_at <= ends_at + TRAVEL_WINDOW
    return starts_at - TRAVEL_WINDOW <= departure_at < ends_at


def check_departure(
    direction: Direction, departure_at: datetime, starts_at: datetime, ends_at: datetime
) -> None:
    if not fits_event(direction, departure_at, starts_at, ends_at):
        raise InvalidDepartureError


class HidableNotes:
    """Notes that other members read, which a coordinator may hide (moderation). Hidden notes
    stay hidden when their author edits them, until a coordinator shows them again."""

    notes: Mapped[str | None]
    notes_hidden_at: Mapped[datetime | None]

    # The coordinator who hid them.
    hidden_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    @property
    def notes_hidden(self) -> bool:
        return self.notes_hidden_at is not None

    @property
    def public_notes(self) -> str | None:
        """What other members may read."""
        return None if self.notes_hidden else self.notes

    def hide_notes(self, by: uuid.UUID, now: datetime) -> bool:
        """False if they were hidden already."""
        if self.notes_hidden:
            return False
        self.notes_hidden_at, self.hidden_by = now, by
        return True

    def show_notes(self) -> bool:
        """False if they were not hidden."""
        if not self.notes_hidden:
            return False
        self.notes_hidden_at = self.hidden_by = None
        return True


def _hidden() -> CheckConstraint:
    """One per table: a shared object would get the name of the first table."""
    return CheckConstraint("num_nonnulls(notes_hidden_at, hidden_by) IN (0, 2)", name="hidden")


class Booking(UUIDPrimaryKey, Base):
    """The match between an offer and a passenger. Only its `RideOffer` changes it."""

    __tablename__ = "bookings"
    __table_args__ = (
        *_party("passenger_id"),
        # The event can never be another one than the offer's or the request's.
        ForeignKeyConstraint(["offer_id", "event_id"], ["ride_offers.id", "ride_offers.event_id"]),
        ForeignKeyConstraint(
            ["request_id", "event_id", "passenger_id"],
            ["ride_requests.id", "ride_requests.event_id", "ride_requests.passenger_id"],
        ),
        *_seats("seats"),
        CheckConstraint("request_id IS NULL OR pickup_point IS NULL", name="pickup"),
        Index(
            "uq_bookings_active",
            "offer_id",
            "passenger_id",
            unique=True,
            postgresql_where=text("status IN ('pending', 'accepted')"),
        ),
        Index(None, "passenger_id"),
        Index(None, "request_id"),
    )

    offer_id: Mapped[uuid.UUID]
    event_id: Mapped[uuid.UUID]
    passenger_id: Mapped[uuid.UUID]
    request_id: Mapped[uuid.UUID | None]
    is_test: Mapped[bool]
    # The legs it takes, which may be fewer than the offer's.
    direction: Mapped[Direction] = mapped_column("legs", LegsType)
    # Everybody who travels, children included.
    seats: Mapped[int]
    accompanying_minors: Mapped[int]
    # Private, for the reveal only, and null once that is over. Only on direct bookings: the
    # others use their request's.
    pickup_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    # For the driver, while they may answer or serve the booking.
    pickup_area_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    status: Mapped[BookingStatus] = mapped_column(_enum(BookingStatus, "booking_status"))
    initiated_by: Mapped[Party] = mapped_column(_enum(Party, "booking_party"))
    created_at: Mapped[datetime]
    decided_at: Mapped[datetime | None]
    cancelled_at: Mapped[datetime | None]
    # For coordinators only, like the no-shows: members never see either (EC-B8).
    late_cancellation: Mapped[bool] = mapped_column(default=False, server_default=false())
    # The party that marked the other one as missing.
    no_show_by: Mapped[Party | None] = mapped_column(_enum(Party, "booking_party"))
    no_show_at: Mapped[datetime | None]
    # What was agreed at the acceptance. A late cancellation is measured against it, so moving
    # the departure or the event afterwards neither dodges nor causes one (EC-B5, EC-B8).
    agreed_departure_at: Mapped[datetime | None]
    agreed_event_starts_at: Mapped[datetime | None]
    # A block ended this accepted ride after its departure: for coordinators only, in place of
    # a no-show or a late cancellation that the block made impossible (CS-010).
    ended_by_block_at: Mapped[datetime | None]

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE

    def cancel(self, by: Party, now: datetime, *, late: bool = False) -> None:
        """`late` flags an accepted booking that its party left late."""
        self.late_cancellation = self.late_cancellation or (
            late and self.status is BookingStatus.ACCEPTED
        )
        self.status = (
            BookingStatus.CANCELLED_BY_DRIVER
            if by is Party.DRIVER
            else BookingStatus.CANCELLED_BY_PASSENGER
        )
        self.cancelled_at = now

    @property
    def missing_party(self) -> Party | None:
        """Who was marked as a no-show."""
        if self.no_show_by is None:
            return None
        return Party.PASSENGER if self.no_show_by is Party.DRIVER else Party.DRIVER


class RideOffer(HidableNotes, RecordsEvents, UUIDPrimaryKey, Base):
    """A member drives to an event. Load it with `FOR UPDATE` before changing it."""

    __tablename__ = "ride_offers"
    __table_args__ = (
        # Target of the composite foreign key of the bookings.
        UniqueConstraint("id", "event_id"),
        *_party("driver_id"),
        CheckConstraint(f"seats_total BETWEEN 1 AND {MAX_SEATS}", name="seats"),
        _hidden(),
        Index(None, "event_id"),
        Index(None, "driver_id"),
        Index(None, "origin_area_point", postgresql_using="gist"),
    )

    event_id: Mapped[uuid.UUID]
    driver_id: Mapped[uuid.UUID]
    is_test: Mapped[bool]
    direction: Mapped[Direction] = mapped_column(_enum(Direction, "ride_direction"))
    # Private, and never revealed to anybody.
    origin_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    # Null only after the driver's account was purged. The same goes for the other areas.
    origin_area_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    seats_total: Mapped[int]
    departure_at: Mapped[datetime]
    # When the driver last changed it. A reminder whose time had passed by then is not sent.
    departure_changed_at: Mapped[datetime | None]
    # Shown to accepted passengers only.
    vehicle_description: Mapped[str]
    status: Mapped[OfferStatus] = mapped_column(_enum(OfferStatus, "offer_status"))
    created_at: Mapped[datetime]
    cancelled_at: Mapped[datetime | None]

    bookings: Mapped[list[Booking]] = relationship(
        lazy="selectin", order_by=(Booking.created_at, Booking.id)
    )

    def publish_offer(self, now: datetime) -> None:
        """Open a new offer."""
        self._check_future(self.departure_at, now)
        self.status, self.created_at = OfferStatus.OPEN, now
        self.record_event(RideOfferCreated(offer_id=self.id))

    def place_origin(self, origin: GeoPoint) -> None:
        self.origin_point, self.origin_area_point = origin, area_of(origin)

    def copy_origin(self, other: RideOffer) -> None:
        """Once the exact point of `other` has expired, its area alone: that is all that others
        ever see, and no exact point is made up."""
        self.origin_point, self.origin_area_point = other.origin_point, other.origin_area_point

    def departure_for(
        self, starts_at: datetime, *, other_starts_at: datetime, other_ends_at: datetime
    ) -> datetime:
        """When a copy for the other event leaves. This offer is for the event that starts at
        `starts_at`. The way there keeps its distance to the start. A way back alone has no time
        of its own: people go home when the event is over, also if this one was moved."""
        if self.direction is Direction.FROM_EVENT:
            return other_ends_at
        return other_starts_at + (self.departure_at - starts_at)

    def leaves_at(self, direction: Direction, event_ends_at: datetime) -> datetime:
        """When somebody leaves who takes these legs of the offer. `departure_at` is the way
        there; whoever only comes back leaves when the event is over."""
        return event_ends_at if direction is Direction.FROM_EVENT else self.departure_at

    # --- seats --------------------------------------------------------------------------

    @property
    def seats_taken(self) -> int:
        return sum(b.seats for b in self.bookings if b.status is BookingStatus.ACCEPTED)

    def _check_room(self, seats: int) -> None:
        """The one capacity rule: a seat is taken for the whole trip, whatever the legs."""
        if self.seats_taken + seats > self.seats_total:
            raise OfferFullError

    def _update_status(self) -> None:
        if self.status in RUNNING:
            is_full = self.seats_taken >= self.seats_total
            self.status = OfferStatus.FULL if is_full else OfferStatus.OPEN

    # --- bookings -----------------------------------------------------------------------

    def request_seat(
        self,
        passenger_id: uuid.UUID,
        direction: Direction,
        *,
        seats: int,
        minors: int,
        pickup: GeoPoint,
        now: datetime,
    ) -> Booking:
        """The passenger books directly, for some or all of the offer's legs."""
        booking = Booking(
            passenger_id=passenger_id,
            request_id=None,
            direction=direction,
            seats=seats,
            accompanying_minors=minors,
            pickup_point=pickup,
            pickup_area_point=area_of(pickup),
            initiated_by=Party.PASSENGER,
        )
        self._add(booking, now)
        self.record_event(SeatRequested(booking_id=booking.id))
        return booking

    def request_seat_for(self, request: RideRequest, now: datetime) -> Booking:
        """The passenger books from their own open request, for the legs both have."""
        booking = self._book_request(request, None, Party.PASSENGER, now)
        self.record_event(SeatRequested(booking_id=booking.id))
        return booking

    def invite(self, request: RideRequest, direction: Direction | None, now: datetime) -> Booking:
        """The driver offers a seat to a request, for the legs both have or some of them."""
        booking = self._book_request(request, direction, Party.DRIVER, now)
        self.record_event(RideInvited(booking_id=booking.id))
        return booking

    def _book_request(
        self, request: RideRequest, direction: Direction | None, by: Party, now: datetime
    ) -> Booking:
        request.check_open()
        common = self.direction.common(request.direction)
        if common is None or not common.covers(direction or common):
            raise DirectionMismatchError
        booking = Booking(
            passenger_id=request.passenger_id,
            request_id=request.id,
            direction=direction or common,
            seats=request.seats_needed,
            accompanying_minors=request.accompanying_minors,
            pickup_point=None,
            pickup_area_point=request.pickup_area_point,
            initiated_by=by,
        )
        self._add(booking, now)
        return booking

    def _add(self, booking: Booking, now: datetime) -> None:
        if booking.passenger_id == self.driver_id:
            raise OwnOfferError
        self._check_running(now)
        if not self.direction.covers(booking.direction):
            raise DirectionMismatchError
        if any(b.is_active and b.passenger_id == booking.passenger_id for b in self.bookings):
            raise AlreadyRequestedError
        self._check_room(booking.seats)
        booking.id, booking.created_at = new_id(), now
        booking.offer_id, booking.event_id, booking.is_test = self.id, self.event_id, self.is_test
        booking.status, booking.late_cancellation = BookingStatus.PENDING, False
        self.bookings.append(booking)

    def accept(
        self, booking: Booking, by: Party, now: datetime, *, event_starts_at: datetime | None = None
    ) -> None:
        self._check_answer(booking, by)
        self._check_running(now)
        self._check_room(booking.seats)
        booking.status, booking.decided_at = BookingStatus.ACCEPTED, now
        booking.agreed_departure_at = self.departure_at
        booking.agreed_event_starts_at = event_starts_at
        self._update_status()
        self.record_event(BookingAccepted(booking_id=booking.id))

    def decline(self, booking: Booking, by: Party, now: datetime) -> None:
        self._check_answer(booking, by)
        booking.status, booking.decided_at = BookingStatus.DECLINED, now
        self.record_event(BookingDeclined(booking_id=booking.id))

    def cancel_booking(
        self,
        booking: Booking,
        by: Party,
        now: datetime,
        *,
        counts: bool = True,
        excused: bool = False,
        by_block: bool = False,
        event_starts_at: datetime | None = None,
    ) -> None:
        """Either party leaves, before or after the acceptance. Unless it does not `count`
        (the member was suspended or left the app), leaving an accepted ride late is flagged.
        `excused` (a block between the two) spares only a cancellation before the departure.
        `event_starts_at` is the event's start now."""
        if not booking.is_active:
            raise InvalidBookingTransitionError
        late = self.is_late(booking, by, now, event_starts_at, excused=excused)
        has_left = booking.status is BookingStatus.ACCEPTED and now >= self.departure_of(booking)
        if by_block and has_left:
            booking.ended_by_block_at = now
        booking.cancel(by, now, late=counts and late)
        self._update_status()
        self.record_event(BookingCancelled(booking_id=booking.id))

    def is_late(
        self,
        booking: Booking,
        by: Party,
        now: datetime,
        event_starts_at: datetime | None,
        *,
        excused: bool = False,
    ) -> bool:
        """Leaving an accepted ride close to its departure, or after it, so that cancelling
        cannot dodge a no-show (EC-B8). The departure is the earlier of the agreed and the
        current one. Once it has passed, leaving is always late. Before it, a passenger whose
        driver moved the departure, anybody whose event moved (EC-B5), and an `excused` member
        leave without a flag."""
        if booking.status is not BookingStatus.ACCEPTED:
            return False
        agreed = booking.agreed_departure_at or self.departure_at
        departure = self.departure_of(booking)
        if now >= departure:
            return True
        agreed_start = booking.agreed_event_starts_at
        moved_event = (
            None not in (agreed_start, event_starts_at) and agreed_start != event_starts_at
        )
        moved_departure = by is Party.PASSENGER and agreed != self.departure_at
        if excused or moved_event or moved_departure:
            return False
        return now > departure - LATE_CANCELLATION_WINDOW

    def departure_of(self, booking: Booking) -> datetime:
        """The earlier of the departure agreed at the acceptance and the current one: moving it
        later cannot postpone a no-show or a late cancellation."""
        return min(booking.agreed_departure_at or self.departure_at, self.departure_at)

    def mark_no_show(self, booking: Booking, by: Party, now: datetime, ends_at: datetime) -> bool:
        """`by` says that the other party of an accepted booking did not come, from the
        departure until `TRAVEL_WINDOW` after the event's end. One mark per booking: False if
        there is one already, from either party, and nothing changes."""
        if booking.status is not BookingStatus.ACCEPTED or now > ends_at + TRAVEL_WINDOW:
            raise InvalidBookingTransitionError
        if now < self.departure_of(booking):
            raise NoShowTooEarlyError
        if booking.no_show_by is not None:
            return False
        booking.no_show_by, booking.no_show_at = by, now
        return True

    def complete(self) -> None:
        """The no-show window is over (EC-B8): its accepted bookings are done, whatever the
        offer's status, and a running offer with them. `completed` is terminal."""
        for booking in self.bookings:
            if booking.status is BookingStatus.ACCEPTED:
                booking.status = BookingStatus.COMPLETED
        if self.status in RUNNING:
            self.status = OfferStatus.COMPLETED

    def withdraw(self, passenger_id: uuid.UUID, direction: Direction, now: datetime) -> None:
        """The passenger found another ride for these legs (EC-B2)."""
        for booking in self.bookings:
            if (
                booking.passenger_id == passenger_id
                and booking.status is BookingStatus.PENDING
                and booking.direction.common(direction)
            ):
                self.cancel_booking(booking, Party.PASSENGER, now)

    def expire_pending(self, now: datetime) -> None:
        """Nobody answered before the departure (EC-B3)."""
        if self.departure_at > now:
            return
        for booking in self.bookings:
            if booking.status is BookingStatus.PENDING:
                booking.status = BookingStatus.EXPIRED

    @staticmethod
    def _check_answer(booking: Booking, by: Party) -> None:
        if booking.status is not BookingStatus.PENDING or booking.initiated_by is by:
            raise InvalidBookingTransitionError

    # --- the offer itself ---------------------------------------------------------------

    def edit(
        self,
        *,
        direction: Direction,
        departure_at: datetime,
        seats_total: int,
        origin: GeoPoint | None,
        now: datetime,
    ) -> None:
        """Without an `origin`, it stays. The caller has checked the departure against the
        event."""
        self._check_running(now)
        active = [booking for booking in self.bookings if booking.is_active]
        if any(not direction.covers(booking.direction) for booking in active):
            raise DirectionInUseError
        if seats_total < self.seats_taken:
            raise SeatsBelowAcceptedError
        self._check_future(departure_at, now)
        moved = departure_at != self.departure_at or origin not in (None, self.origin_point)
        if (direction, departure_at) != (self.direction, self.departure_at):
            self.departure_changed_at = now
        self.direction, self.departure_at = direction, departure_at
        self.seats_total = seats_total
        if origin is not None:
            self.place_origin(origin)
        self._update_status()
        if moved and self.seats_taken:
            self.record_event(RideOfferChanged(offer_id=self.id))

    def cancel(
        self,
        now: datetime,
        *,
        only_way_back: bool = False,
        counts: bool = True,
        event_starts_at: datetime | None = None,
    ) -> None:
        """The driver's accepted bookings that end late are flagged, unless it does not
        `count` (see `cancel_booking`)."""
        self._check_not_closed()

        def late(booking: Booking) -> bool:
            return counts and self.is_late(booking, Party.DRIVER, now, event_starts_at)

        self.close(now, only_way_back=only_way_back, late=late)
        self.record_event(RideOfferCancelled(offer_id=self.id))

    def close(
        self,
        now: datetime,
        *,
        only_way_back: bool = False,
        late: Callable[[Booking], bool] | None = None,
    ) -> None:
        """End the offer and its active bookings, without an event of its own. With
        `only_way_back`, the accepted rides to the event have happened, and stay."""
        for booking in self.bookings:
            happened = booking.status is BookingStatus.ACCEPTED and (
                only_way_back and booking.direction is Direction.TO_EVENT
            )
            if booking.is_active and not happened:
                booking.cancel(Party.DRIVER, now, late=late is not None and late(booking))
        self.status, self.cancelled_at = OfferStatus.CANCELLED, now

    def _check_not_closed(self) -> None:
        if self.status not in RUNNING:
            raise OfferClosedError

    def _check_running(self, now: datetime) -> None:
        self._check_not_closed()
        if self.departure_at <= now:
            raise OfferDepartedError

    @staticmethod
    def _check_future(departure_at: datetime, now: datetime) -> None:
        if departure_at <= now:
            raise InvalidDepartureError


class RideRequest(HidableNotes, RecordsEvents, UUIDPrimaryKey, Base):
    """A member needs a ride to an event."""

    __tablename__ = "ride_requests"
    __table_args__ = (
        # Target of the composite foreign key of the bookings.
        UniqueConstraint("id", "event_id", "passenger_id"),
        *_party("passenger_id"),
        *_seats("seats_needed"),
        CheckConstraint("legs = ride_direction_legs(direction)", name="legs"),
        _hidden(),
        ExcludeConstraint(
            ("event_id", "="),
            ("passenger_id", "="),
            ("legs", "&&"),
            name="ex_ride_requests_open",
            using="gist",
            where=text("status = 'open'"),
        ),
        Index(None, "passenger_id"),
        Index(None, "pickup_area_point", postgresql_using="gist"),
    )

    event_id: Mapped[uuid.UUID]
    passenger_id: Mapped[uuid.UUID]
    is_test: Mapped[bool]
    direction: Mapped[Direction] = mapped_column(_enum(Direction, "ride_direction"))
    # The same as `direction`, for the exclusion constraint.
    legs: Mapped[Direction] = mapped_column(LegsType)
    # Private.
    pickup_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    pickup_area_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    # Everybody who travels, children included.
    seats_needed: Mapped[int]
    accompanying_minors: Mapped[int]
    status: Mapped[RequestStatus] = mapped_column(_enum(RequestStatus, "request_status"))
    created_at: Mapped[datetime]

    def publish_request(self, pickup: GeoPoint, now: datetime) -> None:
        """Open a new request."""
        self.legs = self.direction
        self.pickup_point, self.pickup_area_point = pickup, area_of(pickup)
        self.status, self.created_at = RequestStatus.OPEN, now
        self.record_event(RideRequestCreated(request_id=self.id))

    def check_open(self) -> None:
        if self.status is not RequestStatus.OPEN:
            raise RequestClosedError

    def mark_matched(self) -> None:
        self.check_open()
        self.status = RequestStatus.MATCHED

    def cancel(self) -> None:
        self.check_open()
        self.status = RequestStatus.CANCELLED


class EventCommitment(UUIDPrimaryKey, Base):
    """A member drives or rides a leg of an event, once at most. Triggers on offers and
    bookings maintain it, and the application can only read it (ADR 0011)."""

    __tablename__ = "event_commitments"
    __table_args__ = (
        CheckConstraint("num_nonnulls(offer_id, booking_id) = 1", name="source"),
        ExcludeConstraint(
            ("event_id", "="),
            ("member_id", "="),
            ("legs", "&&"),
            name="ex_event_commitments_leg",
            using="gist",
        ),
    )

    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("church_events.id"))
    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    legs: Mapped[Direction] = mapped_column(LegsType)
    kind: Mapped[CommitmentKind] = mapped_column(_enum(CommitmentKind, "commitment_kind"))
    offer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("ride_offers.id", ondelete="CASCADE"), unique=True
    )
    booking_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("bookings.id", ondelete="CASCADE"), unique=True
    )


class MemberLocation(Base):
    """Where a member usually leaves from. Only the area is ever shown, and only to them."""

    __tablename__ = "member_locations"
    __table_args__ = (
        CheckConstraint("num_nonnulls(point, area_point) IN (0, 2)", name="area"),
        CheckConstraint(f"changes BETWEEN 0 AND {LOCATION_CHANGES_PER_DAY}", name="changes"),
    )

    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    # Private. Null before the first change, and again after a purge.
    point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    area_point: Mapped[GeoPoint | None] = mapped_column(GeoPointType)
    # How many times it changed on that day.
    changed_on: Mapped[date]
    changes: Mapped[int]

    def changes_left(self, now: datetime) -> int:
        used = self.changes if self.changed_on == local_date(now) else 0
        return LOCATION_CHANGES_PER_DAY - used

    def move(self, point: GeoPoint, now: datetime) -> None:
        """Saving the same point again is not a change."""
        if point == self.point:
            return
        left = self.changes_left(now)
        if left == 0:
            raise LocationChangeLimitError
        self.point, self.area_point = point, area_of(point)
        self.changed_on, self.changes = local_date(now), LOCATION_CHANGES_PER_DAY - left + 1


class ApiQuota(Base):
    """How many nearby searches a member made on a local day."""

    __tablename__ = "api_quotas"
    __table_args__ = (
        CheckConstraint(f"nearby_calls BETWEEN 0 AND {NEARBY_CALLS_PER_DAY}", name="nearby_calls"),
    )

    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    day: Mapped[date] = mapped_column(primary_key=True)
    nearby_calls: Mapped[int]

    def count_search(self) -> None:
        if self.nearby_calls >= NEARBY_CALLS_PER_DAY:
            raise NearbyLimitError
        self.nearby_calls += 1


class NearbyExposure(Base):
    """`member_id` was shown a ride of `target_id` for the event. Kept until the event is over,
    also if the target leaves: a place that becomes free would tell that somebody did."""

    __tablename__ = "nearby_exposure"
    __table_args__ = (
        CheckConstraint("member_id <> target_id", name="self"),
        Index(None, "event_id"),
    )

    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("church_events.id"), primary_key=True)
    target_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)


def find_booking(bookings: Iterable[Booking], booking_id: uuid.UUID) -> Booking:
    return next(booking for booking in bookings if booking.id == booking_id)
