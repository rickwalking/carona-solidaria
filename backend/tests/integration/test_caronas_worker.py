"""What the worker does with rides: clean-up, expiry, and a member's export and purge."""

import uuid
from datetime import timedelta
from typing import Any

import pytest

from app.modules.caronas import service as caronas
from app.modules.caronas.models import Booking, RideOffer, RideRequest
from app.modules.events.service import EventCancelled
from app.modules.membership.models import Member
from app.modules.membership.service import MemberSuspended
from app.worker.subscriptions import discard_until_cs_009
from tests.helpers.clock import FakeClock
from tests.helpers.rides import HOUR, ORIGIN, PICKUP, Rides

PERSONAL_DATA = caronas.PERSONAL_DATA


@pytest.fixture(autouse=True)
def clock(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    return rides.clock


class Scene:
    """`me` drives to the event with an accepted and a pending passenger, asks for a ride back,
    and is booked for another event."""

    me: Member
    driver: Member
    offer: str
    accepted: str
    pending: str
    request: str
    ride: str

    @classmethod
    async def of(cls, rides: Rides) -> Scene:
        scene = cls()
        scene.me, scene.driver = await rides.member("Eu Mesmo"), await rides.member()
        passengers = [await rides.member(), await rides.member()]
        scene.offer = await rides.offer(scene.me, direction="to_event", notes="Perto da praca")
        scene.accepted = await rides.accepted(scene.me, passengers[0], scene.offer)
        scene.pending = await rides.book(passengers[1], scene.offer)
        scene.request = await rides.request(scene.me, direction="from_event", notes="Com mala")
        later = await rides.new_event(starts_in=timedelta(days=2))
        scene.ride = await rides.accepted(
            scene.driver, scene.me, await rides.offer(scene.driver, later)
        )
        return scene

    async def statuses(self, rides: Rides) -> list[str]:
        return [
            await rides.status(RideOffer, self.offer),
            await rides.status(Booking, self.accepted),
            await rides.status(Booking, self.pending),
            await rides.status(RideRequest, self.request),
            await rides.status(Booking, self.ride),
        ]


ACTIVE = ["open", "accepted", "pending", "open", "accepted"]
ENDED = [
    "cancelled",
    "cancelled_by_driver",
    "cancelled_by_driver",
    "cancelled",
    "cancelled_by_passenger",
]


async def test_cancelled_event_ends_its_rides(rides: Rides) -> None:
    scene = await Scene.of(rides)
    await rides.cancel_event()
    before = await rides.published()
    for _ in range(2):  # Delivered twice.
        await rides.work(caronas.on_event_cancelled, EventCancelled(church_event_id=rides.event.id))
        assert await scene.statuses(rides) == [*ENDED[:4], "accepted"], "the other event stays"
        assert await rides.published() == before, "EventCancelled tells everybody"
    assert await rides.commitments() == 2


async def test_suspended_member_leaves_every_ride(rides: Rides) -> None:
    scene = await Scene.of(rides)
    await rides.suspend(scene.me)
    before = len(await rides.published())
    assert (await rides.published())[-1] == "MemberSuspended"
    for _ in range(2):
        await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=scene.me.id))
        assert await scene.statuses(rides) == ENDED
        assert sorted((await rides.published())[before:]) == [
            "BookingCancelled",
            "RideOfferCancelled",
        ]
    assert await rides.commitments() == 1, "the other driver still goes"


async def test_member_who_is_back_keeps_the_rides(rides: Rides) -> None:
    """The message can be handled after a coordinator reactivated the member."""
    scene = await Scene.of(rides)
    await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=scene.me.id))
    await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=uuid.uuid7()))
    assert await scene.statuses(rides) == ACTIVE


async def test_past_rides_of_a_suspended_member_stay(rides: Rides) -> None:
    scene = await Scene.of(rides)
    rides.clock.current = rides.event.ends_at + HOUR
    await rides.suspend(scene.me)
    await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=scene.me.id))
    # The way there is over. The wish for a ride back is not.
    assert await scene.statuses(rides) == [*ACTIVE[:3], "cancelled", "cancelled_by_passenger"]


@pytest.mark.parametrize("who", ["driver", "passenger"])
async def test_return_rides_after_the_event_are_cancelled(rides: Rides, who: str) -> None:
    """The way back may start up to a day after the end, so these rides are not over."""
    driver, passenger, asking = [await rides.member() for _ in range(3)]
    leaving = driver if who == "driver" else passenger
    departure = (rides.event.ends_at + 3 * HOUR).isoformat()
    offer = await rides.offer(driver, direction="from_event", departure_at=departure)
    booking = await rides.accepted(driver, passenger, offer, direction="from_event")
    request = await rides.request(asking, direction="from_event")
    rides.clock.current = rides.event.ends_at + HOUR / 12
    for member in (leaving, asking):
        await rides.suspend(member)
        await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=member.id))
    assert await rides.status(Booking, booking) == f"cancelled_by_{who}"
    assert await rides.status(RideOffer, offer) == ("cancelled" if who == "driver" else "open")
    assert await rides.status(RideRequest, request) == "cancelled"
    expected = "RideOfferCancelled" if who == "driver" else "BookingCancelled"
    assert expected in await rides.published()


async def test_rides_that_happened_stay_when_the_way_back_is_cancelled(rides: Rides) -> None:
    driver, there, both = [await rides.member() for _ in range(3)]
    offer = await rides.offer(driver)
    done = await rides.accepted(driver, there, offer, direction="to_event")
    returning = await rides.accepted(driver, both, offer, direction="round_trip")
    rides.clock.current = rides.event.ends_at + HOUR
    await rides.suspend(driver)
    await rides.work(caronas.on_member_suspended, MemberSuspended(member_id=driver.id))
    assert await rides.status(Booking, done) == "accepted"
    assert await rides.status(Booking, returning) == "cancelled_by_driver"
    assert await rides.status(RideOffer, offer) == "cancelled"


async def test_bookings_expire_at_the_departure(rides: Rides) -> None:
    scene = await Scene.of(rides)
    departure = rides.event.starts_at - HOUR
    rides.clock.current = departure - timedelta(seconds=1)
    await rides.work(caronas.expire_pending_bookings)
    assert await rides.status(Booking, scene.pending) == "pending"
    rides.clock.current = departure
    before = await rides.published()
    for _ in range(2):
        await rides.work(caronas.expire_pending_bookings)
        assert await scene.statuses(rides) == ["open", "accepted", "expired", "open", "accepted"]
    assert await rides.published() == before


async def test_events_for_notifications_are_dropped_in_silence(
    rides: Rides, caplog: pytest.LogCaptureFixture
) -> None:
    await rides.work(discard_until_cs_009, caronas.RideOfferCreated(offer_id=uuid.uuid7()))
    assert not caplog.records


# --- personal data (ADR 0009) ------------------------------------------------------------


async def exported(rides: Rides, member: Member) -> dict[str, Any]:
    async with rides.sessions() as session:
        return dict(await PERSONAL_DATA.export(session, member.id))


async def test_export_has_the_members_own_rides_with_exact_points(rides: Rides) -> None:
    scene = await Scene.of(rides)
    await rides.send("PUT", "/me/location", scene.me, {"point": PICKUP})
    data = await exported(rides, scene.me)
    assert data["location"]["point"] == PICKUP
    (offer,), (request,), (booking,) = data["offers"], data["requests"], data["bookings"]
    assert (offer["id"], offer["origin_point"], offer["notes"]) == (
        scene.offer,
        ORIGIN,
        "Perto da praca",
    )
    assert (request["id"], request["pickup_point"]) == (scene.request, PICKUP)
    assert (booking["id"], booking["pickup_point"]) == (scene.ride, PICKUP)
    # Nothing about the other people: neither who they are nor their bookings.
    text = str(data)
    for other in (scene.accepted, scene.pending, str(scene.driver.id)):
        assert other not in text
    assert await exported(rides, await rides.member()) == {
        "location": None,
        "offers": [],
        "requests": [],
        "bookings": [],
        "searches": [],
        "exposure": [],
    }


async def test_deletion_request_cancels_the_rides(rides: Rides) -> None:
    scene = await Scene.of(rides)
    await rides.delete_account(scene.me)
    assert PERSONAL_DATA.on_deletion_requested is not None
    for _ in range(2):
        await rides.work(PERSONAL_DATA.on_deletion_requested, scene.me.id)
        assert await scene.statuses(rides) == ENDED
    assert (await rides.published())[-2:].count("RideOfferCancelled") == 1


LEFT = """
SELECT
 (SELECT count(*) FROM member_locations
   WHERE member_id = :id AND num_nonnulls(point, area_point) > 0)
 + (SELECT count(*) FROM ride_offers WHERE driver_id = :id
     AND (num_nonnulls(origin_point, origin_area_point, notes) > 0 OR vehicle_description <> ''))
 + (SELECT count(*) FROM ride_requests
     WHERE passenger_id = :id AND num_nonnulls(pickup_point, pickup_area_point, notes) > 0)
 + (SELECT count(*) FROM bookings
     WHERE passenger_id = :id AND num_nonnulls(pickup_point, pickup_area_point) > 0)
"""


@pytest.mark.parametrize("cancelled_before", [True, False])
async def test_purge_erases_places_and_texts_and_keeps_the_rides(
    rides: Rides, cancelled_before: bool
) -> None:
    """Also when the cancellation never worked, or a restored backup brought the rides back."""
    scene = await Scene.of(rides)
    await rides.send("PUT", "/me/location", scene.me, {"point": PICKUP})
    assert await rides.scalar(LEFT, id=scene.me.id) == 4
    assert PERSONAL_DATA.on_deletion_requested is not None
    if cancelled_before:
        await rides.delete_account(scene.me)
        await rides.work(PERSONAL_DATA.on_deletion_requested, scene.me.id)
    for _ in range(2):
        await rides.work(PERSONAL_DATA.purge, scene.me.id)
        assert await rides.scalar(LEFT, id=scene.me.id) == 0
        assert await scene.statuses(rides) == ENDED
    # The others keep theirs, and can still open the shared ones.
    assert await rides.scalar(LEFT, id=scene.driver.id) == 1
    mine = await rides.send("GET", "/me/rides", scene.driver)
    assert mine.status_code == 200
    (item,) = mine.json()["items"]
    assert item["offers"][0]["bookings"][0]["pickup_area_point"] is None


async def test_purge_leaves_past_rides_in_the_history(rides: Rides) -> None:
    scene = await Scene.of(rides)
    rides.clock.advance(timedelta(days=30))
    await rides.work(PERSONAL_DATA.purge, scene.me.id)
    assert await scene.statuses(rides) == ACTIVE
    assert await rides.scalar(LEFT, id=scene.me.id) == 0
    (item,) = (await rides.send("GET", "/me/rides", scene.driver, past=True)).json()["items"]
    (booking,) = item["offers"][0]["bookings"]
    assert (booking["status"], booking["pickup_area_point"]) == ("accepted", None)
