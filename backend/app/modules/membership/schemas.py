"""Membership API DTOs."""

import uuid
from datetime import date, datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.core.identity import Provider
from app.core.pagination import Page
from app.core.settings import ConsentVersion
from app.modules.membership.models import (
    ConsentKind,
    MemberStatus,
    PhoneNumber,
    ReportReason,
    ReportStatus,
    Role,
    SuspensionReason,
)

IdToken = Annotated[str, Field(min_length=1, max_length=8192)]
Nonce = Annotated[
    str,
    Field(
        min_length=16,
        max_length=128,
        description="Raw nonce. The provider must have received its SHA-256, in lowercase hex.",
    ),
]
PersonName = Annotated[
    str,
    # No control characters: names are shown to other people.
    StringConstraints(
        strip_whitespace=True, min_length=2, max_length=120, pattern=r"^[^\x00-\x1f\x7f]+$"
    ),
]
BrazilianPhone = Annotated[str, StringConstraints(pattern=PhoneNumber.PATTERN)]


class GoogleSsoCreate(BaseModel):
    provider: Literal[Provider.GOOGLE]
    id_token: IdToken
    nonce: Nonce | None = Field(default=None, description="Required for tokens issued on iOS.")


class AppleSsoCreate(BaseModel):
    provider: Literal[Provider.APPLE]
    id_token: IdToken
    nonce: Nonce
    authorization_code: Annotated[str, Field(min_length=1, max_length=2048)]


SsoCreate = Annotated[GoogleSsoCreate | AppleSsoCreate, Field(discriminator="provider")]


class SessionRead(BaseModel):
    access_token: str
    token_type: Literal["Bearer"] = "Bearer"  # noqa: S105 -- RFC 6750 scheme name (CS-004)
    expires_in: int = Field(description="Lifetime of the access token, in seconds.")
    refresh_token: str = Field(description="Single use: each refresh returns a new one.")
    needs_onboarding: bool


class SessionRefresh(BaseModel):
    refresh_token: Annotated[str, Field(min_length=1, max_length=256)]


class ConsentUpdate(BaseModel):
    version: ConsentVersion


class OnboardingConsent(ConsentUpdate):
    kind: ConsentKind


class OnboardingCreate(BaseModel):
    name: PersonName
    phone: BrazilianPhone
    birth_date: date
    consents: Annotated[list[OnboardingConsent], Field(max_length=len(ConsentKind))]


class MemberUpdate(BaseModel):
    """What a member may change. A field left out, or null, keeps its value."""

    name: PersonName | None = None
    phone: BrazilianPhone | None = None


class NotificationPreferencesUpdate(BaseModel):
    """A field left out, or null, keeps its value."""

    discovery: bool | None = None
    announcements: bool | None = None


class NotificationPreferencesRead(BaseModel):
    """What the member can turn off. Notices about their rides and account are always on."""

    model_config = ConfigDict(from_attributes=True)

    discovery: bool = Field(description="Rides and requests near the member, for their events.")
    announcements: bool = Field(description="New events, and events that moved.")


class ConsentRead(BaseModel):
    """The latest state of one kind. `current_version` is the one to accept."""

    kind: ConsentKind
    required: bool
    current_version: str
    active: bool
    version: str | None = None
    accepted_at: datetime | None = None
    revoked_at: datetime | None = None


class MemberRead(BaseModel):
    """The member's own profile. The app routes on `needs_onboarding` and `status`."""

    id: uuid.UUID
    name: str | None
    email: str | None
    phone: str | None
    birth_date: date | None
    role: Role
    status: MemberStatus
    suspension_reason: SuspensionReason | None
    needs_onboarding: bool
    deletion_requested_at: datetime | None
    purge_due_at: datetime | None = Field(
        description="With `deletion_requested`: until then the account can be restored."
    )
    consents: list[ConsentRead]


class _FromRow(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class IdentityExport(_FromRow):
    provider: Provider
    subject: str
    email_at_provider: str | None
    created_at: datetime
    signed_in_at: datetime | None
    # The authorization itself is a secret that only serves to be revoked.
    has_apple_authorization: bool


class ConsentExport(_FromRow):
    kind: ConsentKind
    version: str
    accepted_at: datetime
    revoked_at: datetime | None


class SessionExport(_FromRow):
    """One token of a session, without anything that could be used to sign in."""

    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None


class AccountExport(BaseModel):
    """Everything the app keeps about the caller (LGPD Art. 18)."""

    generated_at: datetime
    profile: MemberRead
    created_at: datetime
    approved_at: datetime | None
    rejected_at: datetime | None
    notification_preferences: NotificationPreferencesRead
    identities: list[IdentityExport]
    consents: list[ConsentExport]
    sessions: list[SessionExport]
    other: dict[str, dict[str, Any]] = Field(description="Data of the other parts of the app.")


class AppleNotificationCreate(BaseModel):
    payload: Annotated[str, Field(min_length=1, max_length=16384)]


# --- admin console (not part of the API contract) -------------------------------------------


class MemberRow(BaseModel):
    """A row of the member list."""

    id: uuid.UUID
    name: str | None
    status: MemberStatus
    role: Role
    is_test: bool
    waiting_since: datetime
    shares_phone: bool = Field(description="Another account has the same number (EC-M4).")


class MemberReview(BaseModel):
    """What a coordinator sees about one member. The fields that only help to decide who the
    person is are null once that decision is not on the table."""

    id: uuid.UUID
    name: str | None
    phone: str | None
    status: MemberStatus
    suspension_reason: SuspensionReason | None
    role: Role
    is_test: bool
    is_onboarded: bool
    has_current_consents: bool
    approved_at: datetime | None
    rejected_at: datetime | None
    purge_due_at: datetime | None
    birth_date: date | None
    email: str | None
    providers: list[Provider]
    same_phone: list[MemberRow]
    recognized_as: uuid.UUID | None = Field(
        description="The purged account of a reported member that this one signed in as."
    )


class ReportRow(BaseModel):
    """A report, for coordinators. A name is null once its account was purged."""

    id: uuid.UUID
    created_at: datetime
    reason: ReportReason
    status: ReportStatus
    is_test: bool
    reporter_id: uuid.UUID
    reporter_name: str | None
    reported_id: uuid.UUID
    reported_name: str | None


class ReportReview(ReportRow):
    """One report, with what the reporter wrote and the booking it is about."""

    details: str | None
    booking_id: uuid.UUID | None
    reviewed_at: datetime | None
    reviewer_name: str | None


class BlockRead(BaseModel):
    """A member that the caller blocked."""

    member_id: uuid.UUID = Field(description="For `DELETE /members/{member_id}/block`.")
    first_name: str | None = Field(description="Null once the account was deleted.")
    blocked_at: datetime


class BlockPage(Page[BlockRead]):
    """Newest first."""


class BlockExport(BaseModel):
    member_id: uuid.UUID
    blocked_at: datetime


class ReportExport(_FromRow):
    """A report that the member filed. What coordinators did with it is not part of it."""

    id: uuid.UUID
    booking_id: uuid.UUID | None
    reason: ReportReason
    details: str | None
    created_at: datetime


class SafetyExport(BaseModel):
    blocks: list[BlockExport]
    reports: list[ReportExport]
