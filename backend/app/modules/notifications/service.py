"""Notifications use cases (ADR 0008).

NotificationsService  the member's devices and inbox
Courier               the one way to a push: who may get it, the claim, and the outcome
NotificationTasks     what the worker runs: one handler per event, and the periodic tasks

A handler writes the inbox item and claims the push in one transaction, commits, and only then
calls the push service. A crash or a lost answer leaves the claim, and `resolve_stale` finds it
in the table, whatever became of the queue message.
"""

import json
import logging
import time
import uuid
from collections import defaultdict
from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from string import Template
from typing import Any, Protocol

from sqlalchemy.ext.asyncio import AsyncSession

import app.core
from app.core.pagination import Cursor
from app.core.push import (
    DEVICE_NOT_REGISTERED,
    MAX_MESSAGES,
    MAX_RECEIPTS,
    MESSAGE_RATE_EXCEEDED,
    MISCONFIGURED,
    TTL,
    UNAUTHORIZED,
    Accepted,
    Channel,
    Delivered,
    NotSent,
    PushClient,
    PushMessage,
    PushUnavailableError,
    Refused,
    Unknown,
)
from app.modules.caronas.service import (
    BookingAccepted,
    BookingCancelled,
    BookingDeclined,
    BookingParties,
    BookingStatus,
    Matches,
    NoShowReported,
    Party,
    RideDirectory,
    RideInvited,
    RideOfferCancelled,
    RideOfferChanged,
    RideOfferCreated,
    RideRequestCreated,
    SearchLimitReached,
    SeatRequested,
)
from app.modules.events.service import (
    EventCancelled,
    EventCatalog,
    EventPublished,
    EventRescheduled,
)
from app.modules.membership.service import (
    DeletionStepFailed,
    MemberApproved,
    MemberDirectory,
    MemberOnboarded,
    MemberRejected,
    MemberReported,
    MemberStatus,
    PersonalData,
    ReturningMemberRecognized,
    RoleGranted,
    SafetyService,
)
from app.modules.notifications.models import (
    MAX_ATTEMPTS,
    PAUSE,
    RECEIPT_WINDOW,
    REMINDER_HORIZON,
    REMINDERS,
    RESEND_WINDOW,
    RETENTION,
    STALE_AFTER,
    STUCK_AFTER,
    Category,
    Delivery,
    Notice,
    NoticeKind,
    due_reminder,
    is_quiet,
    spoken_step,
)
from app.modules.notifications.repository import NotificationsRepository
from app.modules.notifications.schemas import (
    DeliveryExport,
    DeviceCreate,
    DeviceExport,
    InboxItemExport,
    InboxItemRead,
    InboxPage,
    InboxRead,
    InboxUnread,
    NotificationsExport,
    WaitingExport,
)
from app.shared.clock import Clock
from app.shared.events import DomainEvent

__all__ = ["PERSONAL_DATA", "NotificationTasks", "NotificationsService"]

# Everybody else must be approved, at the moment of the push (EC-N2).
AUDIENCE = {
    NoticeKind.ACCOUNT_EXPIRING: MemberStatus.PENDING,
    NoticeKind.MEMBER_REJECTED: MemberStatus.REJECTED,
}
# These say something about a booking, and are dropped once it is not true any more.
STILL_TRUE = {
    NoticeKind.SEAT_REQUESTED: BookingStatus.PENDING,
    NoticeKind.RIDE_INVITED: BookingStatus.PENDING,
    NoticeKind.BOOKING_ACCEPTED: BookingStatus.ACCEPTED,
    NoticeKind.OFFER_CHANGED: BookingStatus.ACCEPTED,
}
# The worker stops a task after 5 minutes. What is left over runs next time.
TASK_BUDGET_SECONDS = 200
# Members per transaction when waiting notices are pushed.
RELEASE_BATCH = 100
# Failed runs of the receipts job in a row before it alerts.
TOLERATED_OUTAGES = 3
logger = logging.getLogger(__name__)


class Alerts(Protocol):
    """Reports conditions that last (`app.worker.alerts`)."""

    def report(self, key: str, message: str, **extra: Any) -> None: ...
    def clear(self, key: str) -> None: ...


@cache
def _texts() -> dict[str, dict[str, str]]:
    path = Path(app.core.__file__).parent / "texts" / "push.pt-BR.json"
    texts: dict[str, dict[str, str]] = json.loads(path.read_text(encoding="utf-8"))
    return texts


def write_push(
    notice: Notice, token: str, collapse_id: str, left: timedelta | None = None
) -> PushMessage:
    """Generic text and opaque ids: anybody can read a lock screen (EC-N3). `left`: until the
    departure, for a reminder. It says so only if that is true, and does not arrive later."""
    text = _texts()[notice.kind]
    body = text["body_many"] if notice.matches > 1 and "body_many" in text else text["body"]
    ttl = TTL
    if left is not None:
        step, ttl = spoken_step(left)
        if step is not None:
            body = text[f"body_{step // timedelta(minutes=1)}"]
    is_own = notice.kind.category is Category.TRANSACTIONAL
    return PushMessage(
        token=token,
        title=text["title"],
        body=Template(body).substitute(count=notice.matches),
        data={
            "ref_type": notice.kind.ref_type,
            "ref_id": str(notice.ref_id),
            "inbox_id": None if notice.inbox_id is None else str(notice.inbox_id),
        },
        collapse_id=collapse_id,
        channel=Channel.RIDES if is_own else Channel.NEWS,
        ttl_seconds=max(0, int(ttl.total_seconds())),
    )


# --- the member's own devices and inbox --------------------------------------------------


class NotificationsService:
    def __init__(self, session: AsyncSession, members: MemberDirectory, clock: Clock) -> None:
        self._repository = NotificationsRepository(session)
        self._members, self._clock = members, clock

    async def register_device(self, member_id: uuid.UUID, data: DeviceCreate) -> None:
        await self._members.lock_account(member_id)
        await self._repository.register(
            member_id, data.expo_push_token, data.platform, self._clock.now()
        )
        await self._repository.commit()

    async def unregister_device(self, member_id: uuid.UUID, token: str) -> None:
        await self._repository.unregister(member_id, token)
        await self._repository.commit()

    async def get_inbox(self, member_id: uuid.UUID, *, cursor: str | None, limit: int) -> InboxPage:
        since = self._clock.now() - RETENTION
        items = await self._repository.list_inbox(
            member_id,
            since=since,
            after=None if cursor is None else Cursor.decode(cursor),
            limit=limit + 1,  # One more, to know whether there is a next page.
        )
        page, more = items[:limit], len(items) > limit
        return InboxPage(
            items=[InboxItemRead.model_validate(item) for item in page],
            next_cursor=Cursor(page[-1].created_at, page[-1].id).encode() if more else None,
            unread_count=await self._repository.count_unread(member_id, since=since),
        )

    async def mark_read(self, member_id: uuid.UUID, data: InboxRead) -> InboxUnread:
        now = self._clock.now()
        await self._repository.mark_read(member_id, data.ids, now)
        unread = await self._repository.count_unread(member_id, since=now - RETENTION)
        await self._repository.commit()
        return InboxUnread(unread_count=unread)


# --- sending -----------------------------------------------------------------------------


class Line:
    """The connection to the push service. After a call without an answer it rests for a
    minute, so that an outage does not hold up everything else that the worker does."""

    def __init__(self, clock: Clock) -> None:
        self._clock = clock
        self._resting_until: datetime | None = None

    @property
    def is_resting(self) -> bool:
        return self._resting_until is not None and self._clock.now() < self._resting_until

    def rest(self) -> None:
        self._resting_until = self._clock.now() + PAUSE


@dataclass(frozen=True, slots=True)
class _Claimed:
    """A push that may leave now."""

    delivery: Delivery
    token: str
    # Of a reminder: when the ride leaves.
    leaves_at: datetime | None

    def write(self, now: datetime) -> PushMessage:
        left = None if self.leaves_at is None else self.leaves_at - now
        return write_push(self.delivery.notice, self.token, self.delivery.dedupe_key, left)


class Courier:
    """Commits its session: the claim must be stored before the push leaves."""

    def __init__(
        self,
        session: AsyncSession,
        push: PushClient | None,
        alerts: Alerts,
        clock: Clock,
        line: Line,
    ) -> None:
        self._rides, self._line = RideDirectory.on(session, clock), line
        self._catalog = EventCatalog.on(session, clock)
        self._repository, self._members = (
            NotificationsRepository(session),
            MemberDirectory.on(session),
        )
        self._push, self._alerts, self._clock = push, alerts, clock

    async def tell(self, notices: Sequence[Notice]) -> None:
        """Put the notices in the inboxes and push them, both or neither."""
        await self.send_push(await self.write_inbox(notices))

    async def write_inbox(self, notices: Sequence[Notice]) -> list[Notice]:
        """Does not commit. Returns the notices of the members who may have them."""
        allowed = await self._allowed(notices)
        now = self._clock.now()
        await self._repository.replace_reminders([n for n in allowed if n.kind in REMINDERS], now)
        ids = await self._repository.add_to_inbox(allowed, now)
        return [replace(n, inbox_id=ids[n.source_id, n.recipient_id]) for n in allowed]

    async def send_push(self, notices: Sequence[Notice], now: datetime | None = None) -> bool:
        """Push to every device of every recipient, once per source and device.

        It drops a notice for somebody of the other cohort, who is not approved any more, who
        turned the category off, where the two people have blocked each other, or whose booking
        has moved on. False if the push service gave no answer: better try the next ones later.
        """
        claimed: list[_Claimed] = []
        if self._push is not None:
            wanted = await self.wanted(notices)
            devices = await self._repository.devices_of({n.recipient_id for n in wanted})
            tokens = {device.id: device.expo_push_token for device in devices}
            pushes = [(n, d.id) for n in wanted for d in devices if d.user_id == n.recipient_id]
            leaves = {n.source_id: n.leaves_at for n in wanted}
            claimed = [
                _Claimed(delivery, tokens[delivery.device_id], leaves[delivery.source_id])
                for delivery in await self._repository.claim(pushes, now or self._clock.now())
                if delivery.device_id is not None
            ]
        await self._repository.commit()
        return await self._transmit(claimed)

    async def send_again(self, deliveries: Sequence[Delivery]) -> bool:
        """Repeat pushes whose outcome is unknown, or that must be repeated. The recipients
        are checked again, and so is whether the device is still theirs."""
        wanted = {n: n for n in await self.wanted([delivery.notice for delivery in deliveries])}
        devices = await self._repository.devices_of({d.recipient_id for d in deliveries})
        tokens = {(device.id, device.user_id): device.expo_push_token for device in devices}
        claimed: list[_Claimed] = []
        for delivery in deliveries:
            token = None
            if delivery.device_id is not None:
                token = tokens.get((delivery.device_id, delivery.recipient_id))
            if self._push is None or token is None or delivery.notice not in wanted:
                delivery.abandon("not-wanted")
            else:
                delivery.claim_again(self._clock.now())
                claimed.append(_Claimed(delivery, token, wanted[delivery.notice].leaves_at))
        await self._repository.commit()
        return await self._transmit(claimed)

    async def wanted(self, notices: Sequence[Notice]) -> list[Notice]:
        """Those that may be pushed now."""
        return await self._allowed(notices, for_push=True)

    async def _allowed(self, notices: Sequence[Notice], *, for_push: bool = False) -> list[Notice]:
        if not notices:
            return []
        members = await self._members.recipients({n.recipient_id for n in notices})
        pairs = [(n.recipient_id, n.counterpart_id) for n in notices if n.counterpart_id]
        blocked = await self._members.blocked_pairs({i for pair in pairs for i in pair})
        bookings = {n.ref_id for n in notices if n.kind in STILL_TRUE}
        statuses = await self._rides.booking_statuses(bookings) if bookings else {}
        # A ride is news only while its owner could be found by a search.
        owners = {
            n.counterpart_id
            for n in notices
            if n.counterpart_id and n.kind.category is Category.DISCOVERY
        }
        riders = await self._members.able_to_ride(owners) if owners else set()
        reminders: dict[tuple[uuid.UUID, uuid.UUID], Notice] = {}
        if any(n.kind in REMINDERS for n in notices):
            reminders = {(n.source_id, n.recipient_id): n for n in await self.due_reminders()}

        def is_allowed(notice: Notice) -> bool:
            member = members.get(notice.recipient_id)
            if member is None or member.is_test != notice.is_test:
                return False
            if member.status is not AUDIENCE.get(notice.kind, MemberStatus.APPROVED):
                return False
            if (expected := STILL_TRUE.get(notice.kind)) and (
                statuses.get(notice.ref_id) is not expected
            ):
                return False
            if (
                notice.kind in REMINDERS
                and (notice.source_id, notice.recipient_id) not in reminders
            ):
                return False
            if notice.counterpart_id and {notice.recipient_id, notice.counterpart_id} in blocked:
                return False
            # A digest no longer names its rides: each one was checked before.
            if notice.counterpart_id and notice.counterpart_id in owners - riders:
                return False
            if for_push and notice.kind.category is Category.DISCOVERY:
                return member.preferences.discovery
            if for_push and notice.kind.category is Category.ANNOUNCEMENT:
                return member.preferences.announcements
            return True

        def current(notice: Notice) -> Notice:
            due = reminders.get((notice.source_id, notice.recipient_id))
            return notice if due is None else replace(notice, leaves_at=due.leaves_at)

        return [current(notice) for notice in notices if is_allowed(notice)]

    async def due_reminders(self) -> list[Notice]:
        """For each person of a ride that leaves soon the reminder that counts now, sent or not
        (CS-012; `due_reminder`). The source has the departure and the reminder time: each is
        told once, and a new departure has its own.
        """
        now = self._clock.now()
        if is_quiet(now):
            return []
        seats = await self._rides.seats_ahead(self._catalog, REMINDER_HORIZON)
        people = {member for seat in seats for member in (seat.driver_id, seat.passenger_id)}
        riders = await self._members.able_to_ride(people)
        blocked = await self._members.blocked_pairs(people)
        notices: dict[uuid.UUID, Notice] = {}
        for seat in seats:
            pair = {seat.driver_id, seat.passenger_id}
            if not pair <= riders or pair in blocked:
                continue  # The worker is about to end this ride.
            for kind, ref_id, member_id, leaves_at in (
                (NoticeKind.RIDE_REMINDER, seat.booking_id, seat.passenger_id, seat.leaves_at),
                # One for the driver, however many passengers there are.
                (NoticeKind.DRIVE_REMINDER, seat.offer_id, seat.driver_id, seat.driver_leaves_at),
            ):
                if due := due_reminder(leaves_at, seat.agreed_at, now):
                    about = f"{kind}:{leaves_at.timestamp()}:{due.timestamp()}"
                    notices[ref_id] = Notice(
                        source_id=uuid.uuid5(ref_id, about),
                        recipient_id=member_id,
                        kind=kind,
                        ref_id=ref_id,
                        is_test=seat.is_test,
                        leaves_at=leaves_at,
                        due_at=due,
                    )
        return list(notices.values())

    async def _transmit(self, claimed: Sequence[_Claimed]) -> bool:
        """Call the push service, with no transaction open, and record each outcome. Without
        an answer it stops: the rest is postponed, since it certainly did not leave."""
        for start in range(0, len(claimed), MAX_MESSAGES):
            chunk = claimed[start : start + MAX_MESSAGES]
            if self._push is None or self._line.is_resting:
                for one in claimed[start:]:
                    await self._postpone(one.delivery)
                await self._repository.commit()
                return False
            outcomes = await self._push.send([one.write(self._clock.now()) for one in chunk])
            for one, outcome in zip(chunk, outcomes, strict=True):
                delivery = one.delivery
                match outcome:
                    case Accepted(ticket_id):
                        delivery.accept(ticket_id, self._clock.now())
                        self._alerts.clear(f"push-refused-{UNAUTHORIZED}")
                    case Refused():
                        await self.record_refusal(delivery, outcome)
                    case Unknown():
                        pass  # It stays in `sending`, for `resolve_stale`.
                    case NotSent():
                        await self._postpone(delivery)
            await self._repository.commit()
            if NotSent() in outcomes or all(isinstance(o, Unknown) for o in outcomes):
                self._line.rest()
        return not self._line.is_resting

    async def _postpone(self, delivery: Delivery) -> None:
        """It certainly did not leave. The stale job repeats what is about the member's own
        rides. News waits again, so that everything is checked again before it goes."""
        if delivery.category is Category.TRANSACTIONAL:
            delivery.postpone()
        else:
            await self._repository.wait_again(delivery)

    async def record_refusal(self, delivery: Delivery, refusal: Refused) -> None:
        delivery.fail(refusal.error)
        if refusal.error == DEVICE_NOT_REGISTERED and delivery.device_id is not None:
            await self._repository.prune(delivery.device_id, delivery.claimed_at)
        elif refusal.error in MISCONFIGURED:
            self._alerts.report(
                f"push-refused-{refusal.error}", "push credentials are refused", error=refusal.error
            )


# --- worker ------------------------------------------------------------------------------


class _Deadline:
    def __init__(self) -> None:
        self._at = time.monotonic() + TASK_BUDGET_SECONDS

    @property
    def is_over(self) -> bool:
        return time.monotonic() >= self._at


class NotificationTasks:
    """Handlers key everything on the message's id, so a repetition tells nobody twice."""

    def __init__(self, push: PushClient | None, alerts: Alerts, clock: Clock) -> None:
        self._push, self._alerts, self._clock = push, alerts, clock
        self._line = Line(clock)
        self._receipt_outages = 0

    def _courier(self, session: AsyncSession) -> Courier:
        return Courier(session, self._push, self._alerts, self._clock, self._line)

    # --- members ------------------------------------------------------------------------

    async def on_member_onboarded(self, session: AsyncSession, event: MemberOnboarded) -> None:
        await self._tell_coordinators(session, event, NoticeKind.MEMBER_ONBOARDED)

    async def on_deletion_step_failed(
        self, session: AsyncSession, event: DeletionStepFailed
    ) -> None:
        await self._tell_coordinators(session, event, NoticeKind.DELETION_FAILED)

    async def on_search_limit_reached(
        self, session: AsyncSession, event: SearchLimitReached
    ) -> None:
        await self._tell_coordinators(session, event, NoticeKind.SEARCH_LIMIT_REACHED)

    # Reports and no-shows are for coordinators only, and never for the one they are about
    # (CS-010). The notice names the member, never the reporter or the count.

    async def on_member_reported(self, session: AsyncSession, event: MemberReported) -> None:
        reported = await SafetyService.on(session, self._clock).reported_in(event.report_id)
        if reported is not None:
            await self._tell_coordinators_about(
                session, event, reported, NoticeKind.MEMBER_REPORTED
            )

    async def on_no_show_reported(self, session: AsyncSession, event: NoShowReported) -> None:
        await self._tell_coordinators(session, event, NoticeKind.NO_SHOW_REPORTED)

    async def on_returning_member_recognized(
        self, session: AsyncSession, event: ReturningMemberRecognized
    ) -> None:
        await self._tell_coordinators(session, event, NoticeKind.RETURNING_MEMBER)

    async def on_member_approved(self, session: AsyncSession, event: MemberApproved) -> None:
        await self._tell_member(session, event, NoticeKind.MEMBER_APPROVED)

    async def on_member_rejected(self, session: AsyncSession, event: MemberRejected) -> None:
        await self._tell_member(session, event, NoticeKind.MEMBER_REJECTED)

    async def _tell_member(
        self, session: AsyncSession, event: MemberApproved | MemberRejected, kind: NoticeKind
    ) -> None:
        member = (await MemberDirectory.on(session).recipients([event.member_id])).get(
            event.member_id
        )
        if member is not None:
            notice = Notice(event.event_id, event.member_id, kind, event.member_id, member.is_test)
            await self._courier(session).tell([notice])

    async def _tell_coordinators(
        self,
        session: AsyncSession,
        event: MemberOnboarded
        | DeletionStepFailed
        | SearchLimitReached
        | NoShowReported
        | ReturningMemberRecognized,
        kind: NoticeKind,
    ) -> None:
        await self._tell_coordinators_about(session, event, event.member_id, kind)

    async def _tell_coordinators_about(
        self, session: AsyncSession, event: DomainEvent, member_id: uuid.UUID, kind: NoticeKind
    ) -> None:
        """Every coordinator of the member's cohort but the member."""
        members = MemberDirectory.on(session)
        member = (await members.recipients([member_id])).get(member_id)
        if member is None:
            return
        coordinators = await members.coordinators(is_test=member.is_test)
        await self._courier(session).tell(
            [
                Notice(event.event_id, coordinator, kind, member_id, member.is_test)
                for coordinator in coordinators
                if coordinator != member_id
            ]
        )

    async def on_role_granted(self, session: AsyncSession, event: RoleGranted) -> None:
        """Tell the other admins, even if the role is gone again: it was granted. A role of a
        test account reaches test data only, and there are no test admins to tell: it is told
        when the account becomes a real one."""
        members = MemberDirectory.on(session)
        member = (await members.recipients([event.member_id])).get(event.member_id)
        if member is None:
            return
        admins = await members.admins(is_test=member.is_test)
        await self._courier(session).tell(
            [
                Notice(
                    event.event_id,
                    admin,
                    NoticeKind.ROLE_GRANTED,
                    event.member_id,
                    member.is_test,
                )
                for admin in admins
                if admin not in (event.member_id, event.granted_by)
            ]
        )

    # --- rides --------------------------------------------------------------------------

    async def on_seat_requested(self, session: AsyncSession, event: SeatRequested) -> None:
        if booking := await self._booking(session, event.booking_id):
            await self._tell_party(
                session, event.event_id, booking, Party.DRIVER, NoticeKind.SEAT_REQUESTED
            )

    async def on_ride_invited(self, session: AsyncSession, event: RideInvited) -> None:
        if booking := await self._booking(session, event.booking_id):
            await self._tell_party(
                session, event.event_id, booking, Party.PASSENGER, NoticeKind.RIDE_INVITED
            )

    async def on_booking_accepted(self, session: AsyncSession, event: BookingAccepted) -> None:
        if booking := await self._booking(session, event.booking_id):
            await self._tell_party(
                session, event.event_id, booking, booking.initiated_by, NoticeKind.BOOKING_ACCEPTED
            )

    async def on_booking_declined(self, session: AsyncSession, event: BookingDeclined) -> None:
        if booking := await self._booking(session, event.booking_id):
            await self._tell_party(
                session,
                event.event_id,
                booking,
                booking.initiated_by,
                NoticeKind.BOOKING_DECLINED,
                even_if_blocked=True,
            )

    async def on_booking_cancelled(self, session: AsyncSession, event: BookingCancelled) -> None:
        booking = await self._booking(session, event.booking_id)
        if booking is None or booking.ended_by is None:
            return
        other = Party.PASSENGER if booking.ended_by is Party.DRIVER else Party.DRIVER
        await self._tell_party(
            session,
            event.event_id,
            booking,
            other,
            NoticeKind.BOOKING_CANCELLED,
            even_if_blocked=True,
        )

    async def on_offer_changed(self, session: AsyncSession, event: RideOfferChanged) -> None:
        await self._tell_passengers(session, event, NoticeKind.OFFER_CHANGED)

    async def on_offer_cancelled(self, session: AsyncSession, event: RideOfferCancelled) -> None:
        await self._tell_passengers(session, event, NoticeKind.OFFER_CANCELLED)

    async def _booking(self, session: AsyncSession, booking_id: uuid.UUID) -> BookingParties | None:
        return await RideDirectory.on(session, self._clock).booking(booking_id)

    async def _tell_party(
        self,
        session: AsyncSession,
        source_id: uuid.UUID,
        booking: BookingParties,
        party: Party,
        kind: NoticeKind,
        *,
        even_if_blocked: bool = False,
    ) -> None:
        """`even_if_blocked` for the end of a ride: somebody who counts on it must know. The
        notice does not say who ended it or why."""
        recipient = booking.member(party)
        other = Party.PASSENGER if party is Party.DRIVER else Party.DRIVER
        notice = Notice(
            source_id,
            recipient,
            kind,
            booking.booking_id,
            booking.is_test,
            counterpart_id=None if even_if_blocked else booking.member(other),
        )
        await self._courier(session).tell([notice])

    async def _tell_passengers(
        self,
        session: AsyncSession,
        event: RideOfferChanged | RideOfferCancelled,
        kind: NoticeKind,
    ) -> None:
        bookings = await RideDirectory.on(session, self._clock).passengers(event.offer_id)
        await self._courier(session).tell(
            [
                Notice(event.event_id, b.passenger_id, kind, b.booking_id, b.is_test)
                for b in bookings
            ]
        )

    async def on_offer_created(self, session: AsyncSession, event: RideOfferCreated) -> None:
        matches = await RideDirectory.on(session, self._clock).near_offer(event.offer_id)
        await self._wait_for_matches(
            session, event.event_id, event.offer_id, NoticeKind.OFFERS_NEARBY, matches
        )

    async def on_request_created(self, session: AsyncSession, event: RideRequestCreated) -> None:
        matches = await RideDirectory.on(session, self._clock).near_request(event.request_id)
        await self._wait_for_matches(
            session, event.event_id, event.request_id, NoticeKind.REQUESTS_NEARBY, matches
        )

    async def _wait_for_matches(
        self,
        session: AsyncSession,
        source_id: uuid.UUID,
        ride_id: uuid.UUID,
        kind: NoticeKind,
        matches: Matches | None,
    ) -> None:
        if matches is None:
            return
        if matches.owner_id not in await MemberDirectory.on(session).able_to_ride(
            [matches.owner_id]
        ):
            return  # The search would not show the ride either.
        notices = [
            Notice(
                source_id,
                member_id,
                kind,
                matches.event_id,
                matches.is_test,
                counterpart_id=matches.owner_id,
            )
            for member_id in matches.member_ids
        ]
        await NotificationsRepository(session).add_waiting(notices, ride_id, self._clock.now())

    # --- church events ------------------------------------------------------------------

    async def on_event_published(self, session: AsyncSession, event: EventPublished) -> None:
        cohorts = await EventCatalog.on(session, self._clock).open_among([event.church_event_id])
        if event.church_event_id not in cohorts:
            return
        is_test = cohorts[event.church_event_id]
        members = await MemberDirectory.on(session).approved(is_test=is_test)
        await NotificationsRepository(session).add_waiting(
            self._about_event(event, members, NoticeKind.EVENT_PUBLISHED, is_test),
            None,
            self._clock.now(),
        )

    async def on_event_rescheduled(self, session: AsyncSession, event: EventRescheduled) -> None:
        """The inbox tells at once. The push waits for the morning, as every announcement."""
        cohorts = await EventCatalog.on(session, self._clock).open_among([event.church_event_id])
        if event.church_event_id not in cohorts:
            return
        rides = RideDirectory.on(session, self._clock)
        notices = self._about_event(
            event,
            await rides.participants(event.church_event_id),
            NoticeKind.EVENT_RESCHEDULED,
            cohorts[event.church_event_id],
        )
        notices = await self._courier(session).write_inbox(notices)
        await NotificationsRepository(session).add_waiting(notices, None, self._clock.now())

    async def tell_event_cancelled(
        self, session: AsyncSession, event: EventCancelled, participants: Collection[uuid.UUID]
    ) -> None:
        """Not a handler of its own: the participants are known only before their rides end."""
        members = await MemberDirectory.on(session).recipients(participants)
        await self._courier(session).tell(
            [
                # A ride and its event are always of the cohort of its people.
                Notice(
                    event.event_id,
                    member_id,
                    NoticeKind.EVENT_CANCELLED,
                    event.church_event_id,
                    member.is_test,
                )
                for member_id, member in members.items()
            ]
        )

    @staticmethod
    def _about_event(
        event: EventPublished | EventRescheduled,
        members: Iterable[uuid.UUID],
        kind: NoticeKind,
        is_test: bool,
    ) -> list[Notice]:
        ref_id = event.church_event_id
        return [Notice(event.event_id, member, kind, ref_id, is_test) for member in members]

    # --- periodic tasks -----------------------------------------------------------------

    async def release_waiting(self, session: AsyncSession) -> None:
        """Every minute: push what waited for the morning, or for the last discovery push to
        be 6 hours old. Several notices of one kind about one event become one push (EC-N1)."""
        repository, courier = NotificationsRepository(session), self._courier(session)
        rides, catalog = (
            RideDirectory.on(session, self._clock),
            EventCatalog.on(session, self._clock),
        )
        deadline = _Deadline()
        while not (deadline.is_over or self._line.is_resting or is_quiet(now := self._clock.now())):
            rows = await repository.due_waiting(now, members=RELEASE_BATCH)
            if not rows:
                return
            open_events = await catalog.open_among({row.ref_id for row in rows})
            open_rides = await rides.still_open({row.ride_id for row in rows if row.ride_id})
            looking = await rides.looking({row.ref_id for row in rows if row.ride_id})
            concerned = {
                NoticeKind.OFFERS_NEARBY: looking.passengers,
                NoticeKind.REQUESTS_NEARBY: looking.drivers,
            }
            digests: dict[tuple[uuid.UUID, uuid.UUID, NoticeKind], list[Notice]] = defaultdict(list)
            discovering: dict[tuple[uuid.UUID, uuid.UUID], NoticeKind] = {}
            for row in rows:
                if row.kind.category is Category.DISCOVERY:
                    # One discovery push per member and event: the other kind waits.
                    first = discovering.setdefault((row.recipient_id, row.ref_id), row.kind)
                    if first is not row.kind:
                        continue
                row.closed_at = now
                # An event that moved to the other cohort does not exist for this one.
                if open_events.get(row.ref_id) is not row.is_test:
                    continue
                if row.ride_id is None or (
                    row.ride_id in open_rides
                    and (row.ref_id, row.recipient_id) in concerned[row.kind]
                ):
                    notice = Notice(
                        row.source_id,
                        row.recipient_id,
                        row.kind,
                        row.ref_id,
                        row.is_test,
                        counterpart_id=row.counterpart_id,
                        inbox_id=row.inbox_id,
                    )
                    digests[row.recipient_id, row.ref_id, row.kind].append(notice)
            wanted = set(await courier.wanted([n for group in digests.values() for n in group]))
            pushes = []
            for group in digests.values():
                if current := [notice for notice in group if notice in wanted]:
                    # The newest one identifies the digest and opens. So a phone that already
                    # got the older ones still hears about the new ones.
                    push = replace(current[-1], counterpart_id=None, matches=len(current))
                    if push.kind is NoticeKind.EVENT_PUBLISHED:
                        # Once per event (EC-N1), also if it goes back and forth between the
                        # cohorts, or changed cohort before the first message was handled.
                        push = replace(push, source_id=uuid.uuid5(push.ref_id, push.kind))
                    pushes.append(push)
            if not await courier.send_push(pushes, now):
                return

    async def remind(self, session: AsyncSession) -> None:
        """Every minute: remind the people of rides that leave soon, each time once. The inbox
        item is stored with the claim of the push, so it tells who was reminded, also after a
        crash and on a phone that was registered since."""
        courier = self._courier(session)
        due = await courier.due_reminders()
        last = await NotificationsRepository(session).last_reminded([n.ref_id for n in due])

        def is_ahead(notice: Notice) -> bool:
            """Not told, and not one that a moved event put before what was told."""
            told_at = last.get((notice.ref_id, notice.recipient_id))
            return told_at is None or notice.due_at is None or told_at < notice.due_at

        await courier.tell([n for n in due if is_ahead(n)])

    async def resolve_stale(self, session: AsyncSession) -> None:
        """Every minute: pushes without an outcome for 2 minutes. Notices about the member's own
        rides are sent again, since twice is better than never. The others are given up, and so
        are reminders, unless they certainly never left."""
        repository, courier = NotificationsRepository(session), self._courier(session)
        deadline = _Deadline()
        answers = True
        while answers and not deadline.is_over:
            now = self._clock.now()
            rows = await repository.stale(now - STALE_AFTER, MAX_MESSAGES)
            if not rows:
                break
            again = []
            for row in rows:
                if not row.may_repeat:
                    row.abandon("no-answer")
                elif row.created_at <= now - RESEND_WINDOW:
                    row.abandon("too-old")
                else:
                    again.append(row)
            answers = await courier.send_again(again)
        if stuck := await repository.count_stuck(self._clock.now() - STUCK_AFTER):
            self._alerts.report("push-stuck", "pushes have no outcome", rows=stuck)
        else:
            self._alerts.clear("push-stuck")

    async def check_receipts(self, session: AsyncSession) -> None:
        """Every 15 minutes: what Apple and Google did with the pushes that Expo took."""
        repository, courier = NotificationsRepository(session), self._courier(session)
        deadline = _Deadline()
        after: uuid.UUID | None = None
        while self._push is not None and not deadline.is_over:
            rows = await repository.sent(after, MAX_RECEIPTS)
            await repository.commit()  # No transaction stays open during the call.
            if not rows:
                self._receipt_outages = 0
                self._alerts.clear("push-receipts")
                break
            after = rows[-1].id
            by_ticket = {row.expo_ticket_id: row for row in rows if row.expo_ticket_id}
            try:
                receipts = await self._push.receipts(list(by_ticket))
            except PushUnavailableError:
                self._report_receipt_outage()
                break
            again = []
            for ticket_id, receipt in receipts.items():
                row = by_ticket.get(ticket_id)
                if row is None:
                    continue
                if isinstance(receipt, Delivered):
                    row.confirm()
                elif receipt.error == MESSAGE_RATE_EXCEEDED and self._may_try_again(row):
                    again.append(row)
                else:
                    await courier.record_refusal(row, receipt)
            await courier.send_again(again)
        await repository.give_up_on_receipts(self._clock.now() - RECEIPT_WINDOW)

    @staticmethod
    def _may_try_again(delivery: Delivery) -> bool:
        return delivery.may_repeat and delivery.attempts < MAX_ATTEMPTS

    def _report_receipt_outage(self) -> None:
        self._receipt_outages += 1
        if self._receipt_outages > TOLERATED_OUTAGES:
            self._alerts.report(
                "push-receipts", "push receipts are unavailable", runs=self._receipt_outages
            )
        else:
            logger.warning("push receipts are unavailable", extra={"runs": self._receipt_outages})

    async def warn_expiring_accounts(self, session: AsyncSession) -> None:
        """Every hour: pending accounts are purged after 30 days. A push says so 7 days before,
        once per wait. It has no inbox item: only approved members can open the inbox."""
        members = MemberDirectory.on(session)
        waiting = await members.expiring(self._clock.now())
        found = await members.recipients([member_id for member_id, _ in waiting])
        await self._courier(session).send_push(
            [
                Notice(
                    uuid.uuid5(member_id, since.astimezone(UTC).isoformat()),
                    member_id,
                    NoticeKind.ACCOUNT_EXPIRING,
                    member_id,
                    found[member_id].is_test,
                )
                for member_id, since in waiting
                if member_id in found
            ]
        )

    async def report_outcomes(self, session: AsyncSession) -> None:
        """Every day: how the pushes of the last day ended."""
        since = self._clock.now() - timedelta(days=1)
        for category, status, count in await NotificationsRepository(session).count_by_outcome(
            since
        ):
            logger.info(
                "push outcomes", extra={"category": category, "status": status, "rows": count}
            )

    async def delete_old(self, session: AsyncSession) -> None:
        """Every day: nothing about notices is kept for more than 90 days."""
        await NotificationsRepository(session).delete_older(self._clock.now() - RETENTION)


# --- personal data (ADR 0009) ------------------------------------------------------------


async def _export(session: AsyncSession, member_id: uuid.UUID) -> dict[str, Any]:
    repository = NotificationsRepository(session)
    export = NotificationsExport(
        devices=[
            DeviceExport.model_validate(device)
            for device in await repository.devices_of([member_id])
        ],
        inbox=[
            InboxItemExport.model_validate(item)
            for item in await repository.all_inbox_of(member_id)
        ],
        waiting=[
            WaitingExport.model_validate(row) for row in await repository.all_waiting_of(member_id)
        ],
        pushes=[
            DeliveryExport.model_validate(row)
            for row in await repository.all_deliveries_of(member_id)
        ],
    )
    return export.model_dump(mode="json")


async def _purge(session: AsyncSession, member_id: uuid.UUID) -> None:
    await NotificationsRepository(session).erase_member(member_id)


async def _drop_devices(session: AsyncSession, member_id: uuid.UUID) -> None:
    await NotificationsRepository(session).forget_devices(member_id)


PERSONAL_DATA = PersonalData(
    name="notifications", export=_export, purge=_purge, on_deletion_requested=_drop_devices
)
