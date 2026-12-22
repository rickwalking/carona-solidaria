"""Who is told what: every event, its inbox items and pushes, and what holds a push back."""

import uuid
from datetime import timedelta
from typing import Any

import pytest

from app.modules.caronas.models import Booking
from app.modules.caronas.service import NoShowReported
from app.modules.events.repository import EventsRepository
from app.modules.events.schemas import EventUpdate
from app.modules.events.service import (
    EventCancelled,
    EventPublished,
    EventRescheduled,
    EventsService,
)
from app.modules.membership.models import Member, MemberStatus
from app.modules.membership.service import (
    DeletionStepFailed,
    MemberApproved,
    MemberOnboarded,
    MemberRejected,
    ReturningMemberRecognized,
)
from app.modules.notifications.models import Notice, NoticeKind
from app.modules.notifications.service import Courier, Line
from tests.helpers.membership import make_member
from tests.helpers.notices import MINUTE, Notices
from tests.helpers.rides import HOUR, PICKUP, Rides

DAY = timedelta(days=1)


@pytest.fixture
async def notices(rides: Rides, monkeypatch: pytest.MonkeyPatch) -> Notices:
    monkeypatch.setattr("app.modules.caronas.service._CLOCK", rides.clock)
    return await Notices.at_noon(rides)


async def expect(notices: Notices, kind: str, title: str, ref: str, *members: Member) -> None:
    """One inbox item and one push for each of them, for nobody else, however often the
    messages are delivered."""
    for again in (False, True):
        await notices.deliver(again=again)
        assert {i for i in await notices.inbox() if i[1] == kind} == {
            (member.id, kind, uuid.UUID(ref)) for member in members
        }
        told = [member for member, text in notices.pushed() if text == title]
        assert told == sorted(str(member.id) for member in members)
    data = [m.data for m in notices.push.messages if m.title == title]
    assert {item["ref_id"] for item in data} == {ref}
    assert all(item["inbox_id"] for item in data)


# --- bookings ----------------------------------------------------------------------------


async def test_booking_from_request_to_accept(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    booking = await rides.book(passenger, await rides.offer(driver))
    await expect(notices, "seat_requested", "Novo pedido de lugar", booking, driver)
    await rides.answer(driver, booking, "accept")
    await expect(notices, "booking_accepted", "Carona confirmada", booking, passenger)


async def test_invitation_and_its_answer(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    offer, request = await rides.offer(driver), await rides.request(passenger)
    booking = (await rides.try_invite(driver, request, offer)).json()["id"]
    await expect(notices, "ride_invited", "Convite de carona", booking, passenger)
    await rides.answer(passenger, booking, "decline")
    await expect(notices, "booking_declined", "Pedido respondido", booking, driver)


async def test_declined_request(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    booking = await rides.book(passenger, await rides.offer(driver))
    await rides.answer(driver, booking, "decline")
    await expect(notices, "booking_declined", "Pedido respondido", booking, passenger)


@pytest.mark.parametrize("who", ["driver", "passenger"])
async def test_a_cancelled_booking_tells_the_other_one(
    rides: Rides, notices: Notices, who: str
) -> None:
    driver, passenger = await notices.member(), await notices.member()
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    leaving, other = (driver, passenger) if who == "driver" else (passenger, driver)
    assert (await rides.answer(leaving, booking, "cancel")).status_code == 200
    # The end of a ride is told even if they have blocked each other since.
    await notices.block(leaving, other)
    await notices.deliver()
    kinds = {(member, kind) for member, kind, _ in await notices.inbox()}
    assert (other.id, "booking_cancelled") in kinds
    assert (leaving.id, "booking_cancelled") not in kinds
    # The news that led there would reveal more than the block allows.
    assert not {kind for _, kind in kinds} & {"seat_requested", "booking_accepted"}


async def test_changed_and_cancelled_offer(rides: Rides, notices: Notices) -> None:
    driver, going, waiting = [await notices.member() for _ in range(3)]
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, going, offer)
    await rides.book(waiting, offer)
    departure = (rides.event.starts_at - 2 * HOUR).isoformat()
    answer = await rides.send("PATCH", f"/offers/{offer}", driver, {"departure_at": departure})
    assert answer.status_code == 200, answer.text
    await expect(notices, "offer_changed", "Mudança na sua carona", booking, going)
    assert (await rides.send("DELETE", f"/offers/{offer}", driver)).is_success
    await notices.deliver()
    told = {i[0] for i in await notices.inbox() if i[1] == "offer_cancelled"}
    assert told == {going.id, waiting.id}


async def test_news_that_is_out_of_date_is_not_told(rides: Rides, notices: Notices) -> None:
    """A message can be handled late, after the ones that followed it."""
    driver, passenger = await notices.member(), await notices.member()
    offer = await rides.offer(driver)
    booking = await rides.accepted(driver, passenger, offer)
    departure = (rides.event.starts_at - 2 * HOUR).isoformat()
    await rides.send("PATCH", f"/offers/{offer}", driver, {"departure_at": departure})
    assert (await rides.send("DELETE", f"/offers/{offer}", driver)).is_success
    await notices.deliver()
    assert await notices.inbox() == {(passenger.id, "offer_cancelled", uuid.UUID(booking))}
    assert notices.pushed() == [(str(passenger.id), "Carona cancelada")]


# --- members -----------------------------------------------------------------------------


async def test_account_notices(rides: Rides, notices: Notices) -> None:
    ana = await notices.member()
    await notices.phone(rides.coordinator)
    outsider = await notices.member(is_test=True)
    await notices.change(outsider, role="coordinator")
    ref = str(ana.id)
    await notices.change(ana, status="pending")
    await notices.publish(MemberOnboarded(member_id=ana.id))
    await expect(notices, "member_onboarded", "Novo cadastro", ref, rides.coordinator)
    await notices.change(ana, status="approved")
    await notices.publish(MemberApproved(member_id=ana.id))
    await expect(notices, "member_approved", "Cadastro aprovado", ref, ana)
    await notices.publish(DeletionStepFailed(member_id=ana.id))
    title = "Exclusão de conta com problema"
    await expect(notices, "deletion_failed", title, ref, rides.coordinator)
    await notices.change(ana, status="rejected", rejected_at=notices.clock.now())
    await notices.publish(MemberRejected(member_id=ana.id))
    # It waits in the inbox, should the member be approved later.
    await expect(notices, "member_rejected", "Cadastro analisado", ref, ana)


async def test_members_who_do_not_exist_any_more(notices: Notices) -> None:
    for event in (MemberOnboarded, MemberApproved, MemberRejected, DeletionStepFailed):
        await notices.publish(event(member_id=uuid.uuid7()))
    assert (await notices.inbox(), notices.push.messages) == (set(), [])


async def test_coordinators_are_not_told_about_themselves(rides: Rides, notices: Notices) -> None:
    await notices.phone(rides.coordinator)
    await notices.publish(MemberOnboarded(member_id=rides.coordinator.id))
    assert notices.push.messages == []


async def test_pending_member_is_warned_once_7_days_before_the_purge(
    rides: Rides, notices: Notices
) -> None:
    now = notices.clock.now()
    people = {
        "too early": make_member(now - 23 * DAY + HOUR, MemberStatus.PENDING),
        "due": make_member(now - 23 * DAY, MemberStatus.PENDING),
        "over": make_member(now - 30 * DAY, MemberStatus.PENDING),
        "approved": make_member(now - 24 * DAY),
    }
    await rides.add(*people.values())
    for member in people.values():
        await notices.phone(member)
    for _ in range(2):
        await notices.run(notices.tasks.warn_expiring_accounts)
        assert notices.pushed() == [(str(people["due"].id), "Cadastro pendente")]
    assert await notices.inbox() == set(), "a pending member cannot open it"
    assert notices.push.messages[0].data["inbox_id"] is None


# --- church events -----------------------------------------------------------------------


async def test_cancelled_event_tells_everybody_with_a_ride(rides: Rides, notices: Notices) -> None:
    driver, going, waiting, asking = [await notices.member() for _ in range(4)]
    await notices.member()
    offer = await rides.offer(driver)
    bookings = [await rides.accepted(driver, going, offer), await rides.book(waiting, offer)]
    await rides.request(asking, direction="from_event")
    await rides.cancel_event()
    everybody = (driver, going, waiting, asking)
    ref = str(rides.event.id)
    await expect(notices, "event_cancelled", "Evento cancelado", ref, *everybody)
    assert "booking_cancelled" not in {kind for _, kind, _ in await notices.inbox()}
    assert [await rides.status(Booking, b) for b in bookings] == ["cancelled_by_driver"] * 2


async def test_new_event_is_announced_to_its_cohort(rides: Rides, notices: Notices) -> None:
    ana, muted = await notices.member(), await notices.member()
    await notices.member(is_test=True)
    await notices.change(muted, notify_announcements=False)
    await notices.publish(EventPublished(church_event_id=rides.event.id))
    assert notices.push.messages == [], "announcements go out with the periodic task"
    for _ in range(2):
        await notices.run(notices.tasks.release_waiting)
        assert notices.pushed() == [(str(ana.id), "Novo evento")]
        await notices.deliver(again=True)
    assert await notices.inbox() == set()


async def test_announcement_of_a_cancelled_event_is_dropped(rides: Rides, notices: Notices) -> None:
    await notices.member()
    await notices.publish(EventPublished(church_event_id=rides.event.id))
    await rides.cancel_event()
    await notices.run(notices.tasks.release_waiting)
    for event in (EventPublished, EventRescheduled):
        await notices.publish(event(church_event_id=rides.event.id))
    await notices.run(notices.tasks.release_waiting)
    assert (notices.pushed(), await notices.waiting()) == ([], [])


async def test_rescheduled_event(rides: Rides, notices: Notices) -> None:
    driver = await notices.member()
    await notices.member()
    await rides.offer(driver)
    await notices.forget_queue()
    event = rides.event
    async with rides.sessions() as session:
        service = EventsService(
            EventsRepository(session), rides._membership(session), notices.clock
        )
        changes: dict[str, Any] = {
            "title": event.title,
            "description": None,
            "venue_name": event.venue_name,
            "venue_point": {"lat": -10.5, "lng": -50.25},
            "starts_at": event.starts_at + HOUR,
            "ends_at": event.ends_at + HOUR,
        }
        await service.update(event.id, EventUpdate(**changes), rides.coordinator.id)
    notices.clock.current = notices.local(22)
    await notices.deliver()
    await notices.run(notices.tasks.release_waiting)
    assert await notices.inbox() == {(driver.id, "event_rescheduled", event.id)}, "at once"
    assert notices.push.messages == [], "in the morning"
    notices.clock.current = notices.local(7, days=1)
    await notices.run(notices.tasks.release_waiting)
    assert notices.pushed() == [(str(driver.id), "Evento remarcado")]
    assert notices.push.messages[0].data["inbox_id"] is not None


async def test_event_that_does_not_exist(notices: Notices) -> None:
    for event in (EventPublished, EventRescheduled, EventCancelled):
        await notices.publish(event(church_event_id=uuid.uuid7()))
    assert (await notices.inbox(), await notices.waiting()) == (set(), [])


# --- discovery ---------------------------------------------------------------------------


async def test_new_rides_nearby(rides: Rides, notices: Notices) -> None:
    driver, near, far = [await notices.member() for _ in range(3)]
    await rides.request(near)
    await rides.request(far, pickup_point={"lat": -10.7, "lng": -50.25})
    await notices.deliver()
    await rides.offer(driver)
    await notices.deliver()
    await notices.run(notices.tasks.release_waiting)
    assert notices.pushed() == [(str(near.id), "Caronas perto de você")]
    (message,) = notices.push.messages
    assert message.data == {"ref_type": "event", "ref_id": str(rides.event.id), "inbox_id": None}
    late = await notices.member()
    await rides.request(late)
    await notices.deliver()
    await notices.run(notices.tasks.release_waiting)
    assert (str(driver.id), "Pedidos de carona perto de você") in notices.pushed()
    assert await notices.inbox() == set()


async def test_discovery_is_a_digest_every_6_hours(rides: Rides, notices: Notices) -> None:
    passenger = await notices.member()
    await rides.request(passenger)
    for expected in (1, 1, 1):  # The first is pushed, the next two wait.
        await rides.offer(await rides.member())
        await notices.deliver()
        await notices.run(notices.tasks.release_waiting)
        assert len(notices.push.messages) == expected
    notices.clock.advance(6 * HOUR - MINUTE)
    await notices.run(notices.tasks.release_waiting)
    assert len(notices.push.messages) == 1
    notices.clock.advance(MINUTE)
    for _ in range(2):
        await notices.run(notices.tasks.release_waiting)
        assert len(notices.push.messages) == 2
    assert notices.push.messages[1].body.startswith("Há 2 novas caronas")
    assert await notices.waiting() == []


async def test_only_one_kind_of_discovery_at_a_time(rides: Rides, notices: Notices) -> None:
    """Somebody who offers one way and asks for the other."""
    both, driver, passenger = [await notices.member() for _ in range(3)]
    await rides.offer(both, direction="to_event")
    await rides.request(both, direction="from_event")
    await notices.forget_queue()
    await rides.offer(driver, direction="from_event")
    await rides.request(passenger, direction="to_event")
    await notices.deliver()

    def told() -> list[str]:
        return [title for member, title in notices.pushed() if member == str(both.id)]

    await notices.run(notices.tasks.release_waiting)
    assert told() == ["Caronas perto de você"]
    assert (both.id, "requests_nearby") in await notices.waiting()
    notices.clock.advance(6 * HOUR)
    await notices.run(notices.tasks.release_waiting)
    assert sorted(told()) == ["Caronas perto de você", "Pedidos de carona perto de você"]


async def test_quiet_hours_hold_discovery_and_not_the_own_rides(
    rides: Rides, notices: Notices
) -> None:
    notices.clock.current = notices.local(22)
    passenger, driver = await notices.member(), await notices.member()
    await rides.request(passenger)
    offer = await rides.offer(driver)
    await rides.book(await rides.member(), offer)
    await notices.deliver()
    await notices.run(notices.tasks.release_waiting)
    assert notices.pushed() == [(str(driver.id), "Novo pedido de lugar")]
    notices.clock.advance(9 * HOUR)
    await notices.run(notices.tasks.release_waiting)
    assert (str(passenger.id), "Caronas perto de você") in notices.pushed()


@pytest.mark.parametrize(
    "change",
    [
        "offer closed",
        "request closed",
        "blocked",
        "blocked by",
        "muted",
        "suspended",
        "owner without consent",
    ],
)
async def test_discovery_that_is_not_wanted_any_more(
    rides: Rides, notices: Notices, change: str
) -> None:
    driver, passenger = await notices.member(), await notices.member()
    request = await rides.request(passenger)
    offer = await rides.offer(driver)
    await notices.deliver()
    assert (passenger.id, "offers_nearby") in await notices.waiting()
    match change:
        case "offer closed":
            await rides.send("DELETE", f"/offers/{offer}", driver)
        case "request closed":
            await rides.send("DELETE", f"/requests/{request}", passenger)
        case "blocked":
            await notices.block(passenger, driver)
        case "blocked by":
            await notices.block(driver, passenger)
        case "owner without consent":
            await rides.execute(
                "UPDATE consents SET revoked_at = now() WHERE user_id = :id AND kind = 'location'",
                id=driver.id,
            )
        case "muted":
            await notices.change(passenger, notify_discovery=False)
        case "suspended":
            await notices.change(passenger, status="suspended", suspension_reason="coordinator")
    await notices.run(notices.tasks.release_waiting)
    assert str(passenger.id) not in {member for member, _ in notices.pushed()}
    assert await notices.waiting() == []


@pytest.mark.parametrize("kind", ["offer", "request"])
async def test_a_ride_whose_owner_lacks_a_consent_is_not_announced(
    rides: Rides, notices: Notices, kind: str
) -> None:
    """As the search, which does not show it either (follow-up of CS-008)."""
    driver, passenger = await notices.member(), await notices.member()
    owner = driver if kind == "offer" else passenger
    if kind == "offer":
        await rides.request(passenger)
    else:
        await rides.offer(driver)
    await notices.forget_queue()
    revoke = "UPDATE consents SET revoked_at = now() WHERE user_id = :id AND kind = 'location'"
    await (rides.offer(driver) if kind == "offer" else rides.request(passenger))
    await rides.execute(revoke, id=owner.id)
    await notices.deliver()
    assert await notices.waiting() == []


async def test_coordinators_hear_of_reports_no_shows_and_returning_members(
    rides: Rides, notices: Notices
) -> None:
    """Never the member they are about, also when that member is a coordinator (CS-010)."""
    await notices.phone(rides.coordinator)
    other = await notices.member()
    await rides.execute("UPDATE users SET role = 'coordinator' WHERE id = :id", id=other.id)
    driver, passenger = await notices.member(), await notices.member()
    booking = await rides.accepted(driver, passenger, await rides.offer(driver))
    assert (await rides.report(passenger, booking)).status_code == 204
    await notices.deliver()
    kinds = {(member, kind, ref) for member, kind, ref in await notices.inbox()}
    expected = {(c.id, "member_reported", driver.id) for c in (rides.coordinator, other)}
    assert expected <= kinds
    # A report about a coordinator does not reach that coordinator.
    with_other = await rides.accepted(
        other, passenger, await rides.offer(other, direction="from_event"), direction="from_event"
    )
    assert (await rides.report(passenger, with_other)).status_code == 204
    await notices.deliver()
    about_other = {m for m, kind, ref in await notices.inbox() if ref == other.id}
    assert about_other == {rides.coordinator.id}
    await notices.publish(NoShowReported(member_id=driver.id, booking_id=uuid.UUID(booking)))
    await notices.publish(ReturningMemberRecognized(member_id=passenger.id, tombstone_id=driver.id))
    told = {(m, kind) for m, kind, _ in await notices.inbox()}
    for kind in ("no_show_reported", "returning_member"):
        assert {(rides.coordinator.id, kind), (other.id, kind)} <= told
    safety = {"member_reported", "no_show_reported", "returning_member"}
    assert not any(m in (driver.id, passenger.id) for m, kind in told if kind in safety)


async def test_a_closed_offer_is_not_announced(rides: Rides, notices: Notices) -> None:
    driver, passenger = await notices.member(), await notices.member()
    request = await rides.request(passenger)
    offer = await rides.offer(driver)
    await rides.send("DELETE", f"/offers/{offer}", driver)
    await rides.send("DELETE", f"/requests/{request}", passenger)
    await notices.deliver()
    assert await notices.waiting() == []


# --- who may be told ---------------------------------------------------------------------


async def test_nothing_crosses_the_cohorts(rides: Rides, notices: Notices) -> None:
    """The last barrier. It does not rely on the callers, nor on the database's constraints."""
    ana = await notices.member()
    tester = await notices.member(is_test=True)
    mixed = [
        Notice(uuid.uuid7(), member.id, kind, uuid.uuid7(), is_test=not member.is_test)
        for member in (ana, tester)
        for kind in NoticeKind
    ]
    async with rides.sessions() as session:
        courier = Courier(session, notices.push, notices.alerts, notices.clock, Line(notices.clock))
        await courier.tell(mixed)
        await courier.send_push(mixed)
    assert (await notices.inbox(), await notices.deliveries()) == (set(), [])
    assert notices.push.messages == []


@pytest.mark.parametrize("change", ["blocked", "suspended"])
async def test_a_request_is_not_told(rides: Rides, notices: Notices, change: str) -> None:
    driver, passenger = await notices.member(), await notices.member()
    await rides.book(passenger, await rides.offer(driver))
    if change == "blocked":
        await notices.block(driver, passenger)
    else:
        await notices.change(driver, status="suspended", suspension_reason="coordinator")
    await notices.deliver()
    assert (await notices.inbox(), notices.push.messages) == (set(), [])


async def test_every_phone_and_members_without_one(rides: Rides, notices: Notices) -> None:
    driver, passenger = await rides.member(), await rides.member()
    booking = await rides.book(passenger, await rides.offer(driver))
    await notices.phone(driver, "one")
    await notices.phone(driver, "two")
    await notices.deliver()
    assert sorted(notices.push.tokens) == ["ExponentPushToken[one]", "ExponentPushToken[two]"]
    assert len({message.collapse_id for message in notices.push.messages}) == 2
    await rides.answer(driver, booking, "accept")
    await notices.deliver()
    assert (passenger.id, "booking_accepted", uuid.UUID(booking)) in await notices.inbox()
    assert len(notices.push.messages) == 2


async def test_the_inbox_works_without_a_push_service(rides: Rides, notices: Notices) -> None:
    notices.use(None)
    driver = await notices.member()
    await rides.book(await rides.member(), await rides.offer(driver))
    await notices.deliver()
    assert len(await notices.inbox()) == 1
    assert await notices.deliveries() == []


async def test_pushes_and_logs_hold_no_personal_data(
    rides: Rides, notices: Notices, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("DEBUG", logger="app")
    names = ("Raimunda Canaria", "Osvaldo Canario")
    driver, passenger = [await notices.member(name=name) for name in names]
    offer = await rides.offer(driver, notes="Perto do coreto")
    booking = await rides.accepted(driver, passenger, offer)
    await rides.request(await notices.member())
    await rides.cancel_event()
    await notices.deliver()
    await notices.run(notices.tasks.release_waiting)
    sent = "\n".join(map(repr, notices.push.messages))
    assert len(notices.push.messages) >= 3
    outside = sent + "\n".join(str(vars(record)) for record in caplog.records)
    venue, title = rides.event.venue_name, rides.event.title
    for secret in (*names, "coreto", "Gol", venue, title, str(PICKUP["lat"]), "+55"):
        assert secret not in outside
    for message in notices.push.messages:
        assert set(message.data) == {"ref_type", "ref_id", "inbox_id"}
        assert message.token not in "\n".join(str(vars(r)) for r in caplog.records)
    assert booking in sent
