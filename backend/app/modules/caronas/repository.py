"""Caronas queries. Everything that locks takes rows in id order."""

import uuid
from collections.abc import Awaitable, Callable, Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from http import HTTPStatus
from typing import ClassVar

from sqlalchemy import (
    ColumnElement,
    and_,
    delete,
    exists,
    func,
    literal,
    not_,
    or_,
    select,
    text,
    union,
    union_all,
    update,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.core.errors import AppError
from app.modules.caronas.models import (
    ACTIVE,
    RUNNING,
    ApiQuota,
    Booking,
    BookingStatus,
    CommitmentKind,
    Direction,
    EventCommitment,
    LegsType,
    MemberLocation,
    NearbyExposure,
    OfferStatus,
    Party,
    RequestStatus,
    RideOffer,
    RideRequest,
)
from app.modules.caronas.privacy import Candidate
from app.shared.clock import local_date
from app.shared.events import Message, publish
from app.shared.geo import GeoPoint, GeoPointType

# Deadlock, unique violation and exclusion violation.
_LOST_RACE = frozenset({"40P01", "23505", "23P01"})
# How far apart an offer and a request may start and still be told about each other. It is the
# widest radius of the nearby search (plan section 6).
MATCH_RADIUS_M = 10_000


class RidesBusyError(AppError):
    """Lost against other changes twice. Nothing was changed, so the app can repeat it."""

    status = HTTPStatus.SERVICE_UNAVAILABLE
    code = "rides-busy"
    headers: ClassVar[dict[str, str]] = {"Retry-After": "1"}


# These columns never change, so they are safe to read before the locks: they tell what to lock.


@dataclass(frozen=True, slots=True)
class OfferRef:
    event_id: uuid.UUID
    driver_id: uuid.UUID


@dataclass(frozen=True, slots=True)
class RequestRef:
    event_id: uuid.UUID
    passenger_id: uuid.UUID


@dataclass(frozen=True, slots=True)
class BookingRef:
    offer_id: uuid.UUID
    event_id: uuid.UUID
    driver_id: uuid.UUID
    passenger_id: uuid.UUID
    direction: Direction


# Every driving offer and accepted booking has exactly one commitment, and nothing else has
# (ADR 0011). One statement, so one snapshot. Each side without the other is a drift.
_COMMITMENT_DRIFT = """
WITH expected AS (
  SELECT event_id, driver_id AS member_id, ride_direction_legs(direction) AS legs,
         'driving' AS kind, id AS offer_id, NULL::uuid AS booking_id
    FROM ride_offers WHERE status IN ('open', 'full')
  UNION ALL
  SELECT event_id, passenger_id, legs, 'riding', NULL, id FROM bookings WHERE status = 'accepted'
), actual AS (
  SELECT event_id, member_id, legs, kind::text, offer_id, booking_id FROM event_commitments
)
SELECT DISTINCT offer_id, booking_id FROM (
  (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual)
  UNION ALL
  (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
) AS drift ORDER BY offer_id, booking_id
"""
# The private columns of rides. `MemberLocation.point` is not one: it is the member's own
# setting, kept until the purge.
_EXACT_POINTS = (RideOffer.origin_point, RideRequest.pickup_point, Booking.pickup_point)


def _overlaps(
    column: InstrumentedAttribute[Direction], direction: Direction
) -> ColumnElement[bool]:
    return column.bool_op("&&")(literal(direction, LegsType))


def _near(column: InstrumentedAttribute[GeoPoint | None], area: GeoPoint) -> ColumnElement[bool]:
    return func.ST_DWithin(column, literal(area, GeoPointType()), MATCH_RADIUS_M)


class CaronasRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def run[T](self, change: Callable[[], Awaitable[T]]) -> T:
        """Run a whole change and commit it, or undo all of it.

        The locks keep changes of the same people apart. If one still loses a race (a
        conflicting commitment, or a deadlock), it runs again, once: it then sees what the other
        one did, and its own checks give the reason. So it must load everything it uses.
        """
        for _ in range(2):
            try:
                return await self._run_once(change)
            except DBAPIError as error:
                if getattr(error.orig, "sqlstate", None) not in _LOST_RACE:
                    raise
        raise RidesBusyError

    async def _run_once[T](self, change: Callable[[], Awaitable[T]]) -> T:
        try:
            result = await change()
            await self._session.commit()
        except BaseException:
            await self._session.rollback()
            raise
        return result

    async def publish(self, messages: Iterable[Message]) -> None:
        await publish(self._session, messages)

    async def flush(self) -> None:
        await self._session.flush()

    async def commit(self) -> None:
        await self._session.commit()

    def add(self, ride: RideOffer | RideRequest) -> None:
        self._session.add(ride)

    # --- what to lock -------------------------------------------------------------------

    async def offer_ref(self, offer_id: uuid.UUID, *, is_test: bool) -> OfferRef | None:
        result = await self._session.execute(
            select(RideOffer.event_id, RideOffer.driver_id).where(
                RideOffer.id == offer_id, RideOffer.is_test == is_test
            )
        )
        row = result.one_or_none()
        return None if row is None else OfferRef(row.event_id, row.driver_id)

    async def request_ref(self, request_id: uuid.UUID, *, is_test: bool) -> RequestRef | None:
        result = await self._session.execute(
            select(RideRequest.event_id, RideRequest.passenger_id).where(
                RideRequest.id == request_id, RideRequest.is_test == is_test
            )
        )
        row = result.one_or_none()
        return None if row is None else RequestRef(row.event_id, row.passenger_id)

    async def booking_ref(self, booking_id: uuid.UUID, *, is_test: bool) -> BookingRef | None:
        result = await self._session.execute(
            select(
                Booking.offer_id,
                Booking.event_id,
                RideOffer.driver_id,
                Booking.passenger_id,
                Booking.direction,
            )
            .join(RideOffer, RideOffer.id == Booking.offer_id)
            .where(Booking.id == booking_id, Booking.is_test == is_test)
        )
        row = result.one_or_none()
        return None if row is None else BookingRef(*row)

    async def cohort_of(
        self, ride: type[RideOffer | RideRequest], ride_id: uuid.UUID
    ) -> bool | None:
        """Whether the ride belongs to the test cohort; None if it does not exist."""
        return await self._session.scalar(select(ride.is_test).where(ride.id == ride_id))

    async def find_ride(
        self, ride: type[RideOffer | RideRequest], ride_id: uuid.UUID
    ) -> RideOffer | RideRequest | None:
        return await self._session.get(ride, ride_id, populate_existing=True)

    async def rides_of_booking(
        self, booking_id: uuid.UUID, cohorts: Collection[bool]
    ) -> tuple[uuid.UUID, uuid.UUID | None] | None:
        row = (
            await self._session.execute(
                select(Booking.offer_id, Booking.request_id).where(
                    Booking.id == booking_id, Booking.is_test.in_(cohorts)
                )
            )
        ).one_or_none()
        return None if row is None else (row.offer_id, row.request_id)

    async def open_request_ids(
        self, passenger_id: uuid.UUID, event_id: uuid.UUID, direction: Direction
    ) -> Sequence[uuid.UUID]:
        ids = await self._session.scalars(
            select(RideRequest.id).where(
                RideRequest.passenger_id == passenger_id,
                RideRequest.event_id == event_id,
                RideRequest.status == RequestStatus.OPEN,
                _overlaps(RideRequest.legs, direction),
            )
        )
        return ids.all()

    async def offers_awaiting(
        self, passenger_id: uuid.UUID, event_id: uuid.UUID, direction: Direction
    ) -> Sequence[uuid.UUID]:
        """Offers with a pending booking of the passenger for some of these legs."""
        ids = await self._session.scalars(
            select(Booking.offer_id).where(
                Booking.passenger_id == passenger_id,
                Booking.event_id == event_id,
                Booking.status == BookingStatus.PENDING,
                _overlaps(Booking.direction, direction),
            )
        )
        return ids.all()

    async def offers_booked_for(self, request_id: uuid.UUID) -> Sequence[uuid.UUID]:
        """Offers with a pending booking for the request."""
        ids = await self._session.scalars(
            select(Booking.offer_id).where(
                Booking.request_id == request_id, Booking.status == BookingStatus.PENDING
            )
        )
        return ids.all()

    async def expired_offer_ids(self, now: datetime) -> Sequence[uuid.UUID]:
        """Offers that departed with bookings still pending."""
        ids = await self._session.scalars(
            select(RideOffer.id)
            .join(Booking, Booking.offer_id == RideOffer.id)
            .where(Booking.status == BookingStatus.PENDING, RideOffer.departure_at <= now)
            .distinct()
        )
        return ids.all()

    async def rides_of_event(
        self, event_id: uuid.UUID
    ) -> tuple[Sequence[uuid.UUID], Sequence[uuid.UUID]]:
        """Ids of its running offers and open requests."""
        offers = await self._session.scalars(
            select(RideOffer.id).where(
                RideOffer.event_id == event_id, RideOffer.status.in_(RUNNING)
            )
        )
        requests = await self._session.scalars(
            select(RideRequest.id).where(
                RideRequest.event_id == event_id, RideRequest.status == RequestStatus.OPEN
            )
        )
        return offers.all(), requests.all()

    async def rides_of_member(
        self,
        member_id: uuid.UUID,
        event_ids: Collection[uuid.UUID],
        *,
        returning: Collection[uuid.UUID],
    ) -> tuple[Sequence[uuid.UUID], Sequence[uuid.UUID]]:
        """Ids of the offers they drive or have an active booking on, and of their open
        requests: all of `event_ids`, and the ones with a way back of `returning`."""
        back = Direction.FROM_EVENT
        offers = await self._session.scalars(
            select(RideOffer.id)
            .where(
                RideOffer.driver_id == member_id,
                RideOffer.status.in_(RUNNING),
                RideOffer.event_id.in_(event_ids)
                | (RideOffer.event_id.in_(returning) & (RideOffer.direction != Direction.TO_EVENT)),
            )
            .union(
                select(Booking.offer_id).where(
                    Booking.passenger_id == member_id,
                    Booking.status.in_(ACTIVE),
                    Booking.event_id.in_(event_ids)
                    | (Booking.event_id.in_(returning) & _overlaps(Booking.direction, back)),
                )
            )
        )
        requests = await self._session.scalars(
            select(RideRequest.id).where(
                RideRequest.passenger_id == member_id,
                RideRequest.status == RequestStatus.OPEN,
                RideRequest.event_id.in_(event_ids)
                | (RideRequest.event_id.in_(returning) & _overlaps(RideRequest.legs, back)),
            )
        )
        return offers.all(), requests.all()

    async def offers_between(
        self,
        one: uuid.UUID,
        other: uuid.UUID,
        event_ids: Collection[uuid.UUID],
        *,
        returning: Collection[uuid.UUID],
    ) -> Sequence[uuid.UUID]:
        """Offers with an active booking where one drives the other: all of `event_ids`, and
        the ones with a way back of `returning`."""
        pair = or_(
            (RideOffer.driver_id == one) & (Booking.passenger_id == other),
            (RideOffer.driver_id == other) & (Booking.passenger_id == one),
        )
        ids = await self._session.scalars(
            select(Booking.offer_id)
            .join(RideOffer, RideOffer.id == Booking.offer_id)
            .where(
                pair,
                Booking.status.in_(ACTIVE),
                Booking.event_id.in_(event_ids)
                | (
                    Booking.event_id.in_(returning)
                    & _overlaps(Booking.direction, Direction.FROM_EVENT)
                ),
            )
            .distinct()
        )
        return ids.all()

    async def events_to_complete(self) -> Sequence[uuid.UUID]:
        """Events with accepted bookings or running offers, whatever the offers' status."""
        ids = await self._session.execute(
            union(
                select(Booking.event_id).where(Booking.status == BookingStatus.ACCEPTED),
                select(RideOffer.event_id).where(RideOffer.status.in_(RUNNING)),
            )
        )
        return ids.scalars().all()

    async def offers_to_complete(
        self, event_ids: Collection[uuid.UUID], limit: int
    ) -> Sequence[uuid.UUID]:
        """Their running offers, and every offer with an accepted booking: an offer cancelled
        after its event keeps the accepted rides to it (CS-008)."""
        accepted = select(Booking.offer_id).where(
            Booking.event_id.in_(event_ids), Booking.status == BookingStatus.ACCEPTED
        )
        ids = await self._session.scalars(
            select(RideOffer.id)
            .where(
                RideOffer.event_id.in_(event_ids),
                RideOffer.status.in_(RUNNING) | RideOffer.id.in_(accepted),
            )
            .order_by(RideOffer.id)
            .limit(limit)
        )
        return ids.all()

    async def people_of(self, offer_id: uuid.UUID) -> set[uuid.UUID]:
        """The driver and the accepted passengers."""
        rows = await self._session.execute(
            select(RideOffer.driver_id, Booking.passenger_id)
            .outerjoin(
                Booking,
                and_(Booking.offer_id == RideOffer.id, Booking.status == BookingStatus.ACCEPTED),
            )
            .where(RideOffer.id == offer_id)
        )
        return {member for row in rows for member in row if member is not None}

    async def ended_by_block(self, member_id: uuid.UUID, since: datetime, *, is_test: bool) -> int:
        """Departed rides that the member ended by a block since then."""
        ended = (Booking.ended_by_block_at > since) & (Booking.is_test == is_test)
        as_driver = (Booking.status == BookingStatus.CANCELLED_BY_DRIVER) & (
            RideOffer.driver_id == member_id
        )
        as_passenger = (Booking.status == BookingStatus.CANCELLED_BY_PASSENGER) & (
            Booking.passenger_id == member_id
        )
        count = await self._session.scalar(
            select(func.count())
            .select_from(Booking)
            .join(RideOffer, RideOffer.id == Booking.offer_id)
            .where(ended, as_driver | as_passenger)
        )
        return int(count or 0)

    async def no_shows(
        self, member_ids: Collection[uuid.UUID], since: datetime, *, is_test: bool
    ) -> dict[uuid.UUID, int]:
        """On how many rides each was marked as missing since then, as a driver or a passenger,
        in rides of that cohort. A driver missed by three passengers missed one ride."""
        marked = (Booking.no_show_at > since) & (Booking.is_test == is_test)
        missing = union_all(
            select(Booking.passenger_id.label("member_id"), Booking.offer_id).where(
                marked, Booking.no_show_by == Party.DRIVER, Booking.passenger_id.in_(member_ids)
            ),
            select(RideOffer.driver_id.label("member_id"), Booking.offer_id)
            .join(Booking, Booking.offer_id == RideOffer.id)
            .where(
                marked, Booking.no_show_by == Party.PASSENGER, RideOffer.driver_id.in_(member_ids)
            ),
        ).subquery()
        rows = await self._session.execute(
            select(missing.c.member_id, func.count(missing.c.offer_id.distinct())).group_by(
                missing.c.member_id
            )
        )
        return dict(rows.tuples().all())

    # --- locks: requests first, then offers -----------------------------------------------

    async def lock_requests(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, RideRequest]:
        if not ids:
            return {}
        rows = await self._session.scalars(
            select(RideRequest)
            .where(RideRequest.id.in_(ids))
            .order_by(RideRequest.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return {request.id: request for request in rows}

    async def lock_offers(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, RideOffer]:
        """With their bookings, which change only under this lock."""
        if not ids:
            return {}
        rows = await self._session.scalars(
            select(RideOffer)
            .where(RideOffer.id.in_(ids))
            .order_by(RideOffer.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return {offer.id: offer for offer in rows}

    # --- reads --------------------------------------------------------------------------

    async def commitment(
        self,
        member_id: uuid.UUID,
        event_id: uuid.UUID,
        direction: Direction,
        *,
        besides: uuid.UUID | None = None,
    ) -> CommitmentKind | None:
        """What the member already does on some of these legs. `besides` is an offer to leave
        out."""
        query = select(EventCommitment.kind).where(
            EventCommitment.member_id == member_id,
            EventCommitment.event_id == event_id,
            _overlaps(EventCommitment.legs, direction),
        )
        if besides is not None:
            query = query.where(EventCommitment.offer_id.is_distinct_from(besides))
        return await self._session.scalar(query.limit(1))

    async def find_offer(self, offer_id: uuid.UUID) -> RideOffer:
        return await self._session.get_one(RideOffer, offer_id)

    async def event_ids_of(self, member_id: uuid.UUID) -> Sequence[uuid.UUID]:
        """Every event the member has ever had a ride for."""
        ids = await self._session.execute(
            union(
                select(RideOffer.event_id).where(RideOffer.driver_id == member_id),
                select(RideRequest.event_id).where(RideRequest.passenger_id == member_id),
                select(Booking.event_id).where(Booking.passenger_id == member_id),
            )
        )
        return ids.scalars().all()

    async def offers_of(
        self, member_id: uuid.UUID, event_ids: Collection[uuid.UUID]
    ) -> Sequence[RideOffer]:
        """The offers they drive or have a booking on, with all the bookings."""
        booked = select(Booking.offer_id).where(Booking.passenger_id == member_id)
        rows = await self._session.scalars(
            select(RideOffer)
            .where(
                RideOffer.event_id.in_(event_ids),
                (RideOffer.driver_id == member_id) | RideOffer.id.in_(booked),
            )
            .order_by(RideOffer.created_at, RideOffer.id)
        )
        return rows.all()

    async def requests_of(
        self, member_id: uuid.UUID, event_ids: Collection[uuid.UUID]
    ) -> Sequence[RideRequest]:
        rows = await self._session.scalars(
            select(RideRequest)
            .where(RideRequest.event_id.in_(event_ids), RideRequest.passenger_id == member_id)
            .order_by(RideRequest.created_at, RideRequest.id)
        )
        return rows.all()

    # --- nearby search --------------------------------------------------------------------
    # Every distance is measured to an area point. A query must never use an exact one: its
    # results, their order or their number would tell more than the area does (ADR 0005).

    async def offers_near(
        self,
        event_id: uuid.UUID,
        centre: GeoPoint,
        radius_m: float,
        *,
        besides: uuid.UUID,
        now: datetime,
    ) -> list[Candidate]:
        """Offers of others that can still be booked, the nearest first."""
        distance = func.ST_Distance(RideOffer.origin_area_point, literal(centre, GeoPointType()))
        rows = await self._session.execute(
            select(RideOffer.id, RideOffer.driver_id, distance)
            .where(
                RideOffer.event_id == event_id,
                RideOffer.driver_id != besides,
                RideOffer.status == OfferStatus.OPEN,
                RideOffer.departure_at > now,
                distance <= radius_m,
            )
            .order_by(distance, RideOffer.id)
        )
        return [Candidate(*row) for row in rows]

    async def requests_near(
        self, event_id: uuid.UUID, centre: GeoPoint, radius_m: float, *, besides: uuid.UUID
    ) -> list[Candidate]:
        """Open requests of others, the nearest first."""
        distance = func.ST_Distance(RideRequest.pickup_area_point, literal(centre, GeoPointType()))
        rows = await self._session.execute(
            select(RideRequest.id, RideRequest.passenger_id, distance)
            .where(
                RideRequest.event_id == event_id,
                RideRequest.passenger_id != besides,
                RideRequest.status == RequestStatus.OPEN,
                distance <= radius_m,
            )
            .order_by(distance, RideRequest.id)
        )
        return [Candidate(*row) for row in rows]

    async def has_open_offer(
        self, driver_id: uuid.UUID, event_id: uuid.UUID, now: datetime
    ) -> bool:
        own = exists().where(
            RideOffer.driver_id == driver_id,
            RideOffer.event_id == event_id,
            RideOffer.status == OfferStatus.OPEN,
            RideOffer.departure_at > now,
        )
        return bool(await self._session.scalar(select(own)))

    async def requests_by_id(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, RideRequest]:
        rows = await self._session.scalars(select(RideRequest).where(RideRequest.id.in_(ids)))
        return {request.id: request for request in rows}

    async def quota(self, member_id: uuid.UUID, day: date) -> ApiQuota:
        """Call it with the member's location locked, like `exposed_to` and `expose`."""
        quota = await self._session.get(ApiQuota, (member_id, day), populate_existing=True)
        if quota is None:
            quota = ApiQuota(member_id=member_id, day=day, nearby_calls=0)
            self._session.add(quota)
        return quota

    async def exposed_to(self, member_id: uuid.UUID, event_id: uuid.UUID) -> set[uuid.UUID]:
        targets = await self._session.scalars(
            select(NearbyExposure.target_id).where(
                NearbyExposure.member_id == member_id, NearbyExposure.event_id == event_id
            )
        )
        return set(targets)

    def expose(
        self, member_id: uuid.UUID, event_id: uuid.UUID, targets: Iterable[uuid.UUID]
    ) -> None:
        self._session.add_all(
            NearbyExposure(member_id=member_id, event_id=event_id, target_id=target)
            for target in targets
        )

    # --- reveal ---------------------------------------------------------------------------

    async def exact_pickup(self, booking: Booking) -> GeoPoint | None:
        """The booking's own point, or else its request's."""
        if booking.request_id is None:
            return booking.pickup_point
        return await self._session.scalar(
            select(RideRequest.pickup_point).where(RideRequest.id == booking.request_id)
        )

    # --- retention (EC-T6) and nightly checks ---------------------------------------------

    async def events_with_exact_points(self) -> set[uuid.UUID]:
        found = await self._session.execute(
            union(
                *(
                    select(point.class_.event_id).where(point.is_not(None))
                    for point in _EXACT_POINTS
                )
            )
        )
        return set(found.scalars())

    async def forget_exact_points(
        self,
        event_ids: Collection[uuid.UUID],
        *,
        ongoing: Collection[uuid.UUID],
        revealing: Collection[uuid.UUID],
    ) -> None:
        """Null the points of these events that nobody may need any more.

        `ongoing` events have not ended, and those in `revealing` may still have a reveal for
        the way back. A booking counts by its own status, never by its offer's: a cancelled
        offer can keep accepted rides to the event.

        Rows that a change holds are left for the next run. So this never waits for a lock
        while it holds others, and cannot deadlock with a change.
        """
        back = _overlaps(Booking.direction, Direction.FROM_EVENT)
        may_reveal = or_(Booking.event_id.in_(ongoing), back)
        booking_needs_it = or_(
            Booking.status == BookingStatus.PENDING,
            and_(Booking.status == BookingStatus.ACCEPTED, may_reveal),
        )
        request_needs_it = or_(
            RideRequest.status == RequestStatus.OPEN,
            exists().where(Booking.request_id == RideRequest.id, booking_needs_it),
        )
        for point, needed in (
            (RideOffer.origin_point, RideOffer.status.in_(RUNNING)),
            (RideRequest.pickup_point, request_needs_it),
            (Booking.pickup_point, booking_needs_it),
        ):
            table = point.class_
            unused = (
                select(table.id)
                .where(
                    point.is_not(None),
                    table.event_id.in_(event_ids),
                    not_(and_(table.event_id.in_(revealing), needed)),
                )
                .order_by(table.id)
                .with_for_update(key_share=True, skip_locked=True)
            )
            ids = (await self._session.scalars(unused)).all()
            await self._session.execute(
                update(table).where(table.id.in_(ids)).values({point: None}),
                execution_options={"synchronize_session": False},
            )

    async def count_exact_points(self, event_ids: Collection[uuid.UUID]) -> dict[str, int]:
        """By table, without the tables that have none."""
        counts: dict[str, int] = {}
        for point in _EXACT_POINTS:
            table = point.class_
            count = await self._session.scalar(
                select(func.count()).where(point.is_not(None), table.event_id.in_(event_ids))
            )
            if count:
                counts[table.__tablename__] = count
        return counts

    async def commitment_drift(self) -> Sequence[tuple[uuid.UUID | None, uuid.UUID | None]]:
        """Offers and bookings whose commitment is missing, wrong or left over."""
        rows = await self._session.execute(text(_COMMITMENT_DRIFT))
        return [(row.offer_id, row.booking_id) for row in rows]

    async def events_with_exposure(self) -> set[uuid.UUID]:
        return set(await self._session.scalars(select(NearbyExposure.event_id).distinct()))

    async def delete_nearby_records(self, *, over: Collection[uuid.UUID], before: date) -> None:
        await self._session.execute(delete(NearbyExposure).where(NearbyExposure.event_id.in_(over)))
        await self._session.execute(delete(ApiQuota).where(ApiQuota.day < before))

    # --- for Notifications ----------------------------------------------------------------
    # Distances are between the 500 m areas, never between exact points.

    async def find_offers(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, RideOffer]:
        rows = await self._session.scalars(
            select(RideOffer).where(RideOffer.id.in_(ids)).execution_options(populate_existing=True)
        )
        return {offer.id: offer for offer in rows}

    async def offers_leaving(self, now: datetime, until: datetime) -> Sequence[RideOffer]:
        """Running offers with an accepted booking that leave after `now` and by `until`, and
        those with somebody who only comes back from a round trip: when that is, their event
        tells."""
        accepted = (Booking.offer_id == RideOffer.id) & (Booking.status == BookingStatus.ACCEPTED)
        leaves = (RideOffer.departure_at > now) & (RideOffer.departure_at <= until)
        only_back = (
            exists().where(accepted, Booking.direction == Direction.FROM_EVENT).correlate(RideOffer)
        )
        rows = await self._session.scalars(
            select(RideOffer)
            .where(
                RideOffer.status.in_(RUNNING),
                exists().where(accepted).correlate(RideOffer),
                leaves | ((RideOffer.direction == Direction.ROUND_TRIP) & only_back),
            )
            .order_by(RideOffer.id)
            .execution_options(populate_existing=True)
        )
        return rows.all()

    async def find_booking_offer(self, booking_id: uuid.UUID) -> RideOffer | None:
        """The offer of a booking, with all its bookings."""
        return await self._session.scalar(
            select(RideOffer)
            .join(Booking, Booking.offer_id == RideOffer.id)
            .where(Booking.id == booking_id)
            .execution_options(populate_existing=True)
        )

    async def find_request(self, request_id: uuid.UUID) -> RideRequest | None:
        return await self._session.get(RideRequest, request_id, populate_existing=True)

    async def open_requests_among(self, ids: Collection[uuid.UUID]) -> Sequence[uuid.UUID]:
        rows = await self._session.scalars(
            select(RideRequest.id).where(
                RideRequest.id.in_(ids), RideRequest.status == RequestStatus.OPEN
            )
        )
        return rows.all()

    async def booking_statuses(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, BookingStatus]:
        rows = await self._session.execute(
            select(Booking.id, Booking.status).where(Booking.id.in_(ids))
        )
        return {row.id: row.status for row in rows}

    async def members_looking(
        self, event_ids: Collection[uuid.UUID], now: datetime
    ) -> tuple[set[tuple[uuid.UUID, uuid.UUID]], set[tuple[uuid.UUID, uuid.UUID]]]:
        """(event, member) of the open requests, and of the offers with room."""
        requests = await self._session.execute(
            select(RideRequest.event_id, RideRequest.passenger_id).where(
                RideRequest.event_id.in_(event_ids), RideRequest.status == RequestStatus.OPEN
            )
        )
        offers = await self._session.execute(
            select(RideOffer.event_id, RideOffer.driver_id).where(
                RideOffer.event_id.in_(event_ids),
                RideOffer.status == OfferStatus.OPEN,
                RideOffer.departure_at > now,
            )
        )
        return {(e, m) for e, m in requests}, {(e, m) for e, m in offers}

    async def participants(self, event_id: uuid.UUID) -> Sequence[uuid.UUID]:
        """Members with a running offer, an active booking or an open request."""
        rows = await self._session.execute(
            union(
                select(RideOffer.driver_id).where(
                    RideOffer.event_id == event_id, RideOffer.status.in_(RUNNING)
                ),
                select(Booking.passenger_id).where(
                    Booking.event_id == event_id, Booking.status.in_(ACTIVE)
                ),
                select(RideRequest.passenger_id).where(
                    RideRequest.event_id == event_id, RideRequest.status == RequestStatus.OPEN
                ),
            )
        )
        return rows.scalars().all()

    async def passengers_near(self, offer: RideOffer) -> Sequence[uuid.UUID]:
        """With an open request for some of the offer's legs that fits in its free seats."""
        if offer.origin_area_point is None:
            return []
        rows = await self._session.scalars(
            select(RideRequest.passenger_id)
            .where(
                RideRequest.event_id == offer.event_id,
                RideRequest.status == RequestStatus.OPEN,
                RideRequest.passenger_id != offer.driver_id,
                _overlaps(RideRequest.legs, offer.direction),
                RideRequest.seats_needed <= offer.seats_total - offer.seats_taken,
                _near(RideRequest.pickup_area_point, offer.origin_area_point),
            )
            .distinct()
        )
        return rows.all()

    async def drivers_near(self, request: RideRequest, now: datetime) -> Sequence[uuid.UUID]:
        """With an open offer for some of the request's legs that has seats enough."""
        if request.pickup_area_point is None:
            return []
        taken = (
            select(func.coalesce(func.sum(Booking.seats), 0))
            .where(Booking.offer_id == RideOffer.id, Booking.status == BookingStatus.ACCEPTED)
            .scalar_subquery()
        )
        directions = [d for d in Direction if d.common(request.direction)]
        rows = await self._session.scalars(
            select(RideOffer.driver_id)
            .where(
                RideOffer.event_id == request.event_id,
                RideOffer.status == OfferStatus.OPEN,
                RideOffer.departure_at > now,
                RideOffer.driver_id != request.passenger_id,
                RideOffer.direction.in_(directions),
                RideOffer.seats_total - taken >= request.seats_needed,
                _near(RideOffer.origin_area_point, request.pickup_area_point),
            )
            .distinct()
        )
        return rows.all()

    # --- export and purge ----------------------------------------------------------------

    async def all_offers_of(self, member_id: uuid.UUID) -> Sequence[RideOffer]:
        rows = await self._session.scalars(
            select(RideOffer).where(RideOffer.driver_id == member_id).order_by(RideOffer.id)
        )
        return rows.all()

    async def all_requests_of(self, member_id: uuid.UUID) -> Sequence[RideRequest]:
        rows = await self._session.scalars(
            select(RideRequest)
            .where(RideRequest.passenger_id == member_id)
            .order_by(RideRequest.id)
        )
        return rows.all()

    async def all_bookings_of(self, member_id: uuid.UUID) -> Sequence[Booking]:
        """As a passenger."""
        rows = await self._session.scalars(
            select(Booking).where(Booking.passenger_id == member_id).order_by(Booking.id)
        )
        return rows.all()

    async def quotas_of(self, member_id: uuid.UUID) -> Sequence[ApiQuota]:
        rows = await self._session.scalars(
            select(ApiQuota).where(ApiQuota.member_id == member_id).order_by(ApiQuota.day)
        )
        return rows.all()

    async def exposure_of(self, member_id: uuid.UUID) -> Sequence[tuple[uuid.UUID, int]]:
        """By event, how many people the member was shown."""
        rows = await self._session.execute(
            select(NearbyExposure.event_id, func.count())
            .where(NearbyExposure.member_id == member_id)
            .group_by(NearbyExposure.event_id)
            .order_by(NearbyExposure.event_id)
        )
        return [(event_id, count) for event_id, count in rows]

    async def erase_member(self, member_id: uuid.UUID) -> None:
        """Every place, area and text of the member, whatever the status of the ride. The rides
        stay, for the history of the other people."""
        await self._session.flush()
        for statement in (
            update(MemberLocation)
            .where(MemberLocation.member_id == member_id)
            .values(point=None, area_point=None),
            update(RideRequest)
            .where(RideRequest.passenger_id == member_id)
            .values(pickup_point=None, pickup_area_point=None, notes=None),
            update(RideOffer)
            .where(RideOffer.driver_id == member_id)
            .values(origin_point=None, origin_area_point=None, vehicle_description="", notes=None),
            update(Booking)
            .where(Booking.passenger_id == member_id)
            .values(pickup_point=None, pickup_area_point=None),
            delete(ApiQuota).where(ApiQuota.member_id == member_id),
            # What they saw. That others saw them stays until the event is over.
            delete(NearbyExposure).where(NearbyExposure.member_id == member_id),
        ):
            await self._session.execute(statement, execution_options={"synchronize_session": False})

    # --- saved location -----------------------------------------------------------------

    async def find_location(self, member_id: uuid.UUID) -> MemberLocation | None:
        return await self._session.get(MemberLocation, member_id, populate_existing=True)

    async def hold_location(self, member_id: uuid.UUID) -> MemberLocation | None:
        """Its lock keeps the searches of one member apart, and the location in place."""
        return await self._session.get(
            MemberLocation, member_id, populate_existing=True, with_for_update={"key_share": True}
        )

    async def lock_location(self, member_id: uuid.UUID, now: datetime) -> MemberLocation:
        """Creates an empty one if needed, so that there is always a row to lock."""
        await self._session.execute(
            insert(MemberLocation)
            .values(member_id=member_id, changed_on=local_date(now), changes=0)
            .on_conflict_do_nothing()
        )
        return await self._session.get_one(
            MemberLocation, member_id, populate_existing=True, with_for_update=True
        )
