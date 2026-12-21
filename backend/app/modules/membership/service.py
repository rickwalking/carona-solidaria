"""Membership use cases: sign-in, sessions, onboarding, consents, approval, suspension."""

import hashlib
import logging
import secrets
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from http import HTTPStatus
from typing import Protocol

from app.core.access_tokens import ACCESS_TOKEN_TTL, AccessClaims
from app.core.auth import AuthComponents
from app.core.errors import AppError
from app.core.identity import Provider, SsoCredentials
from app.core.oidc import ProviderUnavailableError
from app.core.security import NotAuthenticatedError
from app.core.settings import ConsentVersions
from app.modules.membership.models import (
    REQUIRED_CONSENTS,
    BirthDate,
    ConsentKind,
    ConsentVersionOutdatedError,
    Identity,
    Member,
    MemberStatus,
    NotACoordinatorError,
    PhoneNumber,
    RefreshToken,
    SuspensionReason,
)
from app.modules.membership.schemas import ConsentRead, MemberRead, OnboardingCreate, SessionRead
from app.shared.ids import new_id

# They may still sign in, to see their status and manage their consents, but a session
# lasts only as long as its access token.
NO_REFRESH = frozenset({MemberStatus.SUSPENDED, MemberStatus.PURGED})
logger = logging.getLogger(__name__)


class InvalidRefreshTokenError(AppError):
    status = HTTPStatus.UNAUTHORIZED
    code = "invalid-refresh-token"


class MemberNotFoundError(AppError):
    status = HTTPStatus.NOT_FOUND
    code = "member-not-found"


@dataclass(frozen=True, slots=True)
class CurrentMember:
    """Who is calling, as other contexts see it: ids and flags, no personal data."""

    id: uuid.UUID
    family_id: uuid.UUID
    status: MemberStatus
    has_required_consents: bool
    is_test: bool


class Repository(Protocol):
    async def commit(self) -> None: ...
    async def flush(self) -> None: ...
    async def get_member(self, member_id: uuid.UUID) -> Member | None: ...
    async def lock_member(self, member_id: uuid.UUID) -> Member | None: ...
    async def find_identity(self, provider: Provider, subject: str) -> Identity | None: ...
    async def add_member(self, member: Member, identity: Identity) -> bool: ...
    def add_refresh_token(self, token: RefreshToken) -> None: ...
    async def find_refresh_token(self, token_hash: bytes) -> RefreshToken | None: ...
    async def revoke_family(self, family_id: uuid.UUID, now: datetime) -> bool: ...
    async def revoke_all_families(self, member_id: uuid.UUID, now: datetime) -> None: ...


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


class MembershipService:
    def __init__(
        self, repository: Repository, auth: AuthComponents, consent_versions: ConsentVersions
    ) -> None:
        self._repository, self._auth = repository, auth
        self._versions = {
            ConsentKind(kind): version for kind, version in consent_versions.model_dump().items()
        }

    # --- sessions -----------------------------------------------------------------------

    async def sign_in(self, provider: Provider, credentials: SsoCredentials) -> SessionRead:
        """Sign in with a provider account; the first time creates a pending member."""
        if provider not in self._auth.providers:
            raise ProviderUnavailableError
        # Before any query: no database transaction stays open during the provider calls.
        verified = await self._auth.providers[provider].authenticate(credentials)

        identity = await self._repository.find_identity(verified.provider, verified.subject)
        if identity is None:
            identity = Identity(provider=verified.provider, subject=verified.subject)
            created = await self._repository.add_member(Member.sign_up(verified.email), identity)
            if not created:
                identity = await self._repository.find_identity(verified.provider, verified.subject)
        if identity is None:
            raise NotAuthenticatedError
        member = await self._lock(identity.user_id)
        identity.refresh_from(verified)

        session = self._open_session(member, new_id(), self._auth.clock.now())
        await self._repository.commit()
        return session

    async def refresh(self, refresh_token: str) -> SessionRead:
        """Rotate. A token that was already used revokes its whole family; one refused by
        the device limit stays valid."""
        now = self._auth.clock.now()
        token_hash = hash_token(refresh_token)
        found = await self._repository.find_refresh_token(token_hash)
        if found is None:
            raise InvalidRefreshTokenError
        if found.revoked_at is None:
            # Per device: the family outlives every rotation, and only a token we issued
            # leads to one. A used token skips the limit, or a thief who keeps the device
            # at its limit would hide the reuse.
            self._auth.limits.device.check(str(found.family_id))
        member = await self._lock(found.user_id)
        # Read again under the lock: a concurrent request may have used it meanwhile.
        token = await self._repository.find_refresh_token(token_hash)
        if token is None:
            raise InvalidRefreshTokenError

        if token.revoked_at is not None or member.status in NO_REFRESH:
            was_live = await self._repository.revoke_family(token.family_id, now)
            await self._repository.commit()
            if was_live:
                logger.warning(
                    "refresh token family revoked",
                    extra={"member_id": str(member.id), "family_id": str(token.family_id)},
                )
            raise InvalidRefreshTokenError
        if token.expires_at <= now:
            raise InvalidRefreshTokenError

        token.revoked_at = now
        await self._repository.flush()  # Before the insert: one live token per family.
        session = self._open_session(member, token.family_id, now)
        await self._repository.commit()
        return session

    async def sign_out(self, current: CurrentMember) -> None:
        await self._lock(current.id)
        await self._repository.revoke_family(current.family_id, self._auth.clock.now())
        await self._repository.commit()

    async def authenticate(self, access_token: str) -> CurrentMember:
        """The caller, with the status and consents they have now, not at sign-in."""
        claims = self._auth.access_tokens.verify(access_token)
        member = await self._repository.get_member(claims.member_id)
        if member is None or member.status is MemberStatus.PURGED:
            raise NotAuthenticatedError
        return CurrentMember(
            id=member.id,
            family_id=claims.family_id,
            status=member.status,
            has_required_consents=not member.missing_consents,
            is_test=member.is_test,
        )

    def _open_session(self, member: Member, family_id: uuid.UUID, now: datetime) -> SessionRead:
        refresh_token = secrets.token_urlsafe(32)
        self._repository.add_refresh_token(
            RefreshToken.issue(member.id, family_id, hash_token(refresh_token), now)
        )
        return SessionRead(
            access_token=self._auth.access_tokens.issue(AccessClaims(member.id, family_id), now),
            expires_in=int(ACCESS_TOKEN_TTL.total_seconds()),
            refresh_token=refresh_token,
            needs_onboarding=not member.is_onboarded,
        )

    # --- profile, onboarding and consents -----------------------------------------------

    async def get_profile(self, member_id: uuid.UUID) -> MemberRead:
        member = await self._repository.get_member(member_id)
        if member is None:
            raise MemberNotFoundError
        return self._to_read(member)

    async def onboard(self, member_id: uuid.UUID, data: OnboardingCreate) -> MemberRead:
        member = await self._lock(member_id)
        now = self._auth.clock.now()
        birth_date = BirthDate(data.birth_date)
        member.check_can_onboard(birth_date, now)
        await self._grant(member, {c.kind: c.version for c in data.consents}, now)
        member.onboard(data.name, PhoneNumber(data.phone), birth_date, now)
        await self._repository.commit()
        return self._to_read(member)

    async def grant_consent(
        self, member_id: uuid.UUID, kind: ConsentKind, version: str
    ) -> ConsentRead:
        member = await self._lock(member_id)
        await self._grant(member, {kind: version}, self._auth.clock.now())
        await self._repository.commit()
        return self._consent_to_read(member, kind)

    async def withdraw_consent(self, member_id: uuid.UUID, kind: ConsentKind) -> None:
        """Withdrawing `church_membership` deactivates an approved account; without another
        required kind, the gate stays closed until it is granted again."""
        member = await self._lock(member_id)
        now = self._auth.clock.now()
        member.withdraw_consent(kind, now)
        if kind is ConsentKind.CHURCH_MEMBERSHIP and member.status is MemberStatus.APPROVED:
            await self._suspend(member, SuspensionReason.CONSENT_WITHDRAWN, now)
        await self._repository.commit()

    async def _grant(
        self, member: Member, versions: Mapping[ConsentKind, str], now: datetime
    ) -> None:
        if any(self._versions[kind] != version for kind, version in versions.items()):
            raise ConsentVersionOutdatedError
        for kind, version in versions.items():
            member.close_other_versions(kind, version, now)
        await self._repository.flush()
        for kind, version in versions.items():
            member.grant_consent(kind, version, now)

    # --- coordinator actions (the admin console, CS-006, calls them) --------------------

    async def approve(self, member_id: uuid.UUID, by: uuid.UUID) -> None:
        member, coordinator = await self._lock_pair(member_id, by)
        member.approve(coordinator, self._versions, self._auth.clock.now())
        await self._repository.commit()

    async def reactivate(self, member_id: uuid.UUID, by: uuid.UUID) -> None:
        member, coordinator = await self._lock_pair(member_id, by)
        member.reactivate(coordinator, self._versions)
        await self._repository.commit()

    async def suspend(self, member_id: uuid.UUID) -> None:
        member = await self._lock(member_id)
        await self._suspend(member, SuspensionReason.COORDINATOR, self._auth.clock.now())
        await self._repository.commit()

    async def _suspend(self, member: Member, reason: SuspensionReason, now: datetime) -> None:
        """The one path into `suspended`, whoever caused it."""
        member.suspend(reason)
        await self._repository.revoke_all_families(member.id, now)

    async def require_coordinator(self, member_id: uuid.UUID, *, is_test: bool) -> None:
        """For coordinator actions of other contexts, on data of one cohort. The member stays
        locked until the transaction ends: lock the event first (plan section 4)."""
        if not (await self._lock(member_id)).may_coordinate(is_test=is_test):
            raise NotACoordinatorError

    # --- helpers ------------------------------------------------------------------------

    async def _lock(self, member_id: uuid.UUID) -> Member:
        member = await self._repository.lock_member(member_id)
        if member is None:
            raise MemberNotFoundError
        return member

    async def _lock_pair(self, first: uuid.UUID, second: uuid.UUID) -> tuple[Member, Member]:
        # Members are always locked in id order (plan section 4).
        members = {i: await self._lock(i) for i in sorted({first, second})}
        return members[first], members[second]

    def _to_read(self, member: Member) -> MemberRead:
        return MemberRead(
            id=member.id,
            name=member.name,
            email=member.email,
            phone=member.phone,
            birth_date=member.birth_date,
            role=member.role,
            status=member.status,
            suspension_reason=member.suspension_reason,
            needs_onboarding=not member.is_onboarded,
            consents=[self._consent_to_read(member, kind) for kind in ConsentKind],
        )

    def _consent_to_read(self, member: Member, kind: ConsentKind) -> ConsentRead:
        latest = member.active_consent(kind) or next(
            (c for c in reversed(member.consents) if c.kind is kind), None
        )
        return ConsentRead(
            kind=kind,
            required=kind in REQUIRED_CONSENTS,
            current_version=self._versions[kind],
            active=latest is not None and latest.revoked_at is None,
            version=latest.version if latest else None,
            accepted_at=latest.accepted_at if latest else None,
            revoked_at=latest.revoked_at if latest else None,
        )
