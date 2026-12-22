"""`POST /offers/{id}/repeat` (EC-S2, CS-012)."""

import asyncio
import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest

from app.modules.caronas import service as caronas
from app.modules.caronas.models import RideOffer
from app.modules.caronas.service import CaronasModeration, RideKind
from app.modules.events.models import ChurchEvent
from app.modules.membership.models import Member
from app.shared.ids import new_id
from tests.helpers.notices import MINUTE
from tests.helpers.rides import HOUR, ORIGIN, Rides, created, problem

DAY = timedelta(days=1)
WEEK = timedelta(days=7)


async def repeat(
    rides: Rides, driver: Member, offer: str, event: ChurchEvent, key: str | None = None
) -> httpx.Response:
    body = {"event_id": str(event.id)}
    return await rides.send("POST", f"/offers/{offer}/repeat", driver, body, key=key)


async def next_week(rides: Rides, **state: Any) -> ChurchEvent:
    return await rides.new_event(starts_in=DAY + WEEK, **state)


async def row(rides: Rides, offer: str) -> RideOffer:
    async with rides.sessions() as session:
        return await session.get_one(RideOffer, uuid.UUID(offer))


def leaves(response: httpx.Response) -> datetime:
    return datetime.fromisoformat(response.json()["departure_at"])


async def test_everything_but_the_bookings_is_copied(rides: Rides) -> None:
    driver, passenger = await rides.member(), await rides.member()
    offer = await rides.offer(driver, seats_total=5, notes="Saio do portão azul")
    await rides.accepted(driver, passenger, offer)
    event = await next_week(rides)

    answer = await repeat(rides, driver, offer, event)
    copy = created(answer)
    body = answer.json()
    assert copy != offer
    assert body["event_id"] == str(event.id)
    assert (body["direction"], body["seats_total"], body["seats_taken"]) == ("round_trip", 5, 0)
    assert (body["vehicle_description"], body["notes"]) == ("Gol prata", "Saio do portão azul")
    assert (body["status"], body["bookings"]) == ("open", [])
    assert leaves(answer) == event.starts_at - HOUR
    old, new = await row(rides, offer), await row(rides, copy)
    assert new.origin_point == old.origin_point is not None
    assert new.origin_area_point == old.origin_area_point
    # The old one is as it was.
    assert (old.event_id, old.status.value, len(old.bookings)) == (rides.event.id, "open", 1)
    # Like any new offer: it holds the driver's legs, and is told to people nearby.
    assert await rides.commitments() == 3
    assert (await rides.published()).count("RideOfferCreated") == 2


async def test_the_exact_origin_is_in_no_answer_and_no_log(
    rides: Rides, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("DEBUG")
    driver = await rides.member()
    created(await repeat(rides, driver, await rides.offer(driver), await next_week(rides)))
    outside = "\n".join([*rides.answers, *(str(vars(r)) for r in caplog.records)])
    for secret in ORIGIN.values():
        assert str(secret) not in outside


async def test_last_weeks_offer_after_its_point_was_deleted(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The usual case: retention nulls the exact origin soon after the event. The copy starts
    in the same region, and no exact point is made up, also not from the saved location."""
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    driver, looking = await rides.member(), await rides.member()
    offer = await rides.offer(driver)
    event = await next_week(rides)
    rides.clock.current = rides.event.ends_at + DAY + MINUTE
    await rides.work(caronas.complete_bookings)
    await rides.work(caronas.expire_exact_points)
    old = await row(rides, offer)
    assert (old.status.value, old.origin_point) == ("completed", None)

    copy = created(await repeat(rides, driver, offer, event))
    new = await row(rides, copy)
    assert (new.origin_point, new.origin_area_point) == (None, old.origin_area_point)
    # It works like any other offer: found, booked, edited.
    assert new.origin_area_point is not None
    await rides.live_at(looking, new.origin_area_point)
    found = (await rides.search(looking, new.origin_area_point, event=event)).json()["items"]
    assert [item["id"] for item in found] == [copy]
    await rides.accepted(driver, looking, copy)
    change = await rides.send("PATCH", f"/offers/{copy}", driver, {"seats_total": 4})
    assert change.status_code == 200, change.text


# --- the departure -----------------------------------------------------------------------


@pytest.mark.parametrize("moved", [False, True])
async def test_a_way_back_alone_leaves_when_the_event_is_over(rides: Rides, moved: bool) -> None:
    """It has no time of its own, also if the old event ended later than the offer says."""
    driver = await rides.member()
    departure = rides.event.ends_at
    offer = await rides.offer(driver, direction="from_event", departure_at=departure.isoformat())
    if moved:
        await rides.execute(
            "UPDATE church_events SET ends_at = ends_at + interval '1 hour' WHERE id = :id",
            id=rides.event.id,
        )
    longer = await next_week(rides, lasts=5 * HOUR)
    answer = await repeat(rides, driver, offer, longer)
    created(answer)
    assert leaves(answer) == longer.ends_at


@pytest.mark.parametrize("direction", ["to_event", "round_trip"])
async def test_the_way_there_keeps_its_distance_to_the_start(rides: Rides, direction: str) -> None:
    driver = await rides.member()
    offer = await rides.offer(driver, direction=direction)
    longer = await next_week(rides, lasts=5 * HOUR)
    assert leaves(await repeat(rides, driver, offer, longer)) == longer.starts_at - HOUR


async def test_a_departure_that_does_not_fit_creates_nothing(rides: Rides) -> None:
    driver, early = await rides.member(), await rides.member()
    usual = await rides.offer(driver)
    # Leaves in the middle of the event.
    middle = (rides.event.starts_at + HOUR).isoformat()
    joining = await rides.offer(early, direction="to_event", departure_at=middle)
    soon = await rides.new_event(starts_in=30 * MINUTE)
    short = await next_week(rides, lasts=HOUR)
    for who, offer, event in (
        (driver, usual, soon),  # It would have left already.
        (early, joining, short),  # The event is over by then.
    ):
        answer = await repeat(rides, who, offer, event)
        assert problem(answer) == (422, "invalid-departure")
    assert await rides.commitments() == 2


# --- who, and for which event ------------------------------------------------------------


async def test_only_the_driver_has_the_offer(rides: Rides) -> None:
    driver, passenger, tester = (
        await rides.member(),
        await rides.member(),
        await rides.member(is_test=True),
    )
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer)
    event = await next_week(rides)
    others = [await repeat(rides, who, offer, event) for who in (passenger, tester)]
    missing = [await repeat(rides, passenger, i, event) for i in (str(new_id()), booking)]
    without_id = [answer.json() | {"request_id": None} for answer in others + missing]
    assert all(answer == without_id[0] for answer in without_id)
    assert {problem(answer) for answer in others + missing} == {(404, "offer-not-found")}


async def test_the_event_must_be_open_and_of_the_cohort(rides: Rides) -> None:
    driver = await rides.member()
    offer = await rides.offer(driver)
    cancelled = await next_week(rides, is_active=False)
    over = await rides.new_event(starts_in=-3 * HOUR)
    hidden = await next_week(rides, is_test=True)
    unknown = await next_week(rides)
    unknown.id = new_id()
    for event in (cancelled, over):
        assert problem(await repeat(rides, driver, offer, event)) == (409, "event-closed")
    for event in (hidden, unknown):
        assert problem(await repeat(rides, driver, offer, event)) == (404, "event-not-found")


async def test_a_leg_that_is_taken(rides: Rides) -> None:
    driver, other = await rides.member(), await rides.member()
    offer = await rides.offer(driver)
    assert problem(await repeat(rides, driver, offer, rides.event)) == (409, "role-conflict")
    event = await next_week(rides)
    await rides.accepted(other, driver, await rides.offer(other, event), direction="from_event")
    assert problem(await repeat(rides, driver, offer, event)) == (409, "role-conflict")


async def test_a_cancelled_offer_can_be_repeated_for_its_own_event(rides: Rides) -> None:
    driver = await rides.member()
    offer = await rides.offer(driver)
    await rides.send("DELETE", f"/offers/{offer}", driver)
    created(await repeat(rides, driver, offer, rides.event))


async def test_taps_at_once_make_one_offer(rides: Rides) -> None:
    driver = await rides.member()
    offer, event = await rides.offer(driver), await next_week(rides)
    answers = await asyncio.gather(
        *(repeat(rides, driver, offer, event, key="k" * 32) for _ in range(3))
    )
    assert len({created(answer) for answer in answers}) == 1
    # Without the key, or with another one, the commitment holds.
    rivals = await asyncio.gather(*(repeat(rides, driver, offer, event) for _ in range(2)))
    assert {problem(answer) for answer in rivals} == {(409, "role-conflict")}


async def test_two_offers_for_the_same_leg_at_once(rides: Rides) -> None:
    driver = await rides.member()
    offer, event = await rides.offer(driver), await next_week(rides)
    answers = await asyncio.gather(
        repeat(rides, driver, offer, event), rides.try_offer(driver, event)
    )
    assert sorted(answer.status_code for answer in answers) == [201, 409]


async def test_a_suspended_driver(rides: Rides) -> None:
    driver = await rides.member()
    offer, event = await rides.offer(driver), await next_week(rides)
    await rides.suspend(driver)
    assert (await repeat(rides, driver, offer, event)).status_code in (401, 403)


# --- hidden notes ------------------------------------------------------------------------


async def test_hidden_notes_do_not_come_back(rides: Rides) -> None:
    driver = await rides.member()
    offer = await rides.offer(driver, notes="Texto que a coordenação ocultou")
    async with rides.sessions() as session:
        await CaronasModeration.on(session, rides.clock).set_notes_hidden(
            RideKind.OFFER, uuid.UUID(offer), rides.coordinator.id, hidden=True
        )
    first, second = await next_week(rides), await rides.new_event(starts_in=2 * WEEK)
    answer = await repeat(rides, driver, offer, first)
    copy = created(answer)
    assert (answer.json()["notes"], answer.json()["notes_hidden"]) == (None, False)
    again = await repeat(rides, driver, copy, second)
    created(again)
    assert again.json()["notes"] is None
