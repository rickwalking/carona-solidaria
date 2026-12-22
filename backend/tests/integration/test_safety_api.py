"""Blocks, reports, no-shows, late cancellations and the completion of rides (CS-010), over
HTTP with real commits, and the worker's part of them."""

import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from app.core.errors import AppError
from app.core.rate_limit import MEMBER_MUTATION_LIMIT
from app.modules.caronas import service as caronas
from app.modules.caronas.models import Booking, RideOffer
from app.modules.membership.models import (
    REPORTS_PER_DAY,
    Member,
    MemberBlock,
    MemberReport,
    ReportReason,
    ReportStatus,
)
from app.modules.membership.service import MemberBlockedMember, MemberSuspended
from tests.helpers.clock import FakeClock
from tests.helpers.rides import HOUR, Rides, problem, refused

MISSING = "00000000-0000-4000-8000-000000000001"
DAY = timedelta(days=1)
# Headers that differ between any two answers.
VOLATILE = {"date", "x-request-id"}


@pytest.fixture(autouse=True)
def clock(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    return rides.clock


def seen(response: httpx.Response) -> tuple[int, Any, list[tuple[str, str]]]:
    """Everything that a client can tell of an answer, but its request id."""
    headers = sorted((k, v) for k, v in response.headers.items() if k not in VOLATILE)
    body: Any = response.content
    if body:
        body = response.json()
        body.pop("request_id", None)
    return response.status_code, body, headers


async def accepted_pair(rides: Rides, **offer: Any) -> tuple[Member, Member, str, str]:
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    offer_id = await rides.offer(driver, **offer)
    return driver, passenger, offer_id, await rides.accepted(driver, passenger, offer_id)


async def blocks(rides: Rides) -> set[tuple[uuid.UUID, uuid.UUID]]:
    async with rides.sessions() as session:
        rows = await session.execute(select(MemberBlock.blocker_id, MemberBlock.blocked_id))
        return {(blocker, blocked) for blocker, blocked in rows.tuples()}


async def booking(rides: Rides, booking_id: str) -> Booking:
    async with rides.sessions() as session:
        found = await session.get(Booking, uuid.UUID(booking_id))
        assert found is not None
        return found


async def reports(rides: Rides) -> list[MemberReport]:
    async with rides.sessions() as session:
        rows = await session.scalars(select(MemberReport).order_by(MemberReport.created_at))
        return list(rows)


# --- blocks -----------------------------------------------------------------------------


async def test_block_from_a_booking_and_list_only_ones_own(rides: Rides) -> None:
    driver, passenger, _, booking_id = await accepted_pair(rides)
    first = await rides.block_from(passenger, booking_id)
    again = await rides.block_from(passenger, booking_id)
    assert (first.status_code, first.content) == (204, b"")
    assert seen(first) == seen(again)
    assert await blocks(rides) == {(passenger.id, driver.id)}
    assert (await rides.published()).count("MemberBlockedMember") == 1

    mine = (await rides.send("GET", "/me/blocks", passenger)).json()
    assert mine["next_cursor"] is None
    (item,) = mine["items"]
    assert (item["member_id"], item["first_name"]) == (str(driver.id), "Rui")
    assert set(item) == {"member_id", "first_name", "blocked_at"}
    theirs = (await rides.send("GET", "/me/blocks", driver)).json()
    assert theirs == {"items": [], "next_cursor": None}, "the blocked member never sees it"

    for member_id in (driver.id, driver.id, MISSING):
        lifted = await rides.send("DELETE", f"/members/{member_id}/block", passenger)
        assert (lifted.status_code, lifted.content) == (204, b"")
    assert await blocks(rides) == set()


async def test_blocks_are_paged_newest_first(rides: Rides) -> None:
    me = await rides.member("Eu Mesmo")
    offer_id = await rides.offer(me, seats_total=3)
    others = []
    for name in ("Ana Um", "Bia Dois", "Cid Tres"):
        other = await rides.member(name)
        await rides.block_from(me, await rides.book(other, offer_id))
        others.append(other)
        rides.clock.advance(timedelta(seconds=1))
    first = (await rides.send("GET", "/me/blocks", me, limit=2)).json()
    second = (
        await rides.send("GET", "/me/blocks", me, limit=2, cursor=first["next_cursor"])
    ).json()
    names = [item["first_name"] for item in first["items"] + second["items"]]
    assert names == ["Cid", "Bia", "Ana"]
    assert second["next_cursor"] is None
    bad = await rides.send("GET", "/me/blocks", me, cursor="nope")
    assert problem(bad) == (422, "invalid-cursor")


async def test_a_booking_of_somebody_else_looks_missing(rides: Rides) -> None:
    _, _, _, booking_id = await accepted_pair(rides)
    stranger = await rides.member("Zeca Fora")
    for action in (rides.block_from, rides.report, rides.no_show):
        theirs, missing = await action(stranger, booking_id), await action(stranger, MISSING)
        assert problem(theirs) == (404, "booking-not-found")
        assert seen(theirs) == seen(missing)
    assert await blocks(rides) == set()
    assert await reports(rides) == []


@pytest.mark.parametrize("first", ["blocked by them", "blocked them"])
async def test_answers_never_tell_of_a_block(rides: Rides, first: str) -> None:
    """The same answers about a counterpart who blocked the caller, or whom the caller blocked
    already, as about anybody else: also on repeating, and at the report limit."""
    me = await rides.member("Eu Mesmo")
    offer_id = await rides.offer(me, seats_total=3)
    hidden, other = await rides.member("Oculta Silva"), await rides.member("Outra Silva")
    with_hidden = await rides.accepted(me, hidden, offer_id)
    with_other = await rides.accepted(me, other, offer_id)
    if first == "blocked by them":
        assert (await rides.block_from(hidden, with_hidden)).status_code == 204
    else:
        assert (await rides.block_from(me, with_hidden)).status_code == 204

    async def both(action: Any, **options: Any) -> None:
        one = await action(me, with_hidden, **options)
        two = await action(me, with_other, **options)
        assert seen(one) == seen(two)

    await both(rides.report)
    await both(rides.report, details="De novo")
    await both(rides.block_from)
    await both(rides.block_from)
    for _ in range((REPORTS_PER_DAY - 4) // 2):
        await both(rides.report)
    limited = await rides.report(me, with_hidden)
    assert problem(limited) == (429, "report-limit")
    await both(rides.report)
    await both(rides.no_show)  # Before the departure.
    rides.clock.advance(rides.event.starts_at - HOUR - rides.clock.now())
    await both(rides.no_show)
    await both(rides.no_show)


async def test_the_mutation_limit_does_not_tell_of_a_block_either(rides: Rides) -> None:
    me = await rides.member("Eu Mesmo")
    offer_id = await rides.offer(me, seats_total=2)
    hidden, other = await rides.member("Oculta Silva"), await rides.member("Outra Silva")
    with_hidden = await rides.accepted(me, hidden, offer_id)
    with_other = await rides.accepted(me, other, offer_id)
    await rides.block_from(hidden, with_hidden)
    while (await rides.block_from(me, with_other)).status_code != 429:
        pass
    one, two = await rides.block_from(me, with_hidden), await rides.block_from(me, with_other)
    assert problem(one) == (429, "rate-limited")
    assert seen(one) == seen(two)
    assert MEMBER_MUTATION_LIMIT > 0


async def test_a_block_ends_the_bookings_between_the_two(rides: Rides) -> None:
    driver, passenger, offer_id, booking_id = await accepted_pair(rides)
    bystander = await rides.member("Gil Neves")
    kept = await rides.accepted(driver, bystander, offer_id)
    await rides.block_from(driver, booking_id)
    # Before the worker: the guards hide the pair from each other already.
    assert await refused(rides.answer(passenger, booking_id, "accept")) == (
        404,
        "booking-not-found",
    )
    event = MemberBlockedMember(blocker_id=driver.id, blocked_id=passenger.id)
    before = await rides.published()
    for _ in range(2):  # Delivered twice.
        await rides.work(caronas.on_member_blocked, event)
    assert await rides.status(Booking, booking_id) == "cancelled_by_driver"
    assert await rides.status(Booking, kept) == "accepted"
    assert (await rides.published())[len(before) :] == ["BookingCancelled"]
    assert (await booking(rides, booking_id)).late_cancellation is False
    assert await refused(rides.try_book(passenger, offer_id)) == (404, "offer-not-found")


async def test_a_lifted_block_ends_nothing(rides: Rides) -> None:
    driver, passenger, _, booking_id = await accepted_pair(rides)
    await rides.block_from(passenger, booking_id)
    await rides.send("DELETE", f"/members/{driver.id}/block", passenger)
    event = MemberBlockedMember(blocker_id=passenger.id, blocked_id=driver.id)
    await rides.work(caronas.on_member_blocked, event)
    assert await rides.status(Booking, booking_id) == "accepted"


async def test_a_block_is_never_a_late_cancellation_and_marks_departed_rides(
    rides: Rides,
) -> None:
    """Protecting oneself is not leaving late. A ride under way that a block ends is marked for
    the coordinators, in place of the no-show that it makes impossible."""
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    offer_id = await rides.offer(driver)
    soon = await rides.accepted(driver, passenger, offer_id, direction="from_event")
    there_driver = await rides.member("Tom Ida")
    there = await rides.accepted(
        there_driver, passenger, await rides.offer(there_driver, direction="to_event")
    )
    departure = await rides.offer_departure(offer_id)
    rides.clock.advance(departure - HOUR - rides.clock.now())
    await rides.block_from(passenger, soon)
    event = MemberBlockedMember(blocker_id=passenger.id, blocked_id=driver.id)
    await rides.work(caronas.on_member_blocked, event)
    ended = await booking(rides, soon)
    assert (ended.status.value, ended.late_cancellation, ended.ended_by_block_at) == (
        "cancelled_by_passenger",
        False,
        None,
    )

    rides.clock.advance(
        await rides.offer_departure(await rides.offer_of(there)) - rides.clock.now()
    )
    await rides.block_from(there_driver, there)
    event = MemberBlockedMember(blocker_id=there_driver.id, blocked_id=passenger.id)
    await rides.work(caronas.on_member_blocked, event)
    ended = await booking(rides, there)
    assert (ended.status.value, ended.late_cancellation, ended.ended_by_block_at) == (
        "cancelled_by_driver",
        False,
        rides.clock.now(),
    )
    assert problem(await rides.no_show(passenger, there)) == (409, "invalid-booking-transition")
    async with rides.sessions() as session:
        moderation = caronas.CaronasModeration.on(session, rides.clock)
        assert await moderation.ended_by_block_count(there_driver.id, is_test=False) == 1
        assert await moderation.ended_by_block_count(passenger.id, is_test=False) == 0


# --- reports ----------------------------------------------------------------------------


async def test_a_report_reaches_the_coordinators(rides: Rides) -> None:
    driver, passenger, _, booking_id = await accepted_pair(rides)
    answer = await rides.report(passenger, booking_id, reason="safety", details="Correu muito")
    assert (answer.status_code, answer.content) == (204, b"")
    (report,) = await reports(rides)
    assert (report.reporter_id, report.reported_id) == (passenger.id, driver.id)
    assert (report.booking_id, report.reason) == (uuid.UUID(booking_id), ReportReason.SAFETY)
    assert (report.details, report.status, report.is_test) == (
        "Correu muito",
        ReportStatus.OPEN,
        False,
    )
    assert (await rides.published())[-1] == "MemberReported"
    assert not any("Correu muito" in text for text in rides.answers)
    # Somebody who blocked first can still report, and the other way round.
    await rides.block_from(driver, booking_id)
    assert (await rides.report(driver, booking_id, reason="other")).status_code == 204
    assert (await rides.report(passenger, booking_id)).status_code == 204


@pytest.mark.parametrize(
    "body",
    [
        {"reason": "rude"},
        {},
        {"reason": "other", "details": "x" * 1001},
        {"reason": "other", "details": "bell\x07"},
        {"reason": "other", "details": "   "},
    ],
)
async def test_invalid_reports(rides: Rides, body: dict[str, Any]) -> None:
    _, passenger, _, booking_id = await accepted_pair(rides)
    path = f"/bookings/{booking_id}/reports"
    answer = await rides.send("POST", path, passenger, body)
    assert problem(answer) == (422, "validation-error")
    assert "bell" not in answer.text
    assert await reports(rides) == []


async def test_the_daily_report_limit_moves_with_time(rides: Rides) -> None:
    _, passenger, _, booking_id = await accepted_pair(rides)
    for _ in range(REPORTS_PER_DAY):
        assert (await rides.report(passenger, booking_id)).status_code == 204
    assert problem(await rides.report(passenger, booking_id)) == (429, "report-limit")
    rides.clock.advance(DAY)
    assert (await rides.report(passenger, booking_id)).status_code == 204


# --- no-shows ---------------------------------------------------------------------------


async def test_either_party_marks_a_no_show_once_from_the_departure(rides: Rides) -> None:
    driver, passenger, offer_id, booking_id = await accepted_pair(rides, direction="to_event")
    assert await refused(rides.no_show(driver, booking_id)) == (409, "no-show-too-early")
    departure = await rides.offer_departure(offer_id)
    rides.clock.advance(departure - rides.clock.now())
    marked = await rides.no_show(driver, booking_id)
    assert (marked.status_code, marked.content) == (204, b"")
    counter = await rides.no_show(passenger, booking_id)
    assert seen(counter) == seen(marked), "the passenger does not learn of the mark"
    found = await booking(rides, booking_id)
    assert (found.no_show_by, found.no_show_at, found.status.value) == (
        "driver",
        departure,
        "accepted",
    )
    assert "NoShowReported" not in await rides.published(), "only from the second one"
    read = (await rides.send("GET", f"/bookings/{booking_id}", passenger)).json()
    assert not {"no_show_by", "late_cancellation"} & set(read)


async def test_no_show_only_while_accepted_and_until_a_day_after_the_event(rides: Rides) -> None:
    driver, passenger, _, booking_id = await accepted_pair(rides)
    pending = await rides.book(await rides.member(), await rides.offer(await rides.member()))
    rides.clock.advance(rides.event.ends_at + DAY - rides.clock.now())
    assert await refused(rides.no_show(driver, pending)) == (404, "booking-not-found")
    assert await refused(rides.no_show(driver, booking_id)) == (409, "event-closed")
    rides.clock.advance(-timedelta(seconds=1))
    assert (await rides.no_show(passenger, booking_id)).status_code == 204


async def test_a_pending_booking_has_no_no_show(rides: Rides) -> None:
    driver = await rides.member()
    booking_id = await rides.book(await rides.member(), await rides.offer(driver))
    rides.clock.advance(rides.event.starts_at - rides.clock.now())
    answer = await rides.no_show(driver, booking_id)
    assert problem(answer) == (409, "invalid-booking-transition")


async def test_a_driver_missed_by_two_passengers_missed_one_ride(rides: Rides) -> None:
    driver = await rides.member("Nao Veio")
    offer_id = await rides.offer(driver, direction="to_event")
    one, two = await rides.member(), await rides.member()
    bookings = [await rides.accepted(driver, p, offer_id) for p in (one, two)]
    rides.clock.advance(await rides.offer_departure(offer_id) - rides.clock.now())
    for passenger, booking_id in zip((one, two), bookings, strict=True):
        assert (await rides.no_show(passenger, booking_id)).status_code == 204
    assert "NoShowReported" not in await rides.published()
    async with rides.sessions() as session:
        moderation = caronas.CaronasModeration.on(session, rides.clock)
        assert await moderation.no_show_count(driver.id, is_test=False) == 1


async def test_coordinators_hear_of_the_second_no_show_in_90_days(rides: Rides) -> None:
    passenger = await rides.member("Nao Veio")
    events = [rides.event, await rides.new_event(starts_in=2 * DAY)]
    events.append(await rides.new_event(starts_in=3 * DAY))
    bookings = []
    for event in events:
        driver = await rides.member()
        offer_id = await rides.offer(driver, event, direction="to_event")
        bookings.append((driver, await rides.accepted(driver, passenger, offer_id)))

    async def mark(index: int) -> None:
        driver, booking_id = bookings[index]
        rides.clock.advance(events[index].starts_at - rides.clock.now())
        assert (await rides.no_show(driver, booking_id)).status_code == 204

    await mark(0)
    # Older than 90 days by now: it does not count.
    await rides.execute(
        "UPDATE bookings SET no_show_at = no_show_at - interval '91 days' WHERE id = :id",
        id=uuid.UUID(bookings[0][1]),
    )
    await mark(1)
    assert "NoShowReported" not in await rides.published()
    await mark(2)
    assert (await rides.published())[-1] == "NoShowReported"
    async with rides.sessions() as session:
        moderation = caronas.CaronasModeration.on(session, rides.clock)
        counts = [
            await moderation.no_show_count(member.id, is_test=False)
            for member in (passenger, bookings[0][0])
        ]
        assert await moderation.no_show_count(passenger.id, is_test=True) == 0
    assert counts == [2, 0]


# --- late cancellations -----------------------------------------------------------------


@pytest.mark.parametrize(("before_departure", "late"), [(3 * HOUR, False), (HOUR, True)])
async def test_leaving_an_accepted_ride_late_is_flagged(
    rides: Rides, before_departure: timedelta, late: bool
) -> None:
    _, passenger, offer_id, booking_id = await accepted_pair(rides)
    departure = await rides.offer_departure(offer_id)
    rides.clock.advance(departure - before_departure - rides.clock.now())
    answer = await rides.answer(passenger, booking_id, "cancel")
    assert answer.status_code == 200
    assert "late_cancellation" not in answer.json()
    assert (await booking(rides, booking_id)).late_cancellation is late


async def test_moving_the_departure_neither_dodges_nor_causes_a_late_cancellation(
    rides: Rides,
) -> None:
    driver = await rides.member("Rui Dias")
    offer_id = await rides.offer(driver, seats_total=2)
    dodged = await rides.accepted(driver, await rides.member(), offer_id)
    passenger = await rides.member("Bia Reis")
    told = await rides.accepted(driver, passenger, offer_id)
    departure = await rides.offer_departure(offer_id)
    rides.clock.advance(departure - 90 * timedelta(minutes=1) - rides.clock.now())
    later = {"departure_at": (departure + 2 * HOUR).isoformat()}
    assert (await rides.send("PATCH", f"/offers/{offer_id}", driver, later)).status_code == 200
    assert (await rides.answer(passenger, told, "cancel")).status_code == 200
    assert (await rides.answer(driver, dodged, "cancel")).status_code == 200
    assert (await booking(rides, told)).late_cancellation is False, "the driver moved it"
    assert (await booking(rides, dodged)).late_cancellation is True, "late for what was agreed"


async def test_a_moved_event_is_no_late_cancellation(rides: Rides) -> None:
    _, passenger, offer_id, booking_id = await accepted_pair(rides)
    departure = await rides.offer_departure(offer_id)
    await rides.execute(
        "UPDATE church_events SET starts_at = starts_at + interval '1 hour',"
        " ends_at = ends_at + interval '1 hour' WHERE id = :id",
        id=rides.event.id,
    )
    rides.clock.advance(departure - HOUR - rides.clock.now())
    assert (await rides.answer(passenger, booking_id, "cancel")).status_code == 200
    assert (await booking(rides, booking_id)).late_cancellation is False


@pytest.mark.parametrize("departed", [False, True])
async def test_leaving_a_blocked_counterpart(rides: Rides, departed: bool) -> None:
    """Before the worker ends the booking: before the departure it costs nothing; after it,
    it is late, so that block, cancel and unblock cannot wipe out a no-show."""
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    offer_id = await rides.offer(driver)
    booking_id = await rides.accepted(driver, passenger, offer_id, direction="round_trip")
    departure = await rides.offer_departure(offer_id)
    rides.clock.advance(departure + (HOUR if departed else -HOUR) - rides.clock.now())
    await rides.block_from(passenger, booking_id)
    assert (await rides.answer(passenger, booking_id, "cancel")).status_code == 200
    await rides.send("DELETE", f"/members/{driver.id}/block", passenger)
    assert (await booking(rides, booking_id)).late_cancellation is departed


async def test_leaving_the_way_back_after_the_departure_is_late(rides: Rides) -> None:
    """Possible until a day after the event (decided 2026-12-21), and never a way out of a
    no-show."""
    driver, passenger = await rides.member("Rui Dias"), await rides.member("Bia Reis")
    booking_id = await rides.accepted(
        driver, passenger, await rides.offer(driver), direction="round_trip"
    )
    late_driver = await rides.member("Ze Tarde")
    late_offer = await rides.offer(late_driver)
    other = await rides.accepted(
        late_driver, await rides.member(), late_offer, direction="from_event"
    )
    rides.clock.advance(rides.event.ends_at + 23 * HOUR - rides.clock.now())
    assert (await rides.answer(passenger, booking_id, "cancel")).status_code == 200
    assert (await booking(rides, booking_id)).late_cancellation is True
    cancel = await rides.send("DELETE", f"/offers/{late_offer}", late_driver)
    assert cancel.status_code == 204
    assert await rides.status(Booking, other) == "cancelled_by_driver"
    assert (await booking(rides, other)).late_cancellation is True
    assert driver.id != late_driver.id


async def test_suspension_is_not_a_late_cancellation(rides: Rides) -> None:
    _, passenger, _, booking_id = await accepted_pair(rides)
    rides.clock.advance(rides.event.starts_at - rides.clock.now())
    await rides.suspend(passenger)
    await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=passenger.id))
    assert await rides.status(Booking, booking_id) == "cancelled_by_passenger"
    assert (await booking(rides, booking_id)).late_cancellation is False


# --- completion -------------------------------------------------------------------------


async def test_completion_after_the_no_show_window(rides: Rides) -> None:
    driver, passenger, offer_id, booking_id = await accepted_pair(rides)
    empty = await rides.offer(await rides.member())
    later = await rides.offer(await rides.member(), await rides.new_event(starts_in=3 * DAY))
    rides.clock.advance(rides.event.ends_at + DAY - timedelta(seconds=1) - rides.clock.now())
    await rides.work(caronas.complete_bookings)
    assert await rides.status(Booking, booking_id) == "accepted"
    rides.clock.advance(timedelta(seconds=1))
    for _ in range(2):
        await rides.work(caronas.complete_bookings)
    assert await rides.status(Booking, booking_id) == "completed"
    assert await rides.status(RideOffer, offer_id) == "completed"
    assert await rides.status(RideOffer, empty) == "completed"
    assert await rides.status(RideOffer, later) == "open"
    assert await rides.commitments() == 1, "only the later offer commits its driver"
    assert await refused(rides.no_show(driver, booking_id)) == (409, "event-closed")
    assert passenger.id != driver.id


async def test_completion_chooses_bookings_by_their_own_status(rides: Rides) -> None:
    """An offer cancelled after the event keeps its accepted rides to it, which happened."""
    driver = await rides.member("Rui Dias")
    offer_id = await rides.offer(driver, seats_total=2)
    there = await rides.accepted(driver, await rides.member(), offer_id, direction="to_event")
    back = await rides.accepted(driver, await rides.member(), offer_id, direction="from_event")
    rides.clock.advance(rides.event.ends_at + HOUR - rides.clock.now())
    assert (await rides.send("DELETE", f"/offers/{offer_id}", driver)).status_code == 204
    assert [await rides.status(Booking, b) for b in (there, back)] == [
        "accepted",
        "cancelled_by_driver",
    ]
    rides.clock.advance(DAY)
    await rides.work(caronas.complete_bookings)
    assert [await rides.status(Booking, b) for b in (there, back)] == [
        "completed",
        "cancelled_by_driver",
    ]
    assert await rides.status(RideOffer, offer_id) == "cancelled"


# --- moderation -------------------------------------------------------------------------


async def test_the_author_sees_that_a_coordinator_hid_the_notes(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer_id = await rides.offer(driver, notes="Saio da praca")
    request_id = await rides.request(passenger, notes="Levo mala", direction="from_event")
    async with rides.sessions() as session:
        moderation = caronas.CaronasModeration.on(session, rides.clock)
        for kind, ride_id in (
            (caronas.RideKind.OFFER, offer_id),
            (caronas.RideKind.REQUEST, request_id),
        ):
            change = await moderation.set_notes_hidden(
                kind, uuid.UUID(ride_id), rides.coordinator.id, hidden=True
            )
            assert change.target_id == uuid.UUID(ride_id)
        with pytest.raises(AppError, match="not-a-coordinator"):
            await moderation.set_notes_hidden(
                caronas.RideKind.OFFER, uuid.UUID(offer_id), driver.id, hidden=False
            )
    (mine,) = (await rides.send("GET", "/me/rides", driver)).json()["items"]
    assert (mine["offers"][0]["notes"], mine["offers"][0]["notes_hidden"]) == (
        "Saio da praca",
        True,
    )
    (theirs,) = (await rides.send("GET", "/me/rides", passenger)).json()["items"]
    assert theirs["requests"][0]["notes_hidden"] is True
    # Editing the notes does not show them again.
    edit = await rides.send("PATCH", f"/offers/{offer_id}", driver, {"notes": "Outra coisa"})
    assert edit.json()["notes_hidden"] is True
