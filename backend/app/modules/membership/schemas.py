"""Membership API DTOs."""

import uuid
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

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
    consents: list[ConsentRead]
