"""Caronas use cases: offers, requests, bookings, the saved location, nearby search, the reveal,
the clean-up after a cancelled event or a suspended member, and the expiry of exact points.

Every change runs as a whole inside `CaronasRepository.run`, and first takes its locks, always
in this order: event, members by id, requests by id, offers by id (plan section 4).
"""

import logging
import uuid
from collections.abc import Awaitable, Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum
from http import HTTPStatus
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.system.audit import AuditAction, AuditTarget, Change
from app.modules.caronas.events import (
    BookingAccepted,
    BookingCancelled,
    BookingDeclined,
    NoShowReported,
    RideInvited,
    RideOfferCancelled,
    RideOfferChanged,
    RideOfferCreated,
    RideRequestCreated,
    SearchLimitReached,
    SeatRequested,
)
from app.modules.caronas.models import (
    NO_SHOW_ALERT,
    NO_SHOW_PERIOD,
    RUNNING,
    TRAVEL_WINDOW,
    AlreadyRequestedError,
    Booking,
    BookingStatus,
    CommitmentKind,
    Direction,
    DirectionMismatchError,
    LocationRequiredError,
    MemberLocation,
    OfferStatus,
    Party,
    RequestStatus,
    RideOffer,
    RideRequest,
    check_departure,
    find_booking,
    fits_event,
)
from app.modules.caronas.privacy import (
    MAX_TARGETS,
    POINT_HARD_CAP,
    REVEAL_AFTER_EVENT,
    Candidate,
    is_allowed_centre,
    limit_exposure,
    reveal_grace,
    round_distance,
)
from app.modules.caronas.repository import BookingRef, CaronasRepository, OfferRef
from app.modules.caronas.schemas import (
    AreaPoint,
    BookingCreate,
    BookingExport,
    BookingRead,
    Counterpart,
    EventRides,
    EventRidesPage,
    ExactPoint,
    ExposureExport,
    InviteCreate,
    LocationExport,
    LocationRead,
    NearbyOfferPublic,
    NearbyOffers,
    NearbyQuery,
    NearbyRequestPublic,
    NearbyRequests,
    OfferCreate,
    OfferExport,
    OfferRead,
    OfferUpdate,
    ReportCreate,
    RequestCreate,
    RequestExport,
    RequestRead,
    RevealToDriver,
    RevealToPassenger,
    RideEvent,
    RidesExport,
    SearchesExport,
)
from app.modules.events.service import (
    EventCancelled,
    EventCatalog,
    EventClosedError,
    EventNotFoundError,
    EventsService,
    OpenEvent,
)
from app.modules.membership.service import (
    CurrentMember,
    MemberBlockedMember,
    MemberCard,
    MemberDirectory,
    MemberSuspended,
    PersonalData,
    SafetyService,
)
from app.shared.clock import Clock, SystemClock, local_date
from app.shared.geo import GeoPoint
from app.shared.ids import new_id

__all__ = [
    "PERSONAL_DATA",
    "BookingAccepted",
    "BookingCancelled",
    "BookingDeclined",
    "BookingParties",
    "BookingStatus",
    "CaronasModeration",
    "CaronasService",
    "Matches",
    "NoShowReported",
    "Party",
    "RideDirectory",
    "RideInvited",
    "RideKind",
    "RideNotes",
    "RideOfferCancelled",
    "RideOfferChanged",
    "RideOfferCreated",
    "RideRequestCreated",
    "SearchLimitReached",
    "SeatAhead",
    "SeatRequested",
    "check_commitments",
    "check_exact_points",
    "complete_bookings",
    "delete_nearby_records",
    "expire_exact_points",
    "expire_pending_bookings",
    "on_event_cancelled",
    "on_member_blocked",
    "on_member_suspended",
]


logger = logging.getLogger(__name__)
_CLOCK = SystemClock()
# How many ids a report of the nightly checks names.
_SAMPLE = 10
type Shown = list[Candidate]
type Cards = Mapping[uuid.UUID, MemberCard]
# Bookings that the other party has not answered, or that another ride has just withdrawn.
UNANSWERED = frozenset({BookingStatus.PENDING, BookingStatus.CANCELLED_BY_PASSENGER})


class OfferNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "offer-not-found"


class RequestNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "request-not-found"


class BookingNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "booking-not-found"


class RoleConflictError(AppError):
    """The member already drives or rides this leg."""

    status = HTTPStatus.CONFLICT
    code = "role-conflict"


class AlreadyBookedError(AppError):
    """The passenger already has a confirmed ride for this leg."""

    status = HTTPStatus.CONFLICT
    code = "already-booked"


class PickupTooFarError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "pickup-too-far"


class SearchTooFarError(AppError):
    """The centre is not near the member's saved location."""

    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "search-too-far"


class OfferRequiredError(AppError):
    """Only somebody who offers seats for the event sees who asks for them."""

    status = HTTPStatus.CONFLICT
    code = "offer-required"


@dataclass(frozen=True, slots=True)
class Guarded:
    """What a change may rely on until its transaction ends."""

    event: OpenEvent
    requests: Mapping[uuid.UUID, RideRequest]
    offers: Mapping[uuid.UUID, RideOffer]


class CaronasService:
    def __init__(
        self,
        repository: CaronasRepository,
        events: EventsService,
        catalog: EventCatalog,
        members: MemberDirectory,
        safety: SafetyService,
        clock: Clock,
        max_pickup_distance_m: float,
    ) -> None:
        self._repository, self._events, self._catalog = repository, events, catalog
        self._members, self._safety, self._clock = members, safety, clock
        self._max_pickup_distance_m = max_pickup_distance_m

    # --- guards -------------------------------------------------------------------------

    async def acquire_ride_guards(
        self,
        actor: CurrentMember,
        event_id: uuid.UUID,
        *,
        counterpart_id: uuid.UUID | None = None,
        bystander_id: uuid.UUID | None = None,
        unavailable: type[AppError] = OfferNotFoundError,
        find_requests: Callable[[], Awaitable[Collection[uuid.UUID]]] | None = None,
        find_offers: Callable[[], Awaitable[Collection[uuid.UUID]]] | None = None,
        grace: timedelta = timedelta(0),
    ) -> Guarded:
        """The locks and checks of every change by a member. The event cannot be cancelled,
        nor these members suspended or blocked, until the transaction ends.

        With a `counterpart_id`, the change needs the other person too: `unavailable` is
        raised if they cannot ride, or if the two are blocked. It looks as if the ride did
        not exist, so nobody learns of a block (EC-M1). A `bystander_id` is locked with the
        members, and nothing about them is checked.

        The changes of one member run one after the other. So `find_requests` and
        `find_offers`, which run after that lock, miss nothing that another change is adding.
        """
        event: OpenEvent | EventClosedError
        try:
            event = await self._events.require_open(event_id, is_test=actor.is_test, grace=grace)
        except EventClosedError as closed:
            event = closed  # Raised below: before that, a hidden ride must look missing.
        ids = {actor.id} | {other for other in (counterpart_id, bystander_id) if other}
        members = await self._members.lock_for_rides(ids)
        members[actor.id].check_can_ride()
        if members[actor.id].is_test != actor.is_test:
            raise EventNotFoundError  # An admin has just moved the member to the other cohort.
        if counterpart_id is not None and (
            not members[counterpart_id].can_ride
            or await self._members.are_blocked(actor.id, counterpart_id)
        ):
            raise unavailable
        if isinstance(event, EventClosedError):
            raise event
        requests = await self._repository.lock_requests(
            await find_requests() if find_requests else ()
        )
        offers = await self._repository.lock_offers(await find_offers() if find_offers else ())
        return Guarded(event, requests, offers)

    def _check_can_end(self, event: OpenEvent, direction: Direction) -> bool:
        """People may leave a ride until its way back is over, `TRAVEL_WINDOW` after the event:
        pass that as `grace` to the guards. The way there is over with the event. Returns
        whether only the way back is left."""
        only_way_back = event.ends_at <= self._clock.now()
        if only_way_back and direction is Direction.TO_EVENT:
            raise EventClosedError
        return only_way_back

    # These give the reason. The exclusion constraint on the commitments holds whatever happens
    # here: a change that breaks it runs again, and is then refused here.

    async def _check_can_drive(
        self,
        member_id: uuid.UUID,
        event_id: uuid.UUID,
        direction: Direction,
        *,
        besides: uuid.UUID | None = None,
    ) -> None:
        if await self._repository.commitment(member_id, event_id, direction, besides=besides):
            raise RoleConflictError

    async def _check_can_ride(
        self, member_id: uuid.UUID, event_id: uuid.UUID, direction: Direction
    ) -> None:
        kind = await self._repository.commitment(member_id, event_id, direction)
        if kind is not None:
            raise RoleConflictError if kind is CommitmentKind.DRIVING else AlreadyBookedError

    # --- saved location -----------------------------------------------------------------

    async def get_location(self, member_id: uuid.UUID) -> LocationRead:
        location = await self._repository.find_location(member_id)
        if location is None:
            location = MemberLocation(changes=0)
        return self._location_to_read(location)

    async def save_location(self, member_id: uuid.UUID, point: ExactPoint) -> LocationRead:
        async def change() -> LocationRead:
            now = self._clock.now()
            location = await self._repository.lock_location(member_id, now)
            location.move(point.to_geo(), now)
            return self._location_to_read(location)

        return await self._repository.run(change)

    def _location_to_read(self, location: MemberLocation) -> LocationRead:
        area = location.area_point
        return LocationRead(
            area_point=None if area is None else AreaPoint.model_validate(area),
            changes_left_today=location.changes_left(self._clock.now()),
        )

    async def _exact_point(self, member_id: uuid.UUID, sent: ExactPoint | None) -> GeoPoint:
        """The point in the request, or else a copy of the saved one: it does not follow
        later changes."""
        if sent is not None:
            return sent.to_geo()
        location = await self._repository.find_location(member_id)
        if location is None or location.point is None:
            raise LocationRequiredError
        return location.point

    async def _pickup(
        self, member_id: uuid.UUID, sent: ExactPoint | None, event: OpenEvent
    ) -> GeoPoint:
        pickup = await self._exact_point(member_id, sent)
        if pickup.distance_m(event.venue_point) > self._max_pickup_distance_m:
            raise PickupTooFarError
        return pickup

    # --- offers -------------------------------------------------------------------------

    async def create_offer(
        self, driver: CurrentMember, event_id: uuid.UUID, data: OfferCreate
    ) -> OfferRead:
        async def change() -> OfferRead:
            event = (await self.acquire_ride_guards(driver, event_id)).event
            offer = await self._new_offer(
                driver.id,
                event,
                direction=data.direction,
                seats_total=data.seats_total,
                departure_at=data.departure_at,
                vehicle_description=data.vehicle_description,
                notes=data.notes,
            )
            offer.place_origin(await self._exact_point(driver.id, data.origin_point))
            return await self._publish_offer(offer)

        return await self._repository.run(change)

    async def repeat_offer(
        self, driver: CurrentMember, offer_id: uuid.UUID, event_id: uuid.UUID
    ) -> OfferRead:
        """The same offer for another event (EC-S2), whatever became of the old one."""

        async def change() -> OfferRead:
            ref = await self._own_offer(driver, offer_id)
            old_event = await self._events.get(ref.event_id, is_test=driver.is_test)
            # The old offer is locked, so that hiding its notes and the expiry of its point come
            # before or after this, never in between.
            guarded = await self.acquire_ride_guards(driver, event_id, find_offers=_ids(offer_id))
            old, event = guarded.offers[offer_id], guarded.event
            offer = await self._new_offer(
                driver.id,
                event,
                direction=old.direction,
                seats_total=old.seats_total,
                departure_at=old.departure_for(
                    old_event.starts_at,
                    other_starts_at=event.starts_at,
                    other_ends_at=event.ends_at,
                ),
                vehicle_description=old.vehicle_description,
                # What a coordinator hid must not come back.
                notes=old.public_notes,
            )
            offer.copy_origin(old)
            return await self._publish_offer(offer)

        return await self._repository.run(change)

    async def _new_offer(
        self,
        driver_id: uuid.UUID,
        event: OpenEvent,
        *,
        direction: Direction,
        seats_total: int,
        departure_at: datetime,
        vehicle_description: str,
        notes: str | None,
    ) -> RideOffer:
        """The one way to a new offer. Call it with the guards, then set its origin and
        publish it."""
        check_departure(direction, departure_at, event.starts_at, event.ends_at)
        await self._check_can_drive(driver_id, event.id, direction)
        return RideOffer(
            id=new_id(),
            event_id=event.id,
            driver_id=driver_id,
            is_test=event.is_test,
            direction=direction,
            seats_total=seats_total,
            departure_at=departure_at,
            vehicle_description=vehicle_description,
            notes=notes,
            bookings=[],
        )

    async def _publish_offer(self, offer: RideOffer) -> OfferRead:
        offer.publish_offer(self._clock.now())
        self._repository.add(offer)
        await self._publish([offer])
        return _offer_to_read(offer, {}, is_over=False)

    async def edit_offer(
        self, driver: CurrentMember, offer_id: uuid.UUID, data: OfferUpdate
    ) -> OfferRead:
        async def change() -> OfferRead:
            ref = await self._own_offer(driver, offer_id)
            guarded = await self.acquire_ride_guards(
                driver, ref.event_id, find_offers=_ids(offer_id)
            )
            offer, event = guarded.offers[offer_id], guarded.event
            direction = data.direction or offer.direction
            departure_at = data.departure_at or offer.departure_at
            if (direction, departure_at) != (offer.direction, offer.departure_at):
                # Only then: the event itself may have moved since.
                check_departure(direction, departure_at, event.starts_at, event.ends_at)
            await self._check_can_drive(driver.id, offer.event_id, direction, besides=offer_id)
            offer.edit(
                direction=direction,
                departure_at=departure_at,
                seats_total=data.seats_total or offer.seats_total,
                origin=data.origin_point.to_geo() if data.origin_point else None,
                now=self._clock.now(),
            )
            offer.vehicle_description = data.vehicle_description or offer.vehicle_description
            if "notes" in data.model_fields_set:
                offer.notes = data.notes
            await self._publish([offer])
            return _offer_to_read(offer, await self._cards([offer]), is_over=False)

        return await self._repository.run(change)

    async def cancel_offer(self, driver: CurrentMember, offer_id: uuid.UUID) -> None:
        """Its pending and accepted bookings end with it."""

        async def change() -> None:
            ref = await self._own_offer(driver, offer_id)
            guarded = await self.acquire_ride_guards(
                driver, ref.event_id, find_offers=_ids(offer_id), grace=TRAVEL_WINDOW
            )
            offer = guarded.offers[offer_id]
            only_way_back = self._check_can_end(guarded.event, offer.direction)
            offer.cancel(
                self._clock.now(),
                only_way_back=only_way_back,
                event_starts_at=guarded.event.starts_at,
            )
            await self._publish([offer])

        await self._repository.run(change)

    async def _own_offer(self, driver: CurrentMember, offer_id: uuid.UUID) -> OfferRef:
        """Somebody else's offer looks like one that does not exist."""
        ref = await self._repository.offer_ref(offer_id, is_test=driver.is_test)
        if ref is None or ref.driver_id != driver.id:
            raise OfferNotFoundError
        return ref

    # --- requests -----------------------------------------------------------------------

    async def create_request(
        self, passenger: CurrentMember, event_id: uuid.UUID, data: RequestCreate
    ) -> RequestRead:
        async def change() -> RequestRead:
            guarded = await self.acquire_ride_guards(passenger, event_id)
            await self._check_can_ride(passenger.id, event_id, data.direction)
            if await self._repository.open_request_ids(passenger.id, event_id, data.direction):
                raise AlreadyRequestedError
            request = RideRequest(
                id=new_id(),
                event_id=event_id,
                passenger_id=passenger.id,
                is_test=guarded.event.is_test,
                direction=data.direction,
                seats_needed=data.seats_needed,
                accompanying_minors=data.accompanying_minors,
                notes=data.notes,
            )
            pickup = await self._pickup(passenger.id, data.pickup_point, guarded.event)
            request.publish_request(pickup, self._clock.now())
            self._repository.add(request)
            await self._publish([request])
            return RequestRead.model_validate(request)

        return await self._repository.run(change)

    async def cancel_request(self, passenger: CurrentMember, request_id: uuid.UUID) -> None:
        """The invites and seat requests that came from it are withdrawn."""

        async def change() -> None:
            ref = await self._repository.request_ref(request_id, is_test=passenger.is_test)
            if ref is None or ref.passenger_id != passenger.id:
                raise RequestNotFoundError
            guarded = await self.acquire_ride_guards(
                passenger,
                ref.event_id,
                find_requests=_ids(request_id),
                # New bookings of a request need its lock, so none can be missed.
                find_offers=lambda: self._repository.offers_booked_for(request_id),
                grace=TRAVEL_WINDOW,
            )
            request = guarded.requests[request_id]
            self._check_can_end(guarded.event, request.direction)
            request.cancel()
            for offer in guarded.offers.values():
                for booking in offer.bookings:
                    if (booking.request_id, booking.status) == (request_id, BookingStatus.PENDING):
                        offer.cancel_booking(booking, Party.PASSENGER, self._clock.now())
            await self._publish(guarded.offers.values())

        await self._repository.run(change)

    # --- bookings -----------------------------------------------------------------------

    async def request_seat(
        self, passenger: CurrentMember, offer_id: uuid.UUID, data: BookingCreate
    ) -> BookingRead:
        async def change() -> BookingRead:
            ref = await self._repository.offer_ref(offer_id, is_test=passenger.is_test)
            if ref is None:
                raise OfferNotFoundError
            request_id = data.request_id

            async def find_request() -> Collection[uuid.UUID]:
                """After the check of the driver: a wrong id must not tell that the offer of
                somebody who blocked the passenger exists."""
                if request_id is None:
                    return ()
                await self._check_request(request_id, ref.event_id, passenger)
                return (request_id,)

            guarded = await self.acquire_ride_guards(
                passenger,
                ref.event_id,
                counterpart_id=ref.driver_id,
                find_requests=find_request,
                find_offers=_ids(offer_id),
            )
            offer, now = guarded.offers[offer_id], self._clock.now()
            if request_id is not None:
                booking = offer.request_seat_for(guarded.requests[request_id], now)
            elif data.direction is None or data.seats is None:
                raise DirectionMismatchError  # `BookingCreate` requires both.
            else:
                booking = offer.request_seat(
                    passenger.id,
                    data.direction,
                    seats=data.seats,
                    minors=data.accompanying_minors,
                    pickup=await self._pickup(passenger.id, data.pickup_point, guarded.event),
                    now=now,
                )
            await self._check_can_ride(passenger.id, ref.event_id, booking.direction)
            await self._publish([offer])
            return await self._booking_to_read(offer, booking, Party.PASSENGER)

        return await self._repository.run(change)

    async def _check_request(
        self, request_id: uuid.UUID, event_id: uuid.UUID, passenger: CurrentMember
    ) -> None:
        ref = await self._repository.request_ref(request_id, is_test=passenger.is_test)
        if ref is None or (ref.passenger_id, ref.event_id) != (passenger.id, event_id):
            raise RequestNotFoundError

    async def invite(
        self, driver: CurrentMember, request_id: uuid.UUID, data: InviteCreate
    ) -> BookingRead:
        """The driver offers the requested seats on one of their own offers."""

        async def change() -> BookingRead:
            # The own offer first. Then a request that is missing, for another event, or of
            # somebody who blocked the driver gives the same answer.
            own = await self._own_offer(driver, data.offer_id)
            wanted = await self._repository.request_ref(request_id, is_test=driver.is_test)
            if wanted is None or wanted.event_id != own.event_id:
                raise RequestNotFoundError
            guarded = await self.acquire_ride_guards(
                driver,
                wanted.event_id,
                counterpart_id=wanted.passenger_id,
                unavailable=RequestNotFoundError,
                find_requests=_ids(request_id),
                find_offers=_ids(data.offer_id),
            )
            offer, request = guarded.offers[data.offer_id], guarded.requests[request_id]
            booking = offer.invite(request, data.direction, self._clock.now())
            await self._check_can_ride(request.passenger_id, request.event_id, booking.direction)
            await self._publish([offer])
            return await self._booking_to_read(offer, booking, Party.DRIVER)

        return await self._repository.run(change)

    async def accept(self, member: CurrentMember, booking_id: uuid.UUID) -> BookingRead:
        """The party that did not start the booking says yes. The passenger's open request
        for these legs is then matched, and their other pending bookings are withdrawn."""

        async def change() -> BookingRead:
            ref, by = await self._own_booking(member, booking_id)
            ride = (ref.passenger_id, ref.event_id, ref.direction)

            async def find_offers() -> set[uuid.UUID]:
                return {ref.offer_id, *await self._repository.offers_awaiting(*ride)}

            guarded = await self.acquire_ride_guards(
                member,
                ref.event_id,
                counterpart_id=ref.driver_id if by is Party.PASSENGER else ref.passenger_id,
                unavailable=BookingNotFoundError,
                find_requests=lambda: self._repository.open_request_ids(*ride),
                find_offers=find_offers,
            )
            offer, now = guarded.offers[ref.offer_id], self._clock.now()
            booking = find_booking(offer.bookings, booking_id)
            if booking.initiated_by is not by and booking.status in UNANSWERED:
                await self._check_can_ride(*ride)
            offer.accept(booking, by, now, event_starts_at=guarded.event.starts_at)
            for request in guarded.requests.values():
                request.mark_matched()
            for other in guarded.offers.values():
                other.withdraw(ref.passenger_id, ref.direction, now)
            await self._publish(guarded.offers.values())
            return await self._booking_to_read(offer, booking, by)

        return await self._repository.run(change)

    async def decline(self, member: CurrentMember, booking_id: uuid.UUID) -> BookingRead:
        return await self._end_booking(member, booking_id, cancel=False)

    async def cancel_booking(self, member: CurrentMember, booking_id: uuid.UUID) -> BookingRead:
        return await self._end_booking(member, booking_id, cancel=True)

    async def _end_booking(
        self, member: CurrentMember, booking_id: uuid.UUID, *, cancel: bool
    ) -> BookingRead:
        """It does not need the other party, who may be suspended or blocked by now. Leaving
        somebody of a block, either way, before the departure is no late cancellation: the
        other party is locked to read it, and no answer depends on it."""

        async def change() -> BookingRead:
            ref, by = await self._own_booking(member, booking_id)
            other = _other(ref, by)
            guarded = await self.acquire_ride_guards(
                member,
                ref.event_id,
                bystander_id=other,
                find_offers=_ids(ref.offer_id),
                grace=TRAVEL_WINDOW,
            )
            self._check_can_end(guarded.event, ref.direction)
            offer, now = guarded.offers[ref.offer_id], self._clock.now()
            booking = find_booking(offer.bookings, booking_id)
            if not cancel:
                offer.decline(booking, by, now)
            else:
                blocked = await self._members.are_blocked(member.id, other)
                offer.cancel_booking(
                    booking, by, now, excused=blocked, event_starts_at=guarded.event.starts_at
                )
            await self._publish([offer])
            return await self._booking_to_read(offer, booking, by)

        return await self._repository.run(change)

    async def mark_no_show(self, member: CurrentMember, booking_id: uuid.UUID) -> None:
        """The member says that the other party of an accepted booking did not come. The
        answer is the same whether this mark counted or one was there already, and nobody but
        coordinators learns of it (EC-B8)."""

        async def change() -> None:
            ref, by = await self._own_booking(member, booking_id)
            # The other party need not be able to ride: a block or a suspension does not undo a
            # ride. They are locked, so that two marks of them on other rides count each other.
            guarded = await self.acquire_ride_guards(
                member,
                ref.event_id,
                bystander_id=_other(ref, by),
                find_offers=_ids(ref.offer_id),
                grace=TRAVEL_WINDOW,
            )
            offer, now = guarded.offers[ref.offer_id], self._clock.now()
            booking = find_booking(offer.bookings, booking_id)
            if offer.mark_no_show(booking, by, now, guarded.event.ends_at):
                await self._repository.flush()
                missing = _other(ref, by)
                counts = await self._repository.no_shows(
                    [missing], now - NO_SHOW_PERIOD, is_test=booking.is_test
                )
                count = counts.get(missing, 0)
                if count >= NO_SHOW_ALERT:
                    alert = NoShowReported(member_id=missing, booking_id=booking_id)
                    await self._repository.publish([alert])

        await self._repository.run(change)

    # --- safety: from a booking, because another member is never an id (CS-010) ------------

    async def block_counterpart(self, member: CurrentMember, booking_id: uuid.UUID) -> None:
        """Block the other party of any booking of the member's, whatever its status and
        whoever blocked whom before. Blocking again changes nothing and answers the same."""

        async def change() -> None:
            ref, by = await self._own_booking(member, booking_id)
            await self._safety.block(member.id, _other(ref, by))

        await self._repository.run(change)

    async def report_counterpart(
        self, member: CurrentMember, booking_id: uuid.UUID, data: ReportCreate
    ) -> None:
        """Report the other party of any booking of the member's to the coordinators."""

        async def change() -> None:
            ref, by = await self._own_booking(member, booking_id)
            await self._safety.report(
                member.id,
                _other(ref, by),
                booking_id=booking_id,
                reason=data.reason,
                details=data.details,
            )

        await self._repository.run(change)

    async def _own_booking(
        self, member: CurrentMember, booking_id: uuid.UUID
    ) -> tuple[BookingRef, Party]:
        """The booking and which party the member is. To anybody else it does not exist."""
        ref = await self._repository.booking_ref(booking_id, is_test=member.is_test)
        if ref is None or member.id not in (ref.driver_id, ref.passenger_id):
            raise BookingNotFoundError
        return ref, Party.DRIVER if member.id == ref.driver_id else Party.PASSENGER

    # --- nearby search ------------------------------------------------------------------

    async def nearby_offers(
        self, member: CurrentMember, event_id: uuid.UUID, query: NearbyQuery
    ) -> NearbyOffers:
        """Offers of others near the centre that can still be booked."""

        async def find(now: datetime) -> list[Candidate]:
            return await self._repository.offers_near(
                event_id, query.centre(), query.radius_m, besides=member.id, now=now
            )

        async def read(shown: Shown, cards: Cards) -> list[NearbyOfferPublic]:
            offers = await self._repository.find_offers([ride.ride_id for ride in shown])
            return [
                _offer_to_public(offers[ride.ride_id], ride.distance_m, cards[ride.owner_id])
                for ride in shown
            ]

        return NearbyOffers(items=await self._search(member, event_id, query, find, read))

    async def nearby_requests(
        self, member: CurrentMember, event_id: uuid.UUID, query: NearbyQuery
    ) -> NearbyRequests:
        """Open requests near the centre, for members who offer seats."""

        async def find(now: datetime) -> list[Candidate]:
            if not await self._repository.has_open_offer(member.id, event_id, now):
                raise OfferRequiredError
            return await self._repository.requests_near(
                event_id, query.centre(), query.radius_m, besides=member.id
            )

        async def read(shown: Shown, cards: Cards) -> list[NearbyRequestPublic]:
            requests = await self._repository.requests_by_id([ride.ride_id for ride in shown])
            return [
                _request_to_public(requests[ride.ride_id], ride.distance_m, cards[ride.owner_id])
                for ride in shown
            ]

        return NearbyRequests(items=await self._search(member, event_id, query, find, read))

    async def _search[T](
        self,
        member: CurrentMember,
        event_id: uuid.UUID,
        query: NearbyQuery,
        find: Callable[[datetime], Awaitable[list[Candidate]]],
        read: Callable[[Shown, Cards], Awaitable[list[T]]],
    ) -> list[T]:
        """Hidden people are left out before anything is counted or cut off, so that nothing
        tells that they are there (EC-M1)."""

        async def change() -> tuple[list[T], bool]:
            await self._events.require_open(event_id, is_test=member.is_test)
            location = await self._repository.hold_location(member.id)
            if location is None or location.area_point is None:
                raise LocationRequiredError
            if not is_allowed_centre(query.centre(), location.area_point):
                raise SearchTooFarError
            now = self._clock.now()
            # A refusal, here or below, undoes the count.
            (await self._repository.quota(member.id, local_date(now))).count_search()
            found = await find(now)
            cards = await self._members.visible_to(member.id, {ride.owner_id for ride in found})
            seen = await self._repository.exposed_to(member.id, event_id)
            shown, new = limit_exposure((ride for ride in found if ride.owner_id in cards), seen)
            self._repository.expose(member.id, event_id, new)
            # Once per member and event: the count never goes down while searches are possible.
            is_cap_reached = bool(new) and len(seen) + len(new) == MAX_TARGETS
            if is_cap_reached:
                reached = SearchLimitReached(member_id=member.id, church_event_id=event_id)
                await self._repository.publish([reached])
            return await read(shown, cards), is_cap_reached

        items, is_cap_reached = await self._repository.run(change)
        if is_cap_reached:
            # The coordinators are told in the app. This reaches Sentry.
            logger.error(
                "member was shown the most people allowed for an event",
                extra={"member_id": str(member.id), "event_id": str(event_id)},
            )
        return items

    # --- reveal -------------------------------------------------------------------------

    async def reveal(
        self, member: CurrentMember, booking_id: uuid.UUID
    ) -> RevealToDriver | RevealToPassenger:
        """The contact of the other party of an accepted booking, and for the driver the exact
        pickup point. In any other case the booking looks like one that does not exist."""
        ref, by = await self._own_booking(member, booking_id)
        try:
            # First: it waits for a cancellation, and what is read next is then up to date.
            await self._events.require_open(
                ref.event_id,
                is_test=member.is_test,
                grace=reveal_grace(has_way_back=ref.direction.has_way_back),
            )
        except EventClosedError:
            raise BookingNotFoundError from None
        offer = await self._repository.find_offer(ref.offer_id)
        booking = find_booking(offer.bookings, booking_id)
        if booking.status is not BookingStatus.ACCEPTED:
            raise BookingNotFoundError
        if by is Party.PASSENGER:
            driver = await self._members.contact_for(member.id, offer.driver_id)
            if driver is None:
                raise BookingNotFoundError
            return RevealToPassenger(
                role="passenger",
                name=driver.name,
                phone=driver.phone,
                vehicle_description=offer.vehicle_description,
            )
        passenger = await self._members.contact_for(member.id, booking.passenger_id)
        pickup = await self._repository.exact_pickup(booking)
        if passenger is None or pickup is None:
            raise BookingNotFoundError
        return RevealToDriver(
            role="driver",
            phone=passenger.phone,
            pickup_point=ExactPoint.model_validate(pickup),
        )

    # --- reads --------------------------------------------------------------------------

    async def get_booking(self, member: CurrentMember, booking_id: uuid.UUID) -> BookingRead:
        ref, by = await self._own_booking(member, booking_id)
        offer = await self._repository.find_offer(ref.offer_id)
        booking = find_booking(offer.bookings, booking_id)
        travelling = await self._catalog.unfinished([ref.event_id], grace=TRAVEL_WINDOW)
        return _booking_to_read(
            offer, booking, by, await self._cards([offer]), is_over=not travelling
        )

    async def my_rides(
        self, member_id: uuid.UUID, *, upcoming: bool, cursor: str | None, limit: int
    ) -> EventRidesPage:
        """The member's rides by event, whatever their status."""
        events = await self._catalog.page(
            await self._repository.event_ids_of(member_id),
            upcoming=upcoming,
            cursor=cursor,
            limit=limit,
        )
        event_ids = [event.id for event in events.items]
        offers = await self._repository.offers_of(member_id, event_ids)
        requests = await self._repository.requests_of(member_id, event_ids)
        cards = await self._cards(offers)
        travelling = await self._catalog.unfinished(event_ids, grace=TRAVEL_WINDOW)
        return EventRidesPage(
            items=[
                EventRides(
                    event=RideEvent.model_validate(event),
                    offers=[
                        _offer_to_read(offer, cards, is_over=event.id not in travelling)
                        for offer in offers
                        if (offer.event_id, offer.driver_id) == (event.id, member_id)
                    ],
                    requests=[
                        RequestRead.model_validate(request)
                        for request in requests
                        if request.event_id == event.id
                    ],
                    bookings=[
                        _booking_to_read(offer, booking, Party.PASSENGER, cards, is_over=True)
                        for offer in offers
                        if offer.event_id == event.id
                        for booking in offer.bookings
                        if booking.passenger_id == member_id
                    ],
                )
                for event in events.items
            ],
            next_cursor=events.next_cursor,
        )

    async def _booking_to_read(self, offer: RideOffer, booking: Booking, by: Party) -> BookingRead:
        """For the answer of a change: the guards have checked that the ride is not over."""
        return _booking_to_read(offer, booking, by, await self._cards([offer]), is_over=False)

    async def _cards(self, offers: Iterable[RideOffer]) -> Mapping[uuid.UUID, MemberCard]:
        people = {offer.driver_id for offer in offers}
        people |= {booking.passenger_id for offer in offers for booking in offer.bookings}
        return await self._members.cards(people)

    async def _publish(self, rides: Iterable[RideOffer | RideRequest]) -> None:
        for ride in rides:
            await self._repository.publish(ride.pull_events())


def _other(ref: BookingRef, by: Party) -> uuid.UUID:
    return ref.passenger_id if by is Party.DRIVER else ref.driver_id


def _ids(*ids: uuid.UUID) -> Callable[[], Awaitable[Collection[uuid.UUID]]]:
    async def known() -> Collection[uuid.UUID]:
        return ids

    return known


def _booking_to_read(
    offer: RideOffer,
    booking: Booking,
    role: Party,
    cards: Mapping[uuid.UUID, MemberCard],
    *,
    is_over: bool,
) -> BookingRead:
    """`role` is the reader's. Only the driver sees the pickup area, and only while they
    may answer or serve the booking: not once everybody is back (`is_over`)."""
    is_driver = role is Party.DRIVER
    shows_area = is_driver and booking.is_active and not is_over
    area = booking.pickup_area_point if shows_area else None
    return BookingRead(
        id=booking.id,
        offer_id=offer.id,
        event_id=offer.event_id,
        request_id=booking.request_id,
        role=role,
        counterpart=Counterpart.model_validate(
            cards[booking.passenger_id if is_driver else offer.driver_id]
        ),
        direction=booking.direction,
        departure_at=offer.departure_at,
        seats=booking.seats,
        accompanying_minors=booking.accompanying_minors,
        status=booking.status,
        initiated_by=booking.initiated_by,
        pickup_area_point=None if area is None else AreaPoint.model_validate(area),
        created_at=booking.created_at,
        decided_at=booking.decided_at,
        cancelled_at=booking.cancelled_at,
    )


def _offer_to_public(offer: RideOffer, distance_m: float, driver: MemberCard) -> NearbyOfferPublic:
    return NearbyOfferPublic(
        id=offer.id,
        driver=Counterpart.model_validate(driver),
        direction=offer.direction,
        departure_at=offer.departure_at,
        origin_area_point=AreaPoint.model_validate(offer.origin_area_point),
        distance_m=round_distance(distance_m),
        seats_left=offer.seats_total - offer.seats_taken,
        # Never what a coordinator hid (CS-010).
        notes=offer.public_notes,
    )


def _request_to_public(
    request: RideRequest, distance_m: float, passenger: MemberCard
) -> NearbyRequestPublic:
    return NearbyRequestPublic(
        id=request.id,
        passenger=Counterpart.model_validate(passenger),
        direction=request.direction,
        pickup_area_point=AreaPoint.model_validate(request.pickup_area_point),
        distance_m=round_distance(distance_m),
        seats_needed=request.seats_needed,
        accompanying_minors=request.accompanying_minors,
        notes=request.public_notes,
    )


def _offer_to_read(
    offer: RideOffer, cards: Mapping[uuid.UUID, MemberCard], *, is_over: bool
) -> OfferRead:
    return OfferRead(
        id=offer.id,
        event_id=offer.event_id,
        direction=offer.direction,
        departure_at=offer.departure_at,
        origin_area_point=AreaPoint.model_validate(offer.origin_area_point),
        seats_total=offer.seats_total,
        seats_taken=offer.seats_taken,
        vehicle_description=offer.vehicle_description,
        notes=offer.notes,
        notes_hidden=offer.notes_hidden,
        status=offer.status,
        created_at=offer.created_at,
        bookings=[
            _booking_to_read(offer, b, Party.DRIVER, cards, is_over=is_over) for b in offer.bookings
        ],
    )


# --- for Notifications --------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class BookingParties:
    booking_id: uuid.UUID
    is_test: bool
    driver_id: uuid.UUID
    passenger_id: uuid.UUID
    initiated_by: Party
    # Who left, once the booking is cancelled.
    ended_by: Party | None

    def member(self, party: Party) -> uuid.UUID:
        return self.driver_id if party is Party.DRIVER else self.passenger_id


@dataclass(frozen=True, slots=True)
class Matches:
    """Members who may want to know about a new ride."""

    event_id: uuid.UUID
    is_test: bool
    # Who offers, or asks for, the ride.
    owner_id: uuid.UUID
    member_ids: Sequence[uuid.UUID]


@dataclass(frozen=True, slots=True)
class Looking:
    """Pairs of event and member."""

    passengers: Collection[tuple[uuid.UUID, uuid.UUID]]
    drivers: Collection[tuple[uuid.UUID, uuid.UUID]]


@dataclass(frozen=True, slots=True)
class SeatAhead:
    """An accepted booking of a ride that has not left."""

    booking_id: uuid.UUID
    offer_id: uuid.UUID
    driver_id: uuid.UUID
    passenger_id: uuid.UUID
    is_test: bool
    # Since when they have agreed on this departure.
    agreed_at: datetime
    # When the passenger leaves, and when the driver does. Only a passenger who comes back from
    # a round trip, and does not go there, leaves at another time.
    leaves_at: datetime
    driver_leaves_at: datetime


class RideDirectory:
    """Who takes part in which ride: ids and flags, never a place, a text or a name."""

    def __init__(self, repository: CaronasRepository, clock: Clock) -> None:
        self._repository, self._clock = repository, clock

    @classmethod
    def on(cls, session: AsyncSession, clock: Clock) -> RideDirectory:
        return cls(CaronasRepository(session), clock)

    async def seats_ahead(self, catalog: EventCatalog, within: timedelta) -> list[SeatAhead]:
        """Accepted bookings that leave `within` this time, of running offers for events that
        are open. An offer that was left behind when its event moved to another day is not one:
        nobody should leave then."""
        now = self._clock.now()
        offers = await self._repository.offers_leaving(now, now + within)
        events = {e.id: e for e in await catalog.open_events({o.event_id for o in offers})}
        return [
            SeatAhead(
                booking_id=booking.id,
                offer_id=offer.id,
                driver_id=offer.driver_id,
                passenger_id=booking.passenger_id,
                is_test=booking.is_test,
                agreed_at=max(booking.decided_at, offer.departure_changed_at or booking.decided_at),
                leaves_at=offer.leaves_at(booking.direction, event.ends_at),
                driver_leaves_at=offer.leaves_at(offer.direction, event.ends_at),
            )
            for offer in offers
            if (event := events.get(offer.event_id)) is not None
            and fits_event(offer.direction, offer.departure_at, event.starts_at, event.ends_at)
            for booking in offer.bookings
            if booking.status is BookingStatus.ACCEPTED and booking.decided_at is not None
        ]

    async def booking(self, booking_id: uuid.UUID) -> BookingParties | None:
        found = await self._repository.find_booking_offer(booking_id)
        return None if found is None else _parties(found, find_booking(found.bookings, booking_id))

    async def passengers(self, offer_id: uuid.UUID) -> list[BookingParties]:
        """The accepted passengers of a running offer, or everybody whose booking ended when
        the offer was cancelled."""
        offer = (await self._repository.find_offers([offer_id])).get(offer_id)
        if offer is None:
            return []
        if offer.status in RUNNING:
            concerned = [b for b in offer.bookings if b.status is BookingStatus.ACCEPTED]
        else:
            concerned = [
                b
                for b in offer.bookings
                if b.status is BookingStatus.CANCELLED_BY_DRIVER
                and b.cancelled_at == offer.cancelled_at
            ]
        return [_parties(offer, booking) for booking in concerned]

    async def participants(self, church_event_id: uuid.UUID) -> frozenset[uuid.UUID]:
        """Who drives, rides, waits for an answer or asks for a ride. A clean-up of the event
        ends all of that, so read it before."""
        return frozenset(await self._repository.participants(church_event_id))

    async def near_offer(self, offer_id: uuid.UUID) -> Matches | None:
        """Passengers with an open request that the offer could serve. None once it is not
        open any more."""
        offer = (await self._repository.find_offers([offer_id])).get(offer_id)
        if offer is None or not _takes_passengers(offer, self._clock.now()):
            return None
        members = await self._repository.passengers_near(offer)
        return Matches(offer.event_id, offer.is_test, offer.driver_id, members)

    async def near_request(self, request_id: uuid.UUID) -> Matches | None:
        """Drivers of open offers with enough seats that could serve the request."""
        request = await self._repository.find_request(request_id)
        if request is None or request.status is not RequestStatus.OPEN:
            return None
        members = await self._repository.drivers_near(request, self._clock.now())
        return Matches(request.event_id, request.is_test, request.passenger_id, members)

    async def still_open(self, ride_ids: Collection[uuid.UUID]) -> frozenset[uuid.UUID]:
        """The offers and requests among them that are still open."""
        offers = await self._repository.find_offers(ride_ids)
        now = self._clock.now()
        taking = {offer.id for offer in offers.values() if _takes_passengers(offer, now)}
        return frozenset(taking.union(await self._repository.open_requests_among(ride_ids)))

    async def booking_statuses(
        self, booking_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, BookingStatus]:
        return await self._repository.booking_statuses(booking_ids)

    async def looking(self, event_ids: Collection[uuid.UUID]) -> Looking:
        """Who still asks for a ride to these events, and who still has room."""
        return Looking(*await self._repository.members_looking(event_ids, self._clock.now()))


def _takes_passengers(offer: RideOffer, now: datetime) -> bool:
    return offer.status is OfferStatus.OPEN and offer.departure_at > now


def _parties(offer: RideOffer, booking: Booking) -> BookingParties:
    ended_by = {
        BookingStatus.CANCELLED_BY_DRIVER: Party.DRIVER,
        BookingStatus.CANCELLED_BY_PASSENGER: Party.PASSENGER,
    }
    return BookingParties(
        booking_id=booking.id,
        is_test=booking.is_test,
        driver_id=offer.driver_id,
        passenger_id=booking.passenger_id,
        initiated_by=booking.initiated_by,
        ended_by=ended_by.get(booking.status),
    )


# --- coordinators (the admin console, CS-006, calls these) --------------------------------


class RideKind(StrEnum):
    OFFER = "offer"
    REQUEST = "request"


_RIDES: dict[RideKind, type[RideOffer | RideRequest]] = {
    RideKind.OFFER: RideOffer,
    RideKind.REQUEST: RideRequest,
}


@dataclass(frozen=True, slots=True)
class RideNotes:
    """The notes of an offer or a request, for coordinators."""

    kind: RideKind
    id: uuid.UUID
    author_id: uuid.UUID
    is_test: bool
    notes: str | None
    notes_hidden: bool


class CaronasModeration:
    """What coordinators do with rides: hide notes, and read the no-show counts that members
    never see. Every change returns the `Change` that the console audits with it."""

    def __init__(
        self, repository: CaronasRepository, members: MemberDirectory, clock: Clock
    ) -> None:
        self._repository, self._members, self._clock = repository, members, clock

    @classmethod
    def on(cls, session: AsyncSession, clock: Clock) -> CaronasModeration:
        return cls(CaronasRepository(session), MemberDirectory.on(session), clock)

    async def set_notes_hidden(
        self, kind: RideKind, ride_id: uuid.UUID, by: uuid.UUID, *, hidden: bool
    ) -> Change:
        """Hide the notes of an offer or a request from other members, or show them again."""
        model = _RIDES[kind]
        is_test = await self._repository.cohort_of(model, ride_id)
        if is_test is None:
            raise _NOT_FOUND[kind]
        # Lock order: members, requests, offers (plan section 4).
        await self._members.lock_coordinator(by, is_test=is_test)
        if kind is RideKind.OFFER:
            ride: RideOffer | RideRequest = (await self._repository.lock_offers([ride_id]))[ride_id]
        else:
            ride = (await self._repository.lock_requests([ride_id]))[ride_id]
        changed = ride.hide_notes(by, self._clock.now()) if hidden else ride.show_notes()
        if not changed:
            raise NotesUnchangedError
        await self._repository.commit()
        action = AuditAction.NOTES_HIDDEN if hidden else AuditAction.NOTES_SHOWN
        return Change(action, _TARGETS[kind], ride_id)

    async def notes_of(
        self, kind: RideKind, ride_id: uuid.UUID, cohorts: Collection[bool]
    ) -> RideNotes:
        ride = await self._repository.find_ride(_RIDES[kind], ride_id)
        if ride is None or ride.is_test not in cohorts:
            raise _NOT_FOUND[kind]
        author = ride.driver_id if isinstance(ride, RideOffer) else ride.passenger_id
        return RideNotes(kind, ride.id, author, ride.is_test, ride.notes, ride.notes_hidden)

    async def rides_of_booking(
        self, booking_id: uuid.UUID, cohorts: Collection[bool]
    ) -> tuple[uuid.UUID, uuid.UUID | None] | None:
        """The offer and the request of a booking, if a coordinator of these cohorts may see
        them."""
        return await self._repository.rides_of_booking(booking_id, cohorts)

    async def ended_by_block_count(self, member_id: uuid.UUID, *, is_test: bool) -> int:
        """Departed rides that the member ended by a block in the last `NO_SHOW_PERIOD`."""
        since = self._clock.now() - NO_SHOW_PERIOD
        return await self._repository.ended_by_block(member_id, since, is_test=is_test)

    async def no_show_count(self, member_id: uuid.UUID, *, is_test: bool) -> int:
        """No-shows of the last `NO_SHOW_PERIOD`. Only the console calls it."""
        since = self._clock.now() - NO_SHOW_PERIOD
        counts = await self._repository.no_shows([member_id], since, is_test=is_test)
        return counts.get(member_id, 0)


class NotesUnchangedError(AppError):
    """They were hidden, or shown, already."""

    status = HTTPStatus.CONFLICT
    code = "notes-unchanged"


_NOT_FOUND: dict[RideKind, type[AppError]] = {
    RideKind.OFFER: OfferNotFoundError,
    RideKind.REQUEST: RequestNotFoundError,
}
_TARGETS = {RideKind.OFFER: AuditTarget.OFFER, RideKind.REQUEST: AuditTarget.REQUEST}


# --- worker: clean-up and periodic tasks -------------------------------------------------
# No new ride can appear meanwhile: the guards refuse them since the change that is being
# cleaned up. All of these do nothing the second time.


async def on_event_cancelled(session: AsyncSession, event: EventCancelled) -> None:
    """End every ride of the church event. `EventCancelled` itself tells the participants."""
    repository, now = CaronasRepository(session), _CLOCK.now()
    offer_ids, request_ids = await repository.rides_of_event(event.church_event_id)
    for request in (await repository.lock_requests(request_ids)).values():
        if request.status is RequestStatus.OPEN:
            request.cancel()
    for offer in (await repository.lock_offers(offer_ids)).values():
        if offer.status in RUNNING:
            offer.close(now)


async def on_member_suspended(session: AsyncSession, event: MemberSuspended) -> None:
    await _cancel_rides_of(session, event.member_id)


async def _cancel_rides_of(session: AsyncSession, member_id: uuid.UUID) -> None:
    """Cancel the member's rides that are not over, and tell the other parties."""
    member = (await MemberDirectory.on(session).lock_for_rides([member_id])).get(member_id)
    if member is None or member.is_approved:
        return  # Reactivated meanwhile: the rides may be new ones.
    await _end_rides_of(session, member_id, _CLOCK.now())


async def _end_rides_of(session: AsyncSession, member_id: uuid.UUID, now: datetime) -> None:
    """Call it with the member locked."""
    repository = CaronasRepository(session)
    catalog, event_ids = EventCatalog.on(session, _CLOCK), await repository.event_ids_of(member_id)
    unfinished = await catalog.unfinished(event_ids)
    offer_ids, request_ids = await repository.rides_of_member(
        member_id,
        unfinished,
        # The way back may start long after the event has ended.
        returning=await catalog.unfinished(event_ids, grace=TRAVEL_WINDOW),
    )
    for request in (await repository.lock_requests(request_ids)).values():
        if request.status is RequestStatus.OPEN:
            request.cancel()
    for offer in (await repository.lock_offers(offer_ids)).values():
        if offer.driver_id == member_id:
            if offer.status in RUNNING:
                # Suspended or leaving the app: not a late cancellation of theirs.
                offer.cancel(now, only_way_back=offer.event_id not in unfinished, counts=False)
        else:
            for booking in offer.bookings:
                if booking.passenger_id == member_id and booking.is_active:
                    offer.cancel_booking(booking, Party.PASSENGER, now, counts=False)
        await repository.publish(offer.pull_events())


async def on_member_blocked(session: AsyncSession, event: MemberBlockedMember) -> None:
    """End the bookings between the two that are not over, as if the blocker had left them.
    Protecting oneself is never a late cancellation; an accepted ride that had departed is
    marked for the coordinators instead, so a block cannot hide a no-show. Rides to an event
    that has ended have happened, and stay. Nothing stays accepted that the reveal would then
    refuse, which would tell of the block."""
    blocker, blocked = event.blocker_id, event.blocked_id
    members = MemberDirectory.on(session)
    await members.lock_for_rides([blocker, blocked])
    if not await members.are_blocked(blocker, blocked):
        return  # Unblocked meanwhile.
    repository, now = CaronasRepository(session), _CLOCK.now()
    catalog, event_ids = EventCatalog.on(session, _CLOCK), await repository.event_ids_of(blocker)
    unfinished = await catalog.unfinished(event_ids)
    offer_ids = await repository.offers_between(
        blocker,
        blocked,
        unfinished,
        returning=await catalog.unfinished(event_ids, grace=TRAVEL_WINDOW),
    )
    for offer in (await repository.lock_offers(offer_ids)).values():
        for booking in offer.bookings:
            pair = {offer.driver_id, booking.passenger_id} == {blocker, blocked}
            happened = offer.event_id not in unfinished and booking.direction is Direction.TO_EVENT
            if pair and booking.is_active and not happened:
                by = Party.DRIVER if offer.driver_id == blocker else Party.PASSENGER
                offer.cancel_booking(booking, by, now, counts=False, by_block=True)
        await repository.publish(offer.pull_events())


# Offers per run: a run must end well within the worker's 5 minutes.
COMPLETION_BATCH = 200


async def complete_bookings(session: AsyncSession) -> None:
    """Periodic task: `TRAVEL_WINDOW` after an event's end the no-show window is over, and its
    accepted bookings and running offers are completed (EC-B8). Bookings are chosen by their
    own status, never by their offer's. Takes the ride locks, members first, and commits per
    offer."""
    repository = CaronasRepository(session)
    members, catalog = MemberDirectory.on(session), EventCatalog.on(session, _CLOCK)
    event_ids = await repository.events_to_complete()
    going_on = set(await catalog.unfinished(event_ids, grace=TRAVEL_WINDOW))
    over = [event_id for event_id in event_ids if event_id not in going_on]
    if not over:
        return
    for offer_id in await repository.offers_to_complete(over, COMPLETION_BATCH):
        await members.lock_for_rides(await repository.people_of(offer_id))
        for offer in (await repository.lock_offers([offer_id])).values():
            offer.complete()
        await repository.commit()


async def expire_pending_bookings(session: AsyncSession) -> None:
    """Periodic task: bookings that nobody answered before the departure (EC-B3)."""
    repository, now = CaronasRepository(session), _CLOCK.now()
    for offer in (await repository.lock_offers(await repository.expired_offer_ids(now))).values():
        offer.expire_pending(now)


async def expire_exact_points(session: AsyncSession) -> None:
    """Periodic task: forget exact points as soon as nobody may need them (EC-T6). It has to run
    more often than hourly, because it leaves rows that are locked for its next run."""
    repository, catalog = CaronasRepository(session), EventCatalog.on(session, _CLOCK)
    event_ids = await repository.events_with_exact_points()
    await repository.forget_exact_points(
        event_ids,
        ongoing=await catalog.unfinished(event_ids),
        revealing=await catalog.unfinished(event_ids, grace=REVEAL_AFTER_EVENT),
    )


async def check_exact_points(session: AsyncSession) -> None:
    """Nightly: report exact points that outlived the hard cap. Changes nothing."""
    repository, catalog = CaronasRepository(session), EventCatalog.on(session, _CLOCK)
    event_ids = await repository.events_with_exact_points()
    expired = event_ids - await catalog.unfinished(event_ids, grace=POINT_HARD_CAP)
    if left := await repository.count_exact_points(expired):
        events = sorted(map(str, expired))[:_SAMPLE]
        logger.error(
            "exact locations outlived the hard cap", extra={"rows": left, "events": events}
        )


async def check_commitments(session: AsyncSession) -> None:
    """Nightly: report offers and bookings that do not match `event_commitments` (ADR 0011).
    The triggers make it impossible, so a person has to look. Changes nothing."""
    drift = await CaronasRepository(session).commitment_drift()
    if drift:
        logger.error(
            "ride commitments do not match the rides",
            extra={
                "count": len(drift),
                "offers": [str(offer) for offer, _ in drift if offer][:_SAMPLE],
                "bookings": [str(booking) for _, booking in drift if booking][:_SAMPLE],
            },
        )


async def delete_nearby_records(session: AsyncSession) -> None:
    """Periodic task: who was shown to whom is only needed while the event can be searched, and
    the number of searches only on its day. Yesterday's stay, for a search that runs at midnight."""
    repository, catalog = CaronasRepository(session), EventCatalog.on(session, _CLOCK)
    event_ids = await repository.events_with_exposure()
    over = event_ids - await catalog.unfinished(event_ids)
    await repository.delete_nearby_records(
        over=over, before=local_date(_CLOCK.now()) - timedelta(days=1)
    )


# --- personal data (ADR 0009) ------------------------------------------------------------


async def _export(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    repository = CaronasRepository(session)
    location = await repository.find_location(member_id)
    export = RidesExport(
        location=None if location is None else LocationExport.model_validate(location),
        offers=[OfferExport.model_validate(o) for o in await repository.all_offers_of(member_id)],
        requests=[
            RequestExport.model_validate(r) for r in await repository.all_requests_of(member_id)
        ],
        bookings=[
            BookingExport.model_validate(b) for b in await repository.all_bookings_of(member_id)
        ],
        searches=[SearchesExport.model_validate(q) for q in await repository.quotas_of(member_id)],
        exposure=[
            ExposureExport(event_id=event_id, people_shown=count)
            for event_id, count in await repository.exposure_of(member_id)
        ],
    )
    return export.model_dump(mode="json")


async def _purge(session: AsyncSession, member_id: uuid.UUID) -> None:
    """The caller holds the member's row. Ends the rides that are left too: the cancellation
    may have failed, or the rides came back with a restored backup."""
    await _end_rides_of(session, member_id, _CLOCK.now())
    await CaronasRepository(session).erase_member(member_id)


PERSONAL_DATA = PersonalData(
    name="caronas", export=_export, purge=_purge, on_deletion_requested=_cancel_rides_of
)
