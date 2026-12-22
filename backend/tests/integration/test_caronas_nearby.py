"""Nearby search over HTTP: what it shows, whom it hides, and how much one member can learn."""

import asyncio
import logging
import random
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest

from app.modules.caronas import service
from app.modules.caronas.models import NEARBY_CALLS_PER_DAY
from app.modules.caronas.privacy import MAX_RESULTS, MAX_TARGETS, area_of
from app.modules.caronas.repository import CaronasRepository
from app.modules.membership.models import ConsentKind, Member
from app.modules.membership.service import MemberSuspended
from app.shared.geo import GeoPoint
from tests.helpers.membership import make_member
from tests.helpers.notices import Notices
from tests.helpers.rides import HOUR, ORIGIN, PICKUP, VENUE, Rides, problem, refused
from tests.integration.test_caronas_races import first_wins

HOME = area_of(VENUE)  # The centre of searches is limited from here.
CORNER_M = 235  # From the centre of a cell, in both directions.
METRE = 1 / 111_195  # In degrees of latitude.
MISSING = "00000000-0000-4000-8000-000000000001"


def dice() -> random.Random:
    return random.Random(5)  # noqa: S311 -- reproducible test points (CS-008)


def moved(point: GeoPoint, north: float = 0, east: float = 0) -> GeoPoint:
    """About that many metres away."""
    return GeoPoint(point.lat + north * METRE, point.lng + east * METRE / 0.983)


def body(point: GeoPoint) -> dict[str, Any]:
    return {"lat": point.lat, "lng": point.lng}


def items(response: httpx.Response) -> list[dict[str, Any]]:
    assert response.status_code == 200, response.text
    found: list[dict[str, Any]] = response.json()["items"]
    return found


def ids(response: httpx.Response) -> list[str]:
    return [item["id"] for item in items(response)]


@pytest.fixture
async def me(rides: Rides) -> Member:
    member = await rides.member("Eu Mesmo")
    await rides.live_at(member, VENUE)
    return member


# --- what it shows --------------------------------------------------------------------------


async def test_nearby_offers(rides: Rides, me: Member) -> None:
    driver, passenger = await rides.member("Rui Dias"), await rides.member()
    near = await rides.offer(driver, seats_total=3, notes="Passo pela praca")
    await rides.accepted(driver, passenger, near, seats=2)
    far = await rides.offer(await rides.member(), origin_point=body(moved(VENUE, north=4_000)))
    answer = await rides.search(me)
    first, second = items(answer)
    centre = area_of(GeoPoint(**ORIGIN))
    assert first == {
        "id": near,
        "driver": {"first_name": "Rui", "tile": first["driver"]["tile"]},
        "direction": "round_trip",
        "departure_at": first["departure_at"],
        "origin_area_point": body(centre),
        "distance_m": first["distance_m"],
        "seats_left": 1,
        "notes": "Passo pela praca",
    }
    assert first["distance_m"] == pytest.approx(VENUE.distance_m(centre), abs=70)
    assert first["distance_m"] % 100 == 0
    assert second["id"] == far
    assert answer.headers["Cache-Control"] == "no-store"
    assert ids(await rides.search(me, radius_m=3_000)) == [near]
    assert ids(await rides.search(me, moved(HOME, north=1_900), radius_m=2_700)) == [far]


async def test_nearby_requests_are_for_drivers(rides: Rides, me: Member) -> None:
    passenger = await rides.member("Bia Reis")
    request = await rides.request(passenger, seats_needed=3, accompanying_minors=2)
    assert await refused(rides.search(me, kind="requests")) == (409, "offer-required")
    offer = await rides.offer(me)
    (found,) = items(await rides.search(me, kind="requests"))
    assert (found["id"], found["passenger"]["first_name"]) == (request, "Bia")
    assert (found["seats_needed"], found["accompanying_minors"]) == (3, 2)
    centre = area_of(GeoPoint(**PICKUP))
    assert found["pickup_area_point"] == body(centre)
    assert found["distance_m"] == pytest.approx(VENUE.distance_m(centre), abs=70)
    assert ids(await rides.search(me, kind="requests", radius_m=1_000)) == []
    assert "vehicle_description" not in found
    await rides.send("DELETE", f"/offers/{offer}", me)
    assert await refused(rides.search(me, kind="requests")) == (409, "offer-required")


async def test_only_rides_that_can_still_be_booked(rides: Rides, me: Member) -> None:
    drivers = [await rides.member() for _ in range(5)]
    await rides.offer(me)
    full = await rides.offer(drivers[0], seats_total=1)
    await rides.accepted(drivers[0], await rides.member(), full)
    cancelled = await rides.offer(drivers[1])
    await rides.send("DELETE", f"/offers/{cancelled}", drivers[1])
    await rides.offer(drivers[2], await rides.new_event())
    departing = await rides.offer(drivers[3])
    late = (rides.event.starts_at - HOUR / 2).isoformat()
    later = await rides.offer(drivers[4], departure_at=late)
    assert set(ids(await rides.search(me))) == {departing, later}
    rides.clock.current = rides.event.starts_at - HOUR
    assert ids(await rides.search(me)) == [later]


async def test_closed_requests_are_not_found(rides: Rides, me: Member) -> None:
    await rides.offer(me)
    passenger, other = await rides.member(), await rides.member()
    cancelled = await rides.request(passenger)
    await rides.send("DELETE", f"/requests/{cancelled}", passenger)
    matched = await rides.request(other)
    driver = await rides.member()
    invite = await rides.try_invite(driver, matched, await rides.offer(driver))
    assert ids(await rides.search(me, kind="requests")) == [matched]
    await rides.answer(other, invite.json()["id"], "accept")
    assert ids(await rides.search(me, kind="requests")) == []


# --- who may search, and where --------------------------------------------------------------


@pytest.mark.parametrize("kind", ["offers", "requests"])
async def test_no_search_without_a_saved_location(rides: Rides, kind: str) -> None:
    member = await rides.member()
    await rides.offer(member)
    assert await refused(rides.search(member, kind=kind)) == (409, "location-required")
    await rides.live_at(member, VENUE)
    assert (await rides.search(member, kind=kind)).status_code == 200


async def test_centre_and_radius_are_limited(rides: Rides, me: Member) -> None:
    assert (await rides.search(me, moved(HOME, north=1_990))).status_code == 200
    for centre in (moved(HOME, north=2_010), moved(HOME, east=-2_010)):
        assert await refused(rides.search(me, centre)) == (422, "search-too-far")
    wrongs: tuple[dict[str, Any], ...] = (
        {"radius_m": 10_001},
        {"radius_m": 0},
        {"lat": "nan"},
        {"lng": 181},
    )
    for wrong in wrongs:
        path = f"/events/{rides.event.id}/offers/nearby"
        answer = rides.send("GET", path, me, **(body(VENUE) | wrong))
        assert await refused(answer) == (422, "validation-error")


async def test_the_limit_of_the_centre_does_not_tell_where_the_home_is(rides: Rides) -> None:
    """Two homes in opposite corners of a cell accept and refuse the same centres."""
    centre = area_of(VENUE)
    homes = [moved(centre, north=230, east=230), moved(centre, north=-230, east=-230)]
    members = [await rides.member() for _ in homes]
    for member, home in zip(members, homes, strict=True):
        await rides.live_at(member, home)
    outcomes: set[int] = set()
    for north in range(1_700, 2_300, 60):
        codes = {(await rides.search(m, moved(centre, north=north))).status_code for m in members}
        assert len(codes) == 1
        outcomes |= codes
    assert outcomes == {200, 422}


async def test_only_open_events_of_the_cohort(rides: Rides, me: Member) -> None:
    other_cohort = await rides.new_event(is_test=True)
    assert await refused(rides.search(me, event=other_cohort)) == (404, "event-not-found")
    path = f"/events/{MISSING}/offers/nearby"
    assert await refused(rides.send("GET", path, me, **body(VENUE))) == (404, "event-not-found")
    cancelled = await rides.new_event()
    await rides.cancel_event(cancelled)
    assert await refused(rides.search(me, event=cancelled)) == (409, "event-closed")
    rides.clock.current = rides.event.ends_at
    assert await refused(rides.search(me)) == (409, "event-closed")


async def test_daily_limit_of_searches(rides: Rides, me: Member) -> None:
    await rides.offer(me)
    # Refused searches are not counted.
    await rides.search(me, moved(VENUE, north=5_000))
    for kind in ("offers", "requests"):
        assert (await rides.search(me, kind=kind)).status_code == 200
    calls = "SELECT nearby_calls FROM api_quotas WHERE member_id = :id"
    assert await rides.scalar(calls, id=me.id) == 2
    await rides.execute("UPDATE api_quotas SET nearby_calls = :n", n=NEARBY_CALLS_PER_DAY - 1)
    both = await asyncio.gather(rides.search(me), rides.search(me))
    assert sorted(answer.status_code for answer in both) == [200, 429]
    for kind in ("offers", "requests"):
        assert await refused(rides.search(me, kind=kind)) == (429, "nearby-limit")
    rides.clock.current = rides.event.starts_at + HOUR  # The next day.
    assert (await rides.search(me)).status_code == 200


async def test_searches_at_once_are_all_counted(
    rides: Rides, me: Member, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The second one reads the count only once the first one has changed it."""
    await rides.search(me)
    await rides.execute("UPDATE api_quotas SET nearby_calls = :n", n=NEARBY_CALLS_PER_DAY - 1)
    last, refusal = await first_wins(
        rides, monkeypatch, lambda: rides.search(me), lambda: rides.search(me)
    )
    assert last.status_code == 200
    assert problem(refusal) == (429, "nearby-limit")


# --- hidden people (EC-M1) ------------------------------------------------------------------


@pytest.mark.parametrize("how", ["blocks", "blocked", "suspended", "leaving", "no consent"])
async def test_hidden_people_do_not_exist(rides: Rides, me: Member, how: str) -> None:
    """The answers, the places they take and the quota are the same as without them."""
    hidden, driver = await rides.member("Zeca Lima"), await rides.member("Rui Dias")
    await rides.offer(me, direction="from_event")
    theirs = await rides.offer(hidden, direction="to_event")
    wanted = await rides.request(hidden, direction="from_event")
    visible = await rides.offer(driver)
    match how:
        case "blocks":
            await rides.block(me, hidden)
        case "blocked":
            await rides.block(hidden, me)
        case "suspended":
            await rides.suspend(hidden)
        case "leaving":
            await rides.delete_account(hidden)
        case _:
            await rides.execute(
                "UPDATE consents SET revoked_at = now() WHERE user_id = :id AND kind = :kind",
                id=hidden.id,
                kind=ConsentKind.LOCATION.value,
            )
    offers, requests = await rides.search(me), await rides.search(me, kind="requests")
    assert (ids(offers), ids(requests)) == ([visible], [])
    for secret in (theirs, wanted, "Zeca"):
        assert secret not in offers.text + requests.text
    shown = "SELECT count(*) FROM nearby_exposure WHERE target_id = :id"
    assert await rides.scalar(shown, id=hidden.id) == 0


@pytest.mark.parametrize("who_blocks", ["me", "them"])
async def test_a_block_after_a_booking_hides_them_too(
    rides: Rides, me: Member, who_blocks: str
) -> None:
    """Blocked from the booking that the two had (CS-010), in either direction."""
    driver = await rides.member("Zeca Lima")
    offer_id = await rides.offer(driver, seats_total=3, direction="to_event")
    booking = await rides.accepted(driver, me, offer_id)
    wanted = await rides.request(driver, direction="from_event")
    await rides.offer(me, direction="from_event")  # To search for requests.
    assert offer_id in ids(await rides.search(me))
    assert wanted in ids(await rides.search(me, kind="requests"))
    blocker = me if who_blocks == "me" else driver
    assert (await rides.block_from(blocker, booking)).status_code == 204
    offers, requests = await rides.search(me), await rides.search(me, kind="requests")
    assert offer_id not in ids(offers)
    assert wanted not in ids(requests)
    assert "Zeca" not in offers.text + requests.text


async def test_notes_that_a_coordinator_hid_are_not_shown(rides: Rides, me: Member) -> None:
    driver = await rides.member()
    offer_id = await rides.offer(driver, notes="Chamem no zap")
    async with rides.sessions() as session:
        moderation = service.CaronasModeration.on(session, rides.clock)
        await moderation.set_notes_hidden(
            service.RideKind.OFFER, uuid.UUID(offer_id), rides.coordinator.id, hidden=True
        )
    (shown,) = items(await rides.search(me))
    assert shown["notes"] is None


async def test_hidden_people_take_no_place_among_the_results(rides: Rides, me: Member) -> None:
    """If they did, a search with fewer results than the limit would give them away."""
    crowd = [await rides.member() for _ in range(MAX_RESULTS + 3)]
    offers = [await rides.offer(member) for member in crowd]
    for member in crowd[:3]:
        await rides.block(member, me)
    assert ids(await rides.search(me)) == offers[3:]


async def test_leaving_gives_no_place_back(rides: Rides, me: Member) -> None:
    """Somebody who was seen and leaves looks like somebody who cancelled the offer."""
    drivers = [await rides.member(), await rides.member()]
    for driver in drivers:
        await rides.offer(driver)
    assert len(ids(await rides.search(me))) == 2
    await rides.suspend(drivers[0])
    await rides.work(service.on_member_suspended, MemberSuspended(member_id=drivers[0].id))
    assert len(ids(await rides.search(me))) == 1
    assert await rides.scalar("SELECT count(*) FROM nearby_exposure") == 2


# --- how much one member can learn ----------------------------------------------------------


async def add_ride(rides: Rides, kind: str, home: GeoPoint) -> str:
    member = await rides.member()
    if kind == "offers":
        return await rides.offer(member, origin_point=body(home))
    return await rides.request(member, pickup_point=body(home))


async def add_drivers(rides: Rides, places: list[GeoPoint]) -> list[str]:
    return [await add_ride(rides, "offers", place) for place in places]


LIMIT_REACHED = (
    "SELECT count(*) FROM pgmq.q_domain_events WHERE message->>'type' = 'SearchLimitReached'"
)


async def show_all_but_one(rides: Rides, viewer: Member) -> None:
    others = [make_member(rides.clock.now()) for _ in range(MAX_TARGETS - 1)]
    await rides.add(*others)
    for other in others:
        await rides.execute(
            "INSERT INTO nearby_exposure VALUES (:me, :event, :target)",
            me=viewer.id,
            event=rides.event.id,
            target=other.id,
        )


async def test_coordinators_are_told_of_the_cap_once(
    rides: Rides, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    notices = await Notices.at_noon(rides)
    # Also when the member is a coordinator: the others are told.
    viewer, admin = await notices.member(), await notices.member()
    await notices.change(viewer, role="coordinator")
    await notices.change(admin, role="admin")
    await notices.phone(rides.coordinator)
    await notices.change(await notices.member(is_test=True), role="coordinator")
    await rides.live_at(viewer, VENUE)
    await show_all_but_one(rides, viewer)
    first, _ = await add_drivers(rides, [VENUE, moved(VENUE, north=3_000)])
    await notices.deliver()
    notices.push.messages.clear()
    for again in (False, True):
        assert ids(await rides.search(viewer)) == [first]
        await notices.deliver(again=again)
        assert await notices.inbox() == {
            (person.id, "search_limit_reached", viewer.id) for person in (admin, rides.coordinator)
        }
        assert notices.pushed() == sorted(
            (str(person.id), "Limite de buscas atingido") for person in (admin, rides.coordinator)
        )
    data = [message.data for message in notices.push.messages]
    assert {(item["ref_type"], item["ref_id"]) for item in data} == {("admin", str(viewer.id))}


async def test_nobody_is_shown_without_the_alert(
    rides: Rides, me: Member, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The message and the record of who was shown are one transaction."""
    await show_all_but_one(rides, me)
    await add_drivers(rides, [VENUE])
    before = await rides.scalar("SELECT count(*) FROM nearby_exposure")

    async def fail(*_: object) -> None:
        raise ConnectionError

    monkeypatch.setattr(CaronasRepository, "publish", fail)
    assert (await rides.search(me)).status_code == 500
    assert await rides.scalar("SELECT count(*) FROM nearby_exposure") == before


async def test_exposure_cap_alerts_once(
    rides: Rides, me: Member, caplog: pytest.LogCaptureFixture
) -> None:
    await show_all_but_one(rides, me)
    first, second = await add_drivers(rides, [VENUE, moved(VENUE, north=3_000)])
    await rides.offer(me)
    await rides.request(await rides.member())
    with caplog.at_level(logging.ERROR):
        assert ids(await rides.search(me)) == [first]
        assert ids(await rides.search(me, kind="requests")) == [], "one cap for both kinds"
        assert ids(await rides.search(me)) == [first]
        assert ids(await rides.search(me, moved(HOME, north=1_900))) == [first]
    (alert,) = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert (vars(alert)["member_id"], vars(alert)["event_id"]) == (
        str(me.id),
        str(rides.event.id),
    )
    # Per member and per event.
    other = await rides.member()
    await rides.live_at(other, VENUE)
    assert {first, second} < set(ids(await rides.search(other)))


async def test_searches_at_once_cannot_pass_the_cap(rides: Rides, me: Member) -> None:
    pick = dice()
    places = [
        moved(VENUE, north=pick.uniform(-6_000, 6_000), east=pick.uniform(-6_000, 6_000))
        for _ in range(MAX_TARGETS + 15)
    ]
    await add_drivers(rides, places)
    centres = [moved(HOME, north=n, east=e) for n in (-1_300, 1_300) for e in (-1_300, 1_300)]
    answers = await asyncio.gather(*(rides.search(me, centre) for centre in centres))
    assert len({ride for answer in answers for ride in ids(answer)}) == MAX_TARGETS
    assert await rides.scalar("SELECT count(*) FROM nearby_exposure") == MAX_TARGETS
    assert await rides.scalar(LIMIT_REACHED) == 1


@pytest.mark.parametrize(("kind", "area"), [("offers", "origin"), ("requests", "pickup")])
async def test_adversarial_sweep_finds_cells_and_not_homes(
    rides: Rides, kind: str, area: str
) -> None:
    """A member spends a day on it: every saved location, centres all around them, and any
    radius, against 80 people. Pairs of them live in opposite corners of the same cell, 660 m
    apart. If one answer told the two apart, by a presence, a distance or an order, it would
    locate a home better than its cell does."""
    pick = dice()
    spy = await rides.member("Olho Vivo")
    await rides.offer(spy)
    pairs: list[tuple[str, str]] = []
    cells: dict[str, GeoPoint] = {}
    exact: list[GeoPoint] = []
    while len(pairs) < 40:
        cell = area_of(moved(VENUE, pick.uniform(-9_000, 9_000), pick.uniform(-9_000, 9_000)))
        if cell in cells.values():
            continue
        homes = [moved(cell, CORNER_M, CORNER_M), moved(cell, -CORNER_M, -CORNER_M)]
        assert {area_of(home) for home in homes} == {cell}
        assert homes[0].distance_m(homes[1]) > 600
        one, other = [await add_ride(rides, kind, home) for home in homes]
        pairs.append((one, other))
        cells |= {one: cell, other: cell}
        exact += homes

    learned: dict[str, set[tuple[float, float]]] = {}
    searches = 0
    for base in (VENUE, moved(VENUE, north=3_500), moved(VENUE, east=-3_500)):
        await rides.live_at(spy, base)
        for _ in range(60):
            centre = moved(area_of(base), pick.uniform(-1_400, 1_400), pick.uniform(-1_400, 1_400))
            answer = await rides.search(spy, centre, kind=kind, radius_m=pick.randint(500, 10_000))
            found = {item["id"]: item for item in items(answer)}
            searches += 1
            for home in exact:
                assert str(home.lat) not in answer.text
                assert str(home.lng) not in answer.text
            for ride, item in found.items():
                point = item[f"{area}_area_point"]
                learned.setdefault(ride, set()).add((point["lat"], point["lng"]))
                # The distance says nothing that the area does not.
                expected = centre.distance_m(cells[ride])
                assert item["distance_m"] == pytest.approx(expected, abs=51 + expected * 0.006)
            order = list(found)
            for one, other in pairs:
                assert (one in found) == (other in found), "the radius tells them apart"
                if one in found:
                    assert found[one]["distance_m"] == found[other]["distance_m"]
                    # Neighbours in the list, and always in the order of their creation.
                    assert order.index(other) - order.index(one) == 1

    assert 50 < len(learned) <= MAX_TARGETS
    for ride, areas in learned.items():
        assert areas == {(cells[ride].lat, cells[ride].lng)}, "one point, whatever the search"
    calls = await rides.scalar("SELECT nearby_calls FROM api_quotas WHERE member_id=:id", id=spy.id)
    assert calls == searches == 180
    # A fourth place to search from has to wait until tomorrow.
    fourth = {"point": body(moved(VENUE, east=3_500))}
    refusal = rides.send("PUT", "/me/location", spy, fourth)
    assert await refused(refusal) == (429, "location-change-limit")


async def test_search_is_not_logged(
    rides: Rides, me: Member, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG, logger="app"):
        await rides.search(me, GeoPoint(-10.5012345, -50.2512345))
    records = [str(vars(record)) for record in caplog.records]
    assert any("nearby" in record for record in records)
    assert not any("5012345" in record or "2512345" in record for record in records)


# --- personal data --------------------------------------------------------------------------


async def test_nearby_records_are_exported_and_purged(rides: Rides, me: Member) -> None:
    driver = await rides.member()
    await rides.offer(driver)
    await rides.live_at(driver, VENUE)
    await rides.offer(me, direction="to_event")
    await rides.search(me)
    await rides.search(driver)
    (holder,) = [h for h in rides.app.state.personal_data if h.name == "caronas"]
    async with rides.sessions() as session:
        data = await holder.export(session, me.id)
    (day,) = data["searches"]
    assert day["nearby_calls"] == 1
    assert data["exposure"] == [{"event_id": str(rides.event.id), "people_shown": 1}]
    assert str(driver.id) not in str(data)
    await rides.work(holder.purge, me.id)
    left = "SELECT (SELECT count(*) FROM {0} WHERE member_id = :id)"
    for table in ("api_quotas", "nearby_exposure"):
        assert await rides.scalar(left.format(table), id=me.id) == 0
        assert await rides.scalar(left.format(table), id=driver.id) == 1


async def test_nearby_records_are_deleted_when_they_have_no_use(
    rides: Rides, me: Member, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(service, "_CLOCK", rides.clock)
    await rides.offer(await rides.member())
    await rides.search(me)
    counts = (
        "SELECT ARRAY[(SELECT count(*) FROM api_quotas), (SELECT count(*) FROM nearby_exposure)]"
    )
    for expected in ([1, 1], [0, 1]):  # Yesterday, and the day before.
        await rides.execute("UPDATE api_quotas SET day = day - 1")
        await rides.work(service.delete_nearby_records)
        assert await rides.scalar(counts) == expected
    for moment, left in ((rides.event.ends_at - timedelta(seconds=1), 1), (rides.event.ends_at, 0)):
        rides.clock.current = moment
        await rides.work(service.delete_nearby_records)
        assert await rides.scalar("SELECT count(*) FROM nearby_exposure") == left
