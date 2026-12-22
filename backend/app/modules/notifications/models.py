"""Devices, push deliveries, waiting notices and the in-app inbox. Ids and states only: no
text of a notice is ever stored."""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.shared.clock import LOCAL_TIME
from app.shared.orm import Base, UUIDPrimaryKey

# Nothing about notices is kept longer.
RETENTION = timedelta(days=90)
MAX_DEVICES = 10
# Local hours in which discovery and announcements wait (EC-N1).
QUIET_FROM, QUIET_UNTIL = 22, 7
# At most one discovery push per member and church event in this time.
DISCOVERY_INTERVAL = timedelta(hours=6)
# Without an outcome for this long, the answer of the push service was lost.
STALE_AFTER = timedelta(minutes=2)
# Rows that the stale job could not resolve for this long raise an alert.
STUCK_AFTER = timedelta(minutes=10)
# How long to leave the push service alone after it gave no answer.
PAUSE = timedelta(minutes=1)
# After that a push is no use any more. The notice stays in the inbox.
RESEND_WINDOW = timedelta(hours=24)
# Tries of a push that Apple or Google asked to repeat.
MAX_ATTEMPTS = 3
# Expo keeps receipts for about a day.
RECEIPT_WINDOW = timedelta(hours=24)


# Ride reminders (CS-012): how long before the departure...
REMINDER_STEPS = (timedelta(hours=2), timedelta(hours=1), timedelta(minutes=30))
# ...and if all of them are in the quiet hours, one this long before those begin.
REMINDER_BEFORE_QUIET = timedelta(hours=1)
# A reminder due right before the quiet hours goes out this much ahead of them, because the worker
# may be a moment late.
REMINDER_MARGIN = timedelta(minutes=5)
# A text that says how long is left may be this wrong. A later one does not say it.
REMINDER_TOLERANCE = timedelta(minutes=10)
# No reminder is due longer than this before its departure.
REMINDER_HORIZON = max(
    *REMINDER_STEPS,
    REMINDER_BEFORE_QUIET + timedelta(hours=(QUIET_UNTIL - QUIET_FROM) % 24) + min(REMINDER_STEPS),
)


def is_quiet(now: datetime) -> bool:
    hour = now.astimezone(LOCAL_TIME).hour
    return hour >= QUIET_FROM or hour < QUIET_UNTIL


def _before_quiet(moment: datetime) -> datetime:
    if not is_quiet(moment + REMINDER_MARGIN):
        return moment
    local = (moment + REMINDER_MARGIN).astimezone(LOCAL_TIME)
    night = local.replace(minute=0, second=0, microsecond=0)
    return (night - REMINDER_MARGIN).astimezone(UTC)


def reminder_times(departure: datetime) -> list[datetime]:
    """When the people of a ride are reminded of it, the earliest first."""
    steps = sorted(departure - step for step in REMINDER_STEPS)
    awake = [step for step in steps if not is_quiet(step)]
    if awake:
        return [_before_quiet(step) for step in awake]
    local = steps[0].astimezone(LOCAL_TIME)
    night = local.replace(hour=QUIET_FROM, minute=0, second=0, microsecond=0)
    if local.hour < QUIET_UNTIL:
        night -= timedelta(days=1)
    return [(night - REMINDER_BEFORE_QUIET).astimezone(UTC)]


def due_reminder(departure: datetime, agreed_at: datetime, now: datetime) -> datetime | None:
    """The one reminder time that counts now, told or not: the latest that has come. None in the
    quiet hours, once the ride has left, or if the ride was agreed on after it."""
    if is_quiet(now) or now >= departure:
        return None
    times = reminder_times(departure)
    if any(now < time <= now + REMINDER_TOLERANCE for time in times):
        return None  # After an outage: not two within minutes.
    passed = [time for time in times if agreed_at <= time <= now]
    return max(passed, default=None)


def spoken_step(left: timedelta) -> tuple[timedelta | None, timedelta]:
    """What a text may say is left until the departure, and how long a push with it may wait for
    a phone: until that is not true any more, or the next reminder comes."""
    for step in REMINDER_STEPS:
        if abs(left - step) <= REMINDER_TOLERANCE:
            return step, left - (step - REMINDER_TOLERANCE)
    return None, left - max((s for s in REMINDER_STEPS if s < left), default=timedelta())


class Category(StrEnum):
    # Rides, account and safety. Always sent, at least once.
    TRANSACTIONAL = "transactional"
    # New rides nearby, and church events. Can be turned off, wait at night, and are sent at
    # most once.
    DISCOVERY = "discovery"
    ANNOUNCEMENT = "announcement"


class RefType(StrEnum):
    """What the app opens (ux-spec 2.4)."""

    BOOKING = "booking"
    # For its driver.
    OFFER = "offer"
    EVENT = "event"
    MEMBER_STATUS = "member_status"
    # The admin console. For coordinators.
    ADMIN = "admin"


class NoticeKind(StrEnum):
    """The app and `core/texts/push.pt-BR.json` have a text for each."""

    MEMBER_ONBOARDED = "member_onboarded"
    MEMBER_APPROVED = "member_approved"
    MEMBER_REJECTED = "member_rejected"
    ACCOUNT_EXPIRING = "account_expiring"
    DELETION_FAILED = "deletion_failed"
    ROLE_GRANTED = "role_granted"
    SEARCH_LIMIT_REACHED = "search_limit_reached"
    # CS-010, for coordinators.
    MEMBER_REPORTED = "member_reported"
    NO_SHOW_REPORTED = "no_show_reported"
    RETURNING_MEMBER = "returning_member"
    SEAT_REQUESTED = "seat_requested"
    RIDE_INVITED = "ride_invited"
    BOOKING_ACCEPTED = "booking_accepted"
    BOOKING_DECLINED = "booking_declined"
    BOOKING_CANCELLED = "booking_cancelled"
    OFFER_CHANGED = "offer_changed"
    OFFER_CANCELLED = "offer_cancelled"
    # CS-012. Before the departure: for a passenger, and for the driver.
    RIDE_REMINDER = "ride_reminder"
    DRIVE_REMINDER = "drive_reminder"
    EVENT_CANCELLED = "event_cancelled"
    EVENT_PUBLISHED = "event_published"
    EVENT_RESCHEDULED = "event_rescheduled"
    OFFERS_NEARBY = "offers_nearby"
    REQUESTS_NEARBY = "requests_nearby"

    @property
    def category(self) -> Category:
        return _CATEGORIES.get(self, Category.TRANSACTIONAL)

    @property
    def ref_type(self) -> RefType:
        return _REF_TYPES.get(self, RefType.BOOKING)


_CATEGORIES = {
    NoticeKind.EVENT_PUBLISHED: Category.ANNOUNCEMENT,
    NoticeKind.EVENT_RESCHEDULED: Category.ANNOUNCEMENT,
    NoticeKind.OFFERS_NEARBY: Category.DISCOVERY,
    NoticeKind.REQUESTS_NEARBY: Category.DISCOVERY,
}
_REF_TYPES = {
    NoticeKind.MEMBER_ONBOARDED: RefType.ADMIN,
    NoticeKind.DELETION_FAILED: RefType.ADMIN,
    NoticeKind.ROLE_GRANTED: RefType.ADMIN,
    NoticeKind.SEARCH_LIMIT_REACHED: RefType.ADMIN,
    NoticeKind.MEMBER_REPORTED: RefType.ADMIN,
    NoticeKind.NO_SHOW_REPORTED: RefType.ADMIN,
    NoticeKind.RETURNING_MEMBER: RefType.ADMIN,
    NoticeKind.DRIVE_REMINDER: RefType.OFFER,
    NoticeKind.MEMBER_APPROVED: RefType.MEMBER_STATUS,
    NoticeKind.MEMBER_REJECTED: RefType.MEMBER_STATUS,
    NoticeKind.ACCOUNT_EXPIRING: RefType.MEMBER_STATUS,
    NoticeKind.EVENT_CANCELLED: RefType.EVENT,
    NoticeKind.EVENT_PUBLISHED: RefType.EVENT,
    NoticeKind.EVENT_RESCHEDULED: RefType.EVENT,
    # The event and not the offer: only its own people may open an offer.
    NoticeKind.OFFERS_NEARBY: RefType.EVENT,
    NoticeKind.REQUESTS_NEARBY: RefType.EVENT,
}


REMINDERS = frozenset({NoticeKind.RIDE_REMINDER, NoticeKind.DRIVE_REMINDER})


class DeliveryStatus(StrEnum):
    # Claimed: the push may or may not have left.
    SENDING = "sending"
    # Expo has it.
    SENT = "sent"
    # Apple or Google has it.
    DELIVERED = "delivered"
    # Expo had it, and no receipt ever came.
    DELIVERED_UNCONFIRMED = "delivered_unconfirmed"
    FAILED = "failed"
    # Not sent, or sent with an unknown outcome, and not tried again.
    ABANDONED = "abandoned"


class Platform(StrEnum):
    IOS = "ios"
    ANDROID = "android"


@dataclass(frozen=True, slots=True)
class Notice:
    """Something to tell one member."""

    # What it is about: the message, or what a periodic task derives. The same source never
    # reaches the same member twice.
    source_id: uuid.UUID
    recipient_id: uuid.UUID
    kind: NoticeKind
    # The booking, offer, event or member to open.
    ref_id: uuid.UUID
    # The cohort of the ride, event or account it is about.
    is_test: bool
    # Set if the notice must not arrive once these two have blocked each other.
    counterpart_id: uuid.UUID | None = None
    inbox_id: uuid.UUID | None = None
    # How many rides a digest stands for.
    matches: int = 1
    # Of a reminder: when the ride leaves. It is read again before every push.
    leaves_at: datetime | None = field(default=None, compare=False)
    # Of a reminder: its time, which may have passed.
    due_at: datetime | None = field(default=None, compare=False)

    def dedupe_key(self, device_id: uuid.UUID) -> str:
        """One push per source and device. 32 characters: Apple allows 64 bytes."""
        return uuid.uuid5(self.source_id, f"{self.recipient_id}:{device_id}").hex


def _enum(enum: type[StrEnum], name: str) -> Enum:
    return Enum(enum, name=name, values_callable=lambda e: [member.value for member in e])


def _kind() -> Mapped[NoticeKind]:
    """Plain text in the database: later stories add kinds without a migration."""
    return mapped_column(
        Enum(
            NoticeKind,
            native_enum=False,
            length=40,
            values_callable=lambda e: [member.value for member in e],
        )
    )


class Device(UUIDPrimaryKey, Base):
    """An installed app that takes pushes. It belongs to whoever registered it last."""

    __tablename__ = "device_tokens"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    expo_push_token: Mapped[str] = mapped_column(String(200), unique=True)
    platform: Mapped[Platform] = mapped_column(_enum(Platform, "device_platform"))
    last_seen_at: Mapped[datetime]


class InboxItem(UUIDPrimaryKey, Base):
    """The copy of a notice in the app. A push can be lost; this one is not."""

    __tablename__ = "notifications_inbox"
    __table_args__ = (
        UniqueConstraint("source_id", "user_id"),
        Index(None, "user_id", "created_at", "id"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    source_id: Mapped[uuid.UUID]
    kind: Mapped[NoticeKind] = _kind()
    ref_id: Mapped[uuid.UUID]
    created_at: Mapped[datetime]
    read_at: Mapped[datetime | None]

    @property
    def ref_type(self) -> RefType:
        return self.kind.ref_type


class WaitingNotice(UUIDPrimaryKey, Base):
    """A discovery or announcement until it may be pushed: the night is over, and the last
    discovery push for that church event is 6 hours old. What waits together becomes one push."""

    __tablename__ = "waiting_notices"
    __table_args__ = (
        UniqueConstraint("recipient_id", "source_id"),
        Index(
            "ix_waiting_notices_open", "recipient_id", postgresql_where=text("closed_at IS NULL")
        ),
    )

    source_id: Mapped[uuid.UUID]
    recipient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[NoticeKind] = _kind()
    # Always a church event.
    ref_id: Mapped[uuid.UUID]
    is_test: Mapped[bool]
    # The offer or request of a discovery, and its owner.
    ride_id: Mapped[uuid.UUID | None]
    counterpart_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    inbox_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("notifications_inbox.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime]
    # Pushed or dropped. The row stays, so that a repeated message does not add it again.
    closed_at: Mapped[datetime | None]


class Delivery(UUIDPrimaryKey, Base):
    """One push to one device, from the claim to the last known outcome (plan section 4b)."""

    __tablename__ = "notification_deliveries"
    __table_args__ = (
        ForeignKeyConstraint(["device_id"], ["device_tokens.id"], ondelete="SET NULL"),
        CheckConstraint("status <> 'sent' OR expo_ticket_id IS NOT NULL", name="ticket"),
        Index(None, "recipient_id", "ref_id"),
        Index(
            "ix_notification_deliveries_open",
            "status",
            postgresql_where=text("status IN ('sending', 'sent')"),
        ),
    )

    recipient_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    device_id: Mapped[uuid.UUID | None] = mapped_column(index=True)
    source_id: Mapped[uuid.UUID]
    category: Mapped[Category] = mapped_column(_enum(Category, "notice_category"))
    # What a second try needs to write the same push again.
    kind: Mapped[NoticeKind] = _kind()
    ref_id: Mapped[uuid.UUID]
    is_test: Mapped[bool]
    counterpart_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    inbox_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("notifications_inbox.id", ondelete="SET NULL"), index=True
    )
    matches: Mapped[int]
    # Also the collapse key on the device.
    dedupe_key: Mapped[str] = mapped_column(String(64), unique=True)
    status: Mapped[DeliveryStatus] = mapped_column(_enum(DeliveryStatus, "delivery_status"))
    attempts: Mapped[int]
    created_at: Mapped[datetime]
    claimed_at: Mapped[datetime]
    # Since when it has had no outcome, however often it was repeated meanwhile.
    sending_since: Mapped[datetime]
    sent_at: Mapped[datetime | None]
    expo_ticket_id: Mapped[str | None] = mapped_column(String(100))
    # A code, never a message: Expo's messages quote the token.
    last_error: Mapped[str | None] = mapped_column(String(64))

    @property
    def notice(self) -> Notice:
        return Notice(
            source_id=self.source_id,
            recipient_id=self.recipient_id,
            kind=self.kind,
            ref_id=self.ref_id,
            is_test=self.is_test,
            counterpart_id=self.counterpart_id,
            inbox_id=self.inbox_id,
            matches=self.matches,
        )

    @property
    def may_repeat(self) -> bool:
        """At least once, or at most once? A reminder must not arrive twice, so it is repeated
        only if it certainly never left (`postpone`)."""
        if self.kind in REMINDERS:
            return self.attempts == 0
        return self.category is Category.TRANSACTIONAL

    def claim_again(self, now: datetime) -> None:
        """Commit it before the push leaves."""
        if self.status is not DeliveryStatus.SENDING:
            self.sending_since = now
        self.status, self.claimed_at = DeliveryStatus.SENDING, now
        self.attempts += 1
        self.expo_ticket_id = self.sent_at = None

    def postpone(self) -> None:
        """It never left. It stays in `sending`, for the stale job, and that was no try."""
        self.attempts -= 1

    def accept(self, ticket_id: str, now: datetime) -> None:
        self.status, self.last_error = DeliveryStatus.SENT, None
        self.expo_ticket_id, self.sent_at = ticket_id, now

    def confirm(self) -> None:
        self.status = DeliveryStatus.DELIVERED

    def fail(self, error: str) -> None:
        self.status, self.last_error = DeliveryStatus.FAILED, error

    def abandon(self, reason: str) -> None:
        self.status, self.last_error = DeliveryStatus.ABANDONED, reason
