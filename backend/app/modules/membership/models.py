"""Member aggregate (identities, consents) and refresh tokens."""

import re
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from http import HTTPStatus
from zoneinfo import ZoneInfo

from sqlalchemy import CheckConstraint, Enum, ForeignKey, Index, UniqueConstraint, false, text
from sqlalchemy.dialects.postgresql import CITEXT
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.errors import AppError
from app.core.identity import Provider, VerifiedIdentity
from app.shared.orm import Base, UUIDPrimaryKey

MINIMUM_AGE = 18
REFRESH_TOKEN_TTL = timedelta(days=30)
# Ages change at local midnight (plan EC-T1).
LOCAL_TIME = ZoneInfo("America/Sao_Paulo")


class MemberStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    SUSPENDED = "suspended"
    PURGED = "purged"


class SuspensionReason(StrEnum):
    """Lets the app tell a coordinator's decision from the member's own."""

    COORDINATOR = "coordinator"
    CONSENT_WITHDRAWN = "consent_withdrawn"


class Role(StrEnum):
    MEMBER = "member"
    COORDINATOR = "coordinator"
    ADMIN = "admin"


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


class NotACoordinatorError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "not-a-coordinator"


class SelfApprovalError(AppError):
    status = HTTPStatus.FORBIDDEN
    code = "self-approval"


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
        today = now.astimezone(LOCAL_TIME).date()
        had_birthday = (today.month, today.day) >= (self.value.month, self.value.day)
        return today.year - self.value.year - (not had_birthday)

    def __repr__(self) -> str:
        return "BirthDate(<redacted>)"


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

    def refresh_from(self, verified: VerifiedIdentity) -> None:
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


class Member(UUIDPrimaryKey, Base):
    __tablename__ = "users"
    __table_args__ = (
        # Target of the composite foreign keys that keep the test cohort apart (CS-008).
        UniqueConstraint("id", "is_test"),
        CheckConstraint("num_nonnulls(name, phone, birth_date) IN (0, 3)", name="onboarding"),
        CheckConstraint(
            "(status = 'suspended') = (suspension_reason IS NOT NULL)", name="suspension"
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
    created_at: Mapped[datetime] = mapped_column(default=_utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=_utc_now, onupdate=_utc_now)

    consents: Mapped[list[Consent]] = relationship(
        lazy="selectin", order_by=(Consent.accepted_at, Consent.id)
    )

    @classmethod
    def sign_up(cls, email: str | None) -> Member:
        return cls(email=email, status=MemberStatus.PENDING, role=Role.MEMBER, is_test=False)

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

    def check_can_onboard(self, birth_date: BirthDate, now: datetime) -> None:
        if self.is_onboarded:
            raise AlreadyOnboardedError
        if birth_date.age_at(now) < MINIMUM_AGE:
            raise AgeBelowMinimumError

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

    def reactivate(self, by: Member, current_versions: dict[ConsentKind, str]) -> None:
        """Lift a suspension, whatever its reason."""
        self._admit(MemberStatus.SUSPENDED, by, current_versions)
        self.suspension_reason = None

    def _admit(
        self, expected: MemberStatus, by: Member, current_versions: dict[ConsentKind, str]
    ) -> None:
        if by.id == self.id:
            raise SelfApprovalError
        if not by.is_coordinator:
            raise NotACoordinatorError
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

    def suspend(self, reason: SuspensionReason) -> None:
        if self.status is not MemberStatus.APPROVED:
            raise InvalidMemberTransitionError
        self.status, self.suspension_reason = MemberStatus.SUSPENDED, reason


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
