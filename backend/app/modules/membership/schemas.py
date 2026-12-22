"""Membership API DTOs."""

import uuid
from datetime import date, datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.core.identity import Provider
from app.core.settings import ConsentVersion
from app.modules.membership.models import (
    ConsentKind,
    MemberStatus,
    PhoneNumber,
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
    identities: list[IdentityExport]
    consents: list[ConsentExport]
    sessions: list[SessionExport]
    other: dict[str, dict[str, Any]] = Field(description="Data of the other parts of the app.")


class AppleNotificationCreate(BaseModel):
    payload: Annotated[str, Field(min_length=1, max_length=16384)]
