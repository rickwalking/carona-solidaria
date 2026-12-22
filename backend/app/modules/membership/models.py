"""Member aggregate (identities, consents), sessions and deletion steps."""

import re
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from http import HTTPStatus

from sqlalchemy import (
    CheckConstraint,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    UniqueConstraint,
    false,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import ARRAY, CITEXT
from sqlalchemy.orm import Mapped, composite, mapped_column, relationship

from app.core.errors import AppError
from app.core.identity import Provider, VerifiedIdentity
from app.modules.membership.events import (
    MemberApproved,
    MemberBlockedMember,
    MemberOnboarded,
    MemberRejected,
    MemberReported,
    MemberSuspended,
    RoleGranted,
)
from app.shared.clock import local_date
from app.shared.events import RecordsEvents
from app.shared.ids import new_id
from app.shared.orm import Base, UUIDPrimaryKey

MINIMUM_AGE = 18
REFRESH_TOKEN_TTL = timedelta(days=30)
# From the deletion request to the purge. Until then the member can restore the account.
RESTORE_WINDOW = timedelta(days=30)
# An account that no coordinator approved is purged after this long.
PENDING_LIFETIME = timedelta(days=30)
# A rejected one is kept so that the same sign-in cannot register again, but not for ever.
REJECTED_LIFETIME = timedelta(days=365)
# The member is warned this long before that.
EXPIRY_NOTICE = timedelta(days=7)
SUBJECT_HASH_RETENTION = timedelta(days=365)
# The admin console: how long a session lasts, how fresh a provider sign-in must be for the
# high-impact actions, and how many admins there may be (plan, OPEN-6).
ADMIN_SESSION_TTL = timedelta(hours=12)
FRESH_AUTH_WINDOW = timedelta(minutes=5)
MAX_ADMINS = 3
# Reports are erased after this long, details included (ADR 0009).
REPORT_RETENTION = timedelta(days=365)
# Reports that one member may file in a day, so that nobody floods the coordinators.
REPORTS_PER_DAY = 10
DETAILS_MAX_LENGTH = 1000
# Waits after the failed tries of a deletion step: 8 tries over 48 hours.
STEP_RETRY_DELAYS = tuple(timedelta(minutes=m) for m in (5, 30, 120, 300, 600, 840, 985))
MAX_STEP_ATTEMPTS = len(STEP_RETRY_DELAYS) + 1
# From the request to the last try.
STEP_WINDOW = sum(STEP_RETRY_DELAYS, timedelta())


class MemberStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    SUSPENDED = "suspended"
    DELETION_REQUESTED = "deletion_requested"
    # A tombstone: the row stays for the history that points at it, without personal data.
    PURGED = "purged"


class SuspensionReason(StrEnum):
    """Lets the app tell a coordinator's decision from the member's own."""

    COORDINATOR = "coordinator"
    CONSENT_WITHDRAWN = "consent_withdrawn"


class Role(StrEnum):
    MEMBER = "member"
    COORDINATOR = "coordinator"
    ADMIN = "admin"


ROLE_RANK = {Role.MEMBER: 0, Role.COORDINATOR: 1, Role.ADMIN: 2}


class ConsentKind(StrEnum):
    TERMS = "terms"
    PRIVACY = "privacy"
    LOCATION = "location"
    CHURCH_MEMBERSHIP = "church_membership"
    ANALYTICS = "analytics"


REQUIRED_CONSENTS = frozenset(ConsentKind) - {ConsentKind.ANALYTICS}


class AgeBelowMinimumError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "age-below-minimum"


class ConsentsMissingError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "consents-missing"


class ConsentVersionOutdatedError(AppError):
    status = HTTPStatus.UNPROCESSABLE_CONTENT
    code = "consent-version-outdated"


class AlreadyOnboardedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "already-onboarded"


class InvalidMemberTransitionError(AppError):
    status = HTTPStatus.CONFLICT
    code = "invalid-member-transition"


class DeletionRequestedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "deletion-requested"


class DeletionNotRequestedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "deletion-not-requested"


class RestoreWindowClosedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "restore-window-closed"


class NotOnboardedError(AppError):
    status = HTTPStatus.CONFLICT
    code = "not-onboarded"


class NotACoordinatorError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "not-a-coordinator"


class NotAnAdminError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "not-an-admin"


class SelfApprovalError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "self-approval"


class SelfActionError(AppError):
    """Nobody uses the console on their own account."""

    status = HTTPStatus.FORBIDDEN
    code = "self-action"


class RoleNotAllowedError(AppError):
    """Roles go to approved members only, and `admin` never to a test account."""

    status = HTTPStatus.CONFLICT
    code = "role-not-allowed"


class TooManyAdminsError(AppError):
    status = HTTPStatus.CONFLICT
    code = "too-many-admins"


class CohortLockedError(AppError):
    """The member has rides, or is an admin."""

    status = HTTPStatus.CONFLICT
    code = "cohort-locked"


class SelfBlockError(AppError):
    status = HTTPStatus.CONFLICT
    code = "self-block"


class SelfReportError(AppError):
    status = HTTPStatus.CONFLICT
    code = "self-report"


class ReportLimitError(AppError):
    status = HTTPStatus.TOO_MANY_REQUESTS
    code = "report-limit"


class InvalidReportTransitionError(AppError):
    status = HTTPStatus.CONFLICT
    code = "invalid-report-transition"


class ConsentRequiredError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "consent-required"


@dataclass(frozen=True, slots=True)
class PhoneNumber:
    """A Brazilian number in E.164: a mobile or a landline, area code included."""

    PATTERN = r"^\+55[1-9][1-9](?:9[0-9]{8}|[2-5][0-9]{7})$"

    value: str

    def __post_init__(self) -> None:
        # The message never includes the value: it could end up in a log.
        if not re.fullmatch(self.PATTERN, self.value):
            raise ValueError("not a Brazilian E.164 phone number")

    def __repr__(self) -> str:
        return "PhoneNumber(<redacted>)"


@dataclass(frozen=True, slots=True)
class BirthDate:
    value: date

    def age_at(self, now: datetime) -> int:
        today = local_date(now)
        had_birthday = (today.month, today.day) >= (self.value.month, self.value.day)
        return today.year - self.value.year - (not had_birthday)

    def __repr__(self) -> str:
        return "BirthDate(<redacted>)"


@dataclass(frozen=True, slots=True)
class NotificationPreferences:
    """The two kinds of notice that a member can turn off (EC-N1). Notices about their own
    rides and account are always on."""

    discovery: bool = True
    announcements: bool = True


def _enum(enum: type[StrEnum], name: str) -> Enum:
    return Enum(enum, name=name, values_callable=lambda e: [member.value for member in e])


def _utc_now() -> datetime:
    return datetime.now(UTC)


class Identity(UUIDPrimaryKey, Base):
    """A provider account. `subject` is the only link to a member, never the email."""

    __tablename__ = "identities"
    __table_args__ = (UniqueConstraint("provider", "subject"),)

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    provider: Mapped[Provider] = mapped_column(_enum(Provider, "identity_provider"))
    subject: Mapped[str]
    email_at_provider: Mapped[str | None]
    # Encrypted (app.core.identity). Account deletion revokes it (CS-011).
    apple_refresh_token_enc: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(default=_utc_now)
    # The last sign-in. Apple's notifications about anything older are out of date.
    signed_in_at: Mapped[datetime | None]

    @property
    def has_apple_authorization(self) -> bool:
        return self.apple_refresh_token_enc is not None

    def refresh_from(self, verified: VerifiedIdentity, now: datetime) -> None:
        self.signed_in_at = now
        self.email_at_provider = verified.email or self.email_at_provider
        self.apple_refresh_token_enc = (
            verified.apple_refresh_token_enc or self.apple_refresh_token_enc
        )


class Consent(UUIDPrimaryKey, Base):
    """One acceptance of one version. Rows are closed, never changed: they are the proof."""

    __tablename__ = "consents"
    __table_args__ = (
        Index(
            "uq_consents_active",
            "user_id",
            "kind",
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    kind: Mapped[ConsentKind] = mapped_column(_enum(ConsentKind, "consent_kind"))
    version: Mapped[str]
    accepted_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]


class Member(RecordsEvents, UUIDPrimaryKey, Base):
    __tablename__ = "users"
    __table_args__ = (
        # Target of the composite foreign keys that keep the test cohort apart (CS-008).
        UniqueConstraint("id", "is_test"),
        CheckConstraint("num_nonnulls(name, phone, birth_date) IN (0, 3)", name="onboarding"),
        CheckConstraint(
            "(coalesce(status_before_deletion, status) = 'suspended')"
            " = (suspension_reason IS NOT NULL)",
            name="suspension",
        ),
        CheckConstraint(
            "(coalesce(status_before_deletion, status) = 'rejected') = (rejected_at IS NOT NULL)",
            name="rejection",
        ),
        CheckConstraint(
            "CASE WHEN status = 'deletion_requested' THEN num_nonnulls("
            "status_before_deletion, deletion_requested_at, purge_due_at) = 3"
            " ELSE status_before_deletion IS NULL AND purge_due_at IS NULL END",
            name="deletion",
        ),
        CheckConstraint(
            "CASE WHEN status = 'purged' THEN purged_at IS NOT NULL"
            " AND num_nonnulls(name, phone, birth_date, email) = 0"
            " ELSE purged_at IS NULL AND sso_subject_hashes IS NULL END",
            name="tombstone",
        ),
    )

    # Null until onboarding.
    name: Mapped[str | None]
    phone: Mapped[str | None]
    birth_date: Mapped[date | None]
    # May be an Apple relay address: the phone is the contact.
    email: Mapped[str | None] = mapped_column(CITEXT)
    role: Mapped[Role] = mapped_column(_enum(Role, "member_role"), default=Role.MEMBER)
    status: Mapped[MemberStatus] = mapped_column(
        _enum(MemberStatus, "member_status"), default=MemberStatus.PENDING
    )
    suspension_reason: Mapped[SuspensionReason | None] = mapped_column(
        _enum(SuspensionReason, "suspension_reason")
    )
    is_test: Mapped[bool] = mapped_column(default=False, server_default=false())
    approved_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    approved_at: Mapped[datetime | None]
    # Start of the current wait for approval. Set it again when an account goes back to
    # pending, or it is purged at once.
    pending_since: Mapped[datetime] = mapped_column(default=_utc_now, server_default=func.now())
    # Only while the account is rejected. The purge counts a year from here.
    rejected_at: Mapped[datetime | None]
    status_before_deletion: Mapped[MemberStatus | None] = mapped_column(
        _enum(MemberStatus, "member_status")
    )
    deletion_requested_at: Mapped[datetime | None]
    purge_due_at: Mapped[datetime | None]
    purged_at: Mapped[datetime | None]
    # Only on a tombstone that a safety report points at (ADR 0009).
    sso_subject_hashes: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    notification_preferences: Mapped[NotificationPreferences] = composite(
        mapped_column("notify_discovery", default=True, server_default=true()),
        mapped_column("notify_announcements", default=True, server_default=true()),
    )
    # The tombstone of a reported member that this account signed in as (CS-010).
    recognized_as: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(default=_utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=_utc_now, onupdate=_utc_now)

    consents: Mapped[list[Consent]] = relationship(
        lazy="selectin", order_by=(Consent.accepted_at, Consent.id)
    )

    @classmethod
    def sign_up(cls, email: str | None, now: datetime) -> Member:
        return cls(
            email=email,
            status=MemberStatus.PENDING,
            role=Role.MEMBER,
            is_test=False,
            pending_since=now,
        )

    @property
    def standing(self) -> MemberStatus:
        """The status, or the one that a restore would bring back."""
        return self.status_before_deletion or self.status

    @property
    def first_name(self) -> str | None:
        """All that other members see of the name before a ride is agreed (ADR 0005)."""
        return self.name.split()[0] if self.name else None

    @property
    def is_onboarded(self) -> bool:
        return self.phone is not None

    @property
    def missing_consents(self) -> frozenset[ConsentKind]:
        """Required kinds without an active acceptance, of any version."""
        return REQUIRED_CONSENTS - {c.kind for c in self.consents if c.revoked_at is None}

    def active_consent(self, kind: ConsentKind) -> Consent | None:
        return next((c for c in self.consents if c.kind is kind and c.revoked_at is None), None)

    def onboard(self, name: str, phone: PhoneNumber, birth_date: BirthDate, now: datetime) -> None:
        """Complete the registration. The required consents must be active already."""
        self.check_can_onboard(birth_date, now)
        if self.missing_consents:
            raise ConsentsMissingError
        self.name, self.phone, self.birth_date = name, phone.value, birth_date.value
        self.record_event(MemberOnboarded(member_id=self.id))

    def check_can_onboard(self, birth_date: BirthDate, now: datetime) -> None:
        self._refuse_during_deletion()
        if self.is_onboarded:
            raise AlreadyOnboardedError
        if birth_date.age_at(now) < MINIMUM_AGE:
            raise AgeBelowMinimumError

    def edit_profile(self, name: str | None, phone: PhoneNumber | None) -> None:
        """None keeps the current value."""
        self._refuse_during_deletion()
        if not self.is_onboarded:
            raise NotOnboardedError
        self.name = name or self.name
        self.phone = phone.value if phone else self.phone

    def _refuse_during_deletion(self) -> None:
        if self.status is MemberStatus.DELETION_REQUESTED:
            raise DeletionRequestedError

    def close_other_versions(self, kind: ConsentKind, version: str, now: datetime) -> None:
        """Before `grant_consent`, and flushed first: one active row per kind."""
        active = self.active_consent(kind)
        if active and active.version != version:
            active.revoked_at = now

    def grant_consent(self, kind: ConsentKind, version: str, now: datetime) -> None:
        """Idempotent. It never lifts a suspension: a coordinator does that."""
        if self.active_consent(kind) is None:
            self.consents.append(Consent(kind=kind, version=version, accepted_at=now))

    def withdraw_consent(self, kind: ConsentKind, now: datetime) -> None:
        if active := self.active_consent(kind):
            active.revoked_at = now

    def approve(self, by: Member, current_versions: dict[ConsentKind, str], now: datetime) -> None:
        self._admit(MemberStatus.PENDING, by, current_versions)
        self.approved_by, self.approved_at = by.id, now
        self.record_event(MemberApproved(member_id=self.id))

    def reactivate(self, by: Member, current_versions: dict[ConsentKind, str]) -> None:
        """Lift a suspension, whatever its reason."""
        self._admit(MemberStatus.SUSPENDED, by, current_versions)
        self.suspension_reason = None

    def _admit(
        self, expected: MemberStatus, by: Member, current_versions: dict[ConsentKind, str]
    ) -> None:
        if by.id == self.id:
            raise SelfApprovalError
        self.check_managed_by(by)
        if self.status is not expected or not self.is_onboarded:
            raise InvalidMemberTransitionError
        for kind in REQUIRED_CONSENTS:
            active = self.active_consent(kind)
            if active is None or active.version != current_versions[kind]:
                raise ConsentRequiredError
        self.status = MemberStatus.APPROVED

    @property
    def is_coordinator(self) -> bool:
        return self.role is not Role.MEMBER and self.status is MemberStatus.APPROVED

    def may_coordinate(self, *, is_test: bool) -> bool:
        """Coordinators act on their own cohort. Admins also manage test data, but a test
        account never touches real data, whatever its role."""
        own_cohort = self.is_test == is_test
        return self.is_coordinator and (own_cohort or (is_test and self.role is Role.ADMIN))

    @property
    def is_admin(self) -> bool:
        """A test account never administers, whatever its role."""
        return self.is_coordinator and self.role is Role.ADMIN and not self.is_test

    def check_managed_by(self, by: Member) -> None:
        """Every console action on a member. Coordinators and admins answer to admins only,
        so that one bad coordinator account cannot lock the others out."""
        if by.id == self.id:
            raise SelfActionError
        if not by.may_coordinate(is_test=self.is_test):
            raise NotACoordinatorError
        if self.role is not Role.MEMBER and not by.is_admin:
            raise NotAnAdminError

    def reject(self, by: Member, now: datetime) -> None:
        """The account stays for a year, so that the same sign-in cannot register again
        (plan, EC-M3)."""
        self.check_managed_by(by)
        if self.status is not MemberStatus.PENDING:
            raise InvalidMemberTransitionError
        self.status, self.rejected_at = MemberStatus.REJECTED, now
        self.record_event(MemberRejected(member_id=self.id))

    def reset_to_pending(self, by: Member, now: datetime) -> None:
        """A rejected member gets another review, and the whole time to wait for it."""
        self.check_managed_by(by)
        if self.status is not MemberStatus.REJECTED:
            raise InvalidMemberTransitionError
        self.status, self.pending_since = MemberStatus.PENDING, now
        self.rejected_at = None

    def change_role(self, role: Role, by: Member) -> bool:
        """True if the member lost power: their sessions must end."""
        if by.id == self.id:
            raise SelfActionError
        if not by.is_admin:
            raise NotAnAdminError
        if self.role is role or self.status is MemberStatus.PURGED:
            raise InvalidMemberTransitionError
        is_grant = ROLE_RANK[role] > ROLE_RANK[self.role]
        if is_grant and (
            self.status is not MemberStatus.APPROVED or (role is Role.ADMIN and self.is_test)
        ):
            raise RoleNotAllowedError
        self.role = role
        if is_grant:
            self.record_event(RoleGranted(member_id=self.id, granted_by=by.id))
        return not is_grant

    def check_cohort_change(self, by: Member) -> None:
        if by.id == self.id:
            raise SelfActionError
        if not by.is_admin:
            raise NotAnAdminError
        if self.status is MemberStatus.PURGED:
            raise InvalidMemberTransitionError
        if self.role is Role.ADMIN:
            raise CohortLockedError

    def become_first_admin(self, now: datetime) -> None:
        """Only for the command line, while there is no active admin (plan, EC-M5)."""
        if self.is_test or not self.is_onboarded:
            raise RoleNotAllowedError
        if self.status not in (MemberStatus.PENDING, MemberStatus.APPROVED):
            raise InvalidMemberTransitionError
        if self.missing_consents:
            raise ConsentRequiredError
        if self.status is MemberStatus.PENDING:
            self.status, self.approved_at = MemberStatus.APPROVED, now
        self.role = Role.ADMIN

    def suspend(self, reason: SuspensionReason) -> None:
        """Also while a deletion is pending: restoring the account must not undo it."""
        if self.standing is not MemberStatus.APPROVED:
            raise InvalidMemberTransitionError
        if self.status is MemberStatus.DELETION_REQUESTED:
            self.status_before_deletion = MemberStatus.SUSPENDED
        else:
            self.status = MemberStatus.SUSPENDED
        self.suspension_reason = reason
        self.record_event(MemberSuspended(member_id=self.id))

    # --- deletion (ADR 0009) ------------------------------------------------------------

    def request_deletion(self, now: datetime) -> bool:
        """False if it was requested before: repeating it never moves the date."""
        if self.status is MemberStatus.PURGED:
            raise InvalidMemberTransitionError
        if self.status is MemberStatus.DELETION_REQUESTED:
            return False
        self.status_before_deletion = self.status
        self.status = MemberStatus.DELETION_REQUESTED
        self.deletion_requested_at, self.purge_due_at = now, now + RESTORE_WINDOW
        return True

    def expire(self, now: datetime) -> bool:
        """Give up an account that waited 30 days for approval, or that was rejected a year
        ago. It cannot be restored."""
        if not (
            (self.status is MemberStatus.PENDING and now - self.pending_since >= PENDING_LIFETIME)
            or (
                self.status is MemberStatus.REJECTED
                and self.rejected_at is not None
                and now - self.rejected_at >= REJECTED_LIFETIME
            )
        ):
            return False
        self.request_deletion(now)
        self.purge_due_at = now
        return True

    def restore(self, now: datetime) -> None:
        if self.status_before_deletion is None:
            raise DeletionNotRequestedError
        if self.is_purge_due(now):
            raise RestoreWindowClosedError
        self.status, self.status_before_deletion = self.status_before_deletion, None
        self.deletion_requested_at = self.purge_due_at = None
        self.pending_since = now

    def is_purge_due(self, now: datetime) -> bool:
        return self.purge_due_at is not None and self.purge_due_at <= now

    def gives_steps_time(self, now: datetime) -> bool:
        """The purge waits for open steps until they had all their tries. That matters only
        for an expired account: its deletion starts on the day the purge is due."""
        return (
            self.deletion_requested_at is not None
            and now < self.deletion_requested_at + STEP_WINDOW
        )

    def become_tombstone(self, now: datetime, subject_hashes: list[str] | None) -> None:
        """Erase the personal data. The consents, identities and sessions are separate rows."""
        self.status, self.purged_at = MemberStatus.PURGED, now
        self.name = self.phone = self.birth_date = self.email = None
        self.status_before_deletion = self.purge_due_at = self.suspension_reason = None
        self.rejected_at = None
        self.role = Role.MEMBER
        self.notification_preferences = NotificationPreferences()
        self.sso_subject_hashes = subject_hashes


class MemberBlock(RecordsEvents, Base):
    """One member blocked another. It works in both directions, and the blocked one is never
    told: to them, the other person looks as if they did not exist. The ride guards read it."""

    __tablename__ = "member_blocks"
    __table_args__ = (
        CheckConstraint("blocker_id <> blocked_id", name="self"),
        Index(None, "blocked_id"),
    )

    blocker_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    blocked_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    created_at: Mapped[datetime]

    @classmethod
    def between(cls, blocker_id: uuid.UUID, blocked_id: uuid.UUID, now: datetime) -> MemberBlock:
        if blocker_id == blocked_id:
            raise SelfBlockError
        block = cls(blocker_id=blocker_id, blocked_id=blocked_id, created_at=now)
        block.record_event(MemberBlockedMember(blocker_id=blocker_id, blocked_id=blocked_id))
        return block


class ReportReason(StrEnum):
    SAFETY = "safety"
    HARASSMENT = "harassment"
    NO_SHOW = "no_show"
    INAPPROPRIATE = "inappropriate"
    OTHER = "other"


class ReportStatus(StrEnum):
    OPEN = "open"
    # Looked at, nothing to do.
    REVIEWED = "reviewed"
    # A coordinator acted on it, for example by suspending the member.
    ACTIONED = "actioned"


# Reports that keep a purged member recognizable when they come back (ADR 0009).
RECOGNIZING = frozenset({ReportStatus.OPEN, ReportStatus.ACTIONED})
_REVIEWS = {
    ReportStatus.OPEN: frozenset({ReportStatus.REVIEWED, ReportStatus.ACTIONED}),
    ReportStatus.REVIEWED: frozenset({ReportStatus.ACTIONED}),
    ReportStatus.ACTIONED: frozenset[ReportStatus](),
}


class MemberReport(RecordsEvents, UUIDPrimaryKey, Base):
    """A member tells coordinators about another one, about a booking of theirs. Only
    coordinators ever read it. It outlives the purge of either member, linked to the
    tombstone, and is erased after `REPORT_RETENTION` (ADR 0009)."""

    __tablename__ = "member_reports"
    __table_args__ = (
        CheckConstraint("reporter_id <> reported_id", name="self"),
        CheckConstraint(f"char_length(details) <= {DETAILS_MAX_LENGTH}", name="details"),
        CheckConstraint(
            "(status = 'open') = (reviewed_by IS NULL)"
            " AND (status = 'open') = (reviewed_at IS NULL)",
            name="review",
        ),
        # A test report is about test accounts only, and coordinators of its cohort review it.
        ForeignKeyConstraint(["reporter_id", "is_test"], ["users.id", "users.is_test"]),
        ForeignKeyConstraint(["reported_id", "is_test"], ["users.id", "users.is_test"]),
        Index(None, "reporter_id", "created_at"),
        Index(None, "reported_id"),
        Index(None, "created_at"),
    )

    reporter_id: Mapped[uuid.UUID]
    reported_id: Mapped[uuid.UUID]
    is_test: Mapped[bool]
    booking_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("bookings.id"))
    reason: Mapped[ReportReason] = mapped_column(_enum(ReportReason, "report_reason"))
    # Written by the reporter: never logged, and never shown to the reported member.
    details: Mapped[str | None]
    status: Mapped[ReportStatus] = mapped_column(_enum(ReportStatus, "report_status"))
    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    reviewed_at: Mapped[datetime | None]
    created_at: Mapped[datetime]

    @classmethod
    def file(
        cls,
        reporter: Member,
        reported: Member,
        *,
        booking_id: uuid.UUID | None,
        reason: ReportReason,
        details: str | None,
        filed_today: int,
        now: datetime,
    ) -> MemberReport:
        """`filed_today` counts the reporter's reports of the last 24 hours."""
        if reporter.id == reported.id:
            raise SelfReportError
        if filed_today >= REPORTS_PER_DAY:
            raise ReportLimitError
        report = cls(
            id=new_id(),
            reporter_id=reporter.id,
            reported_id=reported.id,
            is_test=reporter.is_test,
            booking_id=booking_id,
            reason=reason,
            details=details,
            status=ReportStatus.OPEN,
            created_at=now,
        )
        report.record_event(MemberReported(report_id=report.id))
        return report

    def review(self, by: Member, outcome: ReportStatus, now: datetime) -> None:
        """open → reviewed or actioned, reviewed → actioned. A coordinator of the report's
        cohort, who is not the reported member."""
        if not by.may_coordinate(is_test=self.is_test) or by.id == self.reported_id:
            raise NotACoordinatorError
        if outcome not in _REVIEWS[self.status]:
            raise InvalidReportTransitionError
        self.status, self.reviewed_by, self.reviewed_at = outcome, by.id, now


class RefreshToken(UUIDPrimaryKey, Base):
    """One link of a refresh-token family. Only the newest one of a family is live."""

    __tablename__ = "refresh_tokens"
    __table_args__ = (
        Index(
            "uq_refresh_tokens_live",
            "family_id",
            unique=True,
            postgresql_where=text("revoked_at IS NULL"),
        ),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    # SHA-256 of a 256-bit random token, so a plain hash is enough.
    token_hash: Mapped[bytes] = mapped_column(unique=True)
    family_id: Mapped[uuid.UUID]
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]
    created_at: Mapped[datetime]

    @classmethod
    def issue(
        cls, user_id: uuid.UUID, family_id: uuid.UUID, token_hash: bytes, now: datetime
    ) -> RefreshToken:
        return cls(
            user_id=user_id,
            family_id=family_id,
            token_hash=token_hash,
            created_at=now,
            expires_at=now + REFRESH_TOKEN_TTL,
        )


class AdminSession(UUIDPrimaryKey, Base):
    """A browser signed in to the admin console. The cookie holds the token, never the row."""

    __tablename__ = "admin_sessions"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    # SHA-256 of a 256-bit random token, as in `RefreshToken`.
    token_hash: Mapped[bytes] = mapped_column(unique=True)
    created_at: Mapped[datetime]
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]
    # When the person last proved who they are to the provider, as the provider signed it.
    # Null if it did not say.
    authenticated_at: Mapped[datetime | None]

    @classmethod
    def open(
        cls,
        user_id: uuid.UUID,
        token_hash: bytes,
        authenticated_at: datetime | None,
        now: datetime,
    ) -> AdminSession:
        return cls(
            id=new_id(),
            user_id=user_id,
            token_hash=token_hash,
            created_at=now,
            expires_at=now + ADMIN_SESSION_TTL,
            authenticated_at=authenticated_at,
        )

    def is_live(self, now: datetime) -> bool:
        return self.revoked_at is None and now < self.expires_at

    def is_fresh(self, now: datetime) -> bool:
        """Good enough for a high-impact action. Unknown is not fresh."""
        return (
            self.authenticated_at is not None and now - self.authenticated_at <= FRESH_AUTH_WINDOW
        )


class StepStatus(StrEnum):
    PENDING = "pending"
    DONE = "done"
    # Out of tries, or overtaken by the purge.
    FAILED = "failed"


class DeletionStep(Base):
    """One piece of work that a deletion request starts, with its own retry schedule. It holds
    no personal data and stays after the purge as the record of the outcome."""

    __tablename__ = "deletion_steps"
    __table_args__ = (
        Index(
            "ix_deletion_steps_due",
            "next_attempt_at",
            postgresql_where=text("status = 'pending'"),
        ),
    )

    member_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    step: Mapped[str] = mapped_column(primary_key=True)
    status: Mapped[StepStatus] = mapped_column(_enum(StepStatus, "deletion_step_status"))
    attempts: Mapped[int]
    next_attempt_at: Mapped[datetime]
    # The try that is running. Only it may record an outcome.
    claim_id: Mapped[uuid.UUID | None]
    last_error: Mapped[str | None]
    finished_at: Mapped[datetime | None]

    @classmethod
    def start(cls, member_id: uuid.UUID, step: str, due_at: datetime) -> DeletionStep:
        return cls(
            member_id=member_id,
            step=step,
            status=StepStatus.PENDING,
            attempts=0,
            next_attempt_at=due_at,
        )

    @property
    def is_exhausted(self) -> bool:
        return self.attempts >= MAX_STEP_ATTEMPTS

    def claim(self, now: datetime) -> uuid.UUID:
        """Count the try and schedule the next one before the work starts, so that a try
        which kills the process counts too."""
        self.attempts += 1
        self.next_attempt_at = (
            now + STEP_RETRY_DELAYS[min(self.attempts, len(STEP_RETRY_DELAYS)) - 1]
        )
        self.claim_id = uuid.uuid4()
        return self.claim_id

    def succeed(self, now: datetime) -> None:
        self.status, self.finished_at, self.last_error = StepStatus.DONE, now, None

    def fail(self, error: str, now: datetime) -> None:
        """`error` is an exception type, never its message."""
        self.last_error = error
        if self.is_exhausted:
            self.give_up(error, now)

    def give_up(self, error: str, now: datetime) -> None:
        self.status, self.finished_at, self.last_error = StepStatus.FAILED, now, error

    def reopen(self, now: datetime) -> None:
        self.status, self.finished_at = StepStatus.PENDING, None
        self.attempts, self.next_attempt_at = 0, now
        self.claim_id = None  # A try that still runs did not see what changed.
