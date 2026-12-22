"""The push state machine (plan section 4b): crash points, repeats, receipts and retention."""

import logging
import uuid
from datetime import timedelta

import pytest

from app.core.push import Accepted, NotSent, Refused
from app.modules.events.service import EventPublished
from app.modules.membership.models import Member
from app.modules.membership.service import MemberApproved
from app.modules.notifications.models import Device, Platform
from app.modules.notifications.repository import NotificationsRepository
from app.modules.notifications.service import PERSONAL_DATA
from tests.helpers.membership import make_member
from tests.helpers.notices import MINUTE, Notices
from tests.helpers.push import FakePush, ProcessDiedError, no_answer, out_of_reach
from tests.helpers.rides import HOUR, Rides

DAY = timedelta(days=1)


@pytest.fixture
async def notices(rides: Rides) -> Notices:
    return await Notices.at_noon(rides)


@pytest.fixture
async def ana(notices: Notices) -> Member:
    return await notices.member()


async def tell(notices: Notices, member: Member) -> None:
    await notices.publish(MemberApproved(member_id=member.id))


async def announce(notices: Notices) -> None:
    await notices.publish(EventPublished(church_event_id=notices.rides.event.id))
    await notices.run(notices.tasks.release_waiting)


async def resolve(notices: Notices, after: timedelta = 2 * MINUTE) -> None:
    notices.clock.advance(after)
    await notices.run(notices.tasks.resolve_stale)


async def check(notices: Notices, after: timedelta = 15 * MINUTE) -> None:
    notices.clock.advance(after)
    await notices.run(notices.tasks.check_receipts)


# --- crash points ------------------------------------------------------------------------


async def test_the_way_to_delivered(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    row = await notices.delivery()
    assert (row.status.value, row.expo_ticket_id, row.attempts) == ("sent", "ticket-0", 1)
    (message,) = notices.push.messages
    assert message.collapse_id == row.dedupe_key
    await check(notices)
    assert await notices.statuses() == ["sent"], "no receipt yet"
    notices.push.confirm_all()
    await check(notices)
    assert await notices.statuses() == ["delivered"]
    calls = notices.push.receipt_calls
    await check(notices)
    assert notices.push.receipt_calls == calls


@pytest.mark.parametrize("point", ["before", "after"])
async def test_a_crash_around_the_send_repeats_the_push(
    notices: Notices, ana: Member, point: str
) -> None:
    """Also when a second processor took the queue message meanwhile, skipped the claimed push
    and acknowledged it: only the row is left, and that is enough."""
    setattr(notices.push, f"crash_{point}", True)
    with pytest.raises(ProcessDiedError):
        await tell(notices, ana)
    assert await notices.statuses() == ["sending"]
    assert len(await notices.inbox()) == 1, "stored with the claim"
    sent_before = len(notices.push.messages)
    assert sent_before == (0 if point == "before" else 1)

    first = notices.push
    notices.use(FakePush())
    await notices.deliver(again=True)
    assert notices.push.messages == [], "the second processor leaves it alone"
    await notices.rides.execute("DELETE FROM pgmq.q_domain_events")

    await resolve(notices, 2 * MINUTE - timedelta(seconds=1))
    assert notices.push.messages == [], "the first one may still be at it"
    await resolve(notices, timedelta(seconds=1))
    row = await notices.delivery()
    assert (row.status.value, row.attempts) == ("sent", 2)
    (again,) = notices.push.messages
    assert again.collapse_id == row.dedupe_key
    assert all(message == again for message in first.messages), "the phone shows only one"


@pytest.mark.parametrize("point", ["before", "after"])
async def test_a_crash_never_repeats_an_announcement(
    notices: Notices, ana: Member, point: str
) -> None:
    setattr(notices.push, f"crash_{point}", True)
    with pytest.raises(ProcessDiedError):
        await announce(notices)
    sent = len(notices.push.messages)
    notices.push.crash_before = notices.push.crash_after = False
    await notices.run(notices.tasks.release_waiting)
    await resolve(notices)
    row = await notices.delivery()
    assert (row.status.value, row.last_error) == ("abandoned", "no-answer")
    assert len(notices.push.messages) == sent


async def test_a_crash_while_checking_receipts_loses_nothing(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    notices.push.confirm_all()
    notices.push.crash_on_receipts = True
    with pytest.raises(ProcessDiedError):
        await check(notices)
    assert await notices.statuses() == ["sent"]
    notices.push.crash_on_receipts = False
    await check(notices)
    assert await notices.statuses() == ["delivered"]
    assert len(notices.push.messages) == 1


async def test_a_crash_before_the_commit_leaves_nothing(
    notices: Notices, ana: Member, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The message is still on the queue then, and starts over."""

    async def die(_repository: NotificationsRepository) -> None:
        raise ProcessDiedError

    with monkeypatch.context() as patch:
        patch.setattr(NotificationsRepository, "commit", die)
        with pytest.raises(ProcessDiedError):
            await tell(notices, ana)
    assert (await notices.inbox(), await notices.statuses()) == (set(), [])
    await notices.deliver(again=True)
    assert (len(await notices.inbox()), await notices.statuses()) == (1, ["sent"])


# --- lost answers ------------------------------------------------------------------------


async def test_a_push_is_repeated_until_there_is_an_answer(notices: Notices, ana: Member) -> None:
    notices.push.answer = no_answer
    await tell(notices, ana)
    for attempts in range(2, 6):
        await resolve(notices)
        row = await notices.delivery()
        assert (row.status.value, row.attempts) == ("sending", attempts)
    assert "push-stuck" not in notices.alerts.active
    await resolve(notices)
    assert notices.alerts.active["push-stuck"] == {"rows": 1}
    notices.push.answer = None
    await resolve(notices)
    assert await notices.statuses() == ["sent"]
    assert "push-stuck" not in notices.alerts.active
    assert len({message.collapse_id for message in notices.push.messages}) == 1


async def test_a_push_is_given_up_after_a_day(notices: Notices, ana: Member) -> None:
    notices.push.answer = no_answer
    await tell(notices, ana)
    await resolve(notices, DAY)
    row = await notices.delivery()
    assert (row.status.value, row.last_error) == ("abandoned", "too-old")
    assert len(notices.push.messages) == 1
    assert len(await notices.inbox()) == 1


@pytest.mark.parametrize("change", ["suspended", "signed out", "other owner"])
async def test_a_repeat_checks_the_recipient_again(
    notices: Notices, ana: Member, change: str
) -> None:
    notices.push.answer = no_answer
    await tell(notices, ana)
    match change:
        case "suspended":
            await notices.change(ana, status="suspended", suspension_reason="coordinator")
        case "signed out":
            await notices.rides.execute("DELETE FROM device_tokens")
        case "other owner":
            other = await notices.rides.member()
            await notices.rides.execute("UPDATE device_tokens SET user_id = :id", id=other.id)
    await resolve(notices)
    row = await notices.delivery()
    assert (row.status.value, row.last_error) == ("abandoned", "not-wanted")
    assert len(notices.push.messages) == 1


async def crowd(notices: Notices, count: int, phones: int = 1) -> None:
    """Members with that many phones each."""
    members = [make_member(notices.clock.now()) for _ in range(count)]
    async with notices.rides.sessions.begin() as session:
        session.add_all(members)
        await session.flush()
        session.add_all(
            Device(
                id=uuid.uuid7(),
                user_id=member.id,
                expo_push_token=f"ExponentPushToken[{member.id}-{phone}]",
                platform=Platform.IOS,
                last_seen_at=notices.clock.now(),
            )
            for member in members
            for phone in range(phones)
        )


async def test_a_lost_answer_does_not_lose_the_next_batches(notices: Notices) -> None:
    """At most once: the first 100 may have arrived. The others certainly did not."""
    await crowd(notices, 60, phones=2)
    notices.push.answer = no_answer
    await announce(notices)
    assert len(notices.push.messages) == 100
    notices.push.answer = None
    await resolve(notices)
    for _ in range(2):
        await notices.run(notices.tasks.release_waiting)
    statuses = await notices.statuses()
    assert (statuses.count("abandoned"), statuses.count("sent")) == (100, 20)
    tokens = notices.push.tokens
    assert len(tokens) == len(set(tokens)) == 120


async def test_an_announcement_that_never_left_waits_again(notices: Notices, ana: Member) -> None:
    notices.push.answer = out_of_reach
    await announce(notices)
    assert await notices.statuses() == []
    assert (ana.id, "event_published") in await notices.waiting()
    notices.push.answer = None
    notices.clock.current = notices.local(22)
    await notices.run(notices.tasks.release_waiting)
    assert await notices.statuses() == [], "not at night"
    notices.clock.current = notices.local(7, days=1)
    for _ in range(2):
        await notices.run(notices.tasks.release_waiting)
        assert await notices.statuses() == ["sent"]


async def test_an_announcement_that_waits_again_is_checked_again(
    notices: Notices, ana: Member
) -> None:
    notices.push.answer = out_of_reach
    await announce(notices)
    notices.push.answer = None
    await notices.rides.cancel_event()
    notices.clock.advance(MINUTE)
    await notices.run(notices.tasks.release_waiting)
    assert (await notices.statuses(), await notices.waiting()) == ([], [])


async def test_a_phone_that_got_the_first_news_gets_the_next_digest(
    rides: Rides, notices: Notices, ana: Member
) -> None:
    """One of two phones was out of reach, and there is more to tell since."""
    first, second = f"ExponentPushToken[{ana.id}]", await notices.phone(ana, "second")
    await rides.request(ana)
    await rides.offer(await rides.member())
    await notices.deliver()
    notices.push.answer = lambda message: (
        NotSent() if message.token == second else Accepted("ticket")
    )
    await notices.run(notices.tasks.release_waiting)
    notices.push.answer = None
    notices.push.messages.clear()
    await rides.offer(await rides.member())
    await notices.deliver()
    notices.clock.advance(6 * HOUR)
    for _ in range(2):
        await notices.run(notices.tasks.release_waiting)
        assert sorted(notices.push.tokens) == sorted([first, second])
        assert all(m.body.startswith("Há 2 novas") for m in notices.push.messages)


async def test_an_outage_does_not_hold_up_the_worker(notices: Notices, ana: Member) -> None:
    """After one call without an answer, the next minute has none."""
    notices.push.answer = out_of_reach
    for _ in range(3):
        await tell(notices, ana)
    await announce(notices)
    assert len(notices.push.messages) == 1
    assert (ana.id, "event_published") in await notices.waiting()
    notices.push.answer = None
    await resolve(notices)
    assert await notices.statuses() == ["sent"] * 3
    # Neither the call out of reach nor the skipped ones count as tries.
    assert [row.attempts for row in await notices.deliveries()] == [1] * 3
    await notices.run(notices.tasks.release_waiting)
    assert await notices.statuses() == ["sent"] * 4


async def test_a_booking_that_moved_on_is_not_confirmed_later(
    rides: Rides, notices: Notices, ana: Member
) -> None:
    driver = await rides.member()
    booking = await rides.accepted(driver, ana, await rides.offer(driver))
    notices.push.answer = no_answer
    await notices.deliver()
    assert notices.push.titles == ["Carona confirmada"]
    assert (await rides.answer(driver, booking, "cancel")).is_success
    await resolve(notices)
    assert await notices.statuses() == ["abandoned"]


async def test_a_repeated_push_is_not_stuck_at_once(notices: Notices, ana: Member) -> None:
    """The age of the notice does not count, only the time without an outcome."""
    await tell(notices, ana)
    notices.push.ready_receipts = {"ticket-0": Refused("MessageRateExceeded")}
    notices.push.answer = no_answer
    await check(notices)
    await resolve(notices)
    assert "push-stuck" not in notices.alerts.active


# --- refusals ----------------------------------------------------------------------------


async def test_a_device_that_is_gone_is_forgotten(notices: Notices, ana: Member) -> None:
    await notices.phone(ana, "second")
    gone = f"ExponentPushToken[{ana.id}]"
    notices.push.answer = lambda message: (
        Refused("DeviceNotRegistered") if message.token == gone else Refused("MessageTooBig")
    )
    await tell(notices, ana)
    assert await notices.devices() == ["ExponentPushToken[second]"]
    errors = {(row.status.value, row.last_error) for row in await notices.deliveries()}
    assert errors == {("failed", "DeviceNotRegistered"), ("failed", "MessageTooBig")}
    assert notices.alerts.active == {}


async def test_a_receipt_can_say_that_a_device_is_gone(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    notices.push.ready_receipts = {"ticket-0": Refused("DeviceNotRegistered")}
    await check(notices)
    assert (await notices.devices(), await notices.statuses()) == ([], ["failed"])


async def test_a_device_that_came_back_stays(notices: Notices, ana: Member) -> None:
    """The receipt is about an app that was removed; it has been installed again since."""
    await tell(notices, ana)
    notices.push.ready_receipts = {"ticket-0": Refused("DeviceNotRegistered")}
    await notices.rides.execute(
        "UPDATE device_tokens SET last_seen_at = :now", now=notices.clock.now() + MINUTE
    )
    await check(notices)
    assert len(await notices.devices()) == 1
    assert await notices.statuses() == ["failed"]


async def test_refused_credentials_raise_an_alert(notices: Notices, ana: Member) -> None:
    notices.push.answer = lambda _message: Refused("UNAUTHORIZED")
    await tell(notices, ana)
    assert notices.alerts.active == {"push-refused-UNAUTHORIZED": {"error": "UNAUTHORIZED"}}
    notices.push.answer = None
    await tell(notices, ana)
    assert notices.alerts.active == {}


# --- receipts ----------------------------------------------------------------------------


async def test_a_push_without_a_receipt_stays_unconfirmed(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    await check(notices, DAY - MINUTE)
    assert await notices.statuses() == ["sent"]
    await check(notices, MINUTE)
    assert await notices.statuses() == ["delivered_unconfirmed"]


async def test_a_long_outage_of_the_receipts_raises_an_alert(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    notices.push.receipts_down = True
    for _ in range(3):
        await check(notices)
        assert notices.alerts.active == {}
    await check(notices)
    assert notices.alerts.active == {"push-receipts": {"runs": 4}}
    notices.push.receipts_down = False
    await check(notices)
    assert notices.alerts.active == {}
    notices.push.receipts_down = True
    await check(notices)
    assert notices.alerts.active == {}, "it counts runs in a row"


async def test_a_rate_limited_push_is_repeated_3_times(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    for sent in (2, 3, 3):
        notices.push.ready_receipts = {
            f"ticket-{number}": Refused("MessageRateExceeded") for number in range(3)
        }
        await check(notices)
        assert len(notices.push.messages) == sent
    row = await notices.delivery()
    assert (row.status.value, row.last_error) == ("failed", "MessageRateExceeded")


async def test_a_rate_limited_announcement_is_not_repeated(notices: Notices, ana: Member) -> None:
    await announce(notices)
    notices.push.ready_receipts = {"ticket-0": Refused("MessageRateExceeded")}
    await check(notices)
    assert await notices.statuses() == ["failed"]
    assert len(notices.push.messages) == 1


async def test_without_a_push_service_the_tasks_do_nothing(notices: Notices, ana: Member) -> None:
    notices.push.answer = no_answer
    await tell(notices, ana)
    notices.use(None)
    await check(notices)
    await resolve(notices)
    assert await notices.statuses() == ["abandoned"]


# --- volume, report and retention --------------------------------------------------------


async def test_many_recipients_go_out_in_batches(notices: Notices) -> None:
    await crowd(notices, 250)
    await announce(notices)
    assert sorted(notices.push.tokens) == sorted(await notices.devices())
    assert await notices.waiting() == []
    assert await notices.statuses() == ["sent"] * 250
    notices.push.confirm_all()
    await check(notices)
    assert await notices.statuses() == ["delivered"] * 250


async def test_daily_report_of_the_outcomes(
    notices: Notices, ana: Member, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="app")
    await tell(notices, ana)
    await tell(notices, ana)
    await announce(notices)
    await notices.run(notices.tasks.report_outcomes)
    found = [
        (vars(record)["category"], vars(record)["status"], vars(record)["rows"])
        for record in caplog.records
        if record.message == "push outcomes"
    ]
    assert found == [("transactional", "sent", 2), ("announcement", "sent", 1)]


async def test_nothing_is_kept_for_more_than_90_days(notices: Notices, ana: Member) -> None:
    await tell(notices, ana)
    await announce(notices)
    tables = ("notifications_inbox", "waiting_notices", "notification_deliveries")

    async def rows() -> list[int]:
        count = notices.rides.scalar
        return [await count(f"SELECT count(*) FROM {table}") for table in tables]  # noqa: S608 -- fixed names (CS-009)

    before = await rows()
    assert all(before)
    notices.clock.advance(90 * DAY - MINUTE)
    await notices.run(notices.tasks.delete_old)
    assert await rows() == before
    notices.clock.advance(MINUTE)
    await notices.run(notices.tasks.delete_old)
    assert await rows() == [0, 0, 0]


# --- personal data (ADR 0009) ------------------------------------------------------------


async def test_export_and_purge(rides: Rides, notices: Notices, ana: Member) -> None:
    other = await notices.member()
    for member in (ana, other):
        await tell(notices, member)
    await announce(notices)
    async with rides.sessions() as session:
        export = await PERSONAL_DATA.export(session, ana.id)
    assert {name: len(items) for name, items in export.items()} == {
        "devices": 1,
        "inbox": 1,
        "waiting": 1,
        "pushes": 2,
    }
    assert "ExponentPushToken" not in str(export), "a credential"

    hook = PERSONAL_DATA.on_deletion_requested
    assert hook is not None
    await rides.work(hook, ana.id)
    assert await notices.devices() == [f"ExponentPushToken[{other.id}]"]
    assert len(await notices.inbox()) == 2, "the member may still change their mind"
    for _ in range(2):
        await rides.work(PERSONAL_DATA.purge, ana.id)
    assert {item[0] for item in await notices.inbox()} == {other.id}
    assert {row.recipient_id for row in await notices.deliveries()} == {other.id}
