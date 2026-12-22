"""What the database guarantees on its own, as the application role (ADR 0011)."""

import random
import uuid
from collections import Counter
from typing import Any

import pytest
from sqlalchemy import (
    Executable,
    Insert,
    Table,
    Update,
    delete,
    insert,
    select,
    text,
    type_coerce,
    update,
)
from sqlalchemy.dialects.postgresql import INT4RANGE, Range
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, create_async_engine

from app.modules.caronas.models import (
    BookingStatus,
    CommitmentKind,
    Direction,
    EventCommitment,
    OfferStatus,
    Party,
    RequestStatus,
)
from app.modules.membership.models import Member
from app.shared.clock import SystemClock
from app.shared.geo import GeoPoint
from app.shared.ids import new_id
from app.shared.orm import Base
from tests.helpers.database import Database
from tests.helpers.events import make_event
from tests.helpers.membership import make_member
from tests.integration.test_database_roles import INSUFFICIENT_PRIVILEGE

EXCLUSION, FOREIGN_KEY, CHECK, UNIQUE = "23P01", "23503", "23514", "23505"

type Row = tuple[uuid.UUID, Insert | Update]
OFFERS, REQUESTS, BOOKINGS = (
    Base.metadata.tables[name] for name in ("ride_offers", "ride_requests", "bookings")
)
AREA = GeoPoint(lat=-10.5, lng=-50.25)


def legs(lower: int, upper: int) -> Any:
    """Any range, also one that is not a `Direction`."""
    return type_coerce(Range(lower, upper), INT4RANGE)


def change(table: Table, row_id: uuid.UUID, **values: Any) -> Update:
    return update(table).where(table.c.id == row_id).values(**values)


class Tables:
    """Rows written directly to the tables, so that no rule of the application helps."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self.now = SystemClock().now()
        self.driver, self.passenger, self.tester = (make_member(self.now) for _ in range(3))
        self.tester.is_test = True
        self.event = make_event(self.now, self.driver.id)
        self.other_event = make_event(self.now, self.driver.id)
        self.test_event = make_event(self.now, self.driver.id, is_test=True)

    async def set_up(self) -> None:
        for rows in (
            [self.driver, self.passenger, self.tester],
            [self.event, self.other_event, self.test_event],
        ):
            self.session.add_all(rows)
            await self.session.flush()

    async def run(self, statement: Executable) -> None:
        await self.session.execute(statement)

    async def error(self, statement: Executable) -> str | None:
        with pytest.raises(DBAPIError) as error:
            async with self.session.begin_nested():
                await self.run(statement)
        return getattr(error.value.orig, "sqlstate", None)

    def offer(self, driver: Member, **values: Any) -> Row:
        row_id = new_id()
        row = {
            "event_id": self.event.id,
            "is_test": driver.is_test,
            "direction": Direction.ROUND_TRIP,
            "status": OfferStatus.OPEN,
            "seats_total": 3,
            "origin_area_point": AREA,
            "departure_at": self.now,
            "vehicle_description": "Gol",
            "created_at": self.now,
        } | values
        return row_id, insert(OFFERS).values(id=row_id, driver_id=driver.id, **row)

    def request(self, passenger: Member, **values: Any) -> Row:
        row_id, direction = new_id(), values.get("direction", Direction.ROUND_TRIP)
        row = {
            "event_id": self.event.id,
            "direction": direction,
            "legs": direction,
            "status": RequestStatus.OPEN,
            "seats_needed": 1,
            "accompanying_minors": 0,
            "pickup_area_point": AREA,
            "created_at": self.now,
        } | values
        return row_id, insert(REQUESTS).values(
            id=row_id, passenger_id=passenger.id, is_test=passenger.is_test, **row
        )

    def booking(self, offer_id: uuid.UUID, passenger: Member, **values: Any) -> Row:
        row_id = new_id()
        row = {
            "event_id": self.event.id,
            "legs": Direction.ROUND_TRIP,
            "status": BookingStatus.ACCEPTED,
            "seats": 1,
            "accompanying_minors": 0,
            "pickup_area_point": AREA,
            "initiated_by": Party.PASSENGER,
            "created_at": self.now,
        } | values
        return row_id, insert(BOOKINGS).values(
            id=row_id,
            offer_id=offer_id,
            passenger_id=passenger.id,
            is_test=passenger.is_test,
            **row,
        )

    async def add(self, row: Row) -> uuid.UUID:
        await self.run(row[1])
        return row[0]

    async def commitments(self) -> set[tuple[uuid.UUID, CommitmentKind, Direction]]:
        rows = await self.session.execute(
            select(EventCommitment.member_id, EventCommitment.kind, EventCommitment.legs)
        )
        return {(row.member_id, row.kind, row.legs) for row in rows}


@pytest.fixture
async def tables(db_session: AsyncSession) -> Tables:
    tables = Tables(db_session)
    await tables.set_up()
    return tables


# --- grants ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "statement",
    [
        "INSERT INTO event_commitments (id) VALUES (gen_random_uuid())",
        "UPDATE event_commitments SET kind = 'riding'",
        "DELETE FROM event_commitments",
        "TRUNCATE event_commitments",
        "DELETE FROM ride_offers",
        "DELETE FROM bookings",
        "DELETE FROM ride_requests",
        "INSERT INTO member_blocks VALUES (gen_random_uuid(), gen_random_uuid(), now())",
        "ALTER TABLE ride_offers DISABLE TRIGGER sync_commitment",
        "SET session_replication_role = replica",
    ],
)
async def test_app_role_is_refused(tables: Tables, statement: str) -> None:
    assert await tables.error(text(statement)) == INSUFFICIENT_PRIVILEGE


async def test_definer_functions_are_owned_and_pinned(owner: AsyncConnection) -> None:
    rows = await owner.execute(
        text(
            "SELECT proname, proowner::regrole::text, proconfig,"
            " has_function_privilege('carona_app', oid, 'EXECUTE') FROM pg_proc"
            " WHERE prosecdef AND pronamespace = 'public'::regnamespace AND proname LIKE 'sync%'"
            " ORDER BY proname"
        )
    )
    path = ["search_path=pg_catalog, public, pg_temp"]
    assert [tuple(row) for row in rows] == [
        ("sync_booking_commitment", "carona_owner", path, False),
        ("sync_offer_commitment", "carona_owner", path, False),
    ]


# --- triggers -------------------------------------------------------------------------------


async def test_commitment_follows_the_offer(tables: Tables) -> None:
    driver, driving = tables.driver, CommitmentKind.DRIVING
    offer = await tables.add(tables.offer(driver))
    assert await tables.commitments() == {(driver.id, driving, Direction.ROUND_TRIP)}
    await tables.run(change(OFFERS, offer, direction=Direction.TO_EVENT))
    assert await tables.commitments() == {(driver.id, driving, Direction.TO_EVENT)}
    await tables.run(change(OFFERS, offer, status=OfferStatus.FULL))
    assert await tables.commitments() == {(driver.id, driving, Direction.TO_EVENT)}
    for status in (OfferStatus.CANCELLED, OfferStatus.COMPLETED):
        await tables.run(change(OFFERS, offer, status=status))
        assert await tables.commitments() == set()
        await tables.run(change(OFFERS, offer, status=OfferStatus.OPEN))
        assert len(await tables.commitments()) == 1


async def test_commitment_follows_the_booking(tables: Tables) -> None:
    offer = await tables.add(tables.offer(tables.driver))
    driving = await tables.commitments()
    booking = await tables.add(
        tables.booking(
            offer, tables.passenger, status=BookingStatus.PENDING, legs=Direction.FROM_EVENT
        )
    )
    riding = (tables.passenger.id, CommitmentKind.RIDING, Direction.FROM_EVENT)
    assert await tables.commitments() == driving
    for status in set(BookingStatus) - {BookingStatus.ACCEPTED}:
        await tables.run(change(BOOKINGS, booking, status=BookingStatus.ACCEPTED))
        assert await tables.commitments() == driving | {riding}
        await tables.run(change(BOOKINGS, booking, status=status))
        assert await tables.commitments() == driving


async def test_commitments_go_with_deleted_rows(database: Database) -> None:
    """Only the migration role can delete rides, and even then nothing is left behind."""
    engine = create_async_engine(database.url("carona_owner"))
    async with engine.connect() as connection:
        transaction = await connection.begin()
        async with AsyncSession(connection, join_transaction_mode="create_savepoint") as session:
            tables = Tables(session)
            await tables.set_up()
            offer = await tables.add(tables.offer(tables.driver))
            await tables.add(tables.booking(offer, tables.passenger))
            assert len(await tables.commitments()) == 2
            await tables.run(delete(BOOKINGS))
            assert len(await tables.commitments()) == 1
            await tables.run(delete(OFFERS))
            assert await tables.commitments() == set()
        await transaction.rollback()
    await engine.dispose()


EXPECTED = """
SELECT event_id, driver_id, ride_direction_legs(direction), 'driving', id, NULL::uuid
  FROM ride_offers WHERE status IN ('open', 'full')
UNION ALL SELECT event_id, passenger_id, legs, 'riding', NULL, id
  FROM bookings WHERE status = 'accepted'
"""
ACTUAL = "SELECT event_id, member_id, legs, kind::text, offer_id, booking_id FROM event_commitments"


async def test_property_every_committing_row_has_its_commitment(tables: Tables) -> None:
    """Random changes, valid and not. After each one, the table is what it should be."""
    pick = random.Random(11)  # noqa: S311 -- reproducible test data (CS-008)
    members = [make_member(tables.now) for _ in range(5)]
    tables.session.add_all(members)
    await tables.session.flush()
    offers: list[uuid.UUID] = []
    bookings: list[uuid.UUID] = []
    outcomes: Counter[str] = Counter()

    def anything() -> tuple[list[uuid.UUID], Row]:
        direction, member = pick.choice(list(Direction)), pick.choice(members)
        kind = pick.choice(["offer", "booking", "edit offer", "edit booking"])
        if kind == "offer" or not offers:
            return offers, tables.offer(member, direction=direction)
        if kind == "booking" or not bookings:
            status = pick.choice([BookingStatus.PENDING, BookingStatus.ACCEPTED])
            return bookings, tables.booking(
                pick.choice(offers), member, legs=direction, status=status
            )
        if kind == "edit offer":
            offer, new_status = pick.choice(offers), pick.choice(list(OfferStatus))
            edit = change(OFFERS, offer, status=new_status, direction=direction)
            return [], (offer, edit)
        booking = pick.choice(bookings)
        return [], (booking, change(BOOKINGS, booking, status=pick.choice(list(BookingStatus))))

    for _ in range(300):
        ids, (row_id, statement) = anything()
        try:
            async with tables.session.begin_nested():
                await tables.run(statement)
        except DBAPIError as error:
            outcomes[str(getattr(error.orig, "sqlstate", None))] += 1
        else:
            outcomes["applied"] += 1
            ids.append(row_id)
        expected, actual = [
            {tuple(row) for row in await tables.session.execute(text(query))}
            for query in (EXPECTED, ACTUAL)
        ]
        assert actual == expected
    assert set(outcomes) <= {"applied", EXCLUSION, CHECK, UNIQUE}
    assert min(outcomes["applied"], outcomes[EXCLUSION]) > 30


# --- exclusion constraints ------------------------------------------------------------------


async def test_one_commitment_per_leg(tables: Tables) -> None:
    to_event, from_event = Direction.TO_EVENT, Direction.FROM_EVENT
    offer = await tables.add(tables.offer(tables.driver))
    await tables.add(tables.booking(offer, tables.passenger, legs=to_event))
    assert await tables.error(tables.offer(tables.driver, direction=to_event)[1]) == EXCLUSION
    assert await tables.error(tables.offer(tables.passenger)[1]) == EXCLUSION
    # Riding there and driving back, and another event, are fine.
    back = await tables.add(tables.offer(tables.passenger, direction=from_event))
    await tables.add(tables.offer(tables.driver, event_id=tables.other_event.id))
    widened = change(OFFERS, back, direction=Direction.ROUND_TRIP)
    assert await tables.error(widened) == EXCLUSION


async def test_one_open_request_per_leg(tables: Tables) -> None:
    to_event, from_event = Direction.TO_EVENT, Direction.FROM_EVENT
    first = await tables.add(tables.request(tables.passenger, direction=to_event))
    assert await tables.error(tables.request(tables.passenger)[1]) == EXCLUSION
    await tables.add(tables.request(tables.passenger, direction=from_event))
    await tables.add(tables.request(tables.driver, direction=to_event))
    await tables.run(change(REQUESTS, first, status=RequestStatus.CANCELLED))
    await tables.add(tables.request(tables.passenger, direction=to_event))
    wrong = tables.request(tables.driver, direction=from_event, legs=to_event)
    assert await tables.error(wrong[1]) == CHECK


async def test_one_active_booking_per_offer(tables: Tables) -> None:
    offer, pending = await tables.add(tables.offer(tables.driver)), BookingStatus.PENDING
    await tables.add(tables.booking(offer, tables.passenger, status=BookingStatus.DECLINED))
    first = tables.booking(offer, tables.passenger, status=pending, legs=Direction.TO_EVENT)
    await tables.add(first)
    again = tables.booking(offer, tables.passenger, status=pending, legs=Direction.FROM_EVENT)
    assert await tables.error(again[1]) == UNIQUE


# --- checks and composite foreign keys ------------------------------------------------------


async def test_booking_legs_are_within_the_offer(tables: Tables) -> None:
    offer = await tables.add(tables.offer(tables.driver, direction=Direction.TO_EVENT))
    for wrong in (legs(1, 2), legs(0, 2), legs(0, 0), legs(5, 6)):
        assert await tables.error(tables.booking(offer, tables.passenger, legs=wrong)[1]) == CHECK
    booking = await tables.add(tables.booking(offer, tables.passenger, legs=legs(0, 1)))
    assert await tables.error(change(BOOKINGS, booking, legs=legs(0, 2))) == CHECK


@pytest.mark.parametrize(("seats", "minors"), [(0, 0), (9, 0), (1, 1), (3, -1), (2, 2)])
async def test_seats_and_minors(tables: Tables, seats: int, minors: int) -> None:
    offer = await tables.add(tables.offer(tables.driver))
    row = tables.booking(offer, tables.passenger, seats=seats, accompanying_minors=minors)
    assert await tables.error(row[1]) == CHECK


async def test_booking_belongs_to_the_event_of_its_offer_and_request(tables: Tables) -> None:
    offer = await tables.add(tables.offer(tables.driver))
    elsewhere = await tables.add(tables.request(tables.passenger, event_id=tables.other_event.id))
    not_theirs = await tables.add(tables.request(tables.driver))
    for values in (
        {"event_id": tables.other_event.id},
        {"request_id": elsewhere},
        {"request_id": not_theirs},
    ):
        row = tables.booking(offer, tables.passenger, status=BookingStatus.PENDING, **values)
        assert await tables.error(row[1]) == FOREIGN_KEY, values


async def test_cohorts_never_mix(tables: Tables) -> None:
    offer = await tables.add(tables.offer(tables.driver))
    mixed = [
        tables.offer(tables.tester),
        tables.offer(tables.tester, is_test=False),
        tables.offer(tables.driver, event_id=tables.test_event.id),
        tables.request(tables.tester),
        tables.booking(offer, tables.tester, status=BookingStatus.PENDING),
    ]
    for _, statement in mixed:
        assert await tables.error(statement) == FOREIGN_KEY
    await tables.add(tables.offer(tables.tester, event_id=tables.test_event.id))
    flip = update(Member).where(Member.id == tables.driver.id).values(is_test=True)
    assert await tables.error(flip) == FOREIGN_KEY, "the cohort of a member with rides is fixed"
